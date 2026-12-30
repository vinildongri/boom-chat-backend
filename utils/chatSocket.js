import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Room from '../models/Room.js';
import Message from '../models/Message.js';
import { decryptText } from './messageCrypto.js';
import { sendDataPushToUser, sendDataPushToUsers } from './pushService.js';

const DELETED_MESSAGE_TEXT = 'This message was deleted';
const CALL_RING_TIMEOUT_MS = 45 * 1000; // 45s auto-miss timeout

/**
 * In-memory real-time state:
 * - onlineRoomUsers:   Map<roomId, Map<socketId, user>>
 * - onlineUsersGlobal: Map<userId, Set<socketId>>
 * - activeCalls:       Map<callId, CallSession>
 * - activeRoomCalls:   Map<roomId, callId>
 */
const onlineRoomUsers = new Map();
const onlineUsersGlobal = new Map();
const activeCalls = new Map();
const activeRoomCalls = new Map();

function idOf(val) {
  if (!val) return '';
  return (val._id || val).toString();
}

function isPersonalRoom(roomId) {
  return typeof roomId === 'string' && roomId.startsWith('user:');
}

function isDirectRoom(room) {
  return Boolean(room?.directKey) || room?.isGroup === false;
}

function isOwner(room, userId) {
  return Boolean(room?.createdBy && idOf(room.createdBy) === userId);
}

function isAdmin(room, userId) {
  if (isOwner(room, userId)) return true;
  return Array.isArray(room?.admins) && room.admins.some((a) => idOf(a) === userId);
}

function isUserOnlineAnywhere(userId) {
  const set = onlineUsersGlobal.get(userId);
  return Boolean(set && set.size > 0);
}

function getOnlineUserIdsInRoom(roomId) {
  const roomSockets = onlineRoomUsers.get(roomId);
  const ids = new Set();
  if (!roomSockets) return ids;
  for (const user of roomSockets.values()) {
    if (user && user.id) ids.add(user.id);
  }
  return ids;
}

function isNonReceiptMessageType(type) {
  return type === 'system' || type === 'call';
}

