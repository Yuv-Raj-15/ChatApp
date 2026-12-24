require('dotenv').config();
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const { RedisStore } = require('connect-redis');
const { createClient } = require('redis');
const mongoose = require('mongoose');
const nodemailer = require('nodemailer');
const { Server } = require('socket.io');
const { authRoutes } = require('./auth');
const { chatRoutes } = require('./chat');
const { peopleRoutes } = require('./people');
const { publicGroupRoutes } = require('./groups');
const { fail, validId } = require('./helpers');
const { setupSocket } = require('./socket');
const User = require('./models/userdb');
const Conversation = require('./models/conversation');
const Message = require('./models/message');

const {
  MONGO_URL = 'mongodb://127.0.0.1:27017/letschat',
  REDIS_URL = 'redis://127.0.0.1:6379',
  SESSION_SECRET, EMAIL_USER, EMAIL_PASS, NODE_ENV, CONTACT_EMAIL, REGION = '',
  PORT = 3000,
} = process.env;
const production = NODE_ENV === 'production';

// ---------- Email ----------
const mailer = EMAIL_USER && EMAIL_PASS
  && nodemailer.createTransport({ service: 'gmail', auth: { user: EMAIL_USER, pass: EMAIL_PASS } });

async function sendOtp({ to, name, otp }) {
  // Without email settings (local testing only), print the OTP in the terminal.
  if (!mailer) return console.log(`[dev] OTP for ${to}: ${otp}`);
  await mailer.sendMail({
    from: `"Let's Chat" <${EMAIL_USER}>`,
    to,
    subject: "Your OTP for Let's Chat",
    text: `Hi ${name}, your OTP is ${otp}. It expires in 5 minutes.`,
  });
}

// Only accept requests that come from this site.
const sameOrigin = (req) => {
  const { origin, host } = req.headers;
  if (!origin) return true;
  try { return new URL(origin).host === host; } catch { return false; }
};

async function main() {
  if (!SESSION_SECRET) throw new Error('Set SESSION_SECRET in .env');
  if (production && !mailer) throw new Error('Set EMAIL_USER and EMAIL_PASS in .env');

  // ---------- Databases ----------
  await mongoose.connect(MONGO_URL);
  await Promise.all([User, Conversation, Message].map((m) => m.createIndexes()));

  const redis = createClient({ url: REDIS_URL });
  redis.on('error', (e) => console.error('Redis error', e.message));
  await redis.connect();

  // ---------- App ----------
  const app = express();
  app.get('/health', (req, res) => {
  res.status(200).send('OK');
});
  const server = http.createServer(app);
  const io = new Server(server, {
    maxHttpBufferSize: 16 * 1024,
    allowRequest: (req, done) => done(null, sameOrigin(req)),
  });

  const sessionMiddleware = session({
    name: 'sid',
    store: new RedisStore({ client: redis, prefix: 'sess:' }),
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', secure: production, maxAge: 7 * 24 * 3600 * 1000 },
  });

  app.set('view engine', 'ejs');
  if (production) app.set('trust proxy', 1); // most hosts put one proxy in front
  app.use(helmet({
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: production ? [] : null } },
    strictTransportSecurity: production,
  }));
  app.use(express.static('public'));
  app.use((req, res, next) => {
    if (req.method === 'GET' || sameOrigin(req)) return next();
    res.status(403).json({ error: 'Cross-site request refused' });
  });
  app.use(express.json({ limit: '10kb' }));
  app.use(sessionMiddleware);

  // ---------- Pages and routes ----------
  app.get('/', (req, res) => {
    if (req.session.userId) return res.redirect('/chats');
    res.render('home');
  });
  const contact = CONTACT_EMAIL || EMAIL_USER || '';
  app.get(['/terms', '/privacy'], (req, res) => res.render(req.path.slice(1), { contact }));
  app.get('/chats', (req, res) => (req.session.userId ? res.render('chat') : res.redirect('/')));
  app.use('/auth', authRoutes({ redis, sendOtp, secret: SESSION_SECRET, io, region: REGION }));
  // Everything under /api needs a logged-in user.
  app.use('/api', async (req, res, next) => {
    const me = validId(req.session.userId) && await User.findById(req.session.userId);
    if (!me) return next(fail('Please log in', 401));
    req.me = me;
    req.myId = String(me._id);
    next();
  });
  app.use('/api', peopleRoutes({ redis, io }), publicGroupRoutes({ redis, io }), chatRoutes({ redis, io }));
  app.use((err, req, res, next) => {
    if (err.expose && err.type !== 'entity.too.large') return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'File is too large (2 MB limit)' });
    console.error(err);
    res.status(err.status || 500).json({ error: 'Something went wrong' });
  });

  setupSocket(io, { redis, sessionMiddleware });
  server.listen(PORT, () => console.log(`Open http://localhost:${PORT}`));
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
