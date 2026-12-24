const mongoose = require('mongoose');

const conversationSchema = new mongoose.Schema({
  room: { type: String, required: true }, // "userA_userB" or "g_<id>" for groups
  members: [String],
  group: Boolean,
  public: Boolean,   // anyone can find and join
  category: String,  // public groups only
  nameKey: String,   // lower-case public group name, to avoid duplicates
  banned: [String],  // removed from a public group
  name: String,   // group name
  admin: String,  // group admin user id
  lastText: String,
  lastAt: Date,
  unread: { type: mongoose.Schema.Types.Mixed, default: {} },      // userId -> count
  readAt: { type: mongoose.Schema.Types.Mixed, default: {} },      // userId -> date
  deliveredAt: { type: mongoose.Schema.Types.Mixed, default: {} }, // userId -> date
}, { autoIndex: false, minimize: false });

conversationSchema.index({ room: 1 }, { unique: true });
conversationSchema.index({ members: 1 });
conversationSchema.index({ public: 1, category: 1, name: 1 });

module.exports = mongoose.model('Conversation', conversationSchema);
