const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text; // never innerHTML: all user content is untrusted
  return node;
};
const button = (label, onClick, className = 'link') => {
  const b = el('button', className, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
};

let me;
let socket;
let chats = [];
let results = null;   // people search results
let current = null;   // open chat room
let messages = [];
let found = null;     // messages matching an in-chat search
let more = false;
let replyTo = null;
let editing = null;
let typing = null;    // { room, name }
let typingTimer;
let loadCount = 0;    // ignores slow responses after switching chats
let people = [];      // Explore results
let pages = 1;        // Explore pages shown
let exploring = false;
let tab = 'people';   // Explore tab
let groups = [];
let categories = [];
let category = '';
let groupPages = 1;
const names = new Map(); // sender names seen in public groups

const chat = () => chats.find((c) => c.room === current);
const showError = (message) => { $('error').textContent = message || ''; };

async function api(url, method = 'GET', body) {
  const file = body instanceof Blob;
  const r = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': file ? 'application/octet-stream' : 'application/json' } : {},
    body: file ? body : body && JSON.stringify(body),
  });
  if (r.status === 401) location.assign('/');
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Request failed');
  return data;
}
let toastTimer;
function toast(message) {
  const box = $('toast');
  box.textContent = message;
  // A popover sits above open dialogs.
  if (box.matches(':popover-open')) box.hidePopover();
  box.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.hidePopover(), 3500);
}
// Asks a question in the app's own dialog. Resolves to null if cancelled.
function ask({ title, message = '', input, ok = 'OK', danger = false }) {
  const dialog = $('ask');
  const field = dialog.querySelector('input');
  dialog.querySelector('h2').textContent = title;
  dialog.querySelector('.note').textContent = message;
  dialog.querySelector('.primary').textContent = ok;
  dialog.querySelector('.primary').classList.toggle('danger', danger);
  field.hidden = input === undefined;
  field.required = input !== undefined;
  field.placeholder = input || '';
  field.value = '';
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok' ? field.value.trim() : null), { once: true });
  });
}
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}
// Runs a button action and shows any error.
const run = async (action) => {
  try { await action(); } catch (e) { toast(e.message); }
};
const emit = (event, data) => new Promise((resolve, reject) => {
  if (!socket.connected) return reject(new Error('Not connected. Try again in a moment.'));
  socket.timeout(8000).emit(event, data, (err, reply) => {
    if (err) return reject(new Error('No response from the server'));
    if (reply.error) return reject(new Error(reply.error));
    resolve();
  });
});

const time = (d) => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const day = (d) => {
  const date = new Date(d).toDateString();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (date === new Date().toDateString()) return 'Today';
  if (date === yesterday.toDateString()) return 'Yesterday';
  return new Date(d).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
};

function avatar(name, fileId, online) {
  const colour = [...name].reduce((n, ch) => n + ch.codePointAt(0), 0) % 6;
  const initials = name.trim().split(/[\s_.-]+/).slice(0, 2).map((w) => [...w][0] || '').join('').toUpperCase();
  const node = el('span', `avatar c${colour}${online ? ' online' : ''}`, fileId ? '' : initials);
  if (fileId) {
    const img = el('img');
    img.src = `/api/files/${fileId}`;
    img.alt = '';
    node.append(img);
  }
  return node;
}

// ---------- Sidebar ----------
function row(name, preview, picture, extra = []) {
  const info = el('span', 'info');
  info.append(el('span', 'name', name), el('span', 'preview', preview));
  return [picture, info, ...extra];
}

