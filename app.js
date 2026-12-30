import 'dotenv/config';

import http from 'node:http';
import { pathToFileURL } from 'node:url';
import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import { Server } from 'socket.io';

import { connectDB, seedDefaultRoom } from './config/db.js';
import { openApiSpec, getSwaggerUiHtml } from './config/swagger.js';
import authRoutes from './routes/authRoutes.js';
import roomRoutes from './routes/roomRoutes.js';
import userRoutes from './routes/userRoutes.js';
import initializeChatSocket from './utils/chatSocket.js';
import { UPLOADS_DIR } from './utils/mediaUpload.js';

const app = express();
const server = http.createServer(app);

// Resolve allowed CORS origins from CLIENT_URL (supports comma-separated list)
function getAllowedOrigins() {
  const raw = process.env.CLIENT_URL || 'http://localhost:5173';
  const origins = raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (origins.includes('*')) {
    return '*';
  }
  return origins.length === 1 ? origins[0] : origins;
}

const allowedOrigins = getAllowedOrigins();
const corsOptions = {
  origin: allowedOrigins,
  credentials: allowedOrigins !== '*',
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};

// Socket.io instance
const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
    credentials: allowedOrigins !== '*',
    methods: ['GET', 'POST'],
  },
});

// Express middleware
app.set('io', io);
app.use(cors(corsOptions));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Serve locally uploaded chat media safely when Cloudinary is not configured
app.use(
  '/uploads',
  (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  },
  express.static(UPLOADS_DIR, { maxAge: '7d', dotfiles: 'ignore' })
);

// Health check endpoint
app.get('/api/health', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

// Interactive Swagger / OpenAPI 3.0 Documentation
app.get('/api-docs.json', (_req, res) => {
  res.status(200).json(openApiSpec);
});
app.get('/api-docs', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.status(200).send(getSwaggerUiHtml());
});

// API routes
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/rooms', roomRoutes);
app.use('/api/v1/users', userRoutes);

// 404 handler for unknown routes
app.use((req, res) => {
  res.status(404).json({ message: `Route not found: ${req.method} ${req.originalUrl}` });
});

// Centralized error-handling middleware
app.use((err, _req, res, _next) => {
  // Handle invalid JSON bodies
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ message: 'Invalid JSON payload.' });
  }

  // Handle Mongoose validation errors
  if (err && err.name === 'ValidationError') {
    const messages = Object.values(err.errors || {}).map((e) => e.message);
    return res.status(400).json({ message: messages.join(' ') || 'Validation failed.' });
  }

  // Handle Mongoose invalid ObjectId cast errors
  if (err && err.name === 'CastError') {
    return res.status(400).json({ message: `Invalid ${err.path}: ${err.value}` });
  }

  // Handle MongoDB duplicate key errors
  if (err && err.code === 11000) {
    return res.status(409).json({ message: 'Duplicate resource conflict.' });
  }

  const statusCode = err.statusCode || err.status || 500;
  if (statusCode >= 500) {
    console.error('Unhandled server error:', err);
  }

  return res.status(statusCode).json({
    message:
      statusCode >= 500 && process.env.NODE_ENV === 'production'
        ? 'Internal server error.'
        : err.message || 'Internal server error.',
  });
});

// Initialize Socket.io auth and chat handlers
initializeChatSocket(io);

const PORT = Number.parseInt(process.env.PORT, 10) || 5000;

async function startServer() {
  try {
    await connectDB();
    await seedDefaultRoom();

    await new Promise((resolve) => {
      server.listen(PORT, () => {
        console.log(`BoomChat backend server listening on port ${PORT}`);
        console.log(`Swagger API Docs available at http://localhost:${PORT}/api-docs`);
        resolve();
      });
    });

    return server;
  } catch (err) {
    console.error('Failed to start BoomChat backend server:', err.message);
    process.exit(1);
  }
}

function setupGracefulShutdown() {
  const shutdown = async (signal) => {
    console.log(`\nReceived ${signal}. Closing server gracefully...`);
    io.close();
    server.close(async () => {
      try {
        await mongoose.connection.close(false);
      } catch (_err) {
        // Ignore close errors during shutdown
      }
      process.exit(0);
    });

    // Force exit if shutdown hangs
    setTimeout(() => process.exit(1), 10000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

const isDirectRun =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  setupGracefulShutdown();
  startServer();
}

export { app, server, io, startServer };
