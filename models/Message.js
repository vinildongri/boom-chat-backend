import mongoose from 'mongoose';
import { encryptText, decryptText } from '../utils/messageCrypto.js';

const reactionSchema = new mongoose.Schema(
  {
    emoji: {
      type: String,
      required: true,
      trim: true,
      maxlength: 16,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    username: {
      type: String,
      default: '',
      trim: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const mediaSchema = new mongoose.Schema(
  {
    url: { type: String, default: '' },
    publicId: { type: String, default: '' },
    storage: { type: String, enum: ['local', 'cloudinary', null], default: null },
    mimeType: { type: String, default: '' },
    fileName: { type: String, default: '' },
    fileSize: { type: Number, default: 0 },
    width: { type: Number, default: null },
    height: { type: Number, default: null },
    duration: { type: Number, default: null },
  },
  { _id: false }
);

const callInfoSchema = new mongoose.Schema(
  {
    callId: { type: String, default: null },
    callType: { type: String, enum: ['audio', 'video', null], default: null },
    status: {
      type: String,
      enum: ['started', 'ended', 'missed', 'declined', null],
      default: null,
    },
    durationSeconds: { type: Number, default: 0 },
    participantIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
  },
  { _id: false }
);

const messageSchema = new mongoose.Schema(
  {
    room: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Room',
      required: [true, 'Room reference is required'],
      index: true,
    },
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Sender reference is required'],
    },
    senderUsername: {
      type: String,
      required: [true, 'Sender username is required'],
      trim: true,
    },
    // Caption or text content (may be empty for pure photo/video/audio/file messages)
    text: {
      type: String,
      trim: true,
      maxlength: [2000, 'Message text cannot exceed 2000 characters'],
      default: '',
    },
    type: {
      type: String,
      enum: ['user', 'system', 'image', 'video', 'audio', 'file', 'call'],
      default: 'user',
    },
    systemEvent: {
      type: String,
      default: null,
    },
    media: {
      type: mediaSchema,
      default: null,
    },
    callInfo: {
      type: callInfoSchema,
      default: null,
    },
    reactions: {
      type: [reactionSchema],
      default: [],
    },
    replyTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
      default: null,
    },
    isEdited: {
      type: Boolean,
      default: false,
    },
    editedAt: {
      type: Date,
      default: null,
    },
    // "Delete for me" — users in this list will not see this message
    deletedFor: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    // "Delete for everyone" metadata
    isDeletedForEveryone: {
      type: Boolean,
      default: false,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    // Delivery & read receipts (WhatsApp/Telegram style ticks)
    deliveredTo: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
        },
      ],
      default: [],
    },
    readBy: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
        },
      ],
      default: [],
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: false,
    versionKey: false,
    toJSON: {
      transform(_doc, ret) {
        ret.id = ret._id.toString();
        if (!ret.isDeletedForEveryone && typeof ret.text === 'string') {
          ret.text = decryptText(ret.text);
        }
        return ret;
      },
    },
  }
);

// Encrypt user messages and media captions at rest AFTER schema validation (keeps maxlength accurate)
messageSchema.pre('save', function encryptMessageText(next) {
  const shouldEncrypt =
    !this.isDeletedForEveryone &&
    this.type !== 'system' &&
    this.type !== 'call' &&
    typeof this.text === 'string' &&
    this.text.length > 0 &&
    (this.isNew || this.isModified('text'));

  if (shouldEncrypt) {
    this.text = encryptText(this.text);
  }
  next();
});

messageSchema.index({ room: 1, createdAt: 1, _id: 1 });
messageSchema.index({ room: 1, sender: 1, readBy: 1 });

export default mongoose.model('Message', messageSchema);