function renderList() {
  if (results) {
    $('list').replaceChildren(...results.map((u) => {
      const action = u.blocked ? button('Unblock', () => act(`/api/users/${u.id}/block`, 'DELETE'))
        : u.relation === 'friend' ? button('Message', () => openChat([me.id, u.id].sort().join('_')))
        : u.relation === 'sent' ? el('span', 'note', 'Requested')
        : u.relation === 'received' ? button('Accept', () => act(`/api/users/${u.id}/accept`))
        : button('Add friend', () => act(`/api/users/${u.id}/request`));
      const li = el('li', 'user');
      li.append(...row(u.displayName, `@${u.name}`, avatar(u.displayName, u.avatar), [action]));
      return li;
    }));
    if (!results.length) $('list').append(el('li', 'note', 'No one found. Check the spelling of the username.'));
  } else {
    $('list').replaceChildren(...chats.map((c) => {
      const meta = el('span', 'meta');
      if (c.lastAt) meta.append(el('span', '', day(c.lastAt) === 'Today' ? time(c.lastAt) : day(c.lastAt)));
      const marks = el('span', 'marks');
      if (c.pinned) marks.append(icon('pin'));
      if (c.muted) marks.append(icon('mute'));
      if (marks.firstChild) meta.append(marks);
      if (c.unread) meta.append(el('span', 'badge', String(c.unread)));
      const b = button('', () => openChat(c.room), `user${c.room === current ? ' active' : ''}`);
      b.append(...row(c.self ? `${c.name} (me)` : c.name, c.blocked ? 'Blocked' : c.lastText || (c.self ? 'Notes to yourself' : 'Say hello 👋'), avatar(c.name, c.avatar, c.online), [meta]));
      const li = el('li');
      li.append(b);
      return li;
    }));
  }

  $('requests').replaceChildren(...me.requests.map((u) => {
    const box = el('div', 'request');
    box.append(
      el('span', 'info', `${u.displayName} (@${u.name}) wants to be friends`),
      button('Accept', () => act(`/api/users/${u.id}/accept`)),
      button('Decline', () => act(`/api/users/${u.id}/decline`)),
    );
    return box;
  }));

  const unread = chats.reduce((n, c) => n + (c.unread || 0), 0);
  document.title = unread ? `(${unread}) Let's Chat` : "Let's Chat";
  renderHeader();
}

async function refresh() {
  const [profile, list] = await Promise.all([api('/api/me'), api('/api/chats')]);
  me = profile;
  chats = list.chats;
  const info = el('span', 'info');
  const myName = el('span', '', me.displayName);
  myName.id = 'me-name';
  info.append(myName, el('small', '', `@${me.name}`));
  $('me').replaceChildren(avatar(me.displayName, me.avatar), info);
  const hour = new Date().getHours();
  const part = hour >= 5 && hour < 12 ? 'Good morning' : hour >= 12 && hour < 17 ? 'Good afternoon' : 'Good evening';
  $('greeting').textContent = `${part}, ${me.displayName}`;
  if (current && !chat()) closeChat();
  await runSearch();
  if (exploring) await loadExplore();
  renderList();
  if (current) renderMessages(true);
}

async function act(url, method = 'POST', body) {
  await run(async () => {
    await api(url, method, body);
    await refresh();
  });
}

async function runSearch() {
  const q = $('search').value.trim();
  const users = q ? (await api(`/api/users?q=${encodeURIComponent(q)}`)).users : null;
  if (q === $('search').value.trim()) results = users;
}

let searchTimer;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    await runSearch();
    renderList();
  }, 250);
});

// ---------- Explore ----------
async function loadGroups() {
  const q = $('group-search').value.trim();
  const wanted = category;
  const all = [];
  let data;
  for (let page = 0; page < groupPages; page++) {
    data = await api(`/api/public-groups?category=${encodeURIComponent(wanted)}&q=${encodeURIComponent(q)}&page=${page}`);
    all.push(...data.groups);
    if (!data.more) break;
  }
  if (wanted !== category || q !== $('group-search').value.trim()) return;
  groups = all;
  categories = data.categories;
  $('more-groups').hidden = !data.more;
  renderGroups();
}

