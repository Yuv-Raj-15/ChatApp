// Chat list, groups, history, search, read receipts and file sharing.
const express = require('express');
const mongoose = require('mongoose');
const User = require('./models/userdb');
const Conversation = require('./models/conversation');
const Message = require('./models/message');
const File = require('./models/file');
const {
  fail, validId, roomOf, has, isOnline, toUsers, publicUser, publicMessage,
  openRoom, checkCanPost, postMessage,
} = require('./helpers');
const { readBody, saveUpload } = require('./uploads');

const PAGE = 30;
const MAX_GROUP = 20;

function chatRoutes({ redis, io }) {
  const router = express.Router();
  const inRoom = async (req, res, next) => {
    req.info = await openRoom(req.myId, req.params.room);
    next();
  };

  router.get('/chats', async (req, res) => {
    const found = await Conversation.find({ members: req.myId }).sort({ lastAt: -1 }).limit(200);
    const byRoom = new Map(found.map((c) => [c.room, c]));
    // Friends and "notes to myself" appear even before the first message.
    for (const id of [req.myId, ...req.me.friends.map(String)]) {
      const room = roomOf(req.myId, id);
      if (!byRoom.has(room)) byRoom.set(room, { room, members: [...new Set([req.myId, id])] });
    }
    const all = [...byRoom.values()];
    const users = await User.find({ _id: { $in: [...new Set(all.filter((c) => !c.public).flatMap((c) => c.members))] } });
    const userMap = new Map(users.map((u) => [String(u._id), u]));

    const chats = await Promise.all(all.map(async (c) => {
      const members = c.members.map((id) => userMap.get(id)).filter(Boolean);
      const chat = {
        room: c.room,
        group: Boolean(c.group),
        lastText: c.lastText || '',
        lastAt: c.lastAt || null,
        unread: c.unread?.[req.myId] || 0,
        readAt: c.readAt || {},
        deliveredAt: c.deliveredAt || {},
        pinned: req.me.pinned.includes(c.room),
        muted: req.me.muted.includes(c.room),
        members: members.map(publicUser),
      };
      if (c.public) {
        return { ...chat, name: c.name, admin: c.admin, public: true, category: c.category, memberCount: c.members.length, readAt: {}, deliveredAt: {} };
      }
      if (c.group) return { ...chat, name: c.name, admin: c.admin };
      const peerId = c.members.find((m) => m !== req.myId) || req.myId;
      const peer = userMap.get(peerId);
      if (!peer) return null;
      const self = peerId === req.myId;
      const blocked = has(req.me.blocked, peerId);
      const hidden = blocked || has(peer.blocked, req.myId) || !has(req.me.friends, peerId);
      return {
        ...chat,
        peerId,
        self,
        name: publicUser(peer).displayName,
        avatar: peer.avatar || null,
        friend: self || has(req.me.friends, peerId),
        blocked,
        online: !self && !hidden && await isOnline(io, peerId),
      };
    }));
    const time = (c) => new Date(c.lastAt || 0).getTime();
    res.json({ chats: chats.filter(Boolean).sort((a, b) => b.pinned - a.pinned || time(b) - time(a)) });
  });

  // ---------- Groups ----------
  async function checkFriends(req, ids) {
    if (!ids.every((id) => validId(id) && has(req.me.friends, id))) throw fail('You can only add friends');
  }

  router.post('/groups', async (req, res) => {
    const name = String(req.body?.name || '').trim();
    const picked = [...new Set(Array.isArray(req.body?.members) ? req.body.members : [])];
    if (!name || name.length > 40) throw fail('Group name must be 1-40 characters');
    if (!picked.length || picked.length >= MAX_GROUP) throw fail(`Pick 1-${MAX_GROUP - 1} friends`);
    await checkFriends(req, picked);
    const room = `g_${new mongoose.Types.ObjectId()}`;
    const members = [req.myId, ...picked];
    await Conversation.create({ room, group: true, name, admin: req.myId, members, lastAt: new Date() });
    toUsers(io, members, 'refresh', {});
    res.json({ room });
  });

  router.post('/chats/:room/members', inRoom, async (req, res) => {
    const { info } = req;
    if (!info.group || info.public || info.chat.admin !== req.myId) throw fail('Only the group admin can add people', 403);
    const id = req.body?.userId;
    await checkFriends(req, [id]);
    if (info.members.length >= MAX_GROUP) throw fail('The group is full');
    await Conversation.updateOne({ room: info.room }, { $addToSet: { members: id } });
    toUsers(io, [...info.members, id], 'refresh', {});
    res.json({ ok: true });
  });

  router.delete('/chats/:room/members/:id', inRoom, async (req, res) => {
    const { info } = req;
    const { id } = req.params;
    const leaving = id === req.myId;
    if (!info.group || !info.members.includes(id)) throw fail('Member not found', 404);
    if (!leaving && info.chat.admin !== req.myId) throw fail('Only the group admin can remove people', 403);
    const members = info.members.filter((m) => m !== id);
    if (!members.length && !info.public) {
      await Conversation.deleteOne({ room: info.room });
      await Message.deleteMany({ room: info.room });
      await File.deleteMany({ room: info.room });
    } else {
      // A public group is never handed to a random member.
      let { admin } = info.chat;
      if (admin === id) admin = info.public ? '' : members[0];
      const update = { $set: { members, admin } };
      if (info.public && !leaving) update.$addToSet = { banned: id };
      await Conversation.updateOne({ room: info.room }, update);
    }
    toUsers(io, info.members, 'refresh', {});
    res.json({ ok: true });
  });

  // ---------- Messages ----------
  router.get('/chats/:room/messages', inRoom, async (req, res) => {
    const filter = { room: req.info.room };
    if (validId(req.query.before)) filter._id = { $lt: new mongoose.Types.ObjectId(req.query.before) };
    const q = String(req.query.q || '').trim().slice(0, 50);
    if (q) {
      filter.text = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.deleted = { $ne: true };
    }
    const found = await Message.find(filter).sort({ _id: -1 }).limit(PAGE + 1);
    const messages = found.slice(0, PAGE).reverse().map(publicMessage);
    if (req.info.public) {
      const senders = await User.find({ _id: { $in: [...new Set(messages.map((m) => m.sender))] } });
      const names = new Map(senders.map((u) => [String(u._id), publicUser(u).displayName]));
      messages.forEach((m) => { m.senderName = names.get(m.sender); });
    }
    res.json({ messages, more: found.length > PAGE });
  });

  router.post('/chats/:room/read', inRoom, async (req, res) => {
    const { room, members } = req.info;
    const now = new Date();
    await Conversation.updateOne({ room }, {
      $set: { [`unread.${req.myId}`]: 0, [`readAt.${req.myId}`]: now, [`deliveredAt.${req.myId}`]: now },
    });
    // Public groups have no read receipts.
    toUsers(io, req.info.public ? [req.myId] : members, 'receipt', { room, userId: req.myId, readAt: now, deliveredAt: now });
    res.json({ ok: true });
  });

  router.put('/chats/:room/prefs', inRoom, async (req, res) => {
    for (const key of ['pinned', 'muted']) {
      if (typeof req.body?.[key] !== 'boolean') continue;
      const op = req.body[key] ? '$addToSet' : '$pull';
      await User.updateOne({ _id: req.me._id }, { [op]: { [key]: req.info.room } });
    }
    res.json({ ok: true });
  });

  // ---------- Files ----------
  router.post('/chats/:room/files', inRoom, async (req, res, next) => {
    await checkCanPost(req.myId, req.info);
    next();
  }, readBody, async (req, res) => {
    const file = await saveUpload(redis, req, req.info.room);
    await postMessage(io, req.myId, req.info, {
      file: { id: String(file._id), name: file.name, image: file.type.startsWith('image/'), size: req.body.length },
      replyTo: req.query.replyTo,
    });
    res.json({ ok: true });
  });

  router.get('/files/:id', async (req, res) => {
    const file = validId(req.params.id) && await File.findById(req.params.id);
    if (!file) throw fail('File not found', 404);
    if (file.room !== 'avatar') await openRoom(req.myId, file.room); // members only
    const inline = file.type.startsWith('image/');
    res.set({
      'Content-Type': file.type,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      'Cache-Control': 'private, max-age=3600',
    }).send(Buffer.from(file.data));
  });

  return router;
}

module.exports = { chatRoutes };
