import express from 'express';
import {
  getUsers,
  getNotificationsSummary,
  updatePrivacy,
  getBlockedUsers,
  blockUser,
  unblockUser,
  getDmRequests,
  handleDmRequest,
} from '../controllers/userController.js';
import protect from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);

// Static routes before /:userId
router.get('/', getUsers);
router.get('/search', getUsers);
router.get('/notifications', getNotificationsSummary);
router.patch('/privacy', updatePrivacy);
router.get('/blocked', getBlockedUsers);
router.get('/dm-requests', getDmRequests);
router.post('/dm-requests/:fromUserId', handleDmRequest);

// Block / unblock
router.post('/:userId/block', blockUser);
router.delete('/:userId/block', unblockUser);

export default router;
