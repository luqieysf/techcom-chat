import { $, attempt, avatar, dayOf, h, icon, iconButton, plural, timeOf, toast } from './dom.js';
import { ask } from './connection.js';
import { channelName, isMember, me, nameOf, state } from './state.js';

// Opens a dialog that removes itself when it closes.
function openDialog(title, ...content) {
  const dialog = h('dialog', {}, h('header', {}, h('h2', {}, title), iconButton('close', 'Close', () => dialog.close())), ...content);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

// A dialog with a form. It closes when `save` succeeds.
function formDialog(title, label, fields, save) {
  const form = h('form', {}, ...fields, h('button', { className: 'primary' }, label));
  const dialog = openDialog(title, form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('.primary');
    button.disabled = true;
    const done = await attempt(async () => { await save(new FormData(form)); return true; });
    button.disabled = false;
    if (done) dialog.close();
  });
  return dialog;
}

export function confirmAction(title, text, label) {
  return new Promise(resolve => {
    const dialog = openDialog(title, h('p', {}, text), h('div', { className: 'buttons' },
      h('button', { type: 'button', className: 'danger', onclick: () => { resolve(true); dialog.close(); } }, label),
      h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel')));
    dialog.addEventListener('close', () => resolve(false));
  });
}

export function createChannel(openChannel) {
  formDialog('New channel', 'Create channel', [
    h('label', {}, 'Name', h('input', { name: 'name', required: true, minLength: 2, maxLength: 30, placeholder: 'project-x' })),
    h('label', {}, 'What is it for?', h('input', { name: 'topic', maxLength: 120 })),
    h('label', { className: 'tick' }, h('input', { type: 'checkbox', name: 'private' }), 'Private: only people who are added can see it')
  ], async (data) => {
    openChannel(await ask('channel:create', { name: data.get('name'), topic: data.get('topic'), isPrivate: data.has('private') }));
  });
}

export function browseChannels(openChannel) {
  const channels = [...state.channels.values()].filter(channel => channel.kind === 'public' && !isMember(channel));
  const dialog = openDialog('Join a channel', h('ul', { className: 'choices' }, ...channels.map(channel =>
    h('li', {}, icon('hash'), h('span', {}, h('strong', {}, channel.name), h('small', {}, channel.topic || plural(channel.members.length, 'member'))),
      h('button', {
        type: 'button', ariaLabel: `Join ${channel.name}`, onclick: () => attempt(async () => {
          await ask('channel:join', { channelId: channel.id });
          dialog.close();
          openChannel(channel.id);
        })
      }, 'Join')))));
}

export function findPerson(title, choose, leaveOut = [state.me]) {
  const people = [...state.users.values()].filter(user => !leaveOut.includes(user.username)).sort((a, b) => a.name.localeCompare(b.name));
  const list = h('ul', { className: 'choices' });
  const draw = (text = '') => list.replaceChildren(...people
    .filter(user => `${user.name} ${user.username}`.toLowerCase().includes(text.toLowerCase()))
    .map(user => h('li', {}, h('button', { type: 'button', className: 'row', onclick: () => { dialog.close(); choose(user.username); } },
      avatar(user, state.online.has(user.username)), h('span', {}, h('strong', {}, user.name), h('small', {}, `@${user.username}`))))));
  draw();
  const dialog = openDialog(title, people.length
    ? h('input', { type: 'search', placeholder: 'Name', ariaLabel: 'Find a person', oninput: (e) => draw(e.target.value) })
    : h('p', { className: 'quiet' }, 'There is nobody else to choose yet.'), list);
}

export function makePoll(send) {
  const options = h('div', { className: 'options' });
  const addOption = () => options.append(h('input', { name: 'option', maxLength: 80, placeholder: `Choice ${options.childElementCount + 1}`, ariaLabel: `Choice ${options.childElementCount + 1}` }));
  addOption();
  addOption();
  const more = h('button', {
    type: 'button', onclick: () => { addOption(); options.lastChild.focus(); more.hidden = options.childElementCount >= 6; }
  }, 'Add a choice');
  formDialog('New poll', 'Send poll', [
    h('label', {}, 'Question', h('input', { name: 'question', required: true, maxLength: 200 })), options, more
  ], (data) => {
    const choices = data.getAll('option').map(option => option.trim()).filter(Boolean);
    if (new Set(choices).size < 2) throw new Error('Write at least two different choices.');
    send({ question: data.get('question').trim(), options: choices });
  });
}

export function editProfile() {
  const user = me();
  const colours = h('fieldset', { className: 'colours' }, h('legend', {}, 'Colour'), ...Array.from({ length: 6 }, (_, i) =>
    h('label', {}, h('input', { type: 'radio', name: 'colour', value: i, checked: i === user.colour, ariaLabel: `Colour ${i + 1}` }),
      h('span', { className: 'avatar', data: { colour: i } }))));
  const canNotify = 'Notification' in window;
  const notify = h('button', {
    type: 'button', hidden: !canNotify || Notification.permission === 'granted', onclick: async () => {
      const answer = await Notification.requestPermission();
      notify.hidden = answer === 'granted';
      toast(answer === 'granted' ? 'Notifications are on' : 'Your browser is blocking notifications for this site', answer !== 'granted');
    }
  }, 'Turn on notifications');
  const dialog = formDialog('Your profile', 'Save', [
    h('label', {}, 'Name', h('input', { name: 'name', value: user.name, required: true, maxLength: 40 })),
    h('label', {}, 'Status', h('input', { name: 'status', value: user.status, maxLength: 60, placeholder: 'In a meeting' })),
    colours
  ], (data) => ask('profile', { name: data.get('name'), status: data.get('status'), colour: Number(data.get('colour')) }));
  dialog.append(h('div', { className: 'buttons' }, notify, h('button', {
    type: 'button', onclick: async () => {
      await fetch('/api/logout', { method: 'POST' });
      location.reload();
    }
  }, 'Sign out')));
}

export function showImage(source) {
  openDialog('Picture', h('img', { src: source, alt: 'Shared picture' })).classList.add('picture');
}

function whereIs({ channelId }) {
  const channel = state.channels.get(channelId);
  return channel.kind === 'direct' ? `your chat with ${channelName(channel)}` : channel.name;
}

// Ctrl+K: jump to a channel or person, or find a message.
export function openSearch(openChannel, openMessage) {
  if (document.querySelector('dialog.search')) return;
  const list = h('ul', { className: 'choices' });
  let latest = 0;

  const item = (left, title, detail, action) => h('li', {}, h('button', { type: 'button', className: 'row', onclick: () => { dialog.close(); action(); } },
    left, h('span', {}, h('strong', {}, title), h('small', {}, detail))));

  const draw = async (text) => {
    const request = ++latest;
    const matches = (value) => value.toLowerCase().includes(text.toLowerCase());
    const mine = [...state.channels.values()].filter(channel => isMember(channel) && channel.kind !== 'direct' && matches(channel.name));
    const people = [...state.users.values()].filter(user => user.username !== state.me && matches(`${user.name} ${user.username}`));
    const jumps = [
      ...mine.slice(0, 5).map(channel => item(icon(channel.kind === 'private' ? 'lock' : 'hash'), channel.name, channel.topic || 'Channel', () => openChannel(channel.id))),
      ...people.slice(0, 5).map(user => item(avatar(user, state.online.has(user.username)), user.name, user.status || `@${user.username}`,
        () => attempt(async () => openChannel(await ask('channel:direct', { username: user.username })))))
    ];
    list.replaceChildren(...jumps);
    if (text.length < 2) return;

    await new Promise(resolve => setTimeout(resolve, 200));
    if (request !== latest) return;
    const found = await attempt(() => ask('search', { query: text }));
    if (request !== latest || !found) return;
    list.append(...found.map(message => item(avatar(state.users.get(message.user)), message.text.slice(0, 120) || message.poll?.question || 'Picture',
      `${nameOf(message.user)} in ${whereIs(message)}, ${dayOf(message.at)} ${timeOf(message.at)}`,
      () => openMessage(message))));
    if (!list.childElementCount) list.append(h('li', { className: 'quiet' }, 'Nothing was found.'));
  };

  const input = h('input', { type: 'search', placeholder: 'Channel, person or words in a message', ariaLabel: 'Search', oninput: () => draw(input.value.trim()) });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); list.querySelector('button')?.click(); }
  });
  const dialog = openDialog('Search', input, list);
  dialog.classList.add('search');
  dialog.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const stops = [input, ...list.querySelectorAll('button')];
    stops[(stops.indexOf(document.activeElement) + step + stops.length) % stops.length].focus();
  });
  input.focus();
  draw('');
}

const EMOJI = ['👍', '❤️', '😂', '🎉', '😮', '😢', '🙏', '🔥', '👏', '✅', '👀', '💯', '🤔', '😅', '😍', '😎', '🥳', '😴', '👋', '💪', '🚀', '💡', '🍜', '☕'];

export function pickEmoji(anchor, choose) {
  const picker = $('emojiPicker');
  picker.replaceChildren(...EMOJI.map(emoji => h('button', { type: 'button', onclick: () => { picker.hidePopover(); choose(emoji); } }, emoji)));
  picker.showPopover();
  const { left, top, bottom } = anchor.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = picker;
  picker.style.left = `${Math.max(8, Math.min(left - width / 2, innerWidth - width - 8))}px`;
  picker.style.top = `${top > height + 12 ? top - height - 6 : bottom + 6}px`;
  picker.querySelector('button').focus();
}
