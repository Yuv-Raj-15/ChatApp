const mongoose = require('mongoose');

module.exports = mongoose.model('Report', new mongoose.Schema({
  reporter: String,
  target: String,
  reason: String,
  createdAt: { type: Date, default: Date.now },
}));
