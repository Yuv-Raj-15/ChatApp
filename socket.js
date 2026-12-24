// Live events: messages, edits, typing, delivery receipts and online status.
const User = require('./models/userdb');
const Conversation = require('./models/conversation');
const Message = require('./models/message');
const File = require('./models/file');
const {
  allow, fail, validId, has, isOnline, toUsers, publicMessage, publicUser,
  openRoom, checkCanPost, postMessage,
} = require('./helpers');

const MAX_LENGTH = 2000;
const cleanText = (value) => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw fail('Invalid message');
  if (text.length > MAX_LENGTH) throw fail(`Limit is ${MAX_LENGTH} characters`);
  return text;
};

// Tell friends (except blocked ones) whether this user is online.
async function sharePresence(io, userId) {
  const me = await User.findById(userId);
  if (!me) return;
  const friends = await User.find({ _id: { $in: me.friends } });
  const online = await isOnline(io, userId);
  const ids = friends
    .filter((f) => !has(me.blocked, String(f._id)) && !has(f.blocked, userId))
    .map((f) => String(f._id));
  toUsers(io, ids, 'presence', { id: userId, online });
}

// Mark everything sent to this user as delivered.
async function markDelivered(io, userId, rooms) {
  const now = new Date();
  for (const chat of await Conversation.find(rooms ? { room: { $in: rooms }, members: userId, public: { $ne: true } } : { members: userId, public: { $ne: true } })) {
    await Conversation.updateOne({ room: chat.room }, { $set: { [`deliveredAt.${userId}`]: now } });
    toUsers(io, chat.members, 'receipt', { room: chat.room, userId, deliveredAt: now });
  }
}

// Keep the chat list preview correct after an edit or delete.
async function updatePreview(room) {
  const last = await Message.findOne({ room }).sort({ _id: -1 });
  if (!last) return;
  const lastText = last.deleted ? 'Message deleted' : (last.text || `📎 ${last.file?.name}`).slice(0, 80);
  await Conversation.updateOne({ room }, { $set: { lastText } });
}

function setupSocket(io, { redis, sessionMiddleware }) {
  io.engine.use(sessionMiddleware);
  io.use((socket, next) => {
    if (!socket.request.session?.userId) return next(new Error('unauthorized'));
    next();
  });

  io.on('connection', (socket) => {
    const myId = socket.request.session.userId;
    socket.join([`user:${myId}`, `session:${socket.request.sessionID}`]);
    const background = (promise) => promise.catch((e) => console.error('socket task failed', e));
    background(sharePresence(io, myId));
    background(markDelivered(io, myId));
    socket.on('disconnect', () => background(sharePresence(io, myId)));

    // Every action checks the session and rate limit, and reports errors to the sender.
    const on = (event, max, handler) => socket.on(event, async (data, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        // Sessions can expire or be destroyed while a socket stays open.
        if (!await redis.exists(`sess:${socket.request.sessionID}`)) {
          reply({ error: 'Please log in again' });
          return socket.disconnect(true);
        }
        if (!await allow(redis, `${event}:${myId}`, max, 10)) throw fail('Too fast. Wait a moment.');
        await handler(data || {});
        reply({ ok: true });
      } catch (e) {
        if (!e.expose) console.error(event, e);
        reply({ error: e.expose ? e.message : 'Something went wrong' });
      }
    });

    on('message:send', 20, async ({ room, text, replyTo }) => {
      const info = await openRoom(myId, room);
      await checkCanPost(myId, info);
      await postMessage(io, myId, info, { text: cleanText(text), replyTo });
    });

    // A public group's admin may also delete other people's messages.
    async function ownMessage(id, { adminToo = false } = {}) {
      const message = validId(id) && await Message.findById(id);
      if (!message || message.deleted) throw fail('Message not found');
      const info = await openRoom(myId, message.room);
      const moderating = adminToo && info.public && info.chat.admin === myId;
      if (message.sender !== myId && !moderating) throw fail('Message not found');
      return { message, info };
    }

    async function publish(info, message) {
      await updatePreview(info.room);
      // Quotes of this message must not keep showing the old or deleted text.
      const id = String(message._id);
      const quote = message.deleted ? 'Message deleted' : (message.text || message.file?.name || '').slice(0, 100);
      await Message.updateMany({ 'replyTo.id': id }, { $set: { 'replyTo.text': quote } });
      const replies = await Message.find({ 'replyTo.id': id });
      for (const m of [message, ...replies]) toUsers(io, info.members, 'message:update', publicMessage(m));
    }

    on('message:edit', 20, async ({ id, text }) => {
      const { message, info } = await ownMessage(id);
      await checkCanPost(myId, info);
      message.text = cleanText(text);
      message.edited = true;
      await message.save();
      await publish(info, message);
    });

    on('message:delete', 20, async ({ id }) => {
      const { message, info } = await ownMessage(id, { adminToo: true });
      if (message.file?.id) await File.deleteOne({ _id: message.file.id });
      message.set({ deleted: true, text: '', file: undefined, replyTo: undefined });
      await message.save();
      await publish(info, message);
    });

    on('typing', 10, async ({ room }) => {
      const info = await openRoom(myId, room);
      await checkCanPost(myId, info);
      const me = await User.findById(myId);
      const others = info.members.filter((id) => id !== myId);
      toUsers(io, others, 'typing', { room, from: myId, name: publicUser(me).displayName });
    });

    on('delivered', 60, async ({ room }) => {
      if (typeof room === 'string') await markDelivered(io, myId, [room]);
    });
  });
}

module.exports = { setupSocket };
