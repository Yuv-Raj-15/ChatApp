const express = require('express');
const File = require('./models/file');
const { allow, fail } = require('./helpers');

const MAX = 2 * 1024 * 1024;
const readBody = express.raw({ type: 'application/octet-stream', limit: MAX });

// Trust the file's first bytes, not the name or type sent by the browser.
function imageType(b) {
  if (b.subarray(0, 4).toString('hex') === '89504e47') return 'image/png';
  if (b.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (b.subarray(0, 4).toString() === 'GIF8') return 'image/gif';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

async function saveUpload(redis, req, room, { imageOnly = false } = {}) {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw fail('Choose a file');
  const type = imageType(req.body);
  if (imageOnly && !type) throw fail('Choose a PNG, JPG, GIF or WebP image');
  if (!await allow(redis, `upload:${req.myId}`, 20, 3600)) throw fail('Upload limit reached. Try later.', 429);
  const name = String(req.query.name || 'file').replace(/[^\p{L}\p{N} ._-]/gu, '_').slice(-100);
  return File.create({ owner: req.myId, room, name, type: type || 'application/octet-stream', data: req.body });
}

module.exports = { readBody, saveUpload };
