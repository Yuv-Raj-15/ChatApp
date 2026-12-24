// Public groups: browse, create and join.
const express = require('express');
const mongoose = require('mongoose');
const Conversation = require('./models/conversation');
const CATEGORIES = require('./categories');
const { allow, fail, toUsers } = require('./helpers');

const PAGE = 24;
const MAX_MEMBERS = 500;
const MAX_JOINED = 50;

function publicGroupRoutes({ redis, io }) {
  const router = express.Router();

  router.get('/public-groups', async (req, res) => {
    if (!await allow(redis, `groups:${req.myId}`, 90, 60)) throw fail('Slow down', 429);
    const filter = { public: true };
    if (CATEGORIES.includes(req.query.category)) filter.category = req.query.category;
    const q = String(req.query.q || '').trim().toLowerCase().slice(0, 60);
    if (q) filter.nameKey = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const page = Math.min(Math.max(Math.trunc(Number(req.query.page)) || 0, 0), 500);
    const found = await Conversation.find(filter).sort({ name: 1 }).skip(page * PAGE).limit(PAGE + 1);
    res.json({
      categories: CATEGORIES,
      more: found.length > PAGE,
      groups: found.slice(0, PAGE).map((c) => ({
        room: c.room, name: c.name, category: c.category,
        count: c.members.length, joined: c.members.includes(req.myId),
      })),
    });
  });

  async function checkJoinLimit(myId) {
    if (await Conversation.countDocuments({ public: true, members: myId }) >= MAX_JOINED) {
      throw fail(`You can join up to ${MAX_JOINED} public groups`);
    }
  }

  router.post('/public-groups', async (req, res) => {
    const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
    const { category } = req.body || {};
    if (name.length < 3 || name.length > 60) throw fail('Group name must be 3-60 characters');
    if (!CATEGORIES.includes(category)) throw fail('Choose a category');
    const nameKey = name.toLowerCase();
    if (await Conversation.exists({ public: true, nameKey })) throw fail('A public group with this name already exists', 409);
    await checkJoinLimit(req.myId);
    if (!await allow(redis, `create-group:${req.myId}`, 3, 86400)) throw fail('You can create 3 public groups a day', 429);
    const room = `g_${new mongoose.Types.ObjectId()}`;
    await Conversation.create({
      room, group: true, public: true, category, name, nameKey,
      admin: req.myId, members: [req.myId], lastAt: new Date(),
    });
    toUsers(io, [req.myId], 'refresh', {});
    res.json({ room });
  });

  router.post('/public-groups/:room/join', async (req, res) => {
    const chat = await Conversation.findOne({ room: String(req.params.room), public: true });
    if (!chat) throw fail('Group not found', 404);
    if (chat.banned.includes(req.myId)) throw fail('You were removed from this group', 403);
    if (!chat.members.includes(req.myId)) {
      if (chat.members.length >= MAX_MEMBERS) throw fail('This group is full');
      await checkJoinLimit(req.myId);
      await Conversation.updateOne({ room: chat.room }, { $addToSet: { members: req.myId } });
      toUsers(io, [req.myId], 'refresh', {});
    }
    res.json({ ok: true });
  });

  return router;
}

module.exports = { publicGroupRoutes };
