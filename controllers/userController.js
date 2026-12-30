import mongoose from 'mongoose';
import User from '../models/User.js';
import Room from '../models/Room.js';
import Message from '../models/Message.js';

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function idOf(val) {
  if (!val) return '';
  return (val._id || val).toString();
}

/**
 * GET /api/v1/users?search=&q=&excludeSelf=true
 * (Also mounted at GET /api/v1/users/search?q=)
 * Lists/searches verified users by username or email, returning bio, presence,
 * privacy, block, DM approval, and existingRoomId flags relative to the logged-in user.
 */
async function getUsers(req, res, next) {
  try {
    const actorId = req.user._id.toString();
    const rawSearch =
      typeof req.query?.search === 'string' && req.query.search.trim()
        ? req.query.search.trim()
        : typeof req.query?.q === 'string'
          ? req.query.q.trim()
          : '';

    const filter = { isEmailVerified: { $ne: false } };
    if (req.query.excludeSelf === 'true' || req.path === '/search') {
      filter._id = { $ne: req.user._id };
    }
    if (rawSearch) {
      const regex = new RegExp(escapeRegex(rawSearch), 'i');
      filter.$or = [{ username: regex }, { email: regex }];
    }

    const [me, users, myDirectRooms] = await Promise.all([
      User.findById(req.user._id).select('+blockedUsers +approvedDmUsers'),
      User.find(filter)
        .select(
          'username email avatarColor bio isPrivateAccount isOnline lastSeen +blockedUsers +dmRequests +approvedDmUsers'
        )
        .sort({ username: 1 }),
      Room.find({
        isPrivate: true,
        isGroup: { $ne: true },
        members: req.user._id,
      }).select('_id members'),
    ]);

    const myBlockedSet = new Set((me?.blockedUsers || []).map(idOf));
    const existingDmByOtherId = new Map();
    for (const r of myDirectRooms || []) {
      const otherId = (r.members || []).map(idOf).find((id) => id && id !== actorId);
      if (otherId) existingDmByOtherId.set(otherId, r._id.toString());
    }

    const formatted = users.map((u) => {
      const uid = u._id.toString();
      const theirBlockedSet = new Set((u.blockedUsers || []).map(idOf));
      const theirApprovedSet = new Set((u.approvedDmUsers || []).map(idOf));
      const hasPendingDmRequest = (u.dmRequests || []).some((r) => r && idOf(r.from) === actorId);

      return {
        id: uid,
        _id: uid,
        username: u.username,
        email: u.email,
        avatarColor: u.avatarColor,
        bio: u.bio || '',
        isPrivateAccount: Boolean(u.isPrivateAccount),
        isOnline: Boolean(u.isOnline),
        lastSeen: u.lastSeen || null,
        isBlockedByMe: myBlockedSet.has(uid),
        hasBlockedMe: theirBlockedSet.has(actorId),
        isDmApproved: !u.isPrivateAccount || theirApprovedSet.has(actorId),
        hasPendingDmRequest,
        existingRoomId: existingDmByOtherId.get(uid) || null,
      };
    });

    return res.status(200).json({ users: formatted });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/v1/users/notifications
 * Summary badge counts for unread messages, incoming DM requests, and group join requests.
 */
async function getNotificationsSummary(req, res, next) {
  try {
    const userId = req.user._id;
    const actorId = userId.toString();

    const [me, myRooms, managedGroups] = await Promise.all([
      User.findById(userId).select('+dmRequests'),
      Room.find({
        $or: [
          { members: userId },
          { createdBy: userId },
          { isPrivate: false, createdBy: null, directKey: { $exists: false } },
        ],
      }).select('_id'),
      Room.find({
        $or: [{ createdBy: userId }, { admins: userId }],
        directKey: { $exists: false },
      }).select('joinRequests'),
    ]);

    const roomIds = myRooms.map((r) => r._id);
    const unreadMessagesTotal =
      roomIds.length > 0
        ? await Message.countDocuments({
            room: { $in: roomIds },
            type: { $nin: ['system', 'call'] },
            sender: { $ne: userId },
            readBy: { $ne: userId },
            deletedFor: { $ne: userId },
            isDeletedForEveryone: { $ne: true },
          })
        : 0;

    const pendingDmRequestsCount = (me?.dmRequests || []).filter((r) => r && r.from).length;
    const pendingGroupRequestsCount = managedGroups.reduce(
      (sum, g) => sum + (g.joinRequests || []).filter((r) => r && r.user && idOf(r.user) !== actorId).length,
      0
    );

    return res.status(200).json({
      unreadMessagesTotal,
      pendingDmRequestsCount,
      pendingGroupRequestsCount,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * PATCH /api/v1/users/privacy
 */
async function updatePrivacy(req, res, next) {
  try {
    if (typeof req.body?.isPrivateAccount !== 'boolean') {
      return res.status(400).json({ message: 'isPrivateAccount must be a boolean.' });
    }

    const user = await User.findByIdAndUpdate(
      req.user._id,
      { $set: { isPrivateAccount: req.body.isPrivateAccount } },
      { new: true }
    ).select('-passwordHash');

    return res.status(200).json({
      message: user.isPrivateAccount
        ? 'Your account is now private. Users need your approval to start a direct chat.'
        : 'Your account is now public. Anyone can start a direct chat with you.',
      user: {
        id: user._id.toString(),
        username: user.username,
        email: user.email,
        avatarColor: user.avatarColor,
        bio: user.bio || '',
        isEmailVerified: user.isEmailVerified !== false,
        isPrivateAccount: Boolean(user.isPrivateAccount),
        isOnline: Boolean(user.isOnline),
        lastSeen: user.lastSeen || null,
      },
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/v1/users/blocked
 */
async function getBlockedUsers(req, res, next) {
  try {
    const me = await User.findById(req.user._id)
      .select('+blockedUsers')
      .populate('blockedUsers', 'username email avatarColor bio isPrivateAccount isOnline lastSeen');

    const blockedUsers = (me?.blockedUsers || []).filter(Boolean).map((u) => ({
      id: u._id.toString(),
      _id: u._id.toString(),
      username: u.username,
      email: u.email,
      avatarColor: u.avatarColor,
      bio: u.bio || '',
      isPrivateAccount: Boolean(u.isPrivateAccount),
      isOnline: Boolean(u.isOnline),
      lastSeen: u.lastSeen || null,
    }));

    return res.status(200).json({ blockedUsers });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/v1/users/:userId/block
 */
async function blockUser(req, res, next) {
  try {
    const { userId: targetUserId } = req.params;
    const actorId = req.user._id.toString();

    if (!mongoose.Types.ObjectId.isValid(targetUserId)) {
      return res.status(400).json({ message: 'Invalid userId.' });
    }
    if (targetUserId === actorId) {
      return res.status(400).json({ message: 'You cannot block yourself.' });
    }

    const target = await User.findById(targetUserId).select('username');
    if (!target) {
      return res.status(404).json({ message: 'User not found.' });
    }

    await Promise.all([
      User.updateOne(
        { _id: req.user._id },
        {
          $addToSet: { blockedUsers: target._id },
          $pull: { approvedDmUsers: target._id, dmRequests: { from: target._id } },
        }
      ),
      User.updateOne(
        { _id: target._id },
        { $pull: { dmRequests: { from: req.user._id } } }
      ),
    ]);

    const io = req.app.get('io');
    if (io) {
      const directKey = [actorId, targetUserId].sort().join(':');
      const dmRoom = await Room.findOne({ directKey }).select('_id');
      const payload = {
        blockerId: actorId,
        blockedId: targetUserId,
        roomId: dmRoom ? dmRoom._id.toString() : null,
        isBlocked: true,
      };
      io.to(`user:${actorId}`).emit('userBlockUpdated', payload);
      io.to(`user:${targetUserId}`).emit('userBlockUpdated', payload);
    }

    return res.status(200).json({
      message: `${target.username} has been blocked.`,
      blockedUserId: targetUserId,
      isBlockedByMe: true,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/v1/users/:userId/block
 */
async function unblockUser(req, res, next) {
  try {
    const { userId: targetUserId } = req.params;
    const actorId = req.user._id.toString();

    if (!mongoose.Types.ObjectId.isValid(targetUserId)) {
      return res.status(400).json({ message: 'Invalid userId.' });
    }

    const target = await User.findById(targetUserId).select('username');
    if (!target) {
      return res.status(404).json({ message: 'User not found.' });
    }

    await User.updateOne(
      { _id: req.user._id },
      { $pull: { blockedUsers: target._id } }
    );

    const io = req.app.get('io');
    if (io) {
      const directKey = [actorId, targetUserId].sort().join(':');
      const dmRoom = await Room.findOne({ directKey }).select('_id');
      const payload = {
        blockerId: actorId,
        blockedId: targetUserId,
        roomId: dmRoom ? dmRoom._id.toString() : null,
        isBlocked: false,
      };
      io.to(`user:${actorId}`).emit('userBlockUpdated', payload);
      io.to(`user:${targetUserId}`).emit('userBlockUpdated', payload);
    }

    return res.status(200).json({
      message: `${target.username} has been unblocked.`,
      blockedUserId: targetUserId,
      isBlockedByMe: false,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/v1/users/dm-requests
 */
async function getDmRequests(req, res, next) {
  try {
    const me = await User.findById(req.user._id)
      .select('+dmRequests')
      .populate('dmRequests.from', 'username email avatarColor bio isPrivateAccount isOnline lastSeen');

    const requests = (me?.dmRequests || [])
      .filter((r) => r && r.from)
      .map((r) => ({
        from: {
          id: r.from._id.toString(),
          _id: r.from._id.toString(),
          username: r.from.username,
          email: r.from.email,
          avatarColor: r.from.avatarColor,
          bio: r.from.bio || '',
          isPrivateAccount: Boolean(r.from.isPrivateAccount),
          isOnline: Boolean(r.from.isOnline),
          lastSeen: r.from.lastSeen || null,
        },
        createdAt: r.createdAt,
      }));

    return res.status(200).json({ requests });
  } catch (err) {
    return next(err);
  }
}

function buildDirectRoomPayloadForViewer(roomDoc, viewerId) {
  const base = typeof roomDoc.toJSON === 'function' ? roomDoc.toJSON() : { ...roomDoc };
  const members = (base.members || []).filter(Boolean);
  const other = members.find((m) => idOf(m) !== viewerId) || null;
  const otherId = other ? idOf(other) : '';
  return {
    ...base,
    isDirect: true,
    isGroup: false,
    isMember: true,
    isBlockedByMe: false,
    hasBlockedMe: false,
    isBlocked: false,
    unreadCount: 0,
    lastMessage: null,
    memberCount: members.length,
    otherUser: other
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
      : null,
  };
}

/**
 * POST /api/v1/users/dm-requests/:fromUserId
 */
async function handleDmRequest(req, res, next) {
  try {
    const { fromUserId } = req.params;
    const actorId = req.user._id.toString();
    const action = typeof req.body?.action === 'string' ? req.body.action.trim().toLowerCase() : '';

    if (!mongoose.Types.ObjectId.isValid(fromUserId)) {
      return res.status(400).json({ message: 'Invalid fromUserId.' });
    }
    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({ message: 'Action must be "approve" or "reject".' });
    }

    const me = await User.findById(req.user._id).select('+dmRequests +approvedDmUsers +blockedUsers');
    const reqIndex = (me?.dmRequests || []).findIndex((r) => r && idOf(r.from) === fromUserId);
    if (reqIndex === -1) {
      return res.status(404).json({ message: 'Pending message request not found.' });
    }

    me.dmRequests.splice(reqIndex, 1);

    let room = null;
    if (action === 'approve') {
      const fromUser = await User.findById(fromUserId).select('username email avatarColor');
      if (!fromUser) {
        await me.save();
        return res.status(404).json({ message: 'Requesting user no longer exists.' });
      }

      me.approvedDmUsers.addToSet(fromUser._id);
      await me.save();

      const directKey = [actorId, fromUserId].sort().join(':');
      room = await Room.findOne({ directKey });
      if (!room) {
        room = await Room.create({
          name: [me.username, fromUser.username].sort().join(' & '),
          description: `Direct conversation between ${me.username} and ${fromUser.username}`,
          isPrivate: true,
          isGroup: false,
          adminsOnlyChat: false,
          members: [me._id, fromUser._id],
          admins: [],
          joinRequests: [],
          createdBy: fromUser._id,
          directKey,
        });
      }
      room = await Room.findById(room._id).populate(
        'members',
        'username email avatarColor bio isPrivateAccount isOnline lastSeen'
      );
    } else {
      await me.save();
    }

    const io = req.app.get('io');
    if (io) {
      io.to(`user:${fromUserId}`).emit('dmRequestResolved', {
        fromUserId,
        targetUserId: actorId,
        status: action === 'approve' ? 'approved' : 'rejected',
        room: room ? buildDirectRoomPayloadForViewer(room, fromUserId) : null,
      });
      io.to(`user:${actorId}`).emit('dmRequestResolved', {
        fromUserId,
        targetUserId: actorId,
        status: action === 'approve' ? 'approved' : 'rejected',
        room: room ? buildDirectRoomPayloadForViewer(room, actorId) : null,
      });
    }

    return res.status(200).json({
      message:
        action === 'approve'
          ? 'Message request approved. You can now chat!'
          : 'Message request rejected.',
      status: action === 'approve' ? 'approved' : 'rejected',
      room: room ? buildDirectRoomPayloadForViewer(room, actorId) : null,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/v1/users/fcm-token
 * Registers an Android/device FCM token for killed-app notifications & incoming calls.
 */
async function registerFcmToken(req, res, next) {
  try {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!token || token.length < 16 || token.length > 4096) {
      return res.status(400).json({ message: 'A valid FCM token is required.' });
    }

    // Remove this token from any other user account on the same shared device
    await User.updateMany(
      { _id: { $ne: req.user._id }, fcmTokens: token },
      { $pull: { fcmTokens: token } }
    );

    await User.updateOne(
      { _id: req.user._id },
      { $addToSet: { fcmTokens: token } }
    );

    return res.status(200).json({ message: 'FCM token registered successfully.' });
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/v1/users/fcm-token
 * Unregisters an FCM token on logout (or clears all tokens if body.token is omitted).
 */
async function unregisterFcmToken(req, res, next) {
  try {
    const token =
      typeof req.body?.token === 'string'
        ? req.body.token.trim()
        : typeof req.query?.token === 'string'
          ? req.query.token.trim()
          : '';

    if (token) {
      await User.updateOne(
        { _id: req.user._id },
        { $pull: { fcmTokens: token } }
      );
    } else {
      await User.updateOne(
        { _id: req.user._id },
        { $set: { fcmTokens: [] } }
      );
    }

    return res.status(200).json({ message: 'FCM token removed successfully.' });
  } catch (err) {
    return next(err);
  }
}

export {
  getUsers,
  getNotificationsSummary,
  updatePrivacy,
  getBlockedUsers,
  blockUser,
  unblockUser,
  getDmRequests,
  handleDmRequest,
  registerFcmToken,
  unregisterFcmToken,
};