function renderGroups() {
  $('categories').replaceChildren(...['', ...categories].map((name) => {
    const chip = button(name || 'All', () => run(async () => {
      category = name;
      groupPages = 1;
      await loadGroups();
    }), 'chip');
    chip.setAttribute('aria-pressed', String(name === category));
    return chip;
  }));
  $('groups').replaceChildren(...groups.map((g) => {
    const action = g.joined ? button('Open', () => openChat(g.room))
      : button('Join', () => run(async () => {
        await api(`/api/public-groups/${g.room}/join`, 'POST');
        await refresh();
        await openChat(g.room);
      }), 'primary');
    const card = el('li', 'person');
    card.append(
      avatar(g.name),
      el('strong', 'name', g.name),
      el('span', 'handle', `${g.category}, ${g.count} ${g.count === 1 ? 'member' : 'members'}`),
      action,
    );
    card.title = g.name;
    return card;
  }));
  if (!groups.length) $('groups').append(el('li', 'note nobody', 'No groups here yet. Create the first one!'));
}

function showTab(next) {
  tab = next;
  $('people-pane').hidden = tab !== 'people';
  $('groups-pane').hidden = tab !== 'groups';
  $('tab-people').setAttribute('aria-pressed', String(tab === 'people'));
  $('tab-groups').setAttribute('aria-pressed', String(tab === 'groups'));
  run(loadExplore);
}
$('tab-people').addEventListener('click', () => showTab('people'));
$('tab-groups').addEventListener('click', () => showTab('groups'));
let groupTimer;
$('group-search').addEventListener('input', () => {
  clearTimeout(groupTimer);
  groupTimer = setTimeout(() => run(async () => {
    groupPages = 1;
    await loadGroups();
  }), 250);
});
$('more-groups').addEventListener('click', () => run(async () => {
  groupPages++;
  await loadGroups();
}));
$('create-public').addEventListener('click', () => {
  const name = el('input');
  name.placeholder = 'Group name';
  name.maxLength = 60;
  const pick = el('select');
  pick.setAttribute('aria-label', 'Category');
  pick.append(...categories.map((c) => new Option(c, c, false, c === (category || 'General'))));
  openDialog('Create a public group', [
    el('p', 'note', 'Anyone can find, join and read this group.'),
    name,
    pick,
    button('Create group', () => run(async () => {
      const { room } = await api('/api/public-groups', 'POST', { name: name.value, category: pick.value });
      await refresh();
      await openChat(room);
      closeDialog();
    }), 'primary'),
  ]);
});

async function loadExplore() {
  if (tab === 'groups') return loadGroups();
  const all = [];
  let data;
  for (let page = 0; page < pages; page++) {
    data = await api(`/api/explore?page=${page}`);
    all.push(...data.users);
    if (!data.more) break;
  }
  people = all;
  $('discoverable').checked = me.discoverable;
  $('more-people').hidden = !data.more;
  renderExplore();
}

function renderExplore() {
  $('people').replaceChildren(...people.map((u) => {
    const action = u.relation === 'sent' ? el('span', 'note', 'Request sent')
      : u.relation === 'received' ? button('Accept request', () => act(`/api/users/${u.id}/accept`), 'primary')
      : button('Add friend', () => act(`/api/users/${u.id}/request`), 'primary');
    const card = el('li', 'person');
    card.append(
      avatar(u.displayName, u.avatar),
      el('strong', 'name', u.displayName),
      el('span', 'handle', u.region ? `@${u.name}, ${u.region}` : `@${u.name}`),
      action,
    );
    return card;
  }));
  if (!people.length) $('people').append(el('li', 'note nobody', 'No new people to show yet. Invite your friends to join!'));
}

