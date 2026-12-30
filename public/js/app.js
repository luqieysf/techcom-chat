import { $, attempt, avatar, h, icon, iconButton, plural } from './dom.js';
import { ask, clearFromOutbox, connect, openOutbox, sendOutbox } from './connection.js';
import { startComposer } from './composer.js';
import { confirmAction, findPerson, openSearch } from './dialogs.js';
import { mentions } from './format.js';
import { loadLatest, showMessage, startMessages } from './messages.js';
import { networkMap, startSidebar } from './sidebar.js';
import { activeChannel, changed, channelName, isMember, messagesOf, nameOf, on, otherPerson, state } from './state.js';

// ---- Signing in ----

function startWelcome() {
  let isNew = !localStorage.getItem('has-account');
  const form = $('authForm');
  const draw = () => {
    $('authHeading').textContent = isNew ? 'Create your account' : 'Welcome back';
    $('authButton').textContent = isNew ? 'Create account' : 'Sign in';
    $('authSwitch').textContent = isNew ? 'I already have an account' : 'I need an account';
    $('authNameRow').hidden = !isNew;
    form.name.required = isNew;
    form.password.autocomplete = isNew ? 'new-password' : 'current-password';
    $('authError').textContent = '';
  };
  $('pitchArt').append(networkMap(['b', 'c'], 'b', ['a']));
  $('authSwitch').addEventListener('click', () => { isNew = !isNew; draw(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    $('authButton').disabled = true;
    try {
      const response = await fetch(isNew ? '/api/register' : '/api/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(form)))
      });
      const answer = await response.json();
      if (!response.ok) throw new Error(answer.error);
      localStorage.setItem('has-account', 'yes');
      location.reload();
    } catch (error) {
      $('authError').textContent = error instanceof TypeError ? 'The server cannot be reached. Try again in a moment.' : error.message;
      $('authButton').disabled = false;
    }
  });
  draw();
  $('welcome').hidden = false;
}

// ---- Opening channels ----

async function openChannel(id) {
  // A channel that was just made may arrive a moment after its id.
  for (let i = 0; i < 40 && !(state.channels.get(id) && isMember(state.channels.get(id))); i++) await new Promise(resolve => setTimeout(resolve, 50));
  const channel = state.channels.get(id);
  if (!channel || !isMember(channel)) return;

  state.active = id;
  state.firstUnread = 0;
  history.replaceState(null, '', `#${id}`);
  document.body.classList.remove('show-sidebar');
  changed('active', 'channels');
  const { unread } = channel;
  if (await attempt(async () => { await loadLatest(id); return true; }) && state.active === id) {
    state.firstUnread = unread ? messagesOf(id).at(-unread)?.id ?? messagesOf(id)[0]?.id : 0;
  }
  changed('messages');
}

async function openMessage({ channelId, id }) {
  await openChannel(channelId);
  await showMessage(id);
}

function drawHeader() {
  const channel = activeChannel();
  const person = channel.kind === 'direct' && otherPerson(channel);
  $('chatName').textContent = channelName(channel);
  $('chatTopic').textContent = person
    ? person.status || (state.online.has(person.username) ? 'Online' : 'Offline')
    : [plural(channel.members.length, 'member'), channel.topic].filter(Boolean).join(' · ');
}

// ---- Details: topic, people and pinned messages ----

