const validator = require("validator");

const isSafeHttpUrl = (value) =>
  typeof value === "string" &&
  validator.isURL(value, { protocols: ["http", "https"], require_protocol: true });

const escapeRegex = (value = "") => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const validateSignupdata = (req) => {
  const { firstName, lastName, email, password } = req.body || {};
  if (!firstName || !email || !password) {
    throw new Error("first name, email and password are required");
  }
  if (
    typeof firstName !== "string" ||
    typeof email !== "string" ||
    typeof password !== "string" ||
    (lastName !== undefined && typeof lastName !== "string")
  ) {
    throw new Error("invalid input data type");
  }
  if (firstName.trim().length < 3 || firstName.trim().length > 30) {
    throw new Error("first name should be between 3 and 30 characters");
  }
  if (lastName && lastName.trim().length > 50) {
    throw new Error("last name should be between 1 and 50 characters");
  }
  if (!validator.isEmail(email)) {
    throw new Error("please provide a valid email address");
  }
  if (!validator.isStrongPassword(password)) {
    throw new Error("please enter a strong password");
  }
};

const URL_FIELDS = new Set(["photoUrl", "githubUrl", "linkedinUrl", "portfolioUrl", "calendlyUrl"]);

const validateEditProfileData = (req) => {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return false;
  }

  const allowedEditFields = [
    "firstName",
    "lastName",
    "skills",
    "about",
    "age",
    "gender",
    "city",
    "photoUrl",
    "onboardingComplete",
    "githubUrl",
    "linkedinUrl",
    "portfolioUrl",
    "calendlyUrl",
    "lookingFor",
    "readReceipts",
  ];

  const keys = Object.keys(req.body);
  if (!keys.every((field) => allowedEditFields.includes(field))) {
    return false;
  }

  for (const field of URL_FIELDS) {
    const val = req.body[field];
    if (val !== undefined && val !== null && val !== "") {
      if (typeof val !== "string" || !isSafeHttpUrl(val.trim())) {
        throw new Error(`${field} must be a valid http:// or https:// URL`);
      }
    }
  }

  if (req.body.skills !== undefined) {
    if (!Array.isArray(req.body.skills) || req.body.skills.length > 10) {
      throw new Error("skills must be an array of at most 10 items");
    }
    if (req.body.skills.some((s) => typeof s !== "string" || !s.trim() || s.trim().length > 40)) {
      throw new Error("each skill must be a non-empty string under 40 characters");
    }
  }

  if (req.body.lookingFor !== undefined) {
    if (!Array.isArray(req.body.lookingFor) || req.body.lookingFor.length > 10) {
      throw new Error("lookingFor must be an array of at most 10 items");
    }
    if (req.body.lookingFor.some((g) => typeof g !== "string" || !g.trim() || g.trim().length > 40)) {
      throw new Error("each lookingFor item must be a non-empty string");
    }
  }

  if (req.body.onboardingComplete !== undefined && typeof req.body.onboardingComplete !== "boolean") {
    throw new Error("onboardingComplete must be a boolean");
  }

  if (req.body.readReceipts !== undefined && typeof req.body.readReceipts !== "boolean") {
    throw new Error("readReceipts must be a boolean");
  }

  return true;
};

module.exports = {
  validateSignupdata,
  validateEditProfileData,
  isSafeHttpUrl,
  escapeRegex,
};