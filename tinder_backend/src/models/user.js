const mongoose = require("mongoose");
const validator = require("validator");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");

const isSafeHttpUrl = (value) =>
  validator.isURL(value, { protocols: ["http", "https"], require_protocol: true });

const optionalHttpUrl = {
  type: String,
  default: "",
  trim: true,
  maxlength: 500,
  validate(value) {
    if (value && !isSafeHttpUrl(value)) {
      throw new Error("URL must use http:// or https://");
    }
  },
};

const userSchema = new mongoose.Schema({
  firstName:{
    type: String,
    required: true,
    trim: true,
    minlength: 3,
    maxlength: 30,
    index:true,
  },
  lastName:{
    type: String,
    trim: true,
    maxlength: 50,
  },
  email:{
      type: String,
      required:true,
      unique:true,
      lowercase:true,
      trim:true,
      validate(value){
        if(!validator.isEmail(value)){
          throw new Error("invalid email address");
        }
    }},
  skills:{
      type: [String],
      validate(value)
      {
        if(value.length > 10){
          throw new Error("skills should be less than 10");
        }
      }
  },about:{
      type: String,
      default:"Hey there! I am using DevTinder.",
      maxlength: 1000,
    },
  password:{
      type: String,
      required:true,
      minlength: 6,
      trim:true,
      validate(value){
        if(!validator.isStrongPassword(value)){
          throw new Error("please enter a strong password");
        }
    },
  },
  age: {
    type: Number,
    min: 18,
    max: 100,
  },
  gender: {
    type: String,
    validate(value) {
      if (value !== undefined && !["male", "female", "other"].includes(value)) {
        throw new Error("gender must be male, female or other");
      }
    },
  },
  city: {
    type: String,
    trim: true,
    maxlength: 100,
  },
  photoUrl: {
    type: String,
    default: "https://randomuser.me/api/portraits/lego/1.jpg",
    trim: true,
    maxlength: 500,
    validate(value) {
      if (!isSafeHttpUrl(value)) {
        throw new Error("invalid url");
      }
    },
  },
  onboardingComplete: {
    type: Boolean,
    default: false,
  },
  githubUrl: optionalHttpUrl,
  linkedinUrl: optionalHttpUrl,
  portfolioUrl: optionalHttpUrl,
  calendlyUrl: optionalHttpUrl,
  lookingFor: { type: [String], default: [] },
  readReceipts: { type: Boolean, default: true },
  blockedUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
  lastSuperConnectAt: { type: Date, default: null },
  isOnline:{
    type: Boolean,
    default: false,
  },
  lastOnline:{
    type: Date,
    default: Date.now,
  },
}, {
  timestamps: true,
});

userSchema.index({ onboardingComplete: 1, _id: 1 });
userSchema.index({ onboardingComplete: 1, city: 1 });
userSchema.index({ onboardingComplete: 1, skills: 1 });
userSchema.index({ blockedUsers: 1 });

userSchema.methods.getJWT = function(){
  const user = this;
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    throw new Error("JWT_SECRET is not set");
  }
  const token = jwt.sign(
        { userId: user._id.toString(), email: user.email },
        jwtSecret,
        { expiresIn: "10h" },
      );
  return token;
}

userSchema.methods.validatePassword = async function (passwordInputByUser) {
  const user = this;
  const passwordHash = user.password;
  const isPasswordMatch = await bcrypt.compare(passwordInputByUser, passwordHash);
  return isPasswordMatch;
  
}

const User = mongoose.model("User", userSchema);

module.exports = User;