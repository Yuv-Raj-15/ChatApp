# Let's Chat

A simple one-to-one real-time chat app (Node.js, Express, Socket.IO, MongoDB, Redis).

## Run it

You need Node.js 20.19+, MongoDB and Redis 7+.

```bash
npm install
cp .env.example .env    # open .env and set SESSION_SECRET
npm start
```

Features: OTP login, friend requests, direct and group chats, file and photo sharing (2 MB),
read receipts, online status, typing indicator, edit, delete and reply, search, pin and mute,
profiles, Explore page, light and dark theme, block, report and account deletion.

Set `CONTACT_EMAIL` in `.env`, and review `views/terms.ejs` and `views/privacy.ejs` before going public.

Open http://localhost:3000

## Public groups

Run `npm run seed` once to add the starter groups in `groups.json`. See the top of `seed.js` for more options.

## Files

| File | What it does |
|---|---|
| `index.js` | Starts the server |
| `auth.js` | OTP login and logout |
| `chat.js` | Chat list, groups, history, files |
| `people.js` | Profile, friends, block, report, delete account |
| `uploads.js` | Checks and saves uploaded files |
| `socket.js` | Live messages, edits, typing, online status |
| `models/` | Database structure |
| `views/`, `public/` | Pages, styles and browser code |

## Video tutorial

This shows the earlier version, so the screens look different now.

https://github.com/user-attachments/assets/ab4f07a3-b343-4ae0-b331-8bf329ad04c2