async function openExplore() {
  current = null;
  loadCount++;
  exploring = true;
  pages = 1;
  $('empty').hidden = true;
  $('conversation').hidden = true;
  $('explore').hidden = false;
  $('app').classList.add('open');
  renderList();
  $('people').replaceChildren(el('li', 'note', 'Finding people…'));
  await run(refresh);
}
$('open-explore').addEventListener('click', openExplore);
$('find-friend').addEventListener('click', openExplore);
$('explore-back').addEventListener('click', () => closeChat());
$('more-people').addEventListener('click', () => run(async () => {
  pages++;
  await loadExplore();
}));
$('discoverable').addEventListener('change', () => run(async () => {
  const on = $('discoverable').checked;
  await api('/api/me', 'PATCH', { discoverable: on });
  me.discoverable = on;
  toast(on ? 'You now appear in Explore' : 'You are hidden from Explore');
}));

// ---------- Open chat ----------
function renderHeader() {
  const c = chat();
  if (!c) return;
  $('peer-avatar').replaceChildren(avatar(c.name, c.avatar));
  $('peer-name').textContent = c.self ? `${c.name} (me)` : c.name;
  $('peer-status').textContent = typing?.room === current ? (c.group ? `${typing.name} is typing…` : 'typing…')
    : c.public ? `${c.category}, ${c.memberCount} ${c.memberCount === 1 ? 'member' : 'members'}`
    : c.group ? c.members.map((m) => m.displayName).join(', ')
    : c.self || !c.friend ? '' : c.online ? 'online' : 'offline';
  const note = c.blocked ? 'You blocked this user. Unblock them in Options.'
    : !c.group && !c.friend ? 'You are not friends. Search their username to send a request.' : '';
  $('composer').hidden = Boolean(note);
  if (note) showError(note);
  else if ($('error').dataset.note === $('error').textContent) showError('');
  $('error').dataset.note = note;
}

function setTyping(value) {
  clearTimeout(typingTimer);
  typing = value;
  if (value) typingTimer = setTimeout(() => setTyping(null), 3000);
  renderHeader();
}

function ticks(c, m) {
  if (c.public) return '';
  const others = c.members.filter((u) => u.id !== me.id);
  if (!others.length) return '';
  const all = (map) => others.every((u) => map[u.id] && new Date(map[u.id]) >= new Date(m.at));
  if (all(c.readAt)) return 'read';
  return all(c.deliveredAt) ? 'delivered' : 'sent';
}

function bubbleFor(c, m, nameOf) {
  const mine = m.sender === me.id;
  const bubble = el('div', 'bubble');
  bubble.tabIndex = 0;
  if (c.group && !mine) bubble.append(el('strong', 'sender', nameOf(m.sender)));
  if (m.deleted) bubble.append(el('em', '', 'Message deleted'));
  if (m.replyTo) bubble.append(el('blockquote', '', `${nameOf(m.replyTo.sender)}: ${m.replyTo.text}`));
  if (m.file) {
    const url = `/api/files/${m.file.id}`;
    const link = el('a', '', m.file.image ? '' : `📎 ${m.file.name} (${Math.ceil(m.file.size / 1024)} KB)`);
    link.href = url;
    link.target = '_blank';
    if (m.file.image) {
      const img = el('img', 'photo');
      img.src = url;
      img.alt = m.file.name;
      img.addEventListener('load', () => {
        const box = $('messages');
        if (box.scrollHeight - box.scrollTop - box.clientHeight < 400) box.scrollTop = box.scrollHeight;
      });
      link.append(img);
    }
    bubble.append(link);
  }
  if (m.text) bubble.append(el('span', '', m.text));

  const foot = el('small', 'foot', `${m.edited ? 'edited · ' : ''}${time(m.at)}`);
  const state = mine && !m.deleted && ticks(c, m);
  if (state) {
    const mark = el('span', `tick ${state}`, state === 'sent' ? ' ✓' : ' ✓✓');
    mark.title = state;
    foot.append(mark);
  }
  bubble.append(foot);

  if (!m.deleted) {
    const actions = el('div', 'actions');
    actions.append(button('Reply', () => setContext({ reply: m })));
    if (c.public && !mine) {
      actions.append(button('Report', () => run(async () => {
        const reason = await ask({ title: 'Report this message', message: m.text || m.file?.name, input: 'What is wrong?', ok: 'Send report' });
        if (!reason) return;
        await api(`/api/users/${m.sender}/report`, 'POST', { reason: `${reason} | ${c.name}: ${m.text || m.file?.name}` });
        toast('Report sent');
      })));
      if (c.admin === me.id) {
        actions.append(button('Delete', () => run(() => emit('message:delete', { id: m.id }))));
        actions.append(button('Remove member', () => run(async () => {
          const yes = await ask({ title: `Remove ${nameOf(m.sender)}?`, message: 'They will not be able to join again.', ok: 'Remove', danger: true });
          if (yes === null) return;
          await api(`/api/chats/${c.room}/members/${m.sender}`, 'DELETE');
          toast('Member removed');
        })));
      }
    }
    if (mine) {
      if (m.text) actions.append(button('Edit', () => setContext({ edit: m })));
      actions.append(button('Delete', () => run(async () => {
        const yes = await ask({ title: 'Delete this message?', message: 'It will be removed for everyone.', ok: 'Delete', danger: true });
        if (yes !== null) await emit('message:delete', { id: m.id });
      })));
    }
    bubble.append(actions);
  }
  return bubble;
}

