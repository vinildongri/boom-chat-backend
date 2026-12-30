import mongoose from 'mongoose';

const joinRequestSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    requestedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const roomSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Room name is required'],
      trim: true,
      minlength: [1, 'Room name cannot be empty'],
      maxlength: [60, 'Room name cannot exceed 60 characters'],
    },
    description: {
      type: String,
      trim: true,
      maxlength: [200, 'Room description cannot exceed 200 characters'],
      default: '',
    },
    isPrivate: {
      type: Boolean,
      default: false,
      index: true,
    },
    // true for chat groups (public or private), false for 1-to-1 direct messages
    isGroup: {
      type: Boolean,
      default: true,
    },
    // When true, only owner and admins can send messages
    adminsOnlyChat: {
      type: Boolean,
      default: false,
    },
    members: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    admins: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    joinRequests: [joinRequestSchema],
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    // Deterministic key "<smallerUserId>:<largerUserId>" for 1-to-1 private rooms
    directKey: {
      type: String,
      unique: true,
      sparse: true,
      default: undefined,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        ret.id = ret._id.toString();
        delete ret.__v;
        return ret;
      },
    },
  }
);

roomSchema.index({ isPrivate: 1, members: 1 });
roomSchema.index({ isGroup: 1, isPrivate: 1 });

export default mongoose.model('Room', roomSchema);
