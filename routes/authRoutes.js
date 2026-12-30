import express from 'express';
import {
  signup,
  verifyOtp,
  resendOtp,
  login,
  refreshSession,
  logout,
  forgotPassword,
  verifyResetOtp,
  resetPassword,
  updatePassword,
  updateProfile,
  getPublicProfile,
  getMe,
} from '../controllers/authController.js';
import protect from '../middleware/authMiddleware.js';

const router = express.Router();

// Registration & email OTP verification (both /signup and /register styles supported)
router.post('/signup', signup);
router.post('/register', signup);
router.post('/verify-otp', verifyOtp);
router.post('/verify-email', verifyOtp);
router.post('/resend-otp', resendOtp);
router.post('/resend-verification-otp', resendOtp);

// Session management
router.post('/login', login);
router.post('/refresh', refreshSession);
router.post('/logout', logout);

// Password recovery & update
router.post('/forgot-password', forgotPassword);
router.post('/verify-reset-otp', verifyResetOtp);
router.post('/reset-password', resetPassword);
router.patch('/update-password', protect, updatePassword);

// Profile
router.get('/me', protect, getMe);
router.put('/profile', protect, updateProfile);
router.get('/users/:username', getPublicProfile);

export default router;
