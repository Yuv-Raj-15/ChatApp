const mongoose = require('mongoose');
const ids = [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }];

const userSchema = new mongoose.Schema({
  name: String,
  nameKey: String,     // lower-case name, unique
  email: String,
  emailKey: String,    // lower-case email, unique
  acceptedAt: Date,    // confirmed 18+ and accepted the terms at sign-up
  displayName: String,
  avatar: String,      // file id
  discoverable: { type: Boolean, default: false }, // listed in Explore only if chosen
  homeRegion: String,  // where the account was created, e.g. "Hyderabad"
  friends: ids,
  requests: ids,       // friend requests received
  blocked: ids,
  pinned: [String],    // chat rooms
  muted: [String],     // chat rooms
}, { autoIndex: false });

userSchema.index({ nameKey: 1 }, { unique: true });
userSchema.index({ emailKey: 1 }, { unique: true });
userSchema.index({ discoverable: 1, homeRegion: 1, _id: -1 });

module.exports = mongoose.model('User', userSchema);
