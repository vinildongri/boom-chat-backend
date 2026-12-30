import mongoose from 'mongoose';
import Room from '../models/Room.js';

const DEFAULT_ROOM_NAME = 'General';
const DEFAULT_ROOM_DESCRIPTION = 'Welcome to BoomChat! General public chat for everyone.';

/**
 * Connects Mongoose to the configured MongoDB instance.
 * @param {string} [uri=process.env.MONGO_URI] - MongoDB connection string.
 * @returns {Promise<typeof mongoose>}
 */
async function connectDB(uri = process.env.MONGO_URI) {
  if (!uri || typeof uri !== 'string' || !uri.trim()) {
    throw new Error('MONGO_URI environment variable is required to connect to MongoDB.');
  }

  mongoose.set('strictQuery', true);

  const conn = await mongoose.connect(uri.trim());
  console.log(`MongoDB connected: ${conn.connection.host}/${conn.connection.name}`);
  return conn;
}

/**
 * Seeds the default "General" public room if no public rooms exist.
 * Safe to call on every server startup (idempotent).
 * @returns {Promise<import('../models/Room') | null>}
 */
async function seedDefaultRoom() {
  const existingPublicCount = await Room.countDocuments({ isPrivate: false });
  if (existingPublicCount > 0) {
    return null;
  }

  try {
    const room = await Room.create({
      name: DEFAULT_ROOM_NAME,
      description: DEFAULT_ROOM_DESCRIPTION,
      isPrivate: false,
      members: [],
    });
    console.log(`Seeded default public room: "${room.name}" (${room._id})`);
    return room;
  } catch (err) {
    // Handle concurrent startup race gracefully
    if (err && err.code === 11000) {
      return null;
    }
    throw err;
  }
}

export { connectDB, seedDefaultRoom };
export default connectDB;