async function drawDetails() {
  const panel = $('details');
  const channel = activeChannel();
  if (panel.hidden || !channel) return;
  const pinned = await ask('channel:pinned', { channelId: channel.id }).catch(() => []);
  if (channel.id !== state.active) return;

  const topic = h('input', { name: 'topic', value: channel.topic, maxLength: 120, placeholder: 'What is this channel for?', ariaLabel: 'Topic' });
  const members = [...channel.members].sort((a, b) => state.online.has(b) - state.online.has(a) || nameOf(a).localeCompare(nameOf(b)));
  const isGroup = channel.kind !== 'direct';
  panel.replaceChildren(
    h('header', {}, h('h2', {}, 'Details'), iconButton('close', 'Close details', toggleDetails)),
    ...(isGroup ? [h('h3', {}, 'Topic'), h('form', {
      className: 'inline', onsubmit: (e) => { e.preventDefault(); attempt(() => ask('channel:topic', { channelId: channel.id, topic: topic.value })); }
    }, topic, h('button', {}, 'Save'))] : []),
    h('h3', {}, 'Pinned messages'),
    ...(pinned.length ? pinned.map(message => h('button', { type: 'button', className: 'pinned', onclick: () => showMessage(message.id) },
      h('strong', {}, nameOf(message.user)), (message.text || message.poll?.question || 'Picture').slice(0, 140)))
      : [h('p', { className: 'quiet' }, 'Pin a message to keep it here for everyone.')]),
    h('h3', {}, `People (${members.length})`),
    h('ul', {}, ...members.map(username => {
      const user = state.users.get(username);
      return h('li', { className: 'row' }, avatar(user, state.online.has(username)),
        h('span', {}, h('strong', {}, username === state.me ? `${user?.name} (you)` : nameOf(username)), user?.status && h('small', {}, user.status)));
    })),
    ...(isGroup ? [h('div', { className: 'buttons' },
      h('button', { type: 'button', onclick: () => findPerson('Add someone', (username) => attempt(() => ask('channel:invite', { channelId: channel.id, username })), channel.members) }, 'Add someone'),
      h('button', {
        type: 'button', className: 'danger', onclick: async () => {
          const note = channel.kind === 'private' ? 'Someone in it has to add you again if you want to come back.' : 'You can join again at any time.';
          if (await confirmAction(`Leave ${channel.name}?`, note, 'Leave')) attempt(() => ask('channel:leave', { channelId: channel.id }));
        }
      }, 'Leave channel'))] : []));
}

function toggleDetails() {
  $('details').hidden = !$('details').hidden;
  $('detailsButton').setAttribute('aria-expanded', !$('details').hidden);
  drawDetails();
}

// ---- What the server says ----

function notify(message, channel) {
  const isForMe = channel.kind === 'direct' || mentions(message.text, state.me);
  if (!isForMe || !('Notification' in window) || Notification.permission !== 'granted') return;
  const note = new Notification(channel.kind === 'direct' ? nameOf(message.user) : `${nameOf(message.user)} in ${channel.name}`, {
    body: message.text || message.poll?.question || 'Sent a picture', icon: '/icon.svg', tag: channel.id
  });
  note.onclick = () => { window.focus(); openChannel(channel.id); };
}

const typing = new Map(); // username -> timer
function drawTyping() {
  const names = [...typing.keys()].map(nameOf);
  $('typing').textContent = !names.length ? '' : names.length > 2 ? 'Several people are typing…' : `${names.join(' and ')} ${names.length > 1 ? 'are' : 'is'} typing…`;
}
function stopTyping(username) {
  clearTimeout(typing.get(username));
  typing.delete(username);
  drawTyping();
}

