import jwt from 'jsonwebtoken';
import User from '../models/User.js';

/**
 * Protects routes by validating a Bearer JWT and attaching the authenticated user to `req.user`.
 */
async function protect(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'Authentication token missing or invalid.' });
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return res.status(401).json({ message: 'Authentication token missing or invalid.' });
    }

    const secret = process.env.JWT_SECRET;
    if (!secret) {
      console.error('JWT_SECRET is not configured.');
      return res.status(500).json({ message: 'Server authentication is not properly configured.' });
    }

    const decoded = jwt.verify(token, secret);
    if (!decoded || !decoded.id || decoded.type === 'refresh') {
      return res.status(401).json({ message: 'Invalid authentication token.' });
    }

    const user = await User.findById(decoded.id).select('-passwordHash');
    if (!user) {
      return res.status(401).json({ message: 'User associated with token no longer exists.' });
    }

    // Invalidate tokens issued before the most recent password change/reset
    if (user.passwordChangedAt && decoded.iat) {
      const changedAtSeconds = Math.floor(user.passwordChangedAt.getTime() / 1000);
      if (decoded.iat < changedAtSeconds) {
        return res.status(401).json({
          message: 'Password was recently changed. Please log in again.',
        });
      }
    }

    req.user = user;
    return next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ message: 'Authentication token has expired.' });
    }
    return res.status(401).json({ message: 'Invalid authentication token.' });
  }
}

export { protect };
export default protect;
