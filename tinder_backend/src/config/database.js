const mongoose = require("mongoose");

let cached = global.mongoose;

if (!cached) {
  cached = global.mongoose = { conn: null, promise: null };
}

const connectDB = async () => {
  const mongoUri = process.env.MONGO_URI;

  if (!mongoUri) {
    throw new Error("MONGO_URI is not set");
  }

  if (cached.conn && mongoose.connection.readyState === 1) {
    return cached.conn;
  }

  if (!cached.promise) {
    const maxPoolSize = parseInt(process.env.MONGO_POOL_SIZE || "250", 10);
    const minPoolSize = parseInt(process.env.MONGO_MIN_POOL_SIZE || "10", 10);
    cached.promise = mongoose
      .connect(mongoUri, {
        maxPoolSize,
        minPoolSize,
        maxIdleTimeMS: 30000,
        serverSelectionTimeoutMS: 10000,
      })
      .then((connection) => {
        console.log("MongoDB Connected Successfully");
        return connection;
      })
      .catch((err) => {
        cached.promise = null;
        cached.conn = null;
        throw err;
      });
  }

  cached.conn = await cached.promise;
  return cached.conn;
};

module.exports = connectDB;
