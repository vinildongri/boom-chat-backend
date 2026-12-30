import mongoose from 'mongoose';
import Room from '../models/Room.js';
import Message from '../models/Message.js';
import User from '../models/User.js';
import {
  onlineRoomUsers,
  getUniqueOnlineUsers,
  getOnlineUserIdsInRoom,
  isUserOnlineAnywhere,
  formatMessagePayload,
  markRoomMessagesRead,
  toggleMessageReaction,
  getActiveCallForRoom,
} from '../utils/chatSocket.js';
import { saveUploadedMedia, deleteUploadedMedia } from '../utils/mediaUpload.js';
import { sendDataPushToUser } from '../utils/pushService.js';

const DELETED_MESSAGE_TEXT = 'This message was deleted';
const USER_PUBLIC_FIELDS = 'username email avatarColor bio isPrivateAccount isOnline lastSeen';

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function idOf(val) {
  if (!val) return '';
  return (val._id || val).toString();
}

function isDirectRoom(room) {
  return Boolean(room?.directKey) || room?.isGroup === false;
}

function isDefaultGeneralRoom(room) {
  return Boolean(room && !room.isPrivate && !room.createdBy && !isDirectRoom(room));
}

function isOwner(room, userId) {
  return Boolean(room?.createdBy && idOf(room.createdBy) === userId);
}

function isAdmin(room, userId) {
  if (isOwner(room, userId)) return true;
  return Array.isArray(room?.admins) && room.admins.some((a) => idOf(a) === userId);
}

function isMember(room, userId) {
  if (isOwner(room, userId)) return true;
  return Array.isArray(room?.members) && room.members.some((m) => idOf(m) === userId);
}

function hasPendingRequest(room, userId) {
  return (
    Array.isArray(room?.joinRequests) &&
    room.joinRequests.some((r) => r && idOf(r.user) === userId)
  );
}

function formatMessageForClient(msgDoc, room = null) {
  return formatMessagePayload(msgDoc, room);
}

/**
 * Persists a WhatsApp-style centered system notification pill inside the chat
 * (e.g., "vinil added appi") and notifies ALL room members (even if viewing another room).
 */
async function createAndEmitSystemMessage(io, roomId, actor, text, systemEvent) {
  try {
    const sysMsg = await Message.create({
      room: roomId,
      sender: actor._id || actor.id,
      senderUsername: actor.username || 'System',
      text,
      type: 'system',
      systemEvent,
      createdAt: new Date(),
    });

    await Room.updateOne({ _id: roomId }, { $set: { updatedAt: new Date() } }).catch(() => {});

    const roomDoc = await Room.findById(roomId).select('name isPrivate isGroup directKey members createdBy');
    const payload = formatMessageForClient(sysMsg, roomDoc);

    if (io) {
      io.to(roomId.toString()).emit('chatMessage', payload);

      // Deliver system event notification to every member's personal room so everyone sees it live
      if (roomDoc) {
        const recipients = new Set((roomDoc.members || []).map(idOf));
        if (roomDoc.createdBy) recipients.add(idOf(roomDoc.createdBy));
        for (const uid of recipients) {
          io.to(`user:${uid}`).emit('systemMessage', {
            roomId: roomId.toString(),
            roomName: roomDoc.name,
            message: payload,
          });
        }
      }
    }
    return payload;
  } catch (err) {
    console.error('Failed to create system message:', err.message);
    return null;
  }
}

/**
 * Formats a Room document consistently for a specific viewer.
 * Includes role flags and DM block/privacy flags when block context is supplied.
 */
function formatRoomResponse(roomDoc, viewerId = '', blockContext = null, meta = null) {
  const room = typeof roomDoc.toJSON === 'function' ? roomDoc.toJSON() : { ...roomDoc };
  const direct = isDirectRoom(room);

  const validMembers = Array.isArray(room.members) ? room.members.filter(Boolean) : [];
  const validAdmins = Array.isArray(room.admins) ? room.admins.filter(Boolean) : [];
  const validRequests = Array.isArray(room.joinRequests)
    ? room.joinRequests.filter((r) => r && r.user)
    : [];

  room.members = validMembers;
  room.admins = validAdmins;
  room.isDirect = direct;
  room.isGroup = !direct;
  room.adminsOnlyChat = Boolean(room.adminsOnlyChat);

  if (direct && validMembers.length === 2 && validMembers[0].username && validMembers[1].username) {
    room.name = validMembers
      .map((m) => m.username)
      .sort()
      .join(' & ');
  }

  room.memberCount = validMembers.length;
  room.ownerId = room.createdBy ? idOf(room.createdBy) : null;
  room.adminIds = validAdmins.map(idOf);
  if (room.ownerId && !room.adminIds.includes(room.ownerId)) {
    room.adminIds.unshift(room.ownerId);
  }

  if (viewerId) {
    const ownerFlag = isOwner(room, viewerId);
    const adminFlag = isAdmin(room, viewerId);
    const memberFlag = isMember(room, viewerId) || isDefaultGeneralRoom(room);

    room.isOwner = ownerFlag;
    room.isAdmin = adminFlag;
    room.isMember = memberFlag;
    room.hasPendingRequest = hasPendingRequest(room, viewerId);
    room.pendingRequestsCount = adminFlag ? validRequests.length : 0;
    room.joinRequests = adminFlag ? validRequests : [];

    if (direct) {
      const other = validMembers.find((m) => idOf(m) !== viewerId) || null;
      const otherId = other ? idOf(other) : '';
      const isBlockedByMe =
        Boolean(blockContext && otherId && blockContext.myBlockedSet.has(otherId));
      const hasBlockedMe =
        Boolean(blockContext && otherId && blockContext.blockedMeSet.has(otherId));

      room.otherUser = other
        ? {
            id: otherId,
            _id: otherId,
            username: other.username,
            email: other.email,
            avatarColor: other.avatarColor,
            bio: other.bio || '',
            isPrivateAccount: Boolean(other.isPrivateAccount),
            isOnline: Boolean(other.isOnline),
            lastSeen: other.lastSeen || null,
          }
        : null;
      room.isBlockedByMe = isBlockedByMe;
      room.hasBlockedMe = hasBlockedMe;
      room.isBlocked = isBlockedByMe || hasBlockedMe;
    }

    if (meta) {
      const rid = idOf(room._id || room.id);
      room.unreadCount = meta.unreadMap.get(rid) || 0;
      const lastDoc = meta.lastMsgMap.get(rid);
      room.lastMessage = lastDoc ? formatMessageForClient(lastDoc, roomDoc) : null;
      room.activeCall = getActiveCallForRoom(rid);
    }
  } else {
    room.pendingRequestsCount = validRequests.length;
    room.joinRequests = [];
  }

  return room;
}

async function populateRoom(roomOrId) {
  const id = typeof roomOrId === 'string' ? roomOrId : roomOrId._id;
  return Room.findById(id)
    .populate('members', USER_PUBLIC_FIELDS)
    .populate('admins', USER_PUBLIC_FIELDS)
    .populate('createdBy', USER_PUBLIC_FIELDS)
    .populate('joinRequests.user', USER_PUBLIC_FIELDS);
}