const handlers = {
  // Sent on every connection, so after a lost one the page catches up with what it missed.
  async ready({ me, server, servers, users, channels, online }) {
    const isFirst = !state.me;
    Object.assign(state, { me, server, servers });
    state.users = new Map(users.map(user => [user.username, user]));
    state.online = new Set(online);
    state.channels = new Map(channels.map(channel => [channel.id, channel]));
    if (isFirst) openOutbox();
    $('app').hidden = false;
    changed('channels', 'people', 'network');

    for (const id of state.messages.keys()) if (id !== state.active) state.messages.delete(id);
    const wanted = state.active || decodeURIComponent(location.hash.slice(1));
    if (isFirst || !state.channels.get(wanted)) await openChannel(state.channels.has(wanted) ? wanted : 'general');
    else {
      await loadLatest(wanted).catch(() => {});
      changed('messages');
    }
    sendOutbox();
  },
  presence({ online, servers }) {
    state.online = new Set(online);
    state.servers = servers;
    changed('people', 'network');
  },
  user(user) {
    state.users.set(user.username, user);
    changed('people');
  },
  channel(channel) {
    const known = state.channels.get(channel.id);
    state.channels.set(channel.id, { unread: 0, lastId: 0, reads: {}, ...known, ...channel });
    changed('channels');
  },
  'channel:left'({ channelId }) {
    const channel = state.channels.get(channelId);
    if (channel?.kind === 'public') channel.members = channel.members.filter(member => member !== state.me);
    else state.channels.delete(channelId);
    state.messages.delete(channelId);
    if (state.active === channelId) openChannel([...state.channels.values()].find(isMember)?.id);
    changed('channels');
  },
  message(message) {
    const channel = state.channels.get(message.channelId);
    if (!channel) return;
    const isNew = message.id > (channel.lastId || 0);
    channel.lastId = Math.max(channel.lastId || 0, message.id);
    state.messages.get(message.channelId)?.byId.set(message.id, message);
    if (message.user === state.me) {
      clearFromOutbox(message.clientId);
      channel.unread = 0;
      if (channel.id === state.active) state.firstUnread = 0;
    } else if (isNew) {
      channel.unread = (channel.unread || 0) + 1;
      if (channel.id === state.active) stopTyping(message.user);
      if (document.hidden || channel.id !== state.active) notify(message, channel);
    }
    changed('channels', 'messages');
  },
  'message:update'(message) {
    const saved = state.messages.get(message.channelId)?.byId;
    if (saved?.has(message.id)) saved.set(message.id, message);
    changed('messages');
    if (message.channelId === state.active) drawDetails();
  },
  read({ channelId, username, id }) {
    const channel = state.channels.get(channelId);
    if (!channel) return;
    if (username === state.me && id >= channel.lastId && channel.unread) {
      channel.unread = 0;
      changed('channels');
    }
    if (channel.kind === 'direct') {
      channel.reads = { ...channel.reads, [username]: id };
      changed('messages');
    }
  },
  typing({ channelId, username }) {
    if (channelId !== state.active || username === state.me) return;
    clearTimeout(typing.get(username));
    typing.set(username, setTimeout(() => stopTyping(username), 4000));
    drawTyping();
  }
};

// ---- Start ----

function drawThemeButton() {
  $('themeButton').replaceChildren(icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon'));
}

function startApp() {
  $('backButton').append(icon('back'));
  $('detailsButton').append(icon('people'));
  $('themeButton').addEventListener('click', () => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('theme', theme);
    document.documentElement.dataset.theme = theme;
    drawThemeButton();
  });
  drawThemeButton();

  startSidebar(openChannel);
  startMessages(startComposer());
  on('active', () => { for (const username of typing.keys()) stopTyping(username); });
  for (const part of ['active', 'channels', 'people']) on(part, () => { if (activeChannel()) { drawHeader(); drawDetails(); } });
  $('backButton').addEventListener('click', () => document.body.classList.add('show-sidebar'));
  $('detailsButton').addEventListener('click', toggleDetails);
  $('searchButton').addEventListener('click', () => openSearch(openChannel, openMessage));
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(openChannel, openMessage); }
  });
  // News that arrives before 'ready' is already included in it.
  const { ready, ...news } = handlers;
  connect({
    ready,
    ...Object.fromEntries(Object.entries(news).map(([name, handler]) => [name, (data) => { if (state.me) handler(data); }]))
  });
}

// Keeps trying, so a server going down at this moment does not look like being signed out.
async function whoAmI() {
  for (;;) {
    try {
      const response = await fetch('/api/me');
      if (response.ok) return (await response.json()).user;
    } catch {
      // Try again below.
    }
    await new Promise(resolve => setTimeout(resolve, 700));
  }
}

if (await whoAmI()) startApp();
else startWelcome();