function renderMessages(keepPosition) {
  const c = chat();
  if (!c) return;
  const box = $('messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  const fromBottom = box.scrollHeight - box.scrollTop;
  messages.forEach((m) => { if (m.senderName) names.set(m.sender, m.senderName); });
  const nameOf = (id) => (id === me.id ? 'You' : c.members.find((u) => u.id === id)?.displayName
    || (c.public && names.get(id)) || (c.public ? 'Member' : 'Former member'));
  const nodes = [];
  let lastDay;
  let previous;
  // People you blocked stay hidden in public groups.
  const visible = (found || messages).filter((m) => !(c.public && me.blockedIds.includes(m.sender)));
  for (const m of visible) {
    const newDay = day(m.at) !== lastDay;
    if (newDay) nodes.push(el('div', 'day', (lastDay = day(m.at))));
    // Messages from the same person within five minutes sit closer together.
    const follow = !newDay && previous?.sender === m.sender && new Date(m.at) - new Date(previous.at) < 300000;
    previous = m;
    const line = el('div', `row ${m.sender === me.id ? 'mine' : 'theirs'}${follow ? ' follow' : ''}`);
    line.append(bubbleFor(c, m, nameOf));
    nodes.push(line);
  }
  if (found && !found.length) nodes.push(el('div', 'day', 'No matches'));
  $('stream').replaceChildren(...nodes);
  $('older').hidden = !more || Boolean(found);
  if (!keepPosition) box.scrollTop = box.scrollHeight;
  else box.scrollTop = atBottom ? box.scrollHeight : box.scrollHeight - fromBottom;
}

// Keeps fetched history plus anything that arrived live meanwhile.
const merge = (a, b) => [...new Map([...a, ...b].map((m) => [m.id, m])).values()]
  .sort((x, y) => x.id.localeCompare(y.id));

async function markRead() {
  const c = chat();
  if (!c || document.hidden) return;
  await api(`/api/chats/${current}/read`, 'POST');
  c.unread = 0;
  renderList();
}

async function loadMessages() {
  const load = ++loadCount;
  const data = await api(`/api/chats/${current}/messages`);
  if (load !== loadCount) return;
  messages = merge(messages.filter((m) => m.room === current), data.messages);
  more = data.more;
  renderMessages();
  await markRead();
}

async function openChat(room) {
  if (!chats.some((c) => c.room === room)) await refresh();
  current = room;
  exploring = false;
  $('explore').hidden = true;
  messages = [];
  found = null;
  more = false;
  setContext();
  showError('');
  $('text').value = '';
  $('search').value = '';
  results = null;
  $('find-text').hidden = true;
  $('emojis').hidden = true;
  $('empty').hidden = true;
  $('conversation').hidden = false;
  $('app').classList.add('open');
  renderList();
  renderMessages();
  await run(loadMessages);
}

function closeChat() {
  current = null;
  exploring = false;
  $('explore').hidden = true;
  loadCount++;
  $('app').classList.remove('open');
  $('conversation').hidden = true;
  $('empty').hidden = false;
  if ($('dialog').open) $('dialog').close();
  renderList();
}
$('back').addEventListener('click', closeChat);

$('older').addEventListener('click', () => run(async () => {
  const load = loadCount;
  const data = await api(`/api/chats/${current}/messages?before=${messages[0].id}`);
  if (load !== loadCount) return;
  messages = merge(data.messages, messages);
  more = data.more;
  renderMessages(true);
}));

// ---------- Search inside a chat ----------
$('find').addEventListener('click', () => {
  $('find-text').hidden = !$('find-text').hidden;
  $('find-text').value = '';
  found = null;
  renderMessages();
  $('find-text').focus();
});
let findTimer;
$('find-text').addEventListener('input', () => {
  clearTimeout(findTimer);
  findTimer = setTimeout(() => run(async () => {
    const q = $('find-text').value.trim();
    const room = current;
    const data = q ? await api(`/api/chats/${room}/messages?q=${encodeURIComponent(q)}`) : null;
    if (room !== current || q !== $('find-text').value.trim()) return;
    found = data && data.messages;
    renderMessages();
  }), 250);
});

// ---------- Writing ----------
function setContext({ reply = null, edit = null } = {}) {
  const wasEditing = editing;
  replyTo = reply;
  editing = edit;
  $('context').hidden = !reply && !edit;
  $('context').firstElementChild.textContent = edit ? 'Editing message' : reply ? `Replying to: ${reply.text || reply.file?.name}` : '';
  if (edit) $('text').value = edit.text;
  else if (wasEditing) $('text').value = '';
  if (reply || edit) $('text').focus();
}
$('cancel').addEventListener('click', () => setContext());
$('me').addEventListener('click', () => $('settings').click());

let sending = false;
$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('text').value.trim();
  if (!text || sending) return;
  sending = true;
  lastTypingSent = 0;
  const room = current;
  try {
    if (editing) await emit('message:edit', { id: editing.id, text });
    else await emit('message:send', { room, text, replyTo: replyTo?.id });
    if (room === current) {
      if ($('text').value.trim() === text) $('text').value = '';
      editing = null;
      setContext();
      showError('');
    }
  } catch (err) {
    showError(err.message);
  }
  sending = false;
});