/**
 * Fetches `lastMessage` and `unreadCount` for a batch of rooms in just 2 aggregations.
 */
async function buildRoomMeta(rooms, userId) {
  const unreadMap = new Map();
  const lastMsgMap = new Map();
  if (!rooms || rooms.length === 0) return { unreadMap, lastMsgMap };

  const roomIds = rooms.map((r) => r._id);
  const userObjId = new mongoose.Types.ObjectId(userId);

  const [unreadRows, lastRows] = await Promise.all([
    Message.aggregate([
      {
        $match: {
          room: { $in: roomIds },
          type: { $nin: ['system', 'call'] },
          sender: { $ne: userObjId },
          readBy: { $ne: userObjId },
          deletedFor: { $ne: userObjId },
          isDeletedForEveryone: { $ne: true },
        },
      },
      { $group: { _id: '$room', count: { $sum: 1 } } },
    ]),
    Message.aggregate([
      {
        $match: {
          room: { $in: roomIds },
          deletedFor: { $ne: userObjId },
        },
      },
      { $sort: { createdAt: -1, _id: -1 } },
      { $group: { _id: '$room', lastMessage: { $first: '$$ROOT' } } },
    ]),
  ]);

  for (const row of unreadRows) {
    unreadMap.set(row._id.toString(), row.count);
  }
  for (const row of lastRows) {
    lastMsgMap.set(row._id.toString(), row.lastMessage);
  }

  return { unreadMap, lastMsgMap };
}

async function buildBlockContext(viewerId) {
  const [me, blockers] = await Promise.all([
    User.findById(viewerId).select('+blockedUsers'),
    User.find({ blockedUsers: viewerId }).select('_id'),
  ]);
  return {
    myBlockedSet: new Set((me?.blockedUsers || []).map(idOf)),
    blockedMeSet: new Set((blockers || []).map((u) => u._id.toString())),
  };
}

function emitRoomUpdated(io, roomDoc) {
  if (!io || !roomDoc) return;
  const roomId = idOf(roomDoc._id);
  const recipients = new Set();

  if (roomDoc.createdBy) recipients.add(idOf(roomDoc.createdBy));
  for (const m of roomDoc.members || []) recipients.add(idOf(m));
  for (const a of roomDoc.admins || []) recipients.add(idOf(a));

  const payload = formatRoomResponse(roomDoc);
  io.to(roomId).emit('roomUpdated', { roomId, room: payload });
  for (const uid of recipients) {
    io.to(`user:${uid}`).emit('roomUpdated', { roomId, room: payload });
  }
}

async function evictUserFromSocketRoom(io, roomId, userId) {
  if (!io) return;
  const roomSockets = onlineRoomUsers.get(roomId);
  if (!roomSockets) return;

  let removed = false;
  for (const [socketId, user] of roomSockets.entries()) {
    if (user && user.id === userId) {
      roomSockets.delete(socketId);
      removed = true;
      const sock = io.sockets?.sockets?.get(socketId);
      if (sock) {
        sock.to(roomId).emit('typing', { roomId, userId, username: user.username, isTyping: false });
        if (typeof sock.leave === 'function') {
          await sock.leave(roomId);
        }
      }
    }
  }

  if (roomSockets.size === 0) {
    onlineRoomUsers.delete(roomId);
  }
  if (removed) {
    io.to(roomId).emit('onlineUsers', getUniqueOnlineUsers(roomId));
  }
}

/**
 * GET /api/v1/rooms
 */
