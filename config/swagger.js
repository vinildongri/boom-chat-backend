/**
 * OpenAPI 3.0.3 specification and zero-dependency Swagger UI HTML renderer for BoomChat Backend.
 * Exposed at:
 *   GET /api-docs       -> Interactive Swagger UI
 *   GET /api-docs.json  -> Raw OpenAPI 3.0 JSON specification
 */
const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'BoomChat Backend API',
    version: '1.0.0',
    description:
      'Production-ready REST API and Socket.io server for **BoomChat** — real-time public/private group chat, 1-to-1 messaging, Brevo email OTP authentication, rotating HttpOnly refresh cookies, AES-256-GCM encryption at rest, media uploads, emoji reactions, read receipts, and WebRTC audio/video calling.\n\n**Note:** Real-time events (messaging, typing, ticks, presence, live reactions, and WebRTC signaling) run over Socket.io on the base server URL (without `/api/v1`). See `PROJECT_DOCUMENTATION.md` for the full Socket.io event specification.',
  },
  servers: [
    {
      url: 'http://localhost:5000',
      description: 'Local development server',
    },
    {
      url: '/',
      description: 'Current deployment origin',
    },
  ],
  tags: [
    { name: 'Health', description: 'Server health probe' },
    { name: 'Auth', description: 'Registration, Brevo email OTP, login, refresh rotation, passwords & profile' },
    { name: 'Users', description: 'User search, account privacy, block/unblock, DM requests & notification badges' },
    { name: 'Rooms', description: 'Public/private groups, discover, join requests, roles, settings & 1-to-1 direct rooms' },
    { name: 'Messages', description: 'History, media uploads, reactions, replies, edits, read receipts, clear & delete' },
    { name: 'Calls', description: 'WebRTC ICE server config & active ongoing call lookup' },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Short-lived access JWT returned by `/api/v1/auth/login`, `/verify-otp`, or `/refresh`.',
      },
      refreshCookie: {
        type: 'apiKey',
        in: 'cookie',
        name: 'refreshToken',
        description: 'HttpOnly rotating refresh token cookie scoped to `/api/v1/auth`.',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        properties: {
          message: { type: 'string', example: 'Invalid credentials.' },
        },
      },
      User: {
        type: 'object',
        properties: {
          id: { type: 'string', example: '676f1f77bcf86cd799439011' },
          username: { type: 'string', example: 'alice' },
          email: { type: 'string', format: 'email', example: 'alice@example.com' },
          avatarColor: { type: 'string', example: '#4F46E5' },
          bio: { type: 'string', example: 'Building BoomChat!' },
          isEmailVerified: { type: 'boolean', example: true },
          isPrivateAccount: { type: 'boolean', example: false },
          isOnline: { type: 'boolean', example: true },
          lastSeen: { type: 'string', format: 'date-time', nullable: true },
        },
      },
      Room: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          _id: { type: 'string' },
          name: { type: 'string', example: 'General' },
          description: { type: 'string' },
          isPrivate: { type: 'boolean' },
          isGroup: { type: 'boolean' },
          isDirect: { type: 'boolean' },
          adminsOnlyChat: { type: 'boolean' },
          ownerId: { type: 'string', nullable: true },
          adminIds: { type: 'array', items: { type: 'string' } },
          memberCount: { type: 'integer' },
          isOwner: { type: 'boolean' },
          isAdmin: { type: 'boolean' },
          isMember: { type: 'boolean' },
          hasPendingRequest: { type: 'boolean' },
          pendingRequestsCount: { type: 'integer' },
          unreadCount: { type: 'integer' },
          lastMessage: { $ref: '#/components/schemas/Message', nullable: true },
          activeCall: { type: 'object', nullable: true },
          otherUser: { $ref: '#/components/schemas/User', nullable: true },
          isBlockedByMe: { type: 'boolean' },
          hasBlockedMe: { type: 'boolean' },
          isBlocked: { type: 'boolean' },
        },
      },
      Message: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          _id: { type: 'string' },
          room: { type: 'string' },
          roomId: { type: 'string' },
          sender: { type: 'string' },
          senderUsername: { type: 'string' },
          text: { type: 'string', description: 'Automatically decrypted from AES-256-GCM ciphertext stored in MongoDB.' },
          type: {
            type: 'string',
            enum: ['user', 'system', 'image', 'video', 'audio', 'file', 'call'],
          },
          systemEvent: { type: 'string', nullable: true },
          media: {
            type: 'object',
            nullable: true,
            properties: {
              url: { type: 'string' },
              mimeType: { type: 'string' },
              fileName: { type: 'string' },
              fileSize: { type: 'integer' },
              storage: { type: 'string', enum: ['local', 'cloudinary'] },
            },
          },
          reactions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                emoji: { type: 'string', example: '👍' },
                count: { type: 'integer', example: 2 },
                userIds: { type: 'array', items: { type: 'string' } },
                users: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      username: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
          replyTo: { type: 'object', nullable: true },
          isEdited: { type: 'boolean' },
          editedAt: { type: 'string', format: 'date-time', nullable: true },
          isDeletedForEveryone: { type: 'boolean' },
          status: { type: 'string', enum: ['sent', 'delivered', 'read'], nullable: true },
          deliveredTo: { type: 'array', items: { type: 'string' } },
          readBy: { type: 'array', items: { type: 'string' } },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
  paths: {
    '/api/health': {
      get: {
        tags: ['Health'],
        summary: 'Server health check',
        responses: {
          200: { description: 'Server is healthy' },
        },
      },
    },
    // ======================== AUTH ========================
    '/api/v1/auth/signup': {
      post: {
        tags: ['Auth'],
        summary: 'Register a new user & send Brevo email verification OTP (alias: /register)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  username: { type: 'string', example: 'alice', description: 'Optional; auto-generated from email if omitted.' },
                  email: { type: 'string', format: 'email', example: 'alice@example.com' },
                  password: { type: 'string', minLength: 6, example: 'password123' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'User created (unverified); 6-digit OTP sent via Brevo.' },
          400: { description: 'Validation error' },
          409: { description: 'Email or username already registered' },
          502: { description: 'Brevo delivery failed (user creation rolled back)' },
        },
      },
    },
    '/api/v1/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Alias for POST /api/v1/auth/signup',
        requestBody: { $ref: '#/paths/~1api~1v1~1auth~1signup/post/requestBody' },
        responses: { 201: { description: 'OTP sent' }, 400: { description: 'Invalid input' }, 409: { description: 'Conflict' } },
      },
    },
    '/api/v1/auth/verify-otp': {
      post: {
        tags: ['Auth'],
        summary: 'Verify email OTP, issue access JWT & set HttpOnly refreshToken cookie (alias: /verify-email)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'otp'],
                properties: {
                  email: { type: 'string', format: 'email', example: 'alice@example.com' },
                  otp: { type: 'string', example: '123456' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Email verified; returns access JWT and user + sets refresh cookie' },
          400: { description: 'Invalid or expired OTP' },
          404: { description: 'Account not found' },
          429: { description: 'Max OTP attempts exceeded' },
        },
      },
    },
    '/api/v1/auth/resend-otp': {
      post: {
        tags: ['Auth'],
        summary: 'Resend 6-digit email verification OTP with 60s cooldown (alias: /resend-verification-otp)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email'],
                properties: { email: { type: 'string', format: 'email' } },
              },
            },
          },
        },
        responses: {
          200: { description: 'New OTP sent' },
          400: { description: 'Already verified or invalid email' },
          429: { description: 'Cooldown active (`retryAfterSeconds`)' },
        },
      },
    },
    '/api/v1/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Login with email or username (`identifier` or `email`)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['password'],
                properties: {
                  identifier: { type: 'string', example: 'alice@example.com' },
                  email: { type: 'string', format: 'email', description: 'Optional alias for identifier' },
                  password: { type: 'string', example: 'password123' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Authenticated; returns access JWT + sets rotating refresh cookie' },
          401: { description: 'Invalid credentials' },
          403: { description: 'Email not yet verified (`requiresVerification: true`)' },
        },
      },
    },
    '/api/v1/auth/refresh': {
      post: {
        tags: ['Auth'],
        summary: 'Rotate HttpOnly refreshToken cookie & issue new access JWT',
        security: [{ refreshCookie: [] }],
        responses: {
          200: { description: 'New access JWT + rotated refresh cookie' },
          401: { description: 'Missing, invalid, expired, or reused refresh token (revokes session)' },
        },
      },
    },
    '/api/v1/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Revoke refresh token hash & clear cookie',
        responses: { 200: { description: 'Logged out successfully' } },
      },
    },
    '/api/v1/auth/forgot-password': {
      post: {
        tags: ['Auth'],
        summary: 'Send 6-digit password reset OTP via Brevo (anti-enumeration)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email'],
                properties: { email: { type: 'string', format: 'email' } },
              },
            },
          },
        },
        responses: { 200: { description: 'Generic success response' }, 429: { description: 'Cooldown active' } },
      },
    },
    '/api/v1/auth/verify-reset-otp': {
      post: {
        tags: ['Auth'],
        summary: 'Validate password reset OTP without consuming it',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'otp'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  otp: { type: 'string', example: '123456' },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'OTP is valid' }, 400: { description: 'Invalid/expired OTP' } },
      },
    },
    '/api/v1/auth/reset-password': {
      post: {
        tags: ['Auth'],
        summary: 'Reset password using valid OTP & revoke active sessions',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'otp', 'newPassword'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  otp: { type: 'string', example: '123456' },
                  newPassword: { type: 'string', minLength: 6 },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Password reset' }, 400: { description: 'Invalid/expired OTP or short password' } },
      },
    },
    '/api/v1/auth/update-password': {
      patch: {
        tags: ['Auth'],
        summary: 'Update logged-in user password & rotate session',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['currentPassword', 'newPassword'],
                properties: {
                  currentPassword: { type: 'string' },
                  newPassword: { type: 'string', minLength: 6 },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Password updated; new access JWT returned' }, 401: { description: 'Incorrect current password' } },
      },
    },
    '/api/v1/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Get authenticated user profile',
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Current user object' }, 401: { description: 'Unauthorized' } },
      },
    },
    '/api/v1/auth/profile': {
      put: {
        tags: ['Auth'],
        summary: 'Update username, bio, or isPrivateAccount (syncs senderUsername onto messages)',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  username: { type: 'string' },
                  bio: { type: 'string', maxLength: 160 },
                  isPrivateAccount: { type: 'boolean' },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Profile updated' }, 409: { description: 'Username already taken' } },
      },
    },
    '/api/v1/auth/users/{username}': {
      get: {
        tags: ['Auth'],
        summary: 'Get public profile & message count by username',
        parameters: [{ name: 'username', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Public profile' }, 404: { description: 'User not found' } },
      },
    },
    // ======================== USERS ========================
    '/api/v1/users': {
      get: {
        tags: ['Users'],
        summary: 'List/search verified users with privacy, block, presence & DM status flags',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'excludeSelf', in: 'query', schema: { type: 'boolean' } },
        ],
        responses: { 200: { description: 'Array of users' } },
      },
    },
    '/api/v1/users/search': {
      get: {
        tags: ['Users'],
        summary: 'Search verified users (always excludes self)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }],
        responses: { 200: { description: 'Matching users' } },
      },
    },
    '/api/v1/users/notifications': {
      get: {
        tags: ['Users'],
        summary: 'Get persistent notification badge counts',
        security: [{ bearerAuth: [] }],
        responses: {
          200: {
            description: 'Returns `{ unreadMessagesTotal, pendingDmRequestsCount, pendingGroupRequestsCount }`',
          },
        },
      },
    },
    '/api/v1/users/privacy': {
      patch: {
        tags: ['Users'],
        summary: 'Toggle account between Public and Private',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['isPrivateAccount'],
                properties: { isPrivateAccount: { type: 'boolean' } },
              },
            },
          },
        },
        responses: { 200: { description: 'Privacy updated' } },
      },
    },
    '/api/v1/users/blocked': {
      get: {
        tags: ['Users'],
        summary: 'List blocked accounts',
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Blocked users list' } },
      },
    },
    '/api/v1/users/{userId}/block': {
      post: {
        tags: ['Users'],
        summary: 'Block a user',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'userId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'User blocked' }, 400: { description: 'Cannot block self / invalid ID' } },
      },
      delete: {
        tags: ['Users'],
        summary: 'Unblock a user',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'userId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'User unblocked' } },
      },
    },
    '/api/v1/users/dm-requests': {
      get: {
        tags: ['Users'],
        summary: 'List incoming pending DM requests (for private accounts)',
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Pending DM requests' } },
      },
    },
    '/api/v1/users/dm-requests/{fromUserId}': {
      post: {
        tags: ['Users'],
        summary: 'Approve or reject a DM request',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'fromUserId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['action'],
                properties: { action: { type: 'string', enum: ['approve', 'reject'] } },
              },
            },
          },
        },
        responses: { 200: { description: 'Request handled; returns created DM room on approve' } },
      },
    },
    '/api/v1/users/fcm-token': {
      post: {
        tags: ['Users'],
        summary: 'Register device FCM token for killed-app notifications & incoming calls',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token'],
                properties: { token: { type: 'string' } },
              },
            },
          },
        },
        responses: { 200: { description: 'FCM token registered' }, 400: { description: 'Invalid token' } },
      },
      delete: {
        tags: ['Users'],
        summary: 'Unregister device FCM token on logout (clears all if omitted)',
        security: [{ bearerAuth: [] }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { token: { type: 'string' } },
              },
            },
          },
        },
        responses: { 200: { description: 'FCM token removed' } },
      },
    },
    // ======================== ROOMS ========================
    '/api/v1/rooms': {
      get: {
        tags: ['Rooms'],
        summary: 'List joined groups, 1-to-1 DMs & default General (with unreadCount, lastMessage, activeCall)',
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Rooms list' } },
      },
      post: {
        tags: ['Rooms'],
        summary: 'Create a public or private group chat room',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: {
                  name: { type: 'string', example: 'Engineering' },
                  description: { type: 'string' },
                  isPrivate: { type: 'boolean', default: false },
                  adminsOnlyChat: { type: 'boolean', default: false },
                },
              },
            },
          },
        },
        responses: { 201: { description: 'Group created' }, 409: { description: 'Public room name exists' } },
      },
    },
    '/api/v1/rooms/discover': {
      get: {
        tags: ['Rooms'],
        summary: 'Browse/search all public & private groups (excludes 1-to-1 DMs)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'search', in: 'query', schema: { type: 'string' } }],
        responses: { 200: { description: 'Discoverable groups' } },
      },
    },
    '/api/v1/rooms/direct': {
      post: {
        tags: ['Rooms'],
        summary: 'Open 1-to-1 DM (public/approved) or send DM request (private account)',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['targetUserId'],
                properties: { targetUserId: { type: 'string' } },
              },
            },
          },
        },
        responses: {
          200: { description: 'Existing DM opened (`status: opened`)' },
          201: { description: 'New DM created (`status: opened`)' },
          202: { description: 'Private account — request sent (`status: pending`)' },
          403: { description: 'Blocked in either direction' },
        },
      },
    },
    '/api/v1/rooms/{roomId}/join': {
      post: {
        tags: ['Rooms'],
        summary: 'Join public group immediately or request access to private group',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'roomId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Joined' }, 202: { description: 'Pending Owner/Admin approval' } },
      },
    },
    '/api/v1/rooms/{roomId}/leave': {
      post: {
        tags: ['Rooms'],
        summary: 'Leave a group (auto-transfers ownership if Owner leaves)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'roomId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Left group' } },
      },
    },
    '/api/v1/rooms/{roomId}': {
      delete: {
        tags: ['Rooms'],
        summary: 'Delete group (Owner only) or DM (member); General cannot be deleted',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'roomId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Room and messages deleted' }, 403: { description: 'Not authorized' } },
      },
    },
    '/api/v1/rooms/{roomId}/settings': {
      patch: {
        tags: ['Rooms'],
        summary: 'Update group settings (`adminsOnlyChat`, `isPrivate`, `name`, `description`)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'roomId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  adminsOnlyChat: { type: 'boolean' },
                  isPrivate: { type: 'boolean', description: 'Owner only' },
                  name: { type: 'string' },
                  description: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Settings updated' }, 403: { description: 'Admin/Owner required' } },
      },
    },
    '/api/v1/rooms/{roomId}/requests': {
      get: {
        tags: ['Rooms'],
        summary: 'List pending join requests for a private group (Owner/Admin)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'roomId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Pending join requests' } },
      },
    },
    '/api/v1/rooms/{roomId}/requests/{userId}': {
      post: {
        tags: ['Rooms'],
        summary: 'Approve or reject a group join request (Owner/Admin)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'roomId', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'userId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['action'],
                properties: { action: { type: 'string', enum: ['approve', 'reject'] } },
              },
            },
          },
        },
        responses: { 200: { description: 'Join request processed' } },
      },
    },
    '/api/v1/rooms/{roomId}/members': {
      post: {
        tags: ['Rooms'],
        summary: 'Add verified user to group (optionally as Admin)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'roomId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['userId'],
                properties: {
                  userId: { type: 'string' },
                  makeAdmin: { type: 'boolean', default: false },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Member added' } },
      },
    },
    '/api/v1/rooms/{roomId}/members/{userId}/role': {
      patch: {
        tags: ['Rooms'],
        summary: 'Promote member to admin or demote admin (demote: Owner only)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'roomId', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'userId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['role'],
                properties: { role: { type: 'string', enum: ['admin', 'member'] } },
              },
            },
          },
        },
        responses: { 200: { description: 'Role updated' } },
      },
    },
    '/api/v1/rooms/{roomId}/members/{userId}': {
      delete: {
        tags: ['Rooms'],
        summary: 'Remove member from group (evicts active sockets)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'roomId', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'userId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { 200: { description: 'Member removed' } },
      },
    },
    // ======================== MESSAGES & MEDIA ========================
    '/api/v1/rooms/{roomId}/messages': {
      get: {
        tags: ['Messages'],
        summary: 'Get chronological decrypted message history',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'roomId', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 100, maximum: 200 } },
          { name: 'before', in: 'query', schema: { type: 'string', format: 'date-time' } },
        ],
        responses: { 200: { description: 'Decrypted chronological messages array' } },
      },
      delete: {
        tags: ['Messages'],
        summary: 'Clear chat (`scope=me` for groups/DMs, `scope=everyone` for group Owner/Admin)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'roomId', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'scope', in: 'query', schema: { type: 'string', enum: ['me', 'everyone'], default: 'me' } },
        ],
        responses: { 200: { description: 'Chat cleared' } },
      },
    },
    '/api/v1/rooms/{roomId}/messages/media': {
      post: {
        tags: ['Messages'],
        summary: 'Upload & send image, video, audio/voice, PDF, or TXT message',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'roomId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['file'],
                properties: {
                  file: { type: 'string', format: 'binary' },
                  caption: { type: 'string' },
                  replyTo: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { 201: { description: 'Media message created & broadcasted' }, 400: { description: 'Unsupported type' }, 413: { description: 'File too large' } },
      },
    },
    '/api/v1/rooms/{roomId}/messages/{messageId}': {
      patch: {
        tags: ['Messages'],
        summary: 'Edit own message text/caption',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'roomId', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'messageId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['text'],
                properties: { text: { type: 'string' } },
              },
            },
          },
        },
        responses: { 200: { description: 'Message edited & broadcasted' }, 403: { description: 'Not the sender' } },
      },
      delete: {
        tags: ['Messages'],
        summary: 'Delete message for me or for everyone (sender, Owner, or Admin)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'roomId', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'messageId', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'scope', in: 'query', schema: { type: 'string', enum: ['me', 'everyone'], default: 'me' } },
        ],
        responses: { 200: { description: 'Message deleted' }, 403: { description: 'Not authorized' } },
      },
    },
    '/api/v1/rooms/{roomId}/messages/{messageId}/reactions': {
      post: {
        tags: ['Messages'],
        summary: 'Toggle or replace emoji reaction on a message',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'roomId', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'messageId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['emoji'],
                properties: { emoji: { type: 'string', example: '❤️' } },
              },
            },
          },
        },
        responses: { 200: { description: 'Updated grouped reactions array' } },
      },
    },
    '/api/v1/rooms/{roomId}/read': {
      post: {
        tags: ['Messages'],
        summary: 'Mark unread messages in room as read (triggers blue double ticks)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'roomId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Messages marked as read' } },
      },
    },
    // ======================== CALLS ========================
    '/api/v1/rooms/call/ice-servers': {
      get: {
        tags: ['Calls'],
        summary: 'Get STUN/TURN ICE server configuration for WebRTC calls',
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: '`{ iceServers: [...] }`' } },
      },
    },
    '/api/v1/rooms/{roomId}/call': {
      get: {
        tags: ['Calls'],
        summary: 'Get ongoing active call summary for a room (if any)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'roomId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: '`{ activeCall: object | null }`' } },
      },
    },
  },
};

function getSwaggerUiHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>BoomChat API Docs (Swagger UI)</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5.18.2/swagger-ui.css" />
  <style>
    body { margin: 0; background: #fafafa; }
    .swagger-ui .topbar { background-color: #111827; }
    .swagger-ui .topbar .download-url-wrapper { display: none; }
    .boomchat-brand {
      color: #fff; font-family: system-ui, -apple-system, sans-serif;
      font-weight: 700; font-size: 16px; display: flex; align-items: center; gap: 8px;
    }
    .boomchat-badge {
      background: #4f46e5; color: #fff; padding: 2px 8px; border-radius: 999px; font-size: 11px;
    }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5.18.2/swagger-ui-bundle.js"></script>
  <script>
    window.onload = function () {
      SwaggerUIBundle({
        url: '/api-docs.json',
        dom_id: '#swagger-ui',
        deepLinking: true,
        persistAuthorization: true,
        displayRequestDuration: true,
        filter: true,
        tryItOutEnabled: true,
      });
    };
  </script>
</body>
</html>`;
}

export { openApiSpec, getSwaggerUiHtml };
export default openApiSpec;
