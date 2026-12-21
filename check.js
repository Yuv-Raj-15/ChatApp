require('dotenv').config();
const u = process.env.EMAIL_USER || '';
const p = process.env.EMAIL_PASS || '';
console.log('user:', JSON.stringify(u));
console.log('pass length:', p.length);
console.log('has space:', /\s/.test(p));
console.log('has quote:', /["']/.test(p));