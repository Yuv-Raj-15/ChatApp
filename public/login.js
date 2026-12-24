const $ = (id) => document.getElementById(id);
const post = (url, body) => fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const status = (message) => { $('status').textContent = message; };
let mode = 'login';
let userName = ''; // the name the current code was sent for
let timer;
let cooldown = 0;

function label() {
  for (const button of document.querySelectorAll('.send')) {
    button.disabled = cooldown > 0;
    button.textContent = cooldown > 0 ? `Resend in ${cooldown}s`
      : !$('verify-form').hidden ? 'Resend OTP'
      : mode === 'signup' ? 'Create account' : 'Send OTP';
  }
}

function show(next) {
  mode = next;
  const signup = mode === 'signup';
  $('login-form').hidden = signup;
  $('signup-form').hidden = !signup;
  $('verify-form').hidden = true;
  $('tab-login').setAttribute('aria-pressed', String(!signup));
  $('tab-signup').setAttribute('aria-pressed', String(signup));
  $('title').textContent = signup ? 'Create your account' : 'Welcome back';
  $('intro').textContent = signup ? "We'll email a code to confirm it's you."
    : "We'll email a code to your registered address.";
  status('');
  label();
}
$('tab-login').addEventListener('click', () => show('login'));
$('tab-signup').addEventListener('click', () => show('signup'));

async function sendCode(body) {
  for (const button of document.querySelectorAll('.send')) button.disabled = true;
  status('Sending…');
  try {
    const r = await post('/auth/send-otp', body);
    const data = await r.json();
    if (!r.ok) { status(data.error); return label(); }
    userName = body.userName;
    status('Check your email for the code');
    $('verify-form').hidden = false;
    $('otp').value = '';
    $('otp').focus();
    cooldown = 30;
    clearInterval(timer);
    timer = setInterval(() => {
      cooldown -= 1;
      if (cooldown <= 0) clearInterval(timer);
      label();
    }, 1000);
    label();
  } catch {
    status('Network error. Try again.');
    label();
  }
}

$('login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  sendCode({ mode: 'login', userName: $('username').value.trim() });
});
$('signup-form').addEventListener('submit', (e) => {
  e.preventDefault();
  sendCode({ mode: 'signup', userName: $('new-username').value.trim(), email: $('email').value, accept: $('accept').checked });
});

$('verify-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await post('/auth/verify-otp', { userName, otp: $('otp').value });
    if (r.ok) return location.assign('/chats');
    status((await r.json()).error);
  } catch {
    status('Network error. Try again.');
  }
});