function formatCallDuration(seconds) {
  const total = Math.max(0, Math.floor(seconds || 0));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

/**
 * Groups raw reaction records into WhatsApp-style chips:
 * [{ emoji, count, userIds, users: [{ id, username }] }]
 */
function groupReactions(rawReactions = []) {
  const byEmoji = new Map();
  for (const r of rawReactions) {
    if (!r || !r.emoji || !r.user) continue;
    const uid = idOf(r.user);
    if (!byEmoji.has(r.emoji)) {
      byEmoji.set(r.emoji, { emoji: r.emoji, count: 0, userIds: [], users: [] });
    }
    const group = byEmoji.get(r.emoji);
    if (!group.userIds.includes(uid)) {
      group.userIds.push(uid);
      group.users.push({
        id: uid,
        username: r.username || (typeof r.user === 'object' ? r.user.username : '') || 'User',
      });
      group.count = group.userIds.length;
    }
  }
  return Array.from(byEmoji.values());
}

/**
 * Computes WhatsApp-style tick status: 'sent' | 'delivered' | 'read' (null for system/call/deleted).
 */
function computeMessageStatus(msg, room = null) {
  if (!msg || isNonReceiptMessageType(msg.type) || msg.isDeletedForEveryone) {
    return null;
  }

  const senderId = idOf(msg.sender);
  const deliveredSet = new Set(
    (msg.deliveredTo || []).map(idOf).filter((id) => id && id !== senderId)
  );
  const readSet = new Set((msg.readBy || []).map(idOf).filter((id) => id && id !== senderId));

  for (const uid of readSet) {
    deliveredSet.add(uid);
  }

  if (room) {
    const memberIds = Array.from(
      new Set([
        ...(room.members || []).map(idOf),
        ...(room.createdBy ? [idOf(room.createdBy)] : []),
      ])
    ).filter((id) => id && id !== senderId);

    if (isDirectRoom(room)) {
      const recipientId = memberIds[0];
      if (!recipientId) {
        return readSet.size > 0 ? 'read' : deliveredSet.size > 0 ? 'delivered' : 'sent';
      }
      if (readSet.has(recipientId)) return 'read';
      if (deliveredSet.has(recipientId)) return 'delivered';
      return 'sent';
    }

    if (memberIds.length > 0) {
      if (memberIds.every((id) => readSet.has(id))) return 'read';
      if (memberIds.some((id) => deliveredSet.has(id))) return 'delivered';
      return 'sent';
    }
  }

  if (readSet.size > 0) return 'read';
  if (deliveredSet.size > 0) return 'delivered';
  return 'sent';
}

function formatReplyPreview(replyDoc) {
  if (!replyDoc || typeof replyDoc !== 'object' || !replyDoc._id) {
    return replyDoc ? { id: idOf(replyDoc) } : null;
  }
  return {
    id: idOf(replyDoc._id),
    _id: idOf(replyDoc._id),
    sender: idOf(replyDoc.sender),
    senderUsername: replyDoc.senderUsername || 'Unknown',
    text: replyDoc.isDeletedForEveryone
      ? DELETED_MESSAGE_TEXT
      : decryptText(replyDoc.text || ''),
    type: replyDoc.type || 'user',
    media: replyDoc.isDeletedForEveryone ? null : replyDoc.media || null,
    isDeletedForEveryone: Boolean(replyDoc.isDeletedForEveryone),
  };
}

/**
 * Formats a persisted Message document for Socket.io broadcast or REST response.
 */
function formatMessagePayload(msgDoc, room = null) {
  const msg = typeof msgDoc.toJSON === 'function' ? msgDoc.toJSON() : { ...msgDoc };
  const roomId = idOf(msg.room);
  const senderObj = msg.sender && typeof msg.sender === 'object' ? msg.sender : null;
  const senderId = idOf(msg.sender);
  const deliveredTo = Array.from(new Set((msg.deliveredTo || []).map(idOf).filter(Boolean)));
  const readBy = Array.from(new Set((msg.readBy || []).map(idOf).filter(Boolean)));
  const deleted = Boolean(msg.isDeletedForEveryone);

  return {
    id: idOf(msg._id || msg.id),
    _id: idOf(msg._id || msg.id),
    room: roomId,
    roomId,
    sender: senderId,
    senderUsername: msg.senderUsername || senderObj?.username || 'Unknown',
    senderAvatarColor: senderObj?.avatarColor || null,
    text: deleted ? DELETED_MESSAGE_TEXT : decryptText(msg.text || ''),
    type: msg.type || 'user',
    systemEvent: msg.systemEvent || null,
    media: deleted || !msg.media?.url ? null : msg.media,
    callInfo: msg.callInfo || null,
    reactions: deleted ? [] : groupReactions(msg.reactions || []),
    replyTo: deleted ? null : formatReplyPreview(msg.replyTo),
    isEdited: Boolean(msg.isEdited) && !deleted,
    editedAt: msg.editedAt || null,
    isDeletedForEveryone: deleted,
    deletedBy: msg.deletedBy ? idOf(msg.deletedBy) : null,
    deletedAt: msg.deletedAt || null,
    deliveredTo,
    readBy,
    status: computeMessageStatus(msg, room),
    createdAt: msg.createdAt,
  };
}

function getUniqueOnlineUsers(roomId) {
  const roomSockets = onlineRoomUsers.get(roomId);
  if (!roomSockets) return [];

  const uniqueByUserId = new Map();
  for (const user of roomSockets.values()) {
    if (user && user.id && !uniqueByUserId.has(user.id)) {
      uniqueByUserId.set(user.id, {
        id: user.id,
        username: user.username,
        email: user.email,
        avatarColor: user.avatarColor,
        bio: user.bio || '',
        isOnline: true,
      });
    }
  }

  return Array.from(uniqueByUserId.values());
}

function emitOnlineUsers(io, roomId) {
  io.to(roomId).emit('onlineUsers', getUniqueOnlineUsers(roomId));
}

function extractRoomId(payload) {
  if (typeof payload === 'string') return payload.trim();
  if (payload && typeof payload.roomId === 'string') return payload.roomId.trim();
  return '';
}

function canAccessRoom(room, userId) {
  if (!room) return false;
  if (!room.isPrivate) return true;
  if (isOwner(room, userId)) return true;
  return Array.isArray(room.members) && room.members.some((m) => m && idOf(m) === userId);
}

/**
 * Shared WhatsApp-style reaction toggle logic used by both Socket.io and REST.
 */
async function toggleMessageReaction(io, room, messageId, user, emoji) {
  const trimmedEmoji = typeof emoji === 'string' ? emoji.trim() : '';
  if (!trimmedEmoji || trimmedEmoji.length > 16) {
    return { ok: false, status: 400, error: 'A valid emoji is required.' };
  }

  const message = await Message.findOne({ _id: messageId, room: room._id });
  if (!message) {
    return { ok: false, status: 404, error: 'Message not found.' };
  }
  if (message.isDeletedForEveryone || isNonReceiptMessageType(message.type)) {
    return { ok: false, status: 400, error: 'Cannot react to this message.' };
  }

  const userId = idOf(user._id || user.id);
  const existingIdx = (message.reactions || []).findIndex((r) => idOf(r.user) === userId);

  if (existingIdx !== -1) {
    if (message.reactions[existingIdx].emoji === trimmedEmoji) {
      // Clicking the same emoji removes the reaction
      message.reactions.splice(existingIdx, 1);
    } else {
      // Switching to a different emoji replaces the previous reaction
      message.reactions[existingIdx].emoji = trimmedEmoji;
      message.reactions[existingIdx].username = user.username;
      message.reactions[existingIdx].createdAt = new Date();
    }
  } else {
    message.reactions.push({
      emoji: trimmedEmoji,
      user: userId,
      username: user.username,
      createdAt: new Date(),
    });
  }

  await message.save();
  const reactions = groupReactions(message.reactions);
  const payload = {
    roomId: room._id.toString(),
    messageId: message._id.toString(),
    reactions,
  };

  if (io) {
    io.to(room._id.toString()).emit('messageReactionUpdated', payload);
  }

  return { ok: true, ...payload };
}

/**
 * Formats an in-memory active call session for clients.
 */
function serializeCallSession(call) {
  if (!call) return null;
  const participants = Array.from(call.participants.values()).map((p) => ({
    ...p.user,
    isMuted: p.isMuted,
    isVideoOff: p.isVideoOff,
    isScreenSharing: p.isScreenSharing,
  }));

  return {
    callId: call.callId,
    roomId: call.roomId,
    roomName: call.roomName,
    isDirect: call.isDirect,
    callType: call.callType,
    initiator: call.initiator,
    participants,
    participantCount: participants.length,
    startedAt: call.startedAt,
    answeredAt: call.answeredAt,
  };
}

function getActiveCallForRoom(roomId) {
  const callId = activeRoomCalls.get(roomId);
  if (!callId) return null;
  return serializeCallSession(activeCalls.get(callId));
}

async function persistCallLogMessage(io, call, status, actorUser) {
  try {
    const durationSeconds = call.answeredAt
      ? Math.max(0, Math.round((Date.now() - call.answeredAt.getTime()) / 1000))
      : 0;
    const label = call.callType === 'video' ? 'video call' : 'audio call';
    const prefix = call.isDirect ? '' : 'Group ';

    let text = '';
    if (status === 'missed') {
      text = `Missed ${prefix.toLowerCase()}${label}`;
    } else if (status === 'declined') {
      text = `Declined ${prefix.toLowerCase()}${label}`;
    } else {
      text = call.isDirect
        ? `${label[0].toUpperCase()}${label.slice(1)} ended • ${formatCallDuration(durationSeconds)}`
        : `Group ${label} ended • ${formatCallDuration(durationSeconds)}`;
    }

    const msg = await Message.create({
      room: call.roomId,
      sender: actorUser?.id || call.initiator.id,
      senderUsername: actorUser?.username || call.initiator.username,
      text,
      type: 'call',
      callInfo: {
        callId: call.callId,
        callType: call.callType,
        status,
        durationSeconds,
        participantIds: Array.from(call.everJoinedUserIds || [call.initiator.id]),
      },
      createdAt: new Date(),
    });

    await Room.updateOne({ _id: call.roomId }, { $set: { updatedAt: new Date() } }).catch(() => {});

    const payload = formatMessagePayload(msg);
    if (io) {
      io.to(call.roomId).emit('chatMessage', payload);
    }
    return payload;
  } catch (err) {
    console.error('persistCallLogMessage error:', err.message);
    return null;
  }
}

async function endCallSession(io, callId, reason = 'ended', actorUser = null) {
  const call = activeCalls.get(callId);
  if (!call) return;

  if (call.ringTimeout) {
    clearTimeout(call.ringTimeout);
    call.ringTimeout = null;
  }

  activeCalls.delete(callId);
  if (activeRoomCalls.get(call.roomId) === callId) {
    activeRoomCalls.delete(call.roomId);
  }

  const durationSeconds = call.answeredAt
    ? Math.max(0, Math.round((Date.now() - call.answeredAt.getTime()) / 1000))
    : 0;

  const endPayload = {
    callId,
    roomId: call.roomId,
    callType: call.callType,
    reason,
    durationSeconds,
  };

  if (io) {
    io.to(call.roomId).emit('call:ended', endPayload);
    io.to(call.roomId).emit('call:activeUpdated', { roomId: call.roomId, activeCall: null });
    for (const uid of call.notifiedUserIds || []) {
      io.to(`user:${uid}`).emit('call:ended', endPayload);
    }
    for (const uid of call.participants.keys()) {
      io.to(`user:${uid}`).emit('call:ended', endPayload);
    }
  }

  await persistCallLogMessage(io, call, reason, actorUser);
}

async function removeParticipantFromCall(io, callId, userId, socketId = null) {
  const call = activeCalls.get(callId);
  if (!call) return;

  const existing = call.participants.get(userId);
  if (!existing) return;
  if (socketId && existing.socketId !== socketId) return;

  call.participants.delete(userId);

  const serialized = serializeCallSession(call);
  if (io) {
    for (const p of call.participants.values()) {
      io.to(p.socketId).emit('call:participantLeft', {
        callId,
        roomId: call.roomId,
        userId,
        participants: serialized.participants,
      });
    }
    io.to(call.roomId).emit('call:activeUpdated', {
      roomId: call.roomId,
      activeCall: call.participants.size > 0 ? serialized : null,
    });
  }

  // End call if everyone left OR if a 1-to-1 call drops below 2 after being answered
  if (call.participants.size === 0 || (call.isDirect && call.answeredAt && call.participants.size < 2)) {
    const reason = call.answeredAt ? 'ended' : 'missed';
    await endCallSession(io, callId, reason, existing.user);
  }
}

async function markRoomMessagesRead(io, room, userId) {
  if (!room || !userId) return [];
  const roomId = idOf(room._id);
  const userObjId = new mongoose.Types.ObjectId(userId);

  const unreadDocs = await Message.find({
    room: room._id,
    type: { $nin: ['system', 'call'] },
    sender: { $ne: userObjId },
    readBy: { $ne: userObjId },
    deletedFor: { $ne: userObjId },
  }).select('_id sender deliveredTo readBy type isDeletedForEveryone');

  if (unreadDocs.length === 0) return [];

  const messageIds = unreadDocs.map((m) => m._id);

  await Message.updateMany(
    { _id: { $in: messageIds } },
    { $addToSet: { readBy: userObjId, deliveredTo: userObjId } }
  );

  const senderIds = new Set();
  const statusMap = {};
  const idStrings = [];
  for (const doc of unreadDocs) {
    const mid = doc._id.toString();
    idStrings.push(mid);
    senderIds.add(idOf(doc.sender));
    statusMap[mid] = computeMessageStatus(
      {
        ...doc.toObject(),
        deliveredTo: [...(doc.deliveredTo || []), userId],
        readBy: [...(doc.readBy || []), userId],
      },
      room
    );
  }

  if (io) {
    const payload = {
      roomId,
      userId,
      messageIds: idStrings,
      statusMap,
      status: isDirectRoom(room) ? 'read' : undefined,
    };
    io.to(roomId).emit('messagesRead', payload);
    for (const sid of senderIds) {
      io.to(`user:${sid}`).emit('messagesRead', payload);
    }
  }

  return idStrings;
}

async function markPendingMessagesDeliveredForUser(io, userId) {
  try {
    const userObjId = new mongoose.Types.ObjectId(userId);
    const userRooms = await Room.find({
      $or: [
        { members: userObjId },
        { createdBy: userObjId },
        { isPrivate: false, createdBy: null, directKey: { $exists: false } },
      ],
    }).select('_id isPrivate isGroup directKey members createdBy');

    if (userRooms.length === 0) return;

    const roomMap = new Map(userRooms.map((r) => [r._id.toString(), r]));
    const roomIds = userRooms.map((r) => r._id);

    const pendingDocs = await Message.find({
      room: { $in: roomIds },
      type: { $nin: ['system', 'call'] },
      sender: { $ne: userObjId },
      deliveredTo: { $ne: userObjId },
      isDeletedForEveryone: { $ne: true },
    }).select('_id room sender deliveredTo readBy type isDeletedForEveryone');

    if (pendingDocs.length === 0) return;

    await Message.updateMany(
      { _id: { $in: pendingDocs.map((m) => m._id) } },
      { $addToSet: { deliveredTo: userObjId } }
    );

    const byRoom = new Map();
    for (const doc of pendingDocs) {
      const rid = doc.room.toString();
      if (!byRoom.has(rid)) byRoom.set(rid, { ids: [], senderIds: new Set(), statusMap: {} });
      const bucket = byRoom.get(rid);
      const mid = doc._id.toString();
      bucket.ids.push(mid);
      bucket.senderIds.add(idOf(doc.sender));
      bucket.statusMap[mid] = computeMessageStatus(
        { ...doc.toObject(), deliveredTo: [...(doc.deliveredTo || []), userId] },
        roomMap.get(rid)
      );
    }

    if (io) {
      for (const [rid, bucket] of byRoom.entries()) {
        const payload = {
          roomId: rid,
          userId,
          messageIds: bucket.ids,
          statusMap: bucket.statusMap,
        };
        io.to(rid).emit('messagesDelivered', payload);
        for (const sid of bucket.senderIds) {
          io.to(`user:${sid}`).emit('messagesDelivered', payload);
        }
      }
    }
  } catch (err) {
    console.error('markPendingMessagesDeliveredForUser error:', err.message);
  }
}

async function leaveTrackedRoom(io, socket, roomId) {
  if (!roomId || roomId === socket.id || isPersonalRoom(roomId)) return;

  socket.to(roomId).emit('typing', {
    roomId,
    userId: socket.user.id,
    username: socket.user.username,
    isTyping: false,
  });

  if (typeof socket.leave === 'function') {
    await socket.leave(roomId);
  }

  const roomSockets = onlineRoomUsers.get(roomId);
  if (roomSockets && roomSockets.delete(socket.id)) {
    if (roomSockets.size === 0) {
      onlineRoomUsers.delete(roomId);
    }
    emitOnlineUsers(io, roomId);
  }
}

function initializeChatSocket(io) {
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake?.auth?.token;
      if (!token || typeof token !== 'string') {
        return next(new Error('Authentication error: token is required.'));
      }
      const secret = process.env.JWT_SECRET;
      if (!secret) {
        return next(new Error('Authentication error: server misconfiguration.'));
      }
      const decoded = jwt.verify(token, secret);
      if (!decoded || !decoded.id || decoded.type === 'refresh') {
        return next(new Error('Authentication error: invalid token payload.'));
      }
      const user = await User.findById(decoded.id).select('-passwordHash');
      if (!user) {
        return next(new Error('Authentication error: user not found.'));
      }

      socket.user = {
        id: user._id.toString(),
        username: user.username,
        email: user.email,
        avatarColor: user.avatarColor,
        bio: user.bio || '',
      };
      return next();
    } catch (_err) {
      return next(new Error('Authentication error: invalid or expired token.'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.user.id;
    socket.join(`user:${userId}`);

    if (!onlineUsersGlobal.has(userId)) {
      onlineUsersGlobal.set(userId, new Set());
    }
    const userSockets = onlineUsersGlobal.get(userId);
    const wasOffline = userSockets.size === 0;
    userSockets.add(socket.id);

    if (wasOffline) {
      User.updateOne({ _id: userId }, { $set: { isOnline: true } }).catch(() => {});
      io.emit('userPresenceUpdated', { userId, isOnline: true, lastSeen: null });
      markPendingMessagesDeliveredForUser(io, userId);
    }

    // ------------------------------------------------------------------
    // Room join / leave / read
    // ------------------------------------------------------------------
    socket.on('joinRoom', async (payload, callback) => {
      try {
        const roomId = extractRoomId(payload);
        if (!roomId || !mongoose.Types.ObjectId.isValid(roomId)) {
          const error = 'Invalid roomId.';
          if (typeof callback === 'function') callback({ ok: false, error });
          socket.emit('error', { event: 'joinRoom', message: error });
          return;
        }

        const room = await Room.findById(roomId).select(
          'isPrivate isGroup directKey members admins createdBy'
        );
        if (!room) {
          const error = 'Room not found.';
          if (typeof callback === 'function') callback({ ok: false, error });
          socket.emit('error', { event: 'joinRoom', message: error });
          return;
        }
        if (!canAccessRoom(room, userId)) {
          const error = isDirectRoom(room)
            ? 'You are not a member of this private room.'
            : 'Approval from the group owner or admin is required to join this private group.';
          if (typeof callback === 'function') callback({ ok: false, error });
          socket.emit('error', { event: 'joinRoom', message: error });
          return;
        }
        if (socket.connected === false) return;

        const roomsToLeave = new Set();
        for (const existingRoomId of socket.rooms) {
          if (
            existingRoomId !== socket.id &&
            existingRoomId !== roomId &&
            !isPersonalRoom(existingRoomId)
          ) {
            roomsToLeave.add(existingRoomId);
          }
        }
        for (const [trackedRoomId, roomSockets] of onlineRoomUsers.entries()) {
          if (trackedRoomId !== roomId && roomSockets.has(socket.id)) {
            roomsToLeave.add(trackedRoomId);
          }
        }
        for (const prevRoomId of roomsToLeave) {
          await leaveTrackedRoom(io, socket, prevRoomId);
        }

        await socket.join(roomId);
        if (socket.connected === false) {
          if (typeof socket.leave === 'function') await socket.leave(roomId);
          return;
        }

        if (!onlineRoomUsers.has(roomId)) {
          onlineRoomUsers.set(roomId, new Map());
        }
        onlineRoomUsers.get(roomId).set(socket.id, socket.user);

        emitOnlineUsers(io, roomId);
        await markRoomMessagesRead(io, room, userId);

        if (typeof callback === 'function') {
          callback({
            ok: true,
            roomId,
            onlineUsers: getUniqueOnlineUsers(roomId),
            activeCall: getActiveCallForRoom(roomId),
          });
        }
      } catch (err) {
        const error = 'Failed to join room.';
        console.error('Socket joinRoom error:', err);
        if (typeof callback === 'function') callback({ ok: false, error });
        socket.emit('error', { event: 'joinRoom', message: error });
      }
    });

    socket.on('markAsRead', async (payload, callback) => {
      try {
        const roomId = extractRoomId(payload);
        if (!roomId || !mongoose.Types.ObjectId.isValid(roomId)) {
          if (typeof callback === 'function') callback({ ok: false, error: 'Invalid roomId.' });
          return;
        }
        const room = await Room.findById(roomId).select(
          'isPrivate isGroup directKey members createdBy'
        );
        if (!room || !canAccessRoom(room, userId)) {
          if (typeof callback === 'function') callback({ ok: false, error: 'Not authorized.' });
          return;
        }
        const markedIds = await markRoomMessagesRead(io, room, userId);
        if (typeof callback === 'function') {
          callback({ ok: true, roomId, messageIds: markedIds });
        }
      } catch (err) {
        console.error('Socket markAsRead error:', err.message);
        if (typeof callback === 'function') callback({ ok: false, error: 'Failed to mark as read.' });
      }
    });

    socket.on('leaveRoom', async (payload, callback) => {
      try {
        const roomId = extractRoomId(payload);
        if (!roomId || !mongoose.Types.ObjectId.isValid(roomId)) {
          if (typeof callback === 'function') callback({ ok: false, error: 'Invalid roomId.' });
          return;
        }
        await leaveTrackedRoom(io, socket, roomId);
        if (typeof callback === 'function') callback({ ok: true, roomId });
      } catch (err) {
        console.error('Socket leaveRoom error:', err);
        if (typeof callback === 'function') callback({ ok: false, error: 'Failed to leave room.' });
      }
    });

    // ------------------------------------------------------------------
    // Messaging (with replyTo, receipts & notifications)
    // ------------------------------------------------------------------
    socket.on('chatMessage', async (payload, callback) => {
      try {
        const safePayload = payload && typeof payload === 'object' ? payload : {};
        const rawRoomId = safePayload.roomId ?? safePayload.room;
        const roomId = typeof rawRoomId === 'string' ? rawRoomId.trim() : '';
        const rawTextValue = safePayload.text ?? safePayload.message ?? safePayload.content;
        const text = typeof rawTextValue === 'string' ? rawTextValue.trim() : '';
        const replyToId =
          typeof safePayload.replyTo === 'string' &&
          mongoose.Types.ObjectId.isValid(safePayload.replyTo.trim())
            ? safePayload.replyTo.trim()
            : null;

        if (!roomId || !mongoose.Types.ObjectId.isValid(roomId)) {
          const error = 'Invalid roomId.';
          if (typeof callback === 'function') callback({ ok: false, error });
          socket.emit('error', { event: 'chatMessage', message: error });
          return;
        }
        if (!text) {
          const error = 'Message text cannot be empty.';
          if (typeof callback === 'function') callback({ ok: false, error });
          socket.emit('error', { event: 'chatMessage', message: error });
          return;
        }
        if (text.length > 2000) {
          const error = 'Message text cannot exceed 2000 characters.';
          if (typeof callback === 'function') callback({ ok: false, error });
          socket.emit('error', { event: 'chatMessage', message: error });
          return;
        }

        const room = await Room.findById(roomId).select(
          'name isPrivate isGroup directKey adminsOnlyChat members admins createdBy'
        );
        if (!room) {
          const error = 'Room not found.';
          if (typeof callback === 'function') callback({ ok: false, error });
          socket.emit('error', { event: 'chatMessage', message: error });
          return;
        }
        if (!canAccessRoom(room, userId)) {
          const error = 'You are not a member of this private room.';
          if (typeof callback === 'function') callback({ ok: false, error });
          socket.emit('error', { event: 'chatMessage', message: error });
          return;
        }
        if (!isDirectRoom(room) && room.adminsOnlyChat && !isAdmin(room, userId)) {
          const error = 'Only admins can send messages in this group.';
          if (typeof callback === 'function') callback({ ok: false, error });
          socket.emit('error', { event: 'chatMessage', message: error });
          return;
        }

        const direct = isDirectRoom(room);
        if (direct) {
          const otherMemberId =
            (room.members || []).map(idOf).find((id) => id && id !== userId) || '';
          if (otherMemberId) {
            const [senderDoc, recipientDoc] = await Promise.all([
              User.findById(userId).select('+blockedUsers'),
              User.findById(otherMemberId).select(
                'username isPrivateAccount +blockedUsers +approvedDmUsers +dmRequests'
              ),
            ]);

            const senderBlocked = (senderDoc?.blockedUsers || []).some(
              (id) => idOf(id) === otherMemberId
            );
            const recipientBlocked = (recipientDoc?.blockedUsers || []).some(
              (id) => idOf(id) === userId
            );
            if (senderBlocked || recipientBlocked) {
              const error = senderBlocked
                ? 'You have blocked this user. Unblock to send messages.'
                : 'You cannot send messages to this user.';
              if (typeof callback === 'function') callback({ ok: false, error });
              socket.emit('error', { event: 'chatMessage', message: error });
              return;
            }

            if (recipientDoc?.isPrivateAccount) {
              const isApproved = (recipientDoc.approvedDmUsers || []).some(
                (id) => idOf(id) === userId
              );
              if (!isApproved) {
                const hasRecipientReplied = await Message.exists({
                  room: room._id,
                  sender: recipientDoc._id,
                  type: { $in: ['user', 'image', 'video', 'audio', 'file'] },
                });
                if (!hasRecipientReplied) {
                  const alreadyPending = (recipientDoc.dmRequests || []).some(
                    (r) => r && idOf(r.from) === userId
                  );
                  if (!alreadyPending) {
                    recipientDoc.dmRequests.push({ from: userId, createdAt: new Date() });
                    await recipientDoc.save();
                    io.to(`user:${otherMemberId}`).emit('dmRequestReceived', {
                      from: {
                        id: userId,
                        _id: userId,
                        username: socket.user.username,
                        email: socket.user.email,
                        avatarColor: socket.user.avatarColor,
                      },
                      createdAt: new Date(),
                    });
                  }
                  const error = `${recipientDoc.username}'s account is private. Message request sent — waiting for approval.`;
                  if (typeof callback === 'function') {
                    callback({ ok: false, status: 'pending', error });
                  }
                  socket.emit('error', { event: 'chatMessage', message: error });
                  return;
                }
              }
            }
          }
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

        const savedMessage = await Message.create({
          room: room._id,
          sender: userId,
          senderUsername: socket.user.username,
          text,
          type: 'user',
          replyTo: replyToId,
          deliveredTo,
          readBy,
          createdAt: new Date(),
        });

        if (replyToId) {
          await savedMessage.populate('replyTo', 'sender senderUsername text type media isDeletedForEveryone');
        }

        await Room.updateOne({ _id: room._id }, { $set: { updatedAt: new Date() } }).catch(() => {});

        socket.to(roomId).emit('typing', {
          roomId,
          userId,
          username: socket.user.username,
          isTyping: false,
        });

        const messagePayload = formatMessagePayload(savedMessage, room);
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
            roomName: direct ? socket.user.username : room.name,
            isDirect: direct,
            unreadCount,
            message: messagePayload,
            sender: {
              id: userId,
              username: socket.user.username,
              avatarColor: socket.user.avatarColor,
            },
          });

          // High-priority FCM data push so killed/swiped Android apps still notify
          sendDataPushToUser(mid, {
            kind: 'message',
            roomId,
            roomName: direct ? socket.user.username : room.name,
            isDirect: String(direct),
            senderId: userId,
            senderName: socket.user.username,
            messageId: messagePayload.id,
            messageType: messagePayload.type,
            text: messagePayload.text.slice(0, 200),
            unreadCount: String(unreadCount),
          }).catch(() => {});
        }

        if (typeof callback === 'function') {
          callback({ ok: true, message: messagePayload });
        }
      } catch (err) {
        const error = 'Failed to send message.';
        console.error('Socket chatMessage error:', err);
        if (typeof callback === 'function') callback({ ok: false, error });
        socket.emit('error', { event: 'chatMessage', message: error });
      }
    });

    // ------------------------------------------------------------------
    // Live emoji reactions
    // ------------------------------------------------------------------
    socket.on('reactMessage', async (payload, callback) => {
      try {
        const safePayload = payload && typeof payload === 'object' ? payload : {};
        const roomId = typeof safePayload.roomId === 'string' ? safePayload.roomId.trim() : '';
        const messageId =
          typeof safePayload.messageId === 'string' ? safePayload.messageId.trim() : '';
        const emoji = typeof safePayload.emoji === 'string' ? safePayload.emoji : '';

        if (!mongoose.Types.ObjectId.isValid(roomId) || !mongoose.Types.ObjectId.isValid(messageId)) {
          if (typeof callback === 'function') {
            callback({ ok: false, error: 'Invalid roomId or messageId.' });
          }
          return;
        }

        const room = await Room.findById(roomId).select('isPrivate isGroup directKey members createdBy');
        if (!room || !canAccessRoom(room, userId)) {
          if (typeof callback === 'function') callback({ ok: false, error: 'Not authorized.' });
          return;
        }

        const result = await toggleMessageReaction(io, room, messageId, socket.user, emoji);
        if (typeof callback === 'function') callback(result);
      } catch (err) {
        console.error('Socket reactMessage error:', err.message);
        if (typeof callback === 'function') callback({ ok: false, error: 'Failed to react.' });
      }
    });

    // ------------------------------------------------------------------
    // Typing indicator
    // ------------------------------------------------------------------
    socket.on('typing', (payload) => {
      const safePayload = payload && typeof payload === 'object' ? payload : {};
      const roomId = typeof safePayload.roomId === 'string' ? safePayload.roomId.trim() : '';
      if (!roomId || !socket.rooms.has(roomId) || isPersonalRoom(roomId)) {
        return;
      }
      socket.to(roomId).emit('typing', {
        roomId,
        userId,
        username: socket.user.username,
        isTyping: Boolean(safePayload.isTyping),
      });
    });

    // ------------------------------------------------------------------
    // WebRTC Audio & Video Calling (1-to-1 AND Group Mesh)
    // ------------------------------------------------------------------
    socket.on('call:start', async (payload, callback) => {
      try {
        const safePayload = payload && typeof payload === 'object' ? payload : {};
        const roomId = extractRoomId(safePayload);
        const callType = safePayload.callType === 'audio' ? 'audio' : 'video';

        if (!roomId || !mongoose.Types.ObjectId.isValid(roomId)) {
          if (typeof callback === 'function') callback({ ok: false, error: 'Invalid roomId.' });
          return;
        }

        const room = await Room.findById(roomId).select(
          'name isPrivate isGroup directKey members createdBy'
        );
        if (!room || !canAccessRoom(room, userId)) {
          if (typeof callback === 'function') {
            callback({ ok: false, error: 'You are not allowed to start a call in this room.' });
          }
          return;
        }

        const direct = isDirectRoom(room);
        if (direct) {
          const otherId = (room.members || []).map(idOf).find((id) => id && id !== userId);
          if (otherId) {
            const [meDoc, otherDoc] = await Promise.all([
              User.findById(userId).select('+blockedUsers'),
              User.findById(otherId).select('+blockedUsers'),
            ]);
            const blocked =
              (meDoc?.blockedUsers || []).some((id) => idOf(id) === otherId) ||
              (otherDoc?.blockedUsers || []).some((id) => idOf(id) === userId);
            if (blocked) {
              if (typeof callback === 'function') {
                callback({ ok: false, error: 'Cannot call this user because one account is blocked.' });
              }
              return;
            }
          }
        }

        // If a call is already active in this room, return it so caller joins instead of duplicating
        const existingCallId = activeRoomCalls.get(roomId);
        if (existingCallId && activeCalls.has(existingCallId)) {
          const existing = serializeCallSession(activeCalls.get(existingCallId));
          if (typeof callback === 'function') {
            callback({ ok: true, alreadyActive: true, call: existing });
          }
          return;
        }

        const callId = crypto.randomUUID();
        const participant = {
          user: { ...socket.user },
          socketId: socket.id,
          isMuted: false,
          isVideoOff: callType === 'audio',
          isScreenSharing: false,
        };

        const notifiedUserIds = new Set(
          (room.members || []).map(idOf).filter((id) => id && id !== userId)
        );
        if (room.createdBy && idOf(room.createdBy) !== userId) {
          notifiedUserIds.add(idOf(room.createdBy));
        }

        const call = {
          callId,
          roomId,
          roomName: direct ? socket.user.username : room.name,
          isDirect: direct,
          callType,
          initiator: { ...socket.user },
          participants: new Map([[userId, participant]]),
          everJoinedUserIds: new Set([userId]),
          notifiedUserIds,
          startedAt: new Date(),
          answeredAt: null,
          ringTimeout: null,
        };

        // Auto-end unanswered call after 45 seconds
        call.ringTimeout = setTimeout(() => {
          const current = activeCalls.get(callId);
          if (current && !current.answeredAt) {
            endCallSession(io, callId, 'missed', call.initiator);
          }
        }, CALL_RING_TIMEOUT_MS);
        call.ringTimeout.unref?.();

        activeCalls.set(callId, call);
        activeRoomCalls.set(roomId, callId);

        const serialized = serializeCallSession(call);

        // Ring all other room members via their personal rooms
        for (const memberId of notifiedUserIds) {
          io.to(`user:${memberId}`).emit('call:incoming', {
            ...serialized,
            caller: socket.user,
          });
        }
        // High-priority FCM data push to wake killed/swiped Android devices for incoming calls
        sendDataPushToUsers(Array.from(notifiedUserIds), {
          kind: 'call',
          callId: serialized.callId,
          roomId,
          roomName: serialized.roomName,
          isDirect: String(direct),
          callerId: userId,
          callerName: socket.user.username,
          callType,
        }).catch(() => {});

        // Also show "Join call" banner for everyone in the room
        io.to(roomId).emit('call:activeUpdated', { roomId, activeCall: serialized });

        if (typeof callback === 'function') {
          callback({ ok: true, alreadyActive: false, call: serialized });
        }
      } catch (err) {
        console.error('call:start error:', err);
        if (typeof callback === 'function') callback({ ok: false, error: 'Failed to start call.' });
      }
    });

    socket.on('call:join', async (payload, callback) => {
      try {
        const safePayload = payload && typeof payload === 'object' ? payload : {};
        let callId = typeof safePayload.callId === 'string' ? safePayload.callId.trim() : '';
        if (!callId && typeof safePayload.roomId === 'string') {
          callId = activeRoomCalls.get(safePayload.roomId.trim()) || '';
        }

        const call = activeCalls.get(callId);
        if (!call) {
          if (typeof callback === 'function') {
            callback({ ok: false, error: 'Call has ended or does not exist.' });
          }
          return;
        }

        const room = await Room.findById(call.roomId).select(
          'isPrivate isGroup directKey members createdBy'
        );
        if (!room || !canAccessRoom(room, userId)) {
          if (typeof callback === 'function') callback({ ok: false, error: 'Not authorized.' });
          return;
        }

        // Snapshot peers already in call so joiner creates WebRTC offers cleanly
        const existingParticipants = Array.from(call.participants.entries())
          .filter(([pid]) => pid !== userId)
          .map(([, p]) => ({
            ...p.user,
            isMuted: p.isMuted,
            isVideoOff: p.isVideoOff,
            isScreenSharing: p.isScreenSharing,
          }));

        const participant = {
          user: { ...socket.user },
          socketId: socket.id,
          isMuted: Boolean(safePayload.isMuted),
          isVideoOff:
            safePayload.isVideoOff !== undefined
              ? Boolean(safePayload.isVideoOff)
              : call.callType === 'audio',
          isScreenSharing: false,
        };

        call.participants.set(userId, participant);
        call.everJoinedUserIds.add(userId);

        if (!call.answeredAt && call.participants.size >= 2) {
          call.answeredAt = new Date();
          if (call.ringTimeout) {
            clearTimeout(call.ringTimeout);
            call.ringTimeout = null;
          }
        }

        const serialized = serializeCallSession(call);

        for (const [pid, p] of call.participants.entries()) {
          if (pid === userId) continue;
          io.to(p.socketId).emit('call:participantJoined', {
            callId: call.callId,
            roomId: call.roomId,
            participant: {
              ...socket.user,
              isMuted: participant.isMuted,
              isVideoOff: participant.isVideoOff,
              isScreenSharing: false,
            },
            participants: serialized.participants,
          });
        }
        io.to(call.roomId).emit('call:activeUpdated', {
          roomId: call.roomId,
          activeCall: serialized,
        });

        if (typeof callback === 'function') {
          callback({ ok: true, call: serialized, existingParticipants });
        }
      } catch (err) {
        console.error('call:join error:', err);
        if (typeof callback === 'function') callback({ ok: false, error: 'Failed to join call.' });
      }
    });

    socket.on('call:decline', async (payload) => {
      const safePayload = payload && typeof payload === 'object' ? payload : {};
      const callId = typeof safePayload.callId === 'string' ? safePayload.callId.trim() : '';
      const call = activeCalls.get(callId);
      if (!call) return;

      if (call.isDirect) {
        io.to(`user:${call.initiator.id}`).emit('call:declined', {
          callId,
          roomId: call.roomId,
          userId,
          username: socket.user.username,
        });
        await endCallSession(io, callId, 'declined', socket.user);
      } else {
        io.to(`user:${call.initiator.id}`).emit('call:declined', {
          callId,
          roomId: call.roomId,
          userId,
          username: socket.user.username,
        });
      }
    });

    socket.on('call:leave', async (payload) => {
      const safePayload = payload && typeof payload === 'object' ? payload : {};
      const callId = typeof safePayload.callId === 'string' ? safePayload.callId.trim() : '';
      if (!callId) return;
      await removeParticipantFromCall(io, callId, userId, socket.id);
    });

    // Direct peer-to-peer WebRTC signaling relay
    socket.on('call:offer', (payload) => {
      const safePayload = payload && typeof payload === 'object' ? payload : {};
      const call = activeCalls.get(safePayload.callId);
      const target = call?.participants.get(safePayload.targetUserId);
      if (!target || !safePayload.offer) return;
      io.to(target.socketId).emit('call:offer', {
        callId: call.callId,
        fromUserId: userId,
        fromUser: socket.user,
        offer: safePayload.offer,
      });
    });

    socket.on('call:answer', (payload) => {
      const safePayload = payload && typeof payload === 'object' ? payload : {};
      const call = activeCalls.get(safePayload.callId);
      const target = call?.participants.get(safePayload.targetUserId);
      if (!target || !safePayload.answer) return;
      io.to(target.socketId).emit('call:answer', {
        callId: call.callId,
        fromUserId: userId,
        answer: safePayload.answer,
      });
    });

    socket.on('call:iceCandidate', (payload) => {
      const safePayload = payload && typeof payload === 'object' ? payload : {};
      const call = activeCalls.get(safePayload.callId);
      const target = call?.participants.get(safePayload.targetUserId);
      if (!target || !safePayload.candidate) return;
      io.to(target.socketId).emit('call:iceCandidate', {
        callId: call.callId,
        fromUserId: userId,
        candidate: safePayload.candidate,
      });
    });

    socket.on('call:mediaState', (payload) => {
      const safePayload = payload && typeof payload === 'object' ? payload : {};
      const call = activeCalls.get(safePayload.callId);
      const participant = call?.participants.get(userId);
      if (!participant) return;

      if (safePayload.isMuted !== undefined) participant.isMuted = Boolean(safePayload.isMuted);
      if (safePayload.isVideoOff !== undefined) participant.isVideoOff = Boolean(safePayload.isVideoOff);
      if (safePayload.isScreenSharing !== undefined) {
        participant.isScreenSharing = Boolean(safePayload.isScreenSharing);
      }

      const update = {
        callId: call.callId,
        roomId: call.roomId,
        userId,
        isMuted: participant.isMuted,
        isVideoOff: participant.isVideoOff,
        isScreenSharing: participant.isScreenSharing,
      };
      for (const [pid, p] of call.participants.entries()) {
        if (pid === userId) continue;
        io.to(p.socketId).emit('call:mediaStateUpdated', update);
      }
    });

    // ------------------------------------------------------------------
    // Disconnect cleanup (rooms, typing, global presence, active calls)
    // ------------------------------------------------------------------
    socket.on('disconnect', () => {
      for (const [roomId, roomSockets] of onlineRoomUsers.entries()) {
        if (roomSockets.delete(socket.id)) {
          socket.to(roomId).emit('typing', {
            roomId,
            userId,
            username: socket.user.username,
            isTyping: false,
          });
          if (roomSockets.size === 0) {
            onlineRoomUsers.delete(roomId);
          }
          emitOnlineUsers(io, roomId);
        }
      }

      for (const callId of Array.from(activeCalls.keys())) {
        removeParticipantFromCall(io, callId, userId, socket.id);
      }

      const globalSockets = onlineUsersGlobal.get(userId);
      if (globalSockets) {
        globalSockets.delete(socket.id);
        if (globalSockets.size === 0) {
          onlineUsersGlobal.delete(userId);
          const lastSeen = new Date();
          User.updateOne({ _id: userId }, { $set: { isOnline: false, lastSeen } }).catch(() => {});
          io.emit('userPresenceUpdated', { userId, isOnline: false, lastSeen });
        }
      }
    });
  });
}

export {
  initializeChatSocket,
  onlineRoomUsers,
  onlineUsersGlobal,
  activeCalls,
  activeRoomCalls,
  getUniqueOnlineUsers,
  isUserOnlineAnywhere,
  getOnlineUserIdsInRoom,
  computeMessageStatus,
  formatMessagePayload,
  markRoomMessagesRead,
  toggleMessageReaction,
  getActiveCallForRoom,
};
export default initializeChatSocket;
