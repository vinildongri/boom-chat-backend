import jwt from 'jsonwebtoken';

/**
 * Generates a signed JWT for the given user.
 * @param {{ _id?: any, id?: string, username: string, email: string, avatarColor: string }} user
 * @returns {string} Signed JWT token
 */
function generateToken(user) {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET environment variable is not configured.');
  }

  const userId = user.id || (user._id ? user._id.toString() : undefined);
  if (!userId) {
    throw new Error('Cannot generate token without a user id.');
  }

  const payload = {
    id: userId,
    username: user.username,
    email: user.email,
    avatarColor: user.avatarColor,
  };

  return jwt.sign(payload, secret, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
}

export default generateToken;
