const mongoose = require('mongoose');

// Reuse one connection across serverless invocations (Vercel keeps warm instances alive).
// Without this, every cold start opens a new connection and requests that arrive
// before it finishes fail with 503.
let cached = global.__mongoose || (global.__mongoose = { conn: null, promise: null });

const connectDB = async () => {
  if (cached.conn && mongoose.connection.readyState === 1) {
    return cached.conn;
  }

  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI is not configured');
  }

  if (!cached.promise) {
    cached.promise = mongoose
      .connect(process.env.MONGO_URI, {
        maxPoolSize: 10,
        serverSelectionTimeoutMS: 8000,
        // Fail fast instead of silently queueing queries for 10s when disconnected
        bufferCommands: false,
      })
      .then((m) => {
        console.log(`MongoDB connected: ${m.connection.host}/${m.connection.name}`);
        return m;
      })
      .catch((error) => {
        cached.promise = null; // allow the next request to retry
        console.error('MongoDB connection error:', error.message);
        throw error;
      });
  }

  cached.conn = await cached.promise;
  return cached.conn;
};

// Express middleware: make sure the DB is connected before any /api handler runs
connectDB.ensureConnected = async (req, res, next) => {
  try {
    await connectDB();
    next();
  } catch (error) {
    res.status(503).json({ success: false, message: 'Database temporarily unavailable. Please try again shortly.' });
  }
};

module.exports = connectDB;
