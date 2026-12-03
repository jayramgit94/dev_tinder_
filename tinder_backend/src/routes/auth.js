const express = require("express");
const authRouter = express.Router();
const { validateSignupdata } = require("../utils/validation");
const User = require("../models/user");
const bcrypt = require("bcrypt");

const DEMO_ACCOUNT = {
  firstName: "Demo",
  lastName: "User",
  email: "demo@example.com",
  password: "DemoUser123!",
  age: 24,
  gender: "male",
  city: "Mumbai",
  about: "Primary demo account for testing login and feed flow",
  skills: ["JavaScript", "React", "Node.js"],
  photoUrl: "https://randomuser.me/api/portraits/men/10.jpg",
  onboardingComplete: true,
};

const getCookieOptions = () => {
  const isProduction = process.env.NODE_ENV === "production";
  const sameSite = process.env.VERCEL ? "lax" : isProduction ? "none" : "lax";
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite,
  };
};

authRouter.post("/signup", async (req, res) => {
  try {
    validateSignupdata(req);
    const { firstName, lastName, email, password } = req.body;
    const normalizedEmail = email.trim().toLowerCase();

    const existingUser = await User.findOne({ email: normalizedEmail });
    if (existingUser) {
      return res.status(409).send("A user with this email already exists");
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const user = new User({
      firstName: firstName.trim(),
      lastName: lastName ? lastName.trim() : undefined,
      email: normalizedEmail,
      password: hashedPassword,
    });

    const savedUser = await user.save();
    const userObj = savedUser.toObject();
    delete userObj.password;

    return res.status(201).send({
      message: "User registered successfully",
      user: userObj,
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).send("A user with this email already exists");
    }

    if (
      err.name === "ValidationError" ||
      err.message === "first name, email and password are required" ||
      err.message === "invalid input data type" ||
      err.message.includes("first name should be between") ||
      err.message.includes("last name should be between") ||
      err.message.includes("please provide a valid email address") ||
      err.message.includes("please enter a strong password")
    ) {
      return res.status(400).send(err.message);
    }

    return res.status(500).send(`Internal Server Error: ${err.message}`);
  }
});

const loginHandler = async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (typeof email !== "string" || !email.trim() || typeof password !== "string" || !password) {
      return res.status(400).send("Email and password are required");
    }

    const normalizedEmail = email.trim().toLowerCase();
    let user = await User.findOne({ email: normalizedEmail });

    if (!user && normalizedEmail === DEMO_ACCOUNT.email) {
      const hashedPassword = await bcrypt.hash(DEMO_ACCOUNT.password, 10);
      try {
        user = await User.create({
          ...DEMO_ACCOUNT,
          password: hashedPassword,
        });
      } catch (createErr) {
        if (createErr.code === 11000) {
          user = await User.findOne({ email: normalizedEmail });
        } else {
          throw createErr;
        }
      }
    }

    if (user && normalizedEmail === DEMO_ACCOUNT.email && !user.onboardingComplete) {
      user.onboardingComplete = true;
      user.skills = user.skills?.length ? user.skills : DEMO_ACCOUNT.skills;
      await user.save();
    }

    if (!user) {
      return res.status(404).send("user not found");
    }
    const isPasswordMatch = await user.validatePassword(password);
    if (!isPasswordMatch) {
      return res.status(401).send("invalid credentials");
    }

    const token = await user.getJWT();

    res.cookie("token", token, {
      ...getCookieOptions(),
      expires: new Date(Date.now() + 10 * 60 * 60 * 1000),
    });

    const userObj = user.toObject({ getters: true, virtuals: false });
    delete userObj.password;

    return res.status(200).send({ user: userObj });
  } catch (err) {
    console.log("error in login", err);
    return res.status(500).send("Internal Server Error");
  }
};

authRouter.post(["/login", "/user/login", "/Login"], loginHandler);

authRouter.post("/logout", async (_req, res) => {
  res.cookie("token", null, {
    ...getCookieOptions(),
    expires: new Date(0),
  });
  return res.status(200).send("logout successful");
});

module.exports = authRouter;