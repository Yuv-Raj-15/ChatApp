// My profile, friends, blocking, reporting and account deletion.
const express = require('express');
const User = require('./models/userdb');
const Conversation = require('./models/conversation');
const Message = require('./models/message');
const File = require('./models/file');
const Report = require('./models/report');
const { allow, fail, validId, has, toUsers, publicUser } = require('./helpers');
const { readBody, saveUpload } = require('./uploads');

function peopleRoutes({ redis, io }) {
  const router = express.Router();
  const refresh = (...ids) => toUsers(io, ids, 'refresh', {});

  router.param('peer', async (req, res, next, id) => {
    const peer = validId(id) && await User.findById(id);
    if (!peer) return next(fail('User not found', 404));
    req.peer = peer;
    req.peerId = String(peer._id);
    next();
  });
  const notMe = (req) => { if (req.peerId === req.myId) throw fail('That is your own account'); };

  router.get('/me', async (req, res) => {
    const requests = await User.find({ _id: { $in: req.me.requests } });
    const friends = await User.find({ _id: { $in: req.me.friends } });
    res.json({ ...publicUser(req.me), discoverable: req.me.discoverable, blockedIds: req.me.blocked.map(String), requests: requests.map(publicUser), friends: friends.map(publicUser) });
  });

  router.patch('/me', async (req, res) => {
    if (typeof req.body?.discoverable === 'boolean') {
      await User.updateOne({ _id: req.me._id }, { $set: { discoverable: req.body.discoverable } });
      return res.json({ ok: true });
    }
    const displayName = String(req.body?.displayName || '').trim();
    if (!displayName || displayName.length > 30) throw fail('Name must be 1-30 characters');
    await User.updateOne({ _id: req.me._id }, { $set: { displayName } });
    refresh(req.myId, ...req.me.friends.map(String));
    res.json({ ok: true });
  });

  router.put('/me/avatar', readBody, async (req, res) => {
    const file = await saveUpload(redis, req, 'avatar', { imageOnly: true });
    await User.updateOne({ _id: req.me._id }, { $set: { avatar: String(file._id) } });
    await File.deleteMany({ owner: req.myId, room: 'avatar', _id: { $ne: file._id } });
    refresh(req.myId, ...req.me.friends.map(String));
    res.json({ ok: true });
  });

  // People who chose to appear here. My region comes first, then everyone else.
  router.get('/explore', async (req, res) => {
    if (!await allow(redis, `explore:${req.myId}`, 60, 60)) throw fail('Slow down', 429);
    const size = 20;
    const page = Math.min(Math.max(Math.trunc(Number(req.query.page)) || 0, 0), 500);
    const filter = {
      discoverable: true,
      _id: { $nin: [req.me._id, ...req.me.friends, ...req.me.blocked] },
      blocked: { $ne: req.me._id },
    };
    const mine = req.me.homeRegion || null;
    const near = { ...filter, homeRegion: mine };
    const nearCount = await User.countDocuments(near);
    const skip = page * size;
    // Ask for one extra to know whether there is another page.
    const users = skip < nearCount
      ? await User.find(near).sort({ _id: -1 }).skip(skip).limit(size + 1)
      : [];
    if (users.length <= size) {
      users.push(...await User.find({ ...filter, homeRegion: { $ne: mine } })
        .sort({ _id: -1 }).skip(Math.max(skip - nearCount, 0)).limit(size + 1 - users.length));
    }
    res.json({
      more: users.length > size,
      users: users.slice(0, size).map((u) => ({
        ...publicUser(u),
        region: u.homeRegion || '',
        relation: has(req.me.requests, String(u._id)) ? 'received' : has(u.requests, req.myId) ? 'sent' : 'none',
      })),
    });
  });

  router.get('/users', async (req, res) => {
    if (!await allow(redis, `search:${req.myId}`, 60, 60)) throw fail('Slow down', 429);
    const q = String(req.query.q || '').trim().toLowerCase().slice(0, 20);
    if (!q) return res.json({ users: [] });
    const prefix = new RegExp('^' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const users = await User.find({ nameKey: prefix, _id: { $ne: req.me._id } }).limit(10);
    res.json({
      users: users.map((u) => {
        const id = String(u._id);
        const relation = has(req.me.friends, id) ? 'friend'
          : has(req.me.requests, id) ? 'received'
          : has(u.requests, req.myId) ? 'sent' : 'none';
        return { ...publicUser(u), relation, blocked: has(req.me.blocked, id) };
      }),
    });
  });

  async function becomeFriends(a, b) {
    await User.updateOne({ _id: a }, { $addToSet: { friends: b }, $pull: { requests: b } });
    await User.updateOne({ _id: b }, { $addToSet: { friends: a }, $pull: { requests: a } });
  }

  router.post('/users/:peer/request', async (req, res) => {
    notMe(req);
    if (has(req.me.blocked, req.peerId)) throw fail('Unblock this user first');
    if (!await allow(redis, `friend:${req.myId}`, 30, 86400)) throw fail('Request limit reached for today', 429);
    // Say "ok" even if they blocked us, so blocking stays private.
    if (!has(req.peer.blocked, req.myId) && !has(req.me.friends, req.peerId)) {
      if (has(req.me.requests, req.peerId)) await becomeFriends(req.myId, req.peerId);
      else await User.updateOne({ _id: req.peerId }, { $addToSet: { requests: req.me._id } });
      refresh(req.myId, req.peerId);
    }
    res.json({ ok: true });
  });

  router.post('/users/:peer/accept', async (req, res) => {
    if (!has(req.me.requests, req.peerId)) throw fail('No request from this user');
    await becomeFriends(req.myId, req.peerId);
    refresh(req.myId, req.peerId);
    res.json({ ok: true });
  });

  router.post('/users/:peer/decline', async (req, res) => {
    await User.updateOne({ _id: req.me._id }, { $pull: { requests: req.peer._id } });
    refresh(req.myId);
    res.json({ ok: true });
  });

  async function unfriend(a, b) {
    await User.updateOne({ _id: a }, { $pull: { friends: b, requests: b } });
    await User.updateOne({ _id: b }, { $pull: { friends: a, requests: a } });
  }

  router.delete('/users/:peer/friend', async (req, res) => {
    await unfriend(req.myId, req.peerId);
    refresh(req.myId, req.peerId);
    res.json({ ok: true });
  });

  router.put('/users/:peer/block', async (req, res) => {
    notMe(req);
    await User.updateOne({ _id: req.me._id }, { $addToSet: { blocked: req.peer._id }, $pull: { requests: req.peer._id } });
    await User.updateOne({ _id: req.peerId }, { $pull: { requests: req.me._id } });
    refresh(req.myId, req.peerId);
    res.json({ ok: true });
  });

  router.delete('/users/:peer/block', async (req, res) => {
    await User.updateOne({ _id: req.me._id }, { $pull: { blocked: req.peer._id } });
    refresh(req.myId, req.peerId);
    res.json({ ok: true });
  });

  router.post('/users/:peer/report', async (req, res) => {
    const reason = String(req.body?.reason || '').trim().slice(0, 500);
    if (!reason) throw fail('Tell us what happened');
    if (!await allow(redis, `report:${req.myId}`, 10, 86400)) throw fail('Report limit reached for today', 429);
    await Report.create({ reporter: req.myId, target: req.peerId, reason });
    res.json({ ok: true });
  });

  // Permanently deletes the account, its direct chats, its messages and its files.
  router.delete('/me', async (req, res) => {
    if (req.body?.name !== req.me.name) throw fail('Username does not match');
    const chats = await Conversation.find({ members: req.myId });
    const directRooms = chats.filter((c) => !c.group).map((c) => c.room);
    await Message.deleteMany({ $or: [{ room: { $in: directRooms } }, { sender: req.myId }] });
    await File.deleteMany({ $or: [{ room: { $in: directRooms } }, { owner: req.myId }] });
    await Conversation.deleteMany({ room: { $in: directRooms } });
    await Message.updateMany({ 'replyTo.sender': req.myId }, { $set: { 'replyTo.text': 'Message deleted' } });

    for (const group of chats.filter((c) => c.group)) {
      const members = group.members.filter((m) => m !== req.myId);
      if (!members.length && !group.public) await Conversation.deleteOne({ room: group.room });
      else {
        const admin = group.admin !== req.myId ? group.admin : group.public ? '' : members[0];
        await Conversation.updateOne({ room: group.room }, { $set: { members, admin, lastText: '' } });
      }
    }
    const id = req.me._id;
    await User.updateMany({}, { $pull: { friends: id, requests: id, blocked: id } });
    await User.deleteOne({ _id: id });

    refresh(...new Set(chats.flatMap((c) => c.members).filter((m) => m !== req.myId)));
    req.session.destroy(() => {
      io.in(`user:${req.myId}`).disconnectSockets(true);
      res.clearCookie('sid').json({ ok: true });
    });
  });

  return router;
}

module.exports = { peopleRoutes };
