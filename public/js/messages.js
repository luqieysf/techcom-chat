import { $, attempt, avatar, dayOf, h, iconButton, plural, timeOf } from './dom.js';
import { ask } from './connection.js';
import { confirmAction, pickEmoji, showImage } from './dialogs.js';
import { format } from './format.js';
import { activeChannel, changed, channelName, messagesOf, nameOf, on, otherPerson, state } from './state.js';

const CLOSE_TOGETHER = 5 * 60 * 1000;
const drawn = new Map(); // key -> { signature, node }, so unchanged messages keep their node
let shownChannel = '';
let actions;

// `composer` can start a reply or an edit.
export function startMessages(composer) {
  actions = composer;
  const list = $('messages');
  on('messages', draw);
  on('people', draw);
  list.addEventListener('scroll', () => {
    if (list.scrollTop < 80) loadEarlier();
    if (isAtEnd()) markRead();
  });
  $('jumpButton').addEventListener('click', scrollToEnd);
  document.addEventListener('visibilitychange', () => { if (isAtEnd()) markRead(); });
  // A picture that finishes loading makes the list longer.
  list.addEventListener('load', () => { if (list.dataset.follow) scrollToEnd(); }, true);
}

const isAtEnd = () => $('messages').scrollHeight - $('messages').scrollTop - $('messages').clientHeight < 60;

export function scrollToEnd() {
  $('messages').scrollTop = $('messages').scrollHeight;
  markRead();
}

function markRead() {
  const channel = activeChannel();
  const last = messagesOf(state.active).at(-1);
  const isWatching = !document.hidden && isAtEnd();
  $('messages').dataset.follow = isAtEnd() ? 'yes' : '';
  if (isAtEnd()) $('jumpButton').hidden = true;
  if (!isWatching || !last || !channel?.unread || !state.server) return;
  channel.unread = 0;
  changed('channels');
  ask('channel:read', { channelId: channel.id, id: last.id }).catch(() => {});
}

export async function loadLatest(channelId) {
  const page = await ask('channel:history', { channelId });
  state.messages.set(channelId, { byId: new Map(page.messages.map(message => [message.id, message])), hasMore: page.hasMore });
}

let loading = false;
async function loadEarlier() {
  const channelId = state.active;
  const saved = state.messages.get(channelId);
  const [first] = messagesOf(channelId);
  if (loading || !saved?.hasMore || !first || !state.server) return false;
  loading = true;
  const page = await attempt(() => ask('channel:history', { channelId, before: first.id }));
  loading = false;
  if (!page) return false;
  for (const message of page.messages) saved.byId.set(message.id, message);
  saved.hasMore = page.hasMore;
  // Keep the same messages in view while older ones are added above them.
  const list = $('messages');
  const fromEnd = list.scrollHeight - list.scrollTop;
  draw();
  list.scrollTop = list.scrollHeight - fromEnd;
  return true;
}

export async function showMessage(id) {
  const target = () => $('messages').querySelector(`[data-id="${id}"]`);
  while (!target() && await loadEarlier());
  target()?.scrollIntoView({ block: 'center' });
  target()?.animate({ backgroundColor: ['var(--lime)', 'transparent'] }, 1600);
}

function draw() {
  const channel = activeChannel();
  const list = $('messages');
  if (!channel) return list.replaceChildren();
  if (shownChannel !== channel.id) {
    drawn.clear();
    shownChannel = channel.id;
    list.dataset.follow = 'yes';
  }
  const follow = list.dataset.follow || isAtEnd();
  const saved = messagesOf(channel.id);
  const received = new Set(saved.map(message => message.clientId));
  const waiting = state.outbox.filter(message => message.channelId === channel.id && !received.has(message.clientId))
    .map(message => ({ ...message, user: state.me, waiting: true, reactions: {} }));
  const all = [...saved, ...waiting];
  const nodes = [];
  const keep = new Set();

  if (!state.messages.get(channel.id)?.hasMore && state.messages.has(channel.id)) nodes.push(startOf(channel));
  all.forEach((message, i) => {
    const before = all[i - 1];
    const isNewDay = !before || dayOf(before.at) !== dayOf(message.at);
    const isUnread = message.id && message.id === state.firstUnread;
    if (isNewDay) nodes.push(h('p', { className: 'day' }, dayOf(message.at)));
    if (isUnread) nodes.push(h('p', { className: 'day new' }, 'New'));
    const joined = !isNewDay && !isUnread && before.user === message.user && !message.replyTo && message.at - before.at < CLOSE_TOGETHER;
    const key = message.clientId ?? message.id;
    const seen = i === all.length - 1 && channel.kind === 'direct' && message.user === state.me && !message.waiting &&
      Number(channel.reads?.[otherPerson(channel)?.username]) >= message.id;
    const signature = JSON.stringify([message, joined, seen, state.users.get(message.user), dayOf(message.at)]);
    if (drawn.get(key)?.signature !== signature) drawn.set(key, { signature, node: drawMessage(message, joined, seen) });
    keep.add(key);
    nodes.push(drawn.get(key).node);
  });
  for (const key of drawn.keys()) if (!keep.has(key)) drawn.delete(key);

  const position = list.scrollTop;
  list.replaceChildren(...nodes);
  if (follow) scrollToEnd();
  else {
    list.scrollTop = position;
    $('jumpButton').hidden = !channel.unread;
  }
}