async function getRooms(req, res, next) {
  try {
    const userId = req.user._id;
    const viewerId = userId.toString();

    const [rooms, blockContext] = await Promise.all([
      Room.find({
        $or: [
          { members: userId },
          { createdBy: userId },
          { isPrivate: false, createdBy: null, directKey: { $exists: false } },
        ],
      })
        .populate('members', USER_PUBLIC_FIELDS)
        .populate('admins', USER_PUBLIC_FIELDS)
        .populate('createdBy', USER_PUBLIC_FIELDS)
        .populate('joinRequests.user', USER_PUBLIC_FIELDS)
        .sort({ isPrivate: 1, updatedAt: -1 }),
      buildBlockContext(viewerId),
    ]);

    const meta = await buildRoomMeta(rooms, viewerId);

    return res.status(200).json({
      rooms: rooms.map((r) => formatRoomResponse(r, viewerId, blockContext, meta)),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/v1/rooms/discover?search=
 */
async function discoverRooms(req, res, next) {
  try {
    const viewerId = req.user._id.toString();
    const search = typeof req.query?.search === 'string' ? req.query.search.trim() : '';

    const filter = {
      directKey: { $exists: false },
      isGroup: { $ne: false },
    };

    if (search) {
      filter.name = { $regex: new RegExp(escapeRegex(search), 'i') };
    }

    const rooms = await Room.find(filter)
      .populate('members', USER_PUBLIC_FIELDS)
      .populate('admins', USER_PUBLIC_FIELDS)
      .populate('createdBy', USER_PUBLIC_FIELDS)
      .sort({ isPrivate: 1, updatedAt: -1 });

    return res.status(200).json({
      rooms: rooms.map((r) => formatRoomResponse(r, viewerId)),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/v1/rooms
 */
async function createRoom(req, res, next) {
  try {
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const rawDescription =
      typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const isPrivate = Boolean(req.body?.isPrivate);
    const adminsOnlyChat = Boolean(req.body?.adminsOnlyChat);

    if (!rawName) {
      return res.status(400).json({ message: 'Room name is required.' });
    }
    if (rawName.length < 2 || rawName.length > 60) {
      return res.status(400).json({ message: 'Room name must be between 2 and 60 characters.' });
    }
    if (rawDescription.length > 200) {
      return res.status(400).json({ message: 'Room description cannot exceed 200 characters.' });
    }

    if (!isPrivate) {
      const existing = await Room.findOne({
        name: { $regex: new RegExp(`^${escapeRegex(rawName)}$`, 'i') },
        isPrivate: false,
      }).select('_id name');

      if (existing) {
        return res
          .status(409)
          .json({ message: `A public room named "${existing.name}" already exists.` });
      }
    }

    const room = await Room.create({
      name: rawName,
      description: rawDescription,
      isPrivate,
      isGroup: true,
      adminsOnlyChat,
      members: [req.user._id],
      admins: [req.user._id],
      joinRequests: [],
      createdBy: req.user._id,
    });

    const io = req.app.get('io');
    await createAndEmitSystemMessage(
      io,
      room._id,
      req.user,
      `${req.user.username} created the group "${room.name}"`,
      'group_created'
    );

    const populated = await populateRoom(room._id);
    const formatted = formatRoomResponse(populated, req.user._id.toString());

    if (io && !isPrivate) {
      io.emit('roomCreated', { room: formatRoomResponse(populated) });
    }

    return res.status(201).json({ room: formatted });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ message: 'A room with that name already exists.' });
    }
    return next(err);
  }
}

/**
 * POST /api/v1/rooms/:roomId/join
 */
async function joinOrRequestRoom(req, res, next) {
  try {
    const { roomId } = req.params;
    const userId = req.user._id.toString();

    if (!mongoose.Types.ObjectId.isValid(roomId)) {
      return res.status(400).json({ message: 'Invalid roomId.' });
    }

    const room = await Room.findById(roomId);
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (isDirectRoom(room)) {
      return res.status(400).json({ message: 'Cannot join a direct message room.' });
    }

    if (isMember(room, userId)) {
      const populated = await populateRoom(room._id);
      return res.status(200).json({
        status: 'joined',
        message: 'You are already a member of this room.',
        room: formatRoomResponse(populated, userId),
      });
    }

    if (!room.isPrivate) {
      room.members.addToSet(req.user._id);
      await room.save();

      const io = req.app.get('io');
      await createAndEmitSystemMessage(
        io,
        room._id,
        req.user,
        `${req.user.username} joined the group`,
        'member_joined'
      );

      const populated = await populateRoom(room._id);
      emitRoomUpdated(io, populated);

      return res.status(200).json({
        status: 'joined',
        message: `Joined "${room.name}" successfully.`,
        room: formatRoomResponse(populated, userId),
      });
    }

    if (hasPendingRequest(room, userId)) {
      const populated = await populateRoom(room._id);
      return res.status(200).json({
        status: 'pending',
        message: 'Your join request is already pending approval.',
        room: formatRoomResponse(populated, userId),
      });
    }

    room.joinRequests.push({ user: req.user._id, requestedAt: new Date() });
    await room.save();

    const populated = await populateRoom(room._id);
    const io = req.app.get('io');
    if (io) {
      const notifyIds = new Set();
      if (room.createdBy) notifyIds.add(idOf(room.createdBy));
      for (const a of room.admins || []) notifyIds.add(idOf(a));

      const requestPayload = {
        roomId: room._id.toString(),
        roomName: room.name,
        user: {
          id: req.user._id.toString(),
          username: req.user.username,
          email: req.user.email,
          avatarColor: req.user.avatarColor,
        },
        requestedAt: new Date(),
      };
      for (const adminId of notifyIds) {
        io.to(`user:${adminId}`).emit('joinRequestReceived', requestPayload);
      }
    }

    return res.status(202).json({
      status: 'pending',
      message: 'Join request sent. Waiting for group owner or admin approval.',
      room: formatRoomResponse(populated, userId),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/v1/rooms/:roomId/requests
 */
async function getJoinRequests(req, res, next) {
  try {
    const { roomId } = req.params;
    const userId = req.user._id.toString();

    if (!mongoose.Types.ObjectId.isValid(roomId)) {
      return res.status(400).json({ message: 'Invalid roomId.' });
    }

    const room = await Room.findById(roomId).populate('joinRequests.user', 'username email avatarColor');
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (!isAdmin(room, userId)) {
      return res.status(403).json({ message: 'Only group owners and admins can view join requests.' });
    }

    const requests = (room.joinRequests || []).filter((r) => r && r.user);
    return res.status(200).json({ requests });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/v1/rooms/:roomId/requests/:userId
 */
async function handleJoinRequest(req, res, next) {
  try {
    const { roomId, userId: targetUserId } = req.params;
    const actorId = req.user._id.toString();
    const action = typeof req.body?.action === 'string' ? req.body.action.trim().toLowerCase() : '';

    if (!mongoose.Types.ObjectId.isValid(roomId) || !mongoose.Types.ObjectId.isValid(targetUserId)) {
      return res.status(400).json({ message: 'Invalid roomId or userId.' });
    }
    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({ message: 'Action must be "approve" or "reject".' });
    }

    const room = await Room.findById(roomId);
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (!isAdmin(room, actorId)) {
      return res.status(403).json({ message: 'Only group owners and admins can manage join requests.' });
    }

    const requestIndex = room.joinRequests.findIndex((r) => r && idOf(r.user) === targetUserId);
    if (requestIndex === -1) {
      return res.status(404).json({ message: 'Pending join request not found for this user.' });
    }

    room.joinRequests.splice(requestIndex, 1);

    const io = req.app.get('io');
    if (action === 'approve') {
      room.members.addToSet(targetUserId);
    }
    await room.save();

    if (action === 'approve') {
      const targetUser = await User.findById(targetUserId).select('username');
      await createAndEmitSystemMessage(
        io,
        room._id,
        req.user,
        `${req.user.username} approved ${targetUser?.username || 'a user'}'s request to join`,
        'member_added'
      );
    }

    const populated = await populateRoom(room._id);
    if (io) {
      io.to(`user:${targetUserId}`).emit('joinRequestResolved', {
        roomId: room._id.toString(),
        roomName: room.name,
        userId: targetUserId,
        status: action === 'approve' ? 'approved' : 'rejected',
        room: action === 'approve' ? formatRoomResponse(populated, targetUserId) : null,
      });
      emitRoomUpdated(io, populated);
    }

    return res.status(200).json({
      message: action === 'approve' ? 'Join request approved.' : 'Join request rejected.',
      status: action === 'approve' ? 'approved' : 'rejected',
      room: formatRoomResponse(populated, actorId),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * PATCH /api/v1/rooms/:roomId/settings
 */
async function updateRoomSettings(req, res, next) {
  try {
    const { roomId } = req.params;
    const actorId = req.user._id.toString();

    if (!mongoose.Types.ObjectId.isValid(roomId)) {
      return res.status(400).json({ message: 'Invalid roomId.' });
    }

    const room = await Room.findById(roomId);
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (isDirectRoom(room)) {
      return res.status(400).json({ message: 'Settings cannot be changed for direct message rooms.' });
    }
    if (!isAdmin(room, actorId)) {
      return res.status(403).json({ message: 'Only group owners and admins can update group settings.' });
    }

    const { adminsOnlyChat, isPrivate, name, description } = req.body || {};
    const events = [];

    if (adminsOnlyChat !== undefined && Boolean(adminsOnlyChat) !== Boolean(room.adminsOnlyChat)) {
      room.adminsOnlyChat = Boolean(adminsOnlyChat);
      events.push({
        event: 'settings_updated',
        text: room.adminsOnlyChat
          ? `${req.user.username} changed settings: only admins can send messages`
          : `${req.user.username} changed settings: all members can send messages`,
      });
    }
    if (isPrivate !== undefined && Boolean(isPrivate) !== Boolean(room.isPrivate)) {
      if (!isOwner(room, actorId)) {
        return res.status(403).json({ message: 'Only the group owner can change room privacy.' });
      }
      room.isPrivate = Boolean(isPrivate);
      events.push({
        event: 'privacy_updated',
        text: room.isPrivate
          ? `${req.user.username} changed this group to private`
          : `${req.user.username} changed this group to public`,
      });
    }
    if (name !== undefined) {
      const trimmedName = typeof name === 'string' ? name.trim() : '';
      if (trimmedName.length < 2 || trimmedName.length > 60) {
        return res.status(400).json({ message: 'Room name must be between 2 and 60 characters.' });
      }
      if (trimmedName !== room.name) {
        room.name = trimmedName;
        events.push({
          event: 'settings_updated',
          text: `${req.user.username} changed the group name to "${trimmedName}"`,
        });
      }
    }
    if (description !== undefined) {
      const trimmedDesc = typeof description === 'string' ? description.trim() : '';
      if (trimmedDesc.length > 200) {
        return res.status(400).json({ message: 'Room description cannot exceed 200 characters.' });
      }
      room.description = trimmedDesc;
    }

    await room.save();
    const io = req.app.get('io');
    for (const ev of events) {
      await createAndEmitSystemMessage(io, room._id, req.user, ev.text, ev.event);
    }

    const populated = await populateRoom(room._id);
    emitRoomUpdated(io, populated);

    return res.status(200).json({
      message: 'Group settings updated.',
      room: formatRoomResponse(populated, actorId),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * PATCH /api/v1/rooms/:roomId/members/:userId/role
 */
async function updateMemberRole(req, res, next) {
  try {
    const { roomId, userId: targetUserId } = req.params;
    const actorId = req.user._id.toString();
    const role = typeof req.body?.role === 'string' ? req.body.role.trim().toLowerCase() : '';

    if (!mongoose.Types.ObjectId.isValid(roomId) || !mongoose.Types.ObjectId.isValid(targetUserId)) {
      return res.status(400).json({ message: 'Invalid roomId or userId.' });
    }
    if (!['admin', 'member'].includes(role)) {
      return res.status(400).json({ message: 'Role must be "admin" or "member".' });
    }

    const room = await Room.findById(roomId);
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (isDirectRoom(room)) {
      return res.status(400).json({ message: 'Roles are not supported in direct message rooms.' });
    }
    if (!isAdmin(room, actorId)) {
      return res.status(403).json({ message: 'Only group owners and admins can manage roles.' });
    }
    if (isOwner(room, targetUserId)) {
      return res.status(400).json({ message: 'Cannot change the group owner role.' });
    }
    if (!isMember(room, targetUserId)) {
      return res.status(404).json({ message: 'User is not a member of this group.' });
    }
    if (role === 'member' && !isOwner(room, actorId)) {
      return res.status(403).json({ message: 'Only the group owner can remove admin privileges.' });
    }

    if (role === 'admin') {
      room.admins.addToSet(targetUserId);
    } else {
      room.admins = room.admins.filter((a) => idOf(a) !== targetUserId);
    }

    await room.save();

    const targetUser = await User.findById(targetUserId).select('username');
    const io = req.app.get('io');
    await createAndEmitSystemMessage(
      io,
      room._id,
      req.user,
      role === 'admin'
        ? `${req.user.username} made ${targetUser?.username || 'a member'} an admin`
        : `${req.user.username} removed ${targetUser?.username || 'a member'} as an admin`,
      role === 'admin' ? 'admin_promoted' : 'admin_demoted'
    );

    const populated = await populateRoom(room._id);
    emitRoomUpdated(io, populated);

    return res.status(200).json({
      message: role === 'admin' ? 'Member promoted to admin.' : 'Admin demoted to member.',
      room: formatRoomResponse(populated, actorId),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/v1/rooms/:roomId/members
 * Owner/Admin only: adds a verified user directly to the group, optionally as an admin.
 * Body: { userId, makeAdmin?: boolean }
 */
async function addMember(req, res, next) {
  try {
    const { roomId } = req.params;
    const actorId = req.user._id.toString();
    const targetUserId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
    const makeAdmin = Boolean(req.body?.makeAdmin);

    if (!mongoose.Types.ObjectId.isValid(roomId) || !mongoose.Types.ObjectId.isValid(targetUserId)) {
      return res.status(400).json({ message: 'Valid roomId and userId are required.' });
    }

    const room = await Room.findById(roomId);
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (isDirectRoom(room)) {
      return res.status(400).json({ message: 'Cannot add members to a direct message room.' });
    }
    if (!isAdmin(room, actorId)) {
      return res.status(403).json({ message: 'Only group owners and admins can add members.' });
    }

    const targetUser = await User.findById(targetUserId).select('isEmailVerified username');
    if (!targetUser || targetUser.isEmailVerified === false) {
      return res.status(404).json({ message: 'Verified user not found.' });
    }

    const alreadyMember = isMember(room, targetUserId);
    room.members.addToSet(targetUser._id);
    if (makeAdmin) {
      room.admins.addToSet(targetUser._id);
    }
    room.joinRequests = (room.joinRequests || []).filter((r) => idOf(r.user) !== targetUserId);
    await room.save();

    const io = req.app.get('io');
    if (!alreadyMember) {
      await createAndEmitSystemMessage(
        io,
        room._id,
        req.user,
        makeAdmin
          ? `${req.user.username} added ${targetUser.username} as an admin`
          : `${req.user.username} added ${targetUser.username}`,
        'member_added'
      );
    } else if (makeAdmin) {
      await createAndEmitSystemMessage(
        io,
        room._id,
        req.user,
        `${req.user.username} made ${targetUser.username} an admin`,
        'admin_promoted'
      );
    }

    const populated = await populateRoom(room._id);
    if (io) {
      emitRoomUpdated(io, populated);
      io.to(`user:${targetUserId}`).emit('joinRequestResolved', {
        roomId: room._id.toString(),
        roomName: room.name,
        userId: targetUserId,
        status: 'approved',
        room: formatRoomResponse(populated, targetUserId),
      });
    }

    return res.status(200).json({
      message: makeAdmin
        ? `${targetUser.username} added as an admin.`
        : `${targetUser.username} added to the group.`,
      room: formatRoomResponse(populated, actorId),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/v1/rooms/:roomId/members/:userId
 */
async function removeMember(req, res, next) {
  try {
    const { roomId, userId: targetUserId } = req.params;
    const actorId = req.user._id.toString();

    if (!mongoose.Types.ObjectId.isValid(roomId) || !mongoose.Types.ObjectId.isValid(targetUserId)) {
      return res.status(400).json({ message: 'Invalid roomId or userId.' });
    }

    const room = await Room.findById(roomId);
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (isDirectRoom(room)) {
      return res.status(400).json({ message: 'Cannot remove members from a direct message room.' });
    }
    if (!isAdmin(room, actorId)) {
      return res.status(403).json({ message: 'Only group owners and admins can remove members.' });
    }
    if (isOwner(room, targetUserId)) {
      return res.status(400).json({ message: 'Cannot remove the group owner.' });
    }
    if (isAdmin(room, targetUserId) && !isOwner(room, actorId)) {
      return res.status(403).json({ message: 'Only the group owner can remove an admin.' });
    }

    const targetUser = await User.findById(targetUserId).select('username');
    room.members = room.members.filter((m) => idOf(m) !== targetUserId);
    room.admins = room.admins.filter((a) => idOf(a) !== targetUserId);
    await room.save();

    const io = req.app.get('io');
    await createAndEmitSystemMessage(
      io,
      room._id,
      req.user,
      `${req.user.username} removed ${targetUser?.username || 'a member'}`,
      'member_removed'
    );
    await evictUserFromSocketRoom(io, room._id.toString(), targetUserId);

    const populated = await populateRoom(room._id);
    if (io) {
      io.to(`user:${targetUserId}`).emit('memberRemoved', {
        roomId: room._id.toString(),
        roomName: room.name,
        userId: targetUserId,
      });
      emitRoomUpdated(io, populated);
    }

    return res.status(200).json({
      message: 'Member removed from group.',
      room: formatRoomResponse(populated, actorId),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/v1/rooms/:roomId/leave
 */
async function leaveGroup(req, res, next) {
  try {
    const { roomId } = req.params;
    const actorId = req.user._id.toString();

    if (!mongoose.Types.ObjectId.isValid(roomId)) {
      return res.status(400).json({ message: 'Invalid roomId.' });
    }

    const room = await Room.findById(roomId);
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (isDirectRoom(room)) {
      return res.status(400).json({ message: 'Cannot leave a direct message room.' });
    }

    room.members = room.members.filter((m) => idOf(m) !== actorId);
    room.admins = room.admins.filter((a) => idOf(a) !== actorId);

    let newOwnerId = null;
    if (isOwner(room, actorId)) {
      if (room.admins.length > 0) {
        room.createdBy = room.admins[0];
        newOwnerId = idOf(room.admins[0]);
      } else if (room.members.length > 0) {
        room.createdBy = room.members[0];
        room.admins.addToSet(room.members[0]);
        newOwnerId = idOf(room.members[0]);
      } else {
        room.createdBy = null;
      }
    }

    await room.save();

    const io = req.app.get('io');
    await createAndEmitSystemMessage(
      io,
      room._id,
      req.user,
      `${req.user.username} left the group`,
      'member_left'
    );
    if (newOwnerId) {
      const nextOwner = await User.findById(newOwnerId).select('username');
      await createAndEmitSystemMessage(
        io,
        room._id,
        req.user,
        `${nextOwner?.username || 'A member'} is now the group owner`,
        'owner_transferred'
      );
    }
    await evictUserFromSocketRoom(io, room._id.toString(), actorId);

    const populated = await populateRoom(room._id);
    if (io) {
      emitRoomUpdated(io, populated);
    }

    return res.status(200).json({
      message: `Left "${room.name}".`,
      roomId: room._id.toString(),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/v1/rooms/:roomId
 */
async function deleteRoom(req, res, next) {
  try {
    const { roomId } = req.params;
    const actorId = req.user._id.toString();

    if (!mongoose.Types.ObjectId.isValid(roomId)) {
      return res.status(400).json({ message: 'Invalid roomId.' });
    }

    const room = await Room.findById(roomId);
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (isDefaultGeneralRoom(room)) {
      return res.status(403).json({ message: 'The default General room cannot be deleted.' });
    }
    if (isDirectRoom(room)) {
      if (!isMember(room, actorId)) {
        return res.status(403).json({ message: 'You are not authorized to delete this chat.' });
      }
    } else if (!isOwner(room, actorId)) {
      return res.status(403).json({ message: 'Only the group owner can delete this group.' });
    }

    const memberIds = new Set((room.members || []).map(idOf));
    if (room.createdBy) memberIds.add(idOf(room.createdBy));

    await Promise.all([
      Message.deleteMany({ room: room._id }),
      Room.deleteOne({ _id: room._id }),
    ]);

    const io = req.app.get('io');
    if (io) {
      const payload = { roomId: room._id.toString(), roomName: room.name };
      io.to(room._id.toString()).emit('roomDeleted', payload);
      for (const uid of memberIds) {
        io.to(`user:${uid}`).emit('roomDeleted', payload);
      }
      if (!room.isPrivate) {
        io.emit('roomDeleted', payload);
      }
      onlineRoomUsers.delete(room._id.toString());
    }

    return res.status(200).json({
      message: `Room "${room.name}" deleted successfully.`,
      roomId: room._id.toString(),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/v1/rooms/direct
 * Finds or creates a 1-to-1 private room between the logged-in user and `targetUserId`.
 * - Checks block status in both directions (403).
 * - If target account is private and requester isn't approved yet, sends a DM request (202).
 */
async function getOrCreateDirectRoom(req, res, next) {
  try {
    const targetUserId =
      typeof req.body?.targetUserId === 'string' ? req.body.targetUserId.trim() : '';

    if (!targetUserId || !mongoose.Types.ObjectId.isValid(targetUserId)) {
      return res.status(400).json({ message: 'A valid targetUserId is required.' });
    }

    const currentUserId = req.user._id.toString();
    if (targetUserId === currentUserId) {
      return res.status(400).json({ message: 'Cannot create a direct chat room with yourself.' });
    }

    const [me, targetUser] = await Promise.all([
      User.findById(req.user._id).select('+blockedUsers'),
      User.findById(targetUserId).select(
        `${USER_PUBLIC_FIELDS} isEmailVerified +blockedUsers +dmRequests +approvedDmUsers`
      ),
    ]);

    if (!targetUser || targetUser.isEmailVerified === false) {
      return res.status(404).json({ message: 'Target user not found.' });
    }

    // Block checks in both directions
    const iBlockedTarget = (me?.blockedUsers || []).some((id) => idOf(id) === targetUserId);
    const targetBlockedMe = (targetUser.blockedUsers || []).some((id) => idOf(id) === currentUserId);
    if (iBlockedTarget) {
      return res.status(403).json({
        message: 'You have blocked this user. Unblock them to start a direct chat.',
        isBlockedByMe: true,
      });
    }
    if (targetBlockedMe) {
      return res.status(403).json({
        message: 'You cannot send a direct message to this user.',
        hasBlockedMe: true,
      });
    }

    const directKey = [currentUserId, targetUserId].sort().join(':');

    let room = await Room.findOne({
      $or: [
        { directKey },
        {
          isPrivate: true,
          isGroup: { $ne: true },
          members: { $all: [req.user._id, targetUser._id], $size: 2 },
        },
      ],
    });

    const blockContext = {
      myBlockedSet: new Set((me?.blockedUsers || []).map(idOf)),
      blockedMeSet: targetBlockedMe ? new Set([targetUserId]) : new Set(),
    };

    const isApproved = (targetUser.approvedDmUsers || []).some((id) => idOf(id) === currentUserId);

    if (room) {
      let dirty = false;
      if (!room.directKey) {
        room.directKey = directKey;
        dirty = true;
      }
      if (room.isGroup !== false) {
        room.isGroup = false;
        dirty = true;
      }
      if (dirty) {
        await room.save().catch(() => {});
      }

      // Enforce private-account permission even if a stale empty DM room existed
      if (targetUser.isPrivateAccount && !isApproved) {
        const hasTargetReplied = await Message.exists({
          room: room._id,
          sender: targetUser._id,
          type: 'user',
        });
        if (!hasTargetReplied) {
          const alreadyPending = (targetUser.dmRequests || []).some(
            (r) => r && idOf(r.from) === currentUserId
          );
          if (!alreadyPending) {
            targetUser.dmRequests.push({ from: req.user._id, createdAt: new Date() });
            await targetUser.save();
            const io = req.app.get('io');
            if (io) {
              io.to(`user:${targetUserId}`).emit('dmRequestReceived', {
                from: {
                  id: currentUserId,
                  _id: currentUserId,
                  username: req.user.username,
                  email: req.user.email,
                  avatarColor: req.user.avatarColor,
                  bio: req.user.bio || '',
                  isPrivateAccount: Boolean(me?.isPrivateAccount),
                },
                createdAt: new Date(),
              });
            }
          }
          return res.status(202).json({
            status: 'pending',
            message: alreadyPending
              ? 'Message request is already pending approval.'
              : `${targetUser.username}'s account is private. Message request sent.`,
          });
        }
      }

      const populated = await populateRoom(room._id);
      const meta = await buildRoomMeta([populated], currentUserId);
      return res.status(200).json({
        status: 'opened',
        room: formatRoomResponse(populated, currentUserId, blockContext, meta),
      });
    }

    // Private account requires approval before creating a new DM room
    if (targetUser.isPrivateAccount && !isApproved) {
      const alreadyPending = (targetUser.dmRequests || []).some(
        (r) => r && idOf(r.from) === currentUserId
      );
      if (!alreadyPending) {
        targetUser.dmRequests.push({ from: req.user._id, createdAt: new Date() });
        await targetUser.save();

        const io = req.app.get('io');
        if (io) {
          io.to(`user:${targetUserId}`).emit('dmRequestReceived', {
            from: {
              id: currentUserId,
              _id: currentUserId,
              username: req.user.username,
              email: req.user.email,
              avatarColor: req.user.avatarColor,
              bio: req.user.bio || '',
              isPrivateAccount: Boolean(me?.isPrivateAccount),
            },
            createdAt: new Date(),
          });
        }
      }

      return res.status(202).json({
        status: 'pending',
        message: alreadyPending
          ? 'Message request is already pending approval.'
          : `${targetUser.username}'s account is private. Message request sent.`,
      });
    }

    const roomName = [req.user.username, targetUser.username].sort().join(' & ');

    try {
      room = await Room.create({
        name: roomName,
        description: `Direct conversation between ${req.user.username} and ${targetUser.username}`,
        isPrivate: true,
        isGroup: false,
        adminsOnlyChat: false,
        members: [req.user._id, targetUser._id],
        admins: [],
        joinRequests: [],
        createdBy: req.user._id,
        directKey,
      });
    } catch (createErr) {
      if (createErr && createErr.code === 11000) {
        const existing = await Room.findOne({ directKey });
        if (existing) {
          const populated = await populateRoom(existing._id);
          return res.status(200).json({
            status: 'opened',
            room: formatRoomResponse(populated, currentUserId, blockContext),
          });
        }
      }
      throw createErr;
    }

    const populated = await populateRoom(room._id);
    emitRoomUpdated(req.app.get('io'), populated);
    return res.status(201).json({
      status: 'opened',
      room: formatRoomResponse(populated, currentUserId, blockContext),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/v1/rooms/:roomId/messages
 */
async function getRoomMessages(req, res, next) {
  try {
    const { roomId } = req.params;
    const viewerId = req.user._id.toString();

    if (!mongoose.Types.ObjectId.isValid(roomId)) {
      return res.status(400).json({ message: 'Invalid roomId.' });
    }

    const room = await Room.findById(roomId).select(
      'isPrivate isGroup directKey members createdBy'
    );
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }

    if (room.isPrivate && !isMember(room, viewerId)) {
      return res.status(403).json({ message: 'You are not authorized to view this room.' });
    }

    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const limit =
      Number.isFinite(requestedLimit) && requestedLimit > 0
        ? Math.min(requestedLimit, 200)
        : 100;

    const filter = {
      room: room._id,
      deletedFor: { $ne: req.user._id },
    };
    if (req.query.before) {
      const beforeDate = new Date(req.query.before);
      if (Number.isNaN(beforeDate.getTime())) {
        return res.status(400).json({ message: 'Invalid "before" timestamp.' });
      }
      filter.createdAt = { $lt: beforeDate };
    }

    const recentMessages = await Message.find(filter)
      .populate('sender', 'username avatarColor')
      .populate('replyTo', 'sender senderUsername text type media isDeletedForEveryone')
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit);

    const messages = recentMessages.reverse().map((m) => formatMessageForClient(m, room));

    return res.status(200).json({ messages });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/v1/rooms/:roomId/read
 * Marks unread messages in the room as read by the logged-in user (blue double tick).
 */
async function markRoomRead(req, res, next) {
  try {
    const { roomId } = req.params;
    const viewerId = req.user._id.toString();

    if (!mongoose.Types.ObjectId.isValid(roomId)) {
      return res.status(400).json({ message: 'Invalid roomId.' });
    }

    const room = await Room.findById(roomId).select(
      'isPrivate isGroup directKey members createdBy'
    );
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (room.isPrivate && !isMember(room, viewerId)) {
      return res.status(403).json({ message: 'You are not authorized to access this room.' });
    }

    const messageIds = await markRoomMessagesRead(req.app.get('io'), room, viewerId);
    return res.status(200).json({ roomId, messageIds, status: 'read' });
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/v1/rooms/:roomId/messages?scope=me|everyone
 * Clears all messages in a group or direct chat.
 * - scope=me (default): hides all current messages only for the logged-in user.
 * - scope=everyone: Owner/Admin in groups only — wipes messages for everyone and posts a system pill.
 */
async function clearChat(req, res, next) {
  try {
    const { roomId } = req.params;
    const actorId = req.user._id.toString();
    const rawScope =
      (typeof req.query?.scope === 'string' && req.query.scope) ||
      (typeof req.body?.scope === 'string' && req.body.scope) ||
      'me';
    const scope = rawScope.trim().toLowerCase();

    if (!mongoose.Types.ObjectId.isValid(roomId)) {
      return res.status(400).json({ message: 'Invalid roomId.' });
    }
    if (!['me', 'everyone'].includes(scope)) {
      return res.status(400).json({ message: 'Scope must be "me" or "everyone".' });
    }

    const room = await Room.findById(roomId).select(
      'isPrivate isGroup directKey members admins createdBy'
    );
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (room.isPrivate && !isMember(room, actorId)) {
      return res.status(403).json({ message: 'You are not authorized to clear this chat.' });
    }

    const io = req.app.get('io');

    if (scope === 'me') {
      await Message.updateMany(
        { room: room._id },
        { $addToSet: { deletedFor: req.user._id } }
      );
      if (io) {
        io.to(`user:${actorId}`).emit('chatCleared', {
          roomId: room._id.toString(),
          scope: 'me',
        });
      }
      return res.status(200).json({
        message: 'Chat cleared for you.',
        roomId: room._id.toString(),
        scope: 'me',
      });
    }

    // scope === 'everyone' (groups only, Owner/Admin)
    if (isDirectRoom(room) || !isAdmin(room, actorId)) {
      return res.status(403).json({
        message: 'Only group owners and admins can clear chat for everyone.',
      });
    }

    await Message.deleteMany({ room: room._id });
    if (io) {
      io.to(room._id.toString()).emit('chatCleared', {
        roomId: room._id.toString(),
        scope: 'everyone',
      });
    }
    await createAndEmitSystemMessage(
      io,
      room._id,
      req.user,
      `${req.user.username} cleared the chat`,
      'chat_cleared'
    );

    return res.status(200).json({
      message: 'Chat cleared for everyone.',
      roomId: room._id.toString(),
      scope: 'everyone',
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/v1/rooms/:roomId/messages/:messageId?scope=me|everyone
 */
async function deleteMessage(req, res, next) {
  try {
    const { roomId, messageId } = req.params;
    const actorId = req.user._id.toString();
    const rawScope =
      (typeof req.query?.scope === 'string' && req.query.scope) ||
      (typeof req.body?.scope === 'string' && req.body.scope) ||
      'me';
    const scope = rawScope.trim().toLowerCase();

    if (!mongoose.Types.ObjectId.isValid(roomId) || !mongoose.Types.ObjectId.isValid(messageId)) {
      return res.status(400).json({ message: 'Invalid roomId or messageId.' });
    }
    if (!['me', 'everyone'].includes(scope)) {
      return res.status(400).json({ message: 'Scope must be "me" or "everyone".' });
    }

    const room = await Room.findById(roomId).select(
      'isPrivate isGroup directKey members admins createdBy'
    );
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (room.isPrivate && !isMember(room, actorId)) {
      return res.status(403).json({ message: 'You are not authorized to access this room.' });
    }

    const message = await Message.findOne({ _id: messageId, room: room._id });
    if (!message) {
      return res.status(404).json({ message: 'Message not found.' });
    }

    const io = req.app.get('io');

    if (scope === 'me') {
      await Message.updateOne(
        { _id: message._id },
        { $addToSet: { deletedFor: req.user._id } }
      );
      if (io) {
        io.to(`user:${actorId}`).emit('messageDeleted', {
          roomId: room._id.toString(),
          messageId: message._id.toString(),
          scope: 'me',
        });
      }
      return res.status(200).json({
        message: 'Message deleted for you.',
        roomId: room._id.toString(),
        messageId: message._id.toString(),
        scope: 'me',
      });
    }

    if (message.type === 'system' || message.type === 'call') {
      return res.status(400).json({ message: 'System notifications cannot be deleted for everyone.' });
    }

    const isSender = idOf(message.sender) === actorId;
    const canModerate = !isDirectRoom(room) && isAdmin(room, actorId);
    if (!isSender && !canModerate) {
      return res.status(403).json({
        message: 'Only the sender, group owner, or admin can delete a message for everyone.',
      });
    }

    const oldMedia = message.media ? { ...message.media.toObject?.() || message.media } : null;
    const oldType = message.type;

    message.isDeletedForEveryone = true;
    message.text = DELETED_MESSAGE_TEXT;
    message.media = null;
    message.reactions = [];
    message.deletedBy = req.user._id;
    message.deletedAt = new Date();
    await message.save();

    if (oldMedia?.url) {
      deleteUploadedMedia(oldMedia, oldType).catch(() => {});
    }

    const payload = {
      roomId: room._id.toString(),
      messageId: message._id.toString(),
      scope: 'everyone',
      text: DELETED_MESSAGE_TEXT,
      media: null,
      reactions: [],
      deletedBy: actorId,
      deletedAt: message.deletedAt,
      isDeletedForEveryone: true,
    };

    if (io) {
      io.to(room._id.toString()).emit('messageDeleted', payload);
    }

    return res.status(200).json({
      message: 'Message deleted for everyone.',
      ...payload,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/v1/rooms/:roomId/messages/media
 * Sends a photo, video, audio/voice note, or document message (optional caption & replyTo).
 */
async function sendMediaMessage(req, res, next) {
  try {
    const { roomId } = req.params;
    const userId = req.user._id.toString();
    const file = req.uploadedFile;
    const mediaRule = req.uploadedMediaRule;
    const caption =
      typeof req.body?.caption === 'string'
        ? req.body.caption.trim()
        : typeof req.body?.text === 'string'
          ? req.body.text.trim()
          : '';
    const replyToId =
      typeof req.body?.replyTo === 'string' && mongoose.Types.ObjectId.isValid(req.body.replyTo.trim())
        ? req.body.replyTo.trim()
        : null;

    if (!mongoose.Types.ObjectId.isValid(roomId)) {
      return res.status(400).json({ message: 'Invalid roomId.' });
    }
    if (caption.length > 2000) {
      return res.status(400).json({ message: 'Caption cannot exceed 2000 characters.' });
    }

    const room = await Room.findById(roomId).select(
      'name isPrivate isGroup directKey adminsOnlyChat members admins createdBy'
    );
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (room.isPrivate && !isMember(room, userId)) {
      return res.status(403).json({ message: 'You are not authorized to send media to this room.' });
    }
    if (!isDirectRoom(room) && room.adminsOnlyChat && !isAdmin(room, userId)) {
      return res.status(403).json({ message: 'Only admins can send messages in this group.' });
    }

    const direct = isDirectRoom(room);
    if (direct) {
      const otherMemberId = (room.members || []).map(idOf).find((id) => id && id !== userId) || '';
      if (otherMemberId) {
        const [meDoc, recipientDoc] = await Promise.all([
          User.findById(userId).select('+blockedUsers'),
          User.findById(otherMemberId).select(
            'username isPrivateAccount +blockedUsers +approvedDmUsers'
          ),
        ]);
        const iBlocked = (meDoc?.blockedUsers || []).some((id) => idOf(id) === otherMemberId);
        const theyBlocked = (recipientDoc?.blockedUsers || []).some((id) => idOf(id) === userId);
        if (iBlocked || theyBlocked) {
          return res.status(403).json({
            message: iBlocked
              ? 'You have blocked this user. Unblock to send media.'
              : 'You cannot send media to this user.',
          });
        }
        if (recipientDoc?.isPrivateAccount) {
          const approved = (recipientDoc.approvedDmUsers || []).some((id) => idOf(id) === userId);
          if (!approved) {
            const replied = await Message.exists({
              room: room._id,
              sender: recipientDoc._id,
              type: { $in: ['user', 'image', 'video', 'audio', 'file'] },
            });
            if (!replied) {
              return res.status(403).json({
                message: `${recipientDoc.username}'s account is private. Approval is required first.`,
              });
            }
          }
        }
      }
    }

    const uploadedMedia = await saveUploadedMedia(file, mediaRule, req);
    const parsedDuration = Number(req.body?.duration);
    if (Number.isFinite(parsedDuration) && parsedDuration >= 0) {
      uploadedMedia.duration = Math.round(parsedDuration * 10) / 10;
    }

    const memberIds = Array.from(
      new Set([
        ...(room.members || []).map(idOf),
        ...(room.createdBy ? [idOf(room.createdBy)] : []),
      ])
    ).filter((id) => id && id !== userId);

    const activeInRoomIds = getOnlineUserIdsInRoom(roomId);
    const deliveredTo = [];
    const readBy = [];
    for (const mid of memberIds) {
      if (activeInRoomIds.has(mid)) {
        deliveredTo.push(mid);
        readBy.push(mid);
      } else if (isUserOnlineAnywhere(mid)) {
        deliveredTo.push(mid);
      }
    }

    const saved = await Message.create({
      room: room._id,
      sender: req.user._id,
      senderUsername: req.user.username,
      text: caption,
      type: mediaRule.mediaType,
      media: uploadedMedia,
      replyTo: replyToId,
      deliveredTo,
      readBy,
      createdAt: new Date(),
    });

    if (replyToId) {
      await saved.populate('replyTo', 'sender senderUsername text type media isDeletedForEveryone');
    }

    await Room.updateOne({ _id: room._id }, { $set: { updatedAt: new Date() } }).catch(() => {});

    const messagePayload = formatMessageForClient(saved, room);
    const io = req.app.get('io');
    if (io) {
      io.to(roomId).emit('chatMessage', messagePayload);
      for (const mid of memberIds) {
        if (activeInRoomIds.has(mid)) continue;
        const unreadCount = await Message.countDocuments({
          room: room._id,
          type: { $nin: ['system', 'call'] },
          sender: { $ne: mid },
          deletedFor: { $ne: mid },
          readBy: { $ne: mid },
          isDeletedForEveryone: { $ne: true },
        });
        io.to(`user:${mid}`).emit('newMessageNotification', {
          roomId,
          roomName: direct ? req.user.username : room.name,
          isDirect: direct,
          unreadCount,
          message: messagePayload,
          sender: {
            id: userId,
            username: req.user.username,
            avatarColor: req.user.avatarColor,
          },
        });

        sendDataPushToUser(mid, {
          kind: 'message',
          roomId,
          roomName: direct ? req.user.username : room.name,
          isDirect: String(direct),
          senderId: userId,
          senderName: req.user.username,
          messageId: messagePayload.id,
          messageType: messagePayload.type,
          text:
            messagePayload.text ||
            (messagePayload.type === 'image'
              ? '📷 Photo'
              : messagePayload.type === 'video'
                ? '🎥 Video'
                : messagePayload.type === 'audio'
                  ? '🎤 Voice message'
                  : '📎 Document'),
          unreadCount: String(unreadCount),
        }).catch(() => {});
      }
    }

    return res.status(201).json({ message: messagePayload });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/v1/rooms/:roomId/messages/:messageId/reactions
 * WhatsApp-style emoji reaction toggle (`{ emoji }`).
 */
async function reactToMessage(req, res, next) {
  try {
    const { roomId, messageId } = req.params;
    const actorId = req.user._id.toString();
    const emoji = typeof req.body?.emoji === 'string' ? req.body.emoji : '';

    if (!mongoose.Types.ObjectId.isValid(roomId) || !mongoose.Types.ObjectId.isValid(messageId)) {
      return res.status(400).json({ message: 'Invalid roomId or messageId.' });
    }

    const room = await Room.findById(roomId).select('isPrivate isGroup directKey members createdBy');
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (room.isPrivate && !isMember(room, actorId)) {
      return res.status(403).json({ message: 'You are not authorized to access this room.' });
    }

    const result = await toggleMessageReaction(req.app.get('io'), room, messageId, req.user, emoji);
    if (!result.ok) {
      return res.status(result.status || 400).json({ message: result.error });
    }

    return res.status(200).json({
      roomId: result.roomId,
      messageId: result.messageId,
      reactions: result.reactions,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * PATCH /api/v1/rooms/:roomId/messages/:messageId
 * Lets the sender edit their own non-deleted text/caption message.
 */
async function editMessage(req, res, next) {
  try {
    const { roomId, messageId } = req.params;
    const actorId = req.user._id.toString();
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';

    if (!mongoose.Types.ObjectId.isValid(roomId) || !mongoose.Types.ObjectId.isValid(messageId)) {
      return res.status(400).json({ message: 'Invalid roomId or messageId.' });
    }
    if (!text) {
      return res.status(400).json({ message: 'Edited message text cannot be empty.' });
    }
    if (text.length > 2000) {
      return res.status(400).json({ message: 'Message text cannot exceed 2000 characters.' });
    }

    const room = await Room.findById(roomId).select('isPrivate isGroup directKey members createdBy');
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (room.isPrivate && !isMember(room, actorId)) {
      return res.status(403).json({ message: 'You are not authorized to access this room.' });
    }

    const message = await Message.findOne({ _id: messageId, room: room._id });
    if (!message) {
      return res.status(404).json({ message: 'Message not found.' });
    }
    if (message.type === 'system' || message.type === 'call' || message.isDeletedForEveryone) {
      return res.status(400).json({ message: 'This message cannot be edited.' });
    }
    if (idOf(message.sender) !== actorId) {
      return res.status(403).json({ message: 'You can only edit your own messages.' });
    }

    message.text = text;
    message.isEdited = true;
    message.editedAt = new Date();
    await message.save();

    const payload = {
      roomId: room._id.toString(),
      messageId: message._id.toString(),
      text,
      isEdited: true,
      editedAt: message.editedAt,
    };
    const io = req.app.get('io');
    if (io) {
      io.to(room._id.toString()).emit('messageEdited', payload);
    }

    return res.status(200).json({ message: formatMessageForClient(message, room) });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/v1/rooms/call/ice-servers
 * Returns STUN (and optional TURN from env) ICE servers for WebRTC audio/video calls.
 */
function getCallIceServers(_req, res) {
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

  if (process.env.TURN_URL?.trim()) {
    const turnEntry = { urls: process.env.TURN_URL.trim() };
    if (process.env.TURN_USERNAME?.trim()) turnEntry.username = process.env.TURN_USERNAME.trim();
    if (process.env.TURN_CREDENTIAL?.trim()) turnEntry.credential = process.env.TURN_CREDENTIAL.trim();
    iceServers.push(turnEntry);
  }

  return res.status(200).json({ iceServers });
}

/**
 * GET /api/v1/rooms/:roomId/call
 * Returns the ongoing active call summary for a room (if any), for "Join ongoing call" banners.
 */
async function getRoomActiveCall(req, res, next) {
  try {
    const { roomId } = req.params;
    const viewerId = req.user._id.toString();

    if (!mongoose.Types.ObjectId.isValid(roomId)) {
      return res.status(400).json({ message: 'Invalid roomId.' });
    }

    const room = await Room.findById(roomId).select('isPrivate members createdBy');
    if (!room) {
      return res.status(404).json({ message: 'Room not found.' });
    }
    if (room.isPrivate && !isMember(room, viewerId)) {
      return res.status(403).json({ message: 'You are not authorized to access this room.' });
    }

    return res.status(200).json({ activeCall: getActiveCallForRoom(roomId) });
  } catch (err) {
    return next(err);
  }
}

export {
  getRooms,
  discoverRooms,
  createRoom,
  joinOrRequestRoom,
  getJoinRequests,
  handleJoinRequest,
  updateRoomSettings,
  updateMemberRole,
  addMember,
  removeMember,
  leaveGroup,
  deleteRoom,
  getOrCreateDirectRoom,
  getRoomMessages,
  sendMediaMessage,
  reactToMessage,
  editMessage,
  markRoomRead,
  clearChat,
  deleteMessage,
  getCallIceServers,
  getRoomActiveCall,
};
