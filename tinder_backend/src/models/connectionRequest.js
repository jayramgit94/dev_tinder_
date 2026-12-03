const mongoose = require("mongoose");

const buildPairKey = (userAId, userBId) =>
  [userAId.toString(), userBId.toString()].sort().join(":");

const connectionRequestSchema = new mongoose.Schema(
  {
    fromUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    toUserId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      ref: "User",
    },
    pairKey: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      required: true,
      enum: {
        values: ["ignore", "interested", "accepted", "rejected"],
        message: `{VALUE} is incorrect status type`,
      },
    },
  },
  {
    timestamps: true,
  },
);

connectionRequestSchema.index(
  { pairKey: 1 },
  { unique: true, partialFilterExpression: { pairKey: { $type: "string" } } },
);
connectionRequestSchema.index({ fromUserId: 1, toUserId: 1 });
connectionRequestSchema.index({ toUserId: 1, status: 1 });
connectionRequestSchema.index({ fromUserId: 1, status: 1 });

connectionRequestSchema.pre("validate", function () {
  if (this.fromUserId && this.toUserId) {
    if (this.fromUserId.toString() === this.toUserId.toString()) {
      throw new Error("You cannot send a connection request to yourself");
    }
    this.pairKey = buildPairKey(this.fromUserId, this.toUserId);
  }
});

connectionRequestSchema.pre("insertMany", function (docs) {
  if (Array.isArray(docs)) {
    for (const doc of docs) {
      if (doc.fromUserId && doc.toUserId && !doc.pairKey) {
        doc.pairKey = buildPairKey(doc.fromUserId, doc.toUserId);
      }
    }
  }
});

const ConnectionRequestModel = mongoose.model(
  "ConnectionRequest",
  connectionRequestSchema,
);

module.exports = ConnectionRequestModel;
module.exports.buildPairKey = buildPairKey;
