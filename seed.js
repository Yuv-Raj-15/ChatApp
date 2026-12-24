// Loads public groups into the database. Safe to run again: existing names are skipped.
//
//   node seed.js                          loads groups.json
//   node seed.js --admin=yourusername     also makes you the admin who can moderate them
//   node seed.js colleges.csv             loads a file with one "category,name" per line
require('dotenv').config();
const fs = require('fs');
const mongoose = require('mongoose');
const Conversation = require('./models/conversation');
const User = require('./models/userdb');
const CATEGORIES = require('./categories');

const { MONGO_URL = 'mongodb://127.0.0.1:27017/letschat' } = process.env;
const args = process.argv.slice(2);
const adminName = args.find((a) => a.startsWith('--admin='))?.slice(8);
const file = args.find((a) => !a.startsWith('--'));

function readGroups() {
  if (!file) {
    return Object.entries(require('./groups.json')).flatMap(([category, names]) => names.map((name) => ({ category, name })));
  }
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.includes(',')).map((line) => {
    const comma = line.indexOf(',');
    return { category: line.slice(0, comma).trim(), name: line.slice(comma + 1).trim().replace(/^"|"$/g, '') };
  });
}

async function main() {
  await mongoose.connect(MONGO_URL);
  let admin = '';
  if (adminName) {
    const user = await User.findOne({ nameKey: adminName.toLowerCase() });
    if (!user) throw new Error(`No user called "${adminName}". Sign up first.`);
    admin = String(user._id);
  }

  let added = 0;
  let skipped = 0;
  for (const { category, name } of readGroups()) {
    if (!CATEGORIES.includes(category) || name.length < 3 || name.length > 60) {
      skipped++;
      continue;
    }
    const nameKey = name.toLowerCase();
    const existing = await Conversation.findOne({ public: true, nameKey });
    if (existing) {
      // Give a group without an admin to you, and add you to it.
      if (admin && !existing.admin) {
        await Conversation.updateOne({ room: existing.room }, { $set: { admin }, $addToSet: { members: admin } });
      }
      continue;
    }
    await Conversation.create({
      room: `g_${new mongoose.Types.ObjectId()}`,
      group: true, public: true, category, name, nameKey,
      admin, members: admin ? [admin] : [],
    });
    added++;
  }
  console.log(`Added ${added} groups.${skipped ? ` Skipped ${skipped} lines with a wrong category or name.` : ''}`);
}

main()
  .catch((e) => { console.error(e.message); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
