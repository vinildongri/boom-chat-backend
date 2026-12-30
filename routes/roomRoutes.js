import express from 'express';
import {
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
} from '../controllers/roomController.js';
import protect from '../middleware/authMiddleware.js';
import uploadSingleMedia from '../middleware/uploadMiddleware.js';

const router = express.Router();

router.use(protect);

// Static routes MUST come before /:roomId
router.get('/', getRooms);
router.get('/discover', discoverRooms);
router.get('/call/ice-servers', getCallIceServers);
router.post('/', createRoom);
router.post('/direct', getOrCreateDirectRoom);

// Group lifecycle, joining & permissions
router.post('/:roomId/join', joinOrRequestRoom);
router.post('/:roomId/leave', leaveGroup);
router.delete('/:roomId', deleteRoom);
router.patch('/:roomId/settings', updateRoomSettings);
router.get('/:roomId/call', getRoomActiveCall);

// Join requests (private groups)
router.get('/:roomId/requests', getJoinRequests);
router.post('/:roomId/requests/:userId', handleJoinRequest);

// Members & admin roles
router.post('/:roomId/members', addMember);
router.patch('/:roomId/members/:userId/role', updateMemberRole);
router.delete('/:roomId/members/:userId', removeMember);

// Messages, media uploads, reactions, replies & edits
router.get('/:roomId/messages', getRoomMessages);
router.post('/:roomId/messages/media', uploadSingleMedia, sendMediaMessage);
router.post('/:roomId/messages/:messageId/reactions', reactToMessage);
router.patch('/:roomId/messages/:messageId', editMessage);
router.post('/:roomId/read', markRoomRead);
router.delete('/:roomId/messages', clearChat);
router.delete('/:roomId/messages/:messageId', deleteMessage);

export default router;
