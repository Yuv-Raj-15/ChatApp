const crypto = require('crypto');
const express = require('express');
const User = require('./models/userdb');
const { allow } = require('./helpers');

const NAME = /^[A-Za-z0-9_.-]{3,20}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const text = (v) => (typeof v === 'string' ? v.trim() : '');

function authRoutes({ redis, sendOtp, secret, io, region }) {
  const router = express.Router();
  const hash = (otp) => crypto.createHmac('sha256', secret).update(otp).digest('hex');
  const tooMany = (res) => res.status(429).json({ error: 'Too many attempts. Try again later.' });

  router.post('/send-otp', async (req, res) => {
    const userName = text(req.body?.userName);
    const key = userName.toLowerCase();
    const signup = req.body?.mode === 'signup';
    if (!key) return res.status(400).json({ error: 'Username required' });
    if (!await allow(redis, `otp-ip:${req.ip}`, 20, 3600)) return tooMany(res);

    const existing = await User.findOne({ nameKey: key });
    let email = existing?.email;
    if (signup) {
      email = text(req.body.email).toLowerCase();
      if (!NAME.test(userName)) {
        return res.status(400).json({ error: 'Username: 3-20 letters, numbers, . _ or -' });
      }
      if (!EMAIL.test(email) || email.length > 254) {
        return res.status(400).json({ error: 'Enter a valid email' });
      }
      if (req.body.accept !== true) {
        return res.status(400).json({ error: 'Confirm you are 18 or older and accept the terms' });
      }
      if (existing) return res.status(409).json({ error: 'That username is taken' });
      if (await User.exists({ emailKey: email })) {
        return res.status(409).json({ error: 'That email already has an account. Log in instead.' });
      }
    } else if (!existing) {
      return res.status(404).json({ error: 'No account with that username. Create one first.' });
    }

    if (!await redis.set(`otp-wait:${key}`, '1', { NX: true, EX: 30 })) {
      return res.status(429).json({ error: 'Wait 30 seconds before requesting again' });
    }
    if (!await allow(redis, `otp-name:${key}`, 10, 86400)) return tooMany(res);
    if (!await allow(redis, `otp-mail:${email.toLowerCase()}`, 5, 3600)) return tooMany(res);

    const otp = crypto.randomInt(100000, 1000000).toString();
    await redis.set(`otp:${key}`, JSON.stringify({ hash: hash(otp), email, name: existing?.name || userName, accepted: signup }), { EX: 300 });
    await redis.del(`limit:otp-try:${key}`);
    await sendOtp({ to: email, name: existing?.name || userName, otp });
    res.json({ ok: true });
  });

  router.post('/verify-otp', async (req, res) => {
    const key = text(req.body?.userName).toLowerCase();
    const otp = text(req.body?.otp);
    if (!await allow(redis, `verify-ip:${req.ip}`, 30, 3600)) return tooMany(res);
    if (!await allow(redis, `otp-try:${key}`, 5, 300)) return tooMany(res);
    if (!await allow(redis, `otp-day:${key}`, 20, 86400)) return tooMany(res);

    const raw = await redis.get(`otp:${key}`);
    if (!raw) return res.status(401).json({ error: 'OTP expired' });
    const data = JSON.parse(raw);
    if (data.hash !== hash(otp)) return res.status(401).json({ error: 'Wrong OTP' });
    if (!await redis.del(`otp:${key}`)) return res.status(401).json({ error: 'OTP already used' });

    let user = await User.findOne({ nameKey: key });
    if (user && data.accepted) return res.status(409).json({ error: 'That username is taken' });
    if (!user) {
      // Never create an account without the sign-up agreement.
      if (!data.accepted) return res.status(401).json({ error: 'Request a new OTP' });
      try {
        user = await User.create({ name: data.name, nameKey: key, email: data.email, emailKey: data.email, acceptedAt: new Date() });
      } catch (e) {
        if (e.code === 11000) return res.status(409).json({ error: 'Username or email already taken' });
        throw e;
      }
    }
    // Accounts created without a region get one at their next login.
    if (region && !user.homeRegion) await User.updateOne({ _id: user._id }, { $set: { homeRegion: region } });
    await redis.del(`limit:otp-day:${key}`);
    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ error: 'Login failed' });
      req.session.userId = user._id.toString();
      res.json({ ok: true });
    });
  });

  router.post('/logout', (req, res) => {
    const id = req.sessionID;
    req.session.destroy(() => {
      io.in(`session:${id}`).disconnectSockets(true);
      res.clearCookie('sid').json({ ok: true });
    });
  });

  return router;
}

module.exports = { authRoutes };
