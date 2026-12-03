const express = require("express");
const { userAuth, invalidateAuthCache } = require("../middlewares/auth");
const { validateEditProfileData } = require("../utils/validation");
const User = require("../models/user");
const profileRouter = express.Router();

const DEFAULT_PHOTO_URL = "https://randomuser.me/api/portraits/lego/1.jpg";

profileRouter.get("/profile/view", userAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    const userObj = user.toObject ? user.toObject({ getters: true, virtuals: false }) : { ...user };
    delete userObj.password;

    return res.status(200).json(userObj);
  } catch {
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
});

profileRouter.patch("/profile/edit", userAuth, async (req, res) => {
  try {
    if (!validateEditProfileData(req)) {
      throw new Error("Invalid edit request");
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    Object.keys(req.body).forEach((key) => {
      const value = req.body[key];
      if (value === undefined) return;

      if (key === "skills" || key === "lookingFor") {
        user[key] = Array.from(new Set(value.map((item) => item.trim()).filter(Boolean)));
        return;
      }

      if (key === "photoUrl") {
        user.photoUrl = typeof value === "string" && value.trim() ? value.trim() : DEFAULT_PHOTO_URL;
        return;
      }

      if (key === "gender" || key === "age") {
        user[key] = value === "" || value === null ? undefined : value;
        return;
      }

      user[key] = typeof value === "string" ? value.trim() : value;
    });

    await user.save();
    invalidateAuthCache(user._id);
    const userObj = user.toObject({ getters: true, virtuals: false });
    delete userObj.password;

    return res.status(200).json({
      success: true,
      message: "Profile updated successfully",
      user: userObj,
    });
  } catch (err) {
    res.status(400).send(`Bad Request: ${err.message}`);
  }
});

module.exports = profileRouter;