let lastTypingSent = 0;
$('text').addEventListener('input', () => {
  if (!socket?.connected || !$('text').value.trim() || Date.now() - lastTypingSent < 2000) return;
  lastTypingSent = Date.now();
  socket.emit('typing', { room: current });
});

$('attach').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', async () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) return showError('File is too large (2 MB limit)');
  showError('Uploading…');
  try {
    const reply = replyTo ? `&replyTo=${replyTo.id}` : '';
    await api(`/api/chats/${current}/files?name=${encodeURIComponent(file.name)}${reply}`, 'POST', file);
    setContext();
    showError('');
  } catch (e) { showError(e.message); }
});

for (const emoji of ['😀', '😂', '😊', '😍', '😎', '🤔', '😢', '😡', '👍', '👎', '👏', '🙏', '💪', '🎉', '❤️', '🔥', '✨', '✅', '👋', '😴']) {
  $('emojis').append(button(emoji, () => {
    const input = $('text');
    input.setRangeText(emoji, input.selectionStart, input.selectionEnd, 'end');
    input.focus();
  }, 'icon'));
}
$('emoji').addEventListener('click', () => { $('emojis').hidden = !$('emojis').hidden; });

// ---------- Dialogs ----------
function openDialog(title, nodes) {
  $('dialog').querySelector('h2').textContent = title;
  $('dialog').querySelector('.body').replaceChildren(...nodes);
  if (!$('dialog').open) $('dialog').showModal();
}
const closeDialog = () => $('dialog').close();
$('dialog').querySelector('.close').addEventListener('click', closeDialog);

