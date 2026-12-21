require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const crypto = require('crypto');
const session = require('express-session');
const RedisStore = require('connect-redis').default;
const { createClient } = require('redis');
const User = require('./models/userdb');
const Chat = require('./models/chatdb');
const Userdata = require('./models/userdata');
const figlet = require('figlet');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
mongoose.connect(process.env.MONGO_URL)
  .then(() => console.log("MongoDB Connected"))
  .catch(err => console.log(err));

// ---------- Redis + sessions ----------
const redis = createClient({ url: process.env.REDIS_URL });
redis.on('error', e => console.log('Redis error', e));
redis.connect().then(() => console.log('Redis Connected'));

const sessionMiddleware = session({
  store: new RedisStore({ client: redis, prefix: 'sess:' }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, maxAge: 7 * 24 * 3600 * 1000 }
});

app.set("view engine", "ejs");
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static("public"));
app.use(sessionMiddleware);

// ---------- Email (Gmail) ----------
const nodemailer = require('nodemailer');
const mailer = nodemailer.createTransport({
  service: 'gmail',
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS }
});

async function sendOtpEmail(name, email, otp) {
  await mailer.sendMail({
    from: `"Let's Chat" <${process.env.EMAIL_USER}>`,
    to: email,
    subject: "Your OTP for Let's Chat",
    text: `Hi ${name}, your OTP is ${otp}. It expires in 5 minutes.`
  });
}

function requireLogin(req, res, next) {
  if (!req.session.userId) return res.redirect('/');
  next();
}

// ---------- Routes ----------
app.get("/", (req, res) => {
  if (req.session.userId) return res.redirect('/chats');
  figlet("Welcome", (err, data) => {
    figlet("Let's Chat", (err2, data2) => {
      let txt = data + "\n" + data2;
      res.render("home.ejs", { txt });
    });
  });
});

app.get('/search-user', async (req, res) => {
  try {
    const name = String(req.query.name || '');
    const user = await User.findOne({ name });
    res.json({ exists: !!user });
  } catch (e) {
    console.log(e);
    res.status(500).json({ exists: false });
  }
});

app.post('/send-otp', async (req, res) => {
  try {
    const userName = String(req.body.userName || '').trim();
    if (!userName) return res.status(400).json({ error: 'username required' });

    // rate limit: 1 OTP request per 30 seconds per username
    const wait = await redis.get(`otp-wait:${userName}`);
    if (wait) return res.status(429).json({ error: 'Wait before requesting again' });

    const existing = await User.findOne({ name: userName });
    const email = existing ? existing.email : String(req.body.email || '').trim();
    if (!email) return res.status(400).json({ error: 'email required' });

    const otp = crypto.randomInt(100000, 1000000).toString();
    await redis.set(`otp:${userName}`, JSON.stringify({ otp, email }), { EX: 300 });
    await redis.set(`otp-wait:${userName}`, '1', { EX: 30 });
    await redis.del(`otp-tries:${userName}`);

    await sendOtpEmail(userName, email, otp);
    res.json({ ok: true });
  } catch (e) {
    console.log(e);
    res.status(500).json({ error: 'Could not send OTP' });
  }
});

app.post('/verify-otp', async (req, res) => {
  try {
    const userName = String(req.body.userName || '').trim();
    const otp = String(req.body.otp || '');

    const tries = await redis.incr(`otp-tries:${userName}`);
    await redis.expire(`otp-tries:${userName}`, 300);
    if (tries > 5) return res.status(429).json({ error: 'Too many attempts' });

    const raw = await redis.get(`otp:${userName}`);
    if (!raw) return res.status(401).json({ error: 'OTP expired' });
    const data = JSON.parse(raw);
    if (data.otp !== otp) return res.status(401).json({ error: 'Wrong OTP' });

    await redis.del(`otp:${userName}`);

    let user = await User.findOne({ name: userName });
    if (!user) {
      user = await User.create({ name: userName, email: data.email });
      await Userdata.create({ name: userName, friends: [] });
    }
    req.session.userId = user._id.toString();
    req.session.userName = user.name;
    res.json({ ok: true });
  } catch (e) {
    console.log(e);
    res.status(500).json({ error: 'Verification failed' });
  }
});

app.get('/chats', requireLogin, async (req, res) => {
  try {
    const me = await User.findById(req.session.userId);
    if (!me) return req.session.destroy(() => res.redirect('/'));
    const allfUser = await Userdata.findOne({ name: me.name });
    res.render("chatsec.ejs", { allfUser, me });
  } catch (e) {
    console.log(e);
    res.status(500).send('Error');
  }
});

app.post("/p2p", requireLogin, async (req, res) => {
  try {
    const user1 = req.session.userId;          // from session, not from form
    const user2 = String(req.body.user2);

    const rnname = await User.findById(user1);
    const snname = await User.findById(user2);
    if (!rnname || !snname) return res.status(404).send('User not found');

    const a = await Userdata.findOne({ name: rnname.name });
    const b = await Userdata.findOne({ name: snname.name });
    if (!a || !b) return res.status(404).send('User data not found');

    if (!a.friends.find(f => f.name === snname.name)) {
      a.friends.push({ name: snname.name, name_id: snname._id });
      await a.save();
    }
    if (!b.friends.find(f => f.name === rnname.name)) {
      b.friends.push({ name: rnname.name, name_id: rnname._id });
      await b.save();
    }

    const room = [user1, user2].sort().join("_");
    let chatHistory = await Chat.findOne({ chatroom: room });
    if (!chatHistory) {
      chatHistory = await Chat.create({
        chatroom: room,
        chats: [{ receiver: "", txt: "" }]
      });
    }
    const allfUser = await Userdata.findOne({ name: snname.name });
    res.render("p2p.ejs", { chatHistory, snname, rnname, allfUser });
  } catch (e) {
    console.log(e);
    res.status(500).send('Error');
  }
});

app.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

// ---------- Socket.IO ----------
io.engine.use(sessionMiddleware);
io.use((socket, next) => {
  if (!socket.request.session?.userId) return next(new Error('unauthorized'));
  next();
});

io.on("connection", (socket) => {
  const myId = socket.request.session.userId;

  socket.on("join-room", async (roomId) => {
    try {
      if (!String(roomId).split("_").includes(myId)) return;  // not your room
      socket.join(roomId);
      let history = await Chat.findOne({ chatroom: roomId });
      if (history == null) await Chat.create({
        chatroom: roomId,
        chats: [{ receiver: "", txt: "" }]
      });
    } catch (e) { console.log(e); }
  });

  socket.on("send-msg", async (data) => {
    try {
      if (!String(data.room).split("_").includes(myId)) return;
      let history = await Chat.findOne({ chatroom: data.room });
      if (history == null) await Chat.create({
        chatroom: data.room,
        chats: [{ receiver: data.receiver, txt: data.smsg }]
      });
      else await Chat.updateOne({ chatroom: data.room }, {
        $push: { chats: { receiver: data.receiver, txt: data.smsg } }
      });
      io.to(data.room).emit("received-msg", {
        msgg: data.smsg,
        receiver: data.receiver
      });
    } catch (e) { console.log(e); }
  });
});

server.listen(process.env.PORT || 3000, () => {
  console.log("Listening");
});