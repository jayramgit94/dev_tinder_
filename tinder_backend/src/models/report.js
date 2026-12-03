const mongoose = require("mongoose");

const reportSchema = new mongoose.Schema(
  {
    reporterId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    reportedId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    reason: { type: String, required: true, maxlength: 500 },
  },
  { timestamps: true },
);

reportSchema.index({ reportedId: 1, createdAt: -1 });
reportSchema.index({ reporterId: 1, reportedId: 1 });

module.exports = mongoose.model("Report", reportSchema);