$('options').addEventListener('click', () => {
  const c = chat();
  const room = c.room;
  const toggle = (key, on, off) => button(c[key] ? off : on, async () => {
    closeDialog();
    await act(`/api/chats/${room}/prefs`, 'PUT', { [key]: !c[key] });
  });
  const nodes = [toggle('pinned', 'Pin chat', 'Unpin chat'), toggle('muted', 'Mute alerts', 'Unmute alerts')];

  if (c.public) {
    nodes.push(button('Leave group', async () => {
      closeDialog();
      await act(`/api/chats/${room}/members/${me.id}`, 'DELETE');
    }));
  } else if (c.group) {
    const admin = c.admin === me.id;
    for (const u of c.members) {
      const line = el('div', 'request');
      line.append(el('span', 'info', `${u.displayName}${u.id === c.admin ? ' (admin)' : ''}`));
      if (admin && u.id !== me.id) {
        line.append(button('Remove', async () => {
          closeDialog();
          await act(`/api/chats/${room}/members/${u.id}`, 'DELETE');
        }));
      }
      nodes.push(line);
    }
    if (admin) {
      for (const f of me.friends.filter((u) => !c.members.some((m) => m.id === u.id))) {
        nodes.push(button(`Add ${f.displayName}`, async () => {
          closeDialog();
          await act(`/api/chats/${room}/members`, 'POST', { userId: f.id });
        }));
      }
    }
    nodes.push(button('Leave group', async () => {
      if (await ask({ title: `Leave ${c.name}?`, message: 'You will stop getting its messages.', ok: 'Leave group', danger: true }) === null) return;
      closeDialog();
      await act(`/api/chats/${room}/members/${me.id}`, 'DELETE');
    }));
  } else if (!c.self) {
    if (c.friend) {
      nodes.push(button('Remove friend', async () => {
        if (await ask({ title: `Remove ${c.name}?`, message: 'You will need a new friend request to chat again.', ok: 'Remove friend', danger: true }) === null) return;
        closeDialog();
        await act(`/api/users/${c.peerId}/friend`, 'DELETE');
      }));
    }
    nodes.push(
      button(c.blocked ? 'Unblock' : 'Block', async () => {
        if (!c.blocked && await ask({ title: `Block ${c.name}?`, message: 'They will not be able to message you.', ok: 'Block', danger: true }) === null) return;
        closeDialog();
        await act(`/api/users/${c.peerId}/block`, c.blocked ? 'DELETE' : 'PUT');
      }),
      button('Report', () => run(async () => {
        const reason = await ask({ title: `Report ${c.name}`, message: 'Tell us what happened.', input: 'Your reason', ok: 'Send report' });
        if (!reason) return;
        await api(`/api/users/${c.peerId}/report`, 'POST', { reason });
        closeDialog();
        toast('Report sent');
      })),
    );
  }
  openDialog(c.name, nodes);
});

$('new-group').addEventListener('click', () => {
  if (!me.friends.length) return toast('Add a friend first: search their username.');
  const name = el('input');
  name.placeholder = 'Group name';
  name.maxLength = 40;
  const picks = me.friends.map((u) => {
    const label = el('label', 'request');
    const box = el('input');
    box.type = 'checkbox';
    box.value = u.id;
    label.append(box, el('span', 'info', u.displayName));
    return label;
  });
  openDialog('New group', [name, ...picks, button('Create group', () => run(async () => {
    const members = picks.map((p) => p.firstChild).filter((b) => b.checked).map((b) => b.value);
    const { room } = await api('/api/groups', 'POST', { name: name.value, members });
    await refresh();
    await openChat(room);
    closeDialog();
  }), 'primary')]);
});

