const mongoose = require('mongoose');

// Uploads are kept in MongoDB so no extra storage service is needed.
module.exports = mongoose.model('File', new mongoose.Schema({
  owner: String,
  room: String, // chat room, or "avatar"
  name: String,
  type: String,
  data: Buffer,
}));
