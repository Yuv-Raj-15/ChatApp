const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema({
  room: { type: String, required: true },
  sender: { type: String, required: true },
  text: { type: String, default: '' },
  file: { id: String, name: String, image: Boolean, size: Number },
  replyTo: { id: String, sender: String, text: String },
  edited: Boolean,
  deleted: Boolean,
  createdAt: { type: Date, default: Date.now },
}, { autoIndex: false });

messageSchema.index({ room: 1, _id: -1 });

module.exports = mongoose.model('Message', messageSchema);