function startOf(channel) {
  const title = channel.kind === 'direct' ? `This is your chat with ${channelName(channel)}` : `Welcome to ${channel.name}`;
  const text = channel.kind === 'direct' ? 'Only the two of you can see it.' : channel.topic || 'Say something to get it started.';
  return h('div', { className: 'start' }, h('h2', {}, title), h('p', {}, text));
}

function drawMessage(message, joined, seen) {
  const mine = message.user === state.me;
  const user = state.users.get(message.user);
  const { channelId, id } = message;
  const act = (name, more = {}) => attempt(() => ask(name, { channelId, id, ...more }));

  const body = message.deleted ? h('div', { className: 'bubble gone' }, 'Message deleted') : h('div', { className: 'bubble' },
    message.replyTo && h('button', { type: 'button', className: 'quote', onclick: () => showMessage(message.replyTo.id) },
      h('strong', {}, nameOf(message.replyTo.user)), message.replyTo.text),
    message.image && h('button', { type: 'button', className: 'photo', ariaLabel: 'Open picture', onclick: () => showImage(`/images/${message.image}`) },
      h('img', { src: `/images/${message.image}`, alt: 'Shared picture' })),
    message.text && h('div', { className: 'text' }, ...format(message.text, { users: state.users, me: state.me })),
    message.poll && drawPoll(message, (option) => act('message:vote', { option })));

  const reactions = Object.entries(message.reactions ?? {}).map(([emoji, people]) => {
    const button = h('button', {
      type: 'button', title: people.map(nameOf).join(', '), ariaLabel: `${emoji} from ${people.map(nameOf).join(', ')}`, onclick: () => act('message:react', { emoji })
    }, `${emoji} ${people.length}`);
    button.setAttribute('aria-pressed', people.includes(state.me));
    return button;
  });

  const notes = [
    message.pinned && 'Pinned', message.editedAt && !message.deleted && 'Edited', message.waiting && 'Waiting to send', seen && 'Seen'
  ].filter(Boolean).join(' · ');

  const tools = !message.waiting && !message.deleted && h('div', { className: 'tools' },
    iconButton('emoji', 'React', (e) => pickEmoji(e.currentTarget, (emoji) => act('message:react', { emoji }))),
    iconButton('reply', 'Reply', () => actions.reply(message)),
    iconButton('pin', message.pinned ? 'Unpin' : 'Pin', () => act('message:pin')),
    mine && message.text && iconButton('edit', 'Edit', () => actions.edit(message)),
    mine && iconButton('remove', 'Delete', async () => {
      if (await confirmAction('Delete message?', 'It will be deleted for everyone. This cannot be undone.', 'Delete')) act('message:remove');
    }));

  return h('article', { className: ['message', mine && 'mine', joined && 'joined', message.waiting && 'waiting'].filter(Boolean).join(' '), data: id ? { id } : {} },
    !mine && (joined ? h('span', { className: 'gap' }) : avatar(user)),
    h('div', { className: 'content' },
      !joined && h('p', { className: 'by' }, !mine && h('strong', {}, nameOf(message.user)), h('time', { dateTime: new Date(message.at).toISOString() }, timeOf(message.at))),
      h('div', { className: 'bubble-row' }, body, tools),
      reactions.length > 0 && h('div', { className: 'reactions' }, ...reactions),
      notes && h('p', { className: 'notes' }, notes)));
}

function drawPoll({ poll, votes = {}, waiting }, vote) {
  const counts = poll.options.map((_, i) => Object.values(votes).filter(option => Number(option) === i).length);
  const total = Object.keys(votes).length;
  return h('div', { className: 'poll' }, h('strong', {}, poll.question),
    ...poll.options.map((option, i) => {
      const bar = h('i');
      bar.style.width = `${total ? counts[i] / total * 100 : 0}%`;
      const people = Object.entries(votes).filter(([, choice]) => Number(choice) === i).map(([username]) => nameOf(username));
      const button = h('button', { type: 'button', disabled: Boolean(waiting), title: people.join(', '), onclick: () => vote(i) },
        bar, h('span', {}, option), h('b', {}, counts[i]));
      button.setAttribute('aria-pressed', votes[state.me] === String(i));
      return button;
    }),
    h('small', {}, plural(total, 'vote')));
}
