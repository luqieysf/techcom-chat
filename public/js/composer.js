import { $, attempt, avatar, h, icon, iconButton } from './dom.js';
import { ask, queueMessage } from './connection.js';
import { makePoll, pickEmoji } from './dialogs.js';
import { activeChannel, channelName, messagesOf, nameOf, on, state } from './state.js';

const drafts = new Map(); // channel id -> text that was not sent yet
let shownChannel = '';
let mode = null; // { type: 'reply' | 'edit' | 'image', ... }
let lastTyping = 0;

const box = () => $('messageText');

export function startComposer() {
  for (const [id, name] of [['imageButton', 'image'], ['pollButton', 'poll'], ['emojiButton', 'emoji'], ['sendButton', 'send']]) $(id).append(icon(name));

  $('composer').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  box().addEventListener('input', () => { fit(); suggestPeople(); sayTyping(); });
  box().addEventListener('keydown', onKey);
  box().addEventListener('paste', (e) => {
    const file = [...e.clipboardData.files].find(item => item.type.startsWith('image/'));
    if (file) { e.preventDefault(); addImage(file); }
  });
  $('chat').addEventListener('dragover', (e) => e.preventDefault());
  $('chat').addEventListener('drop', (e) => {
    e.preventDefault();
    if (e.dataTransfer.files[0]) addImage(e.dataTransfer.files[0]);
  });
  $('imageButton').addEventListener('click', () => $('imageFile').click());
  $('imageFile').addEventListener('change', (e) => {
    if (e.target.files[0]) addImage(e.target.files[0]);
    e.target.value = '';
  });
  $('pollButton').addEventListener('click', () => {
    const channelId = state.active;
    makePoll((poll) => queueMessage({ channelId, text: '', poll }));
  });
  $('emojiButton').addEventListener('click', (e) => pickEmoji(e.currentTarget, insert));
  on('active', switchChannel);

  return {
    reply: (message) => setMode({ type: 'reply', message }),
    edit: (message) => { setMode({ type: 'edit', message }); box().value = message.text; fit(); }
  };
}

function switchChannel() {
  if (shownChannel === state.active) return;
  if (mode?.type === 'edit') box().value = '';
  if (shownChannel) drafts.set(shownChannel, box().value);
  shownChannel = state.active;
  setMode(null, false);
  box().value = drafts.get(shownChannel) ?? '';
  box().placeholder = `Message ${channelName(activeChannel())}`;
  $('mentions').hidden = true;
  fit();
  if (matchMedia('(hover: hover)').matches) box().focus();
}

function setMode(next, focus = true) {
  if (mode?.preview) URL.revokeObjectURL(mode.preview);
  if (mode?.type === 'edit') box().value = '';
  mode = next;
  const note = $('composerNote');
  note.hidden = !mode;
  if (mode) {
    const content = {
      reply: () => h('span', {}, h('strong', {}, `Replying to ${nameOf(mode.message.user)}`), (mode.message.text || mode.message.poll?.question || 'Picture').slice(0, 100)),
      edit: () => h('span', {}, h('strong', {}, 'Editing your message')),
      image: () => h('span', {}, h('img', { src: mode.preview, alt: 'Picture to send' }))
    }[mode.type]();
    note.replaceChildren(content, iconButton('close', 'Cancel', () => { setMode(null); fit(); }));
  }
  if (focus) box().focus();
}

async function submit() {
  const text = box().value.trim();
  const channelId = state.active;
  if (mode?.type === 'edit') {
    const { id } = mode.message;
    if (!text) return;
    if (await attempt(async () => { await ask('message:edit', { channelId, id, text }); return true; })) setMode(null);
    return fit();
  }
  if (mode?.type === 'image') {
    const { file } = mode;
    $('sendButton').disabled = true;
    const image = await attempt(() => upload(file, channelId));
    $('sendButton').disabled = false;
    if (!image) return;
    queueMessage({ channelId, text, image });
  } else {
    if (!text) return;
    queueMessage({ channelId, text, ...(mode?.type === 'reply' && { replyTo: mode.message.id }) });
  }
  drafts.delete(channelId);
  if (state.active !== channelId) return;
  box().value = '';
  $('mentions').hidden = true;
  setMode(null);
  fit();
}

function addImage(file) {
  if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)) return attempt(() => { throw new Error('Use a PNG, JPEG, GIF or WebP picture.'); });
  if (file.size > 3 * 1024 * 1024) return attempt(() => { throw new Error('That picture is too big. The limit is 3 MB.'); });
  setMode({ type: 'image', file, preview: URL.createObjectURL(file) });
}

async function upload(file, channelId) {
  let response;
  try {
    response = await fetch(`/api/images?channel=${encodeURIComponent(channelId)}`, { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
  } catch {
    throw new Error('The picture could not be sent. Try again in a moment.');
  }
  const answer = await response.json().catch(() => ({ error: 'The picture could not be sent. Try again in a moment.' }));
  if (!response.ok) throw new Error(answer.error);
  return answer.id;
}

function onKey(e) {
  const choices = [...$('mentions').querySelectorAll('button')];
  if (!$('mentions').hidden && choices.length) {
    const now = choices.findIndex(choice => choice.classList.contains('chosen'));
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) {
      e.preventDefault();
      choices[now].classList.remove('chosen');
      choices[(now + step + choices.length) % choices.length].classList.add('chosen');
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choices[now].click(); return; }
    if (e.key === 'Escape') { $('mentions').hidden = true; return; }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  if (e.key === 'Escape' && mode) setMode(null);
  if (e.key === 'ArrowUp' && !box().value && !mode) {
    const last = messagesOf(state.active).findLast(message => message.user === state.me && message.text);
    if (last) { e.preventDefault(); setMode({ type: 'edit', message: last }); box().value = last.text; fit(); }
  }
}

function insert(text) {
  box().setRangeText(text, box().selectionStart, box().selectionEnd, 'end');
  box().focus();
  fit();
}

function fit() {
  box().style.height = 'auto';
  box().style.height = `${Math.min(box().scrollHeight, 180)}px`;
}

// Offers names while an @mention is being written.
function suggestPeople() {
  const before = box().value.slice(0, box().selectionStart);
  const word = before.match(/(?:^|\s)@([\w]*)$/)?.[1]?.toLowerCase();
  const people = word === undefined ? [] : activeChannel().members.map(name => state.users.get(name))
    .filter(user => user && user.username !== state.me && `${user.username} ${user.name.toLowerCase()}`.includes(word)).slice(0, 5);
  $('mentions').hidden = !people.length;
  $('mentions').replaceChildren(...people.map((user, i) => h('button', {
    type: 'button', className: i ? 'row' : 'row chosen', onclick: () => {
      const end = box().selectionStart;
      box().setRangeText(`@${user.username} `, end - word.length - 1, end, 'end');
      $('mentions').hidden = true;
      box().focus();
    }
  }, avatar(user), h('span', {}, h('strong', {}, user.name), h('small', {}, `@${user.username}`)))));
}

function sayTyping() {
  if (Date.now() - lastTyping < 2500 || !box().value || mode?.type === 'edit' || !state.server) return;
  lastTyping = Date.now();
  ask('channel:typing', { channelId: state.active }).catch(() => {});
}