$('settings').addEventListener('click', () => {
  const name = el('input');
  name.value = me.displayName;
  name.maxLength = 30;
  name.setAttribute('aria-label', 'Display name');
  const photo = el('input');
  photo.type = 'file';
  photo.accept = 'image/png,image/jpeg,image/gif,image/webp';
  photo.addEventListener('change', () => run(async () => {
    const file = photo.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) throw new Error('Photo is too large (2 MB limit)');
    await api('/api/me/avatar', 'PUT', file);
    await refresh();
    toast('Photo updated');
  }));
  const nodes = [
    el('p', 'note', `Username: @${me.name}`),
    name,
    button('Save name', () => run(async () => {
      await api('/api/me', 'PATCH', { displayName: name.value });
      await refresh();
      toast('Name saved');
    }), 'primary'),
    el('p', 'note', 'Profile photo'),
    photo,
    button('Light / dark theme', () => {
      const dark = document.documentElement.classList.toggle('dark');
      try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch { /* storage may be blocked */ }
    }),
  ];
  if (window.Notification?.permission === 'default') {
    nodes.push(button('Enable alerts', () => Notification.requestPermission()));
  }
  nodes.push(
    button('Log out', () => run(async () => {
      await api('/auth/logout', 'POST');
      location.assign('/');
    })),
    button('Delete account', () => run(async () => {
      const typed = await ask({ title: 'Delete your account?', message: `This permanently deletes your direct chats and messages. Type ${me.name} to confirm.`, input: 'Your username', ok: 'Delete account', danger: true });
      if (typed === null) return;
      await api('/api/me', 'DELETE', { name: typed });
      location.assign('/');
    }), 'link danger'),
  );
  openDialog('Settings', nodes);
});

// ---------- Live updates ----------
async function start() {
  await refresh();
  socket = io();
  socket.on('connect', () => run(async () => {
    $('banner').hidden = true;
    await refresh(); // catch up on anything missed while disconnected
    if (current) await loadMessages();
  }));
  socket.on('disconnect', () => { $('banner').hidden = false; });
  socket.on('connect_error', () => { $('banner').hidden = false; });
  socket.on('refresh', () => run(refresh));
  socket.on('typing', ({ room, name }) => setTyping({ room, name }));
  socket.on('presence', ({ id, online }) => {
    chats.filter((c) => c.peerId === id && !c.blocked).forEach((c) => { c.online = online; });
    renderList();
  });
  socket.on('receipt', ({ room, userId, readAt, deliveredAt }) => {
    const c = chats.find((x) => x.room === room);
    if (!c) return;
    if (readAt) c.readAt[userId] = readAt;
    if (deliveredAt) c.deliveredAt[userId] = deliveredAt;
    if (room === current) renderMessages(true);
  });
  socket.on('message:update', (m) => {
    messages = messages.map((x) => (x.id === m.id ? { ...x, ...m } : x));
    if (found) found = found.map((x) => (x.id === m.id ? { ...x, ...m } : x));
    if (m.room === current) renderMessages(true);
    run(refresh);
  });
  socket.on('message:new', async (m) => {
    const mine = m.sender === me.id;
    if (!mine) socket.emit('delivered', { room: m.room });
    if (typing?.room === m.room) setTyping(null);
    if (m.room === current) {
      messages = merge(messages, [m]);
      renderMessages(!mine);
    }
    await run(refresh);
    if (m.room === current && !mine) await markRead();
    const c = chats.find((x) => x.room === m.room);
    if (document.hidden && !mine && c && !c.muted && window.Notification?.permission === 'granted') {
      try { new Notification(c.name, { body: (m.text || m.file?.name || '').slice(0, 100), tag: m.room }); } catch { /* unsupported on some phones */ }
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && current) run(markRead);
  });
}

start().catch((e) => toast(e.message));
