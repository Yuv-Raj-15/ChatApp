// Code shared by the routes and the socket.
const User = require('./models/userdb');
const Conversation = require('./models/conversation');
const Message = require('./models/message');

// Rate limit with a Redis counter. Returns true while within the limit.
async function allow(redis, key, max, seconds) {
  const [count] = await redis.multi()
    .incr(`limit:${key}`)
    .expire(`limit:${key}`, seconds, 'NX')
    .exec();
  return Number(count) <= max;
}

// An error whose message is safe to show to the user.
const fail = (message, status = 400) => Object.assign(new Error(message), { status, expose: true });

const validId = (id) => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id);
const roomOf = (a, b) => [a, b].sort().join('_');
const has = (list, id) => (list || []).some((x) => String(x) === id);
const isOnline = async (io, userId) => (await io.in(`user:${userId}`).fetchSockets()).length > 0;
const toUsers = (io, ids, event, data) => ids.forEach((id) => io.to(`user:${id}`).emit(event, data));

const publicUser = (u) => ({ id: String(u._id), name: u.name, displayName: u.displayName || u.name, avatar: u.avatar || null });
const publicMessage = (m) => ({
  id: String(m._id),
  room: m.room,
  sender: m.sender,
  text: m.deleted ? '' : m.text,
  file: !m.deleted && m.file?.id ? { id: m.file.id, name: m.file.name, image: m.file.image, size: m.file.size } : null,
  replyTo: !m.deleted && m.replyTo?.id ? { id: m.replyTo.id, sender: m.replyTo.sender, text: m.replyTo.text } : null,
  edited: Boolean(m.edited),
  deleted: Boolean(m.deleted),
  at: m.createdAt,
});

// Checks that the user belongs to the chat. Returns its members and details.
async function openRoom(myId, room) {
  if (typeof room !== 'string') throw fail('Chat not found', 404);
  if (room.startsWith('g_')) {
    const chat = await Conversation.findOne({ room, members: myId });
    if (!chat) throw fail('Chat not found', 404);
    return { room, group: true, public: Boolean(chat.public), chat, members: [...chat.members] };
  }
  const ids = room.split('_');
  if (ids.length !== 2 || !ids.every(validId) || !ids.includes(myId) || roomOf(...ids) !== room) {
    throw fail('Chat not found', 404);
  }
  const peerId = ids.find((id) => id !== myId) || myId;
  const peer = await User.findById(peerId);
  if (!peer) throw fail('User not found', 404);
  return { room, group: false, peer, members: [...new Set(ids)] };
}

// Direct messages need friendship and no block. Group members can always post.
async function checkCanPost(myId, info) {
  if (info.group || info.peer._id.toString() === myId) return;
  const me = await User.findById(myId);
  if (!me || has(me.blocked, String(info.peer._id)) || has(info.peer.blocked, myId)) {
    throw fail("You can't message this user", 403);
  }
  if (!has(me.friends, String(info.peer._id))) throw fail('Send a friend request first', 403);
}

async function replyPreview(room, id) {
  if (!validId(id)) return undefined;
  const m = await Message.findOne({ _id: id, room, deleted: { $ne: true } });
  return m ? { id, sender: m.sender, text: (m.text || m.file?.name || '').slice(0, 100) } : undefined;
}

// Saves a message, updates the chat list and sends it to every member.
async function postMessage(io, myId, info, { text = '', file, replyTo }) {
  const message = await Message.create({
    room: info.room, sender: myId, text, file, replyTo: await replyPreview(info.room, replyTo),
  });
  const inc = {};
  info.members.filter((id) => id !== myId).forEach((id) => { inc[`unread.${id}`] = 1; });
  const update = {
    $set: { lastText: (text || `📎 ${file.name}`).slice(0, 80), lastAt: message.createdAt },
    $setOnInsert: { members: info.members },
  };
  if (Object.keys(inc).length) update.$inc = inc;
  await Conversation.updateOne({ room: info.room }, update, { upsert: true });
  const out = publicMessage(message);
  // Members of a public group don't know each other, so send the name along.
  if (info.public) out.senderName = publicUser(await User.findById(myId)).displayName;
  toUsers(io, info.members, 'message:new', out);
  return message;
}

module.exports = {
  allow, fail, validId, roomOf, has, isOnline, toUsers,
  publicUser, publicMessage, openRoom, checkCanPost, postMessage,
};
