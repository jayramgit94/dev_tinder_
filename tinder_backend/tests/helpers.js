const mongoose = require("mongoose");
const request = require("supertest");
const createApp = require("../src/createApp");

const clearDatabase = async () => {
  const { collections } = mongoose.connection;
  for (const key of Object.keys(collections)) {
    await collections[key].deleteMany({});
  }
};

const createTestAgent = () => {
  const app = createApp();
  return { app, agent: request.agent(app) };
};

const signupAndLogin = async (app, userData) => {
  const agent = request.agent(app);
  const signupRes = await agent.post("/signup").send(userData);
  const loginRes = await agent.post("/login").send({
    email: userData.email,
    password: userData.password,
  });
  return { agent, signupRes, loginRes };
};

module.exports = {
  clearDatabase,
  createTestAgent,
  signupAndLogin,
};
