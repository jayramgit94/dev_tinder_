import { beforeAll, afterAll } from "vitest";
import { createRequire } from "module";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "devtinder-vitest-secret";

const require = createRequire(import.meta.url);
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongoServer.getUri();
  global.mongoose = { conn: null, promise: null };
  await mongoose.connect(process.env.MONGO_URI);
  global.mongoose.conn = mongoose;
  global.mongoose.promise = Promise.resolve(mongoose);
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) {
    await mongoServer.stop();
  }
});
