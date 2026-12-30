import { $, attempt, avatar, h, icon, iconButton, plural, svg } from './dom.js';
import { ask } from './connection.js';
import { browseChannels, createChannel, editProfile, findPerson } from './dialogs.js';
import { channelName, isMember, me, on, otherPerson, state } from './state.js';

export function startSidebar(openChannel) {
  const draw = () => drawLists(openChannel);
  on('channels', draw);
  on('people', () => { draw(); drawProfile(); });
  on('network', drawNetwork);
  $('profileButton').addEventListener('click', editProfile);
}

function drawLists(openChannel) {
  const mine = [...state.channels.values()].filter(isMember);
  const byName = (a, b) => channelName(a).localeCompare(channelName(b));
  const channels = mine.filter(channel => channel.kind !== 'direct').sort(byName);
  // A direct chat appears once something was said in it, or while it is open.
  const direct = mine.filter(channel => channel.kind === 'direct' && (channel.lastId || channel.id === state.active))
    .sort((a, b) => b.lastId - a.lastId);
  const others = [...state.channels.values()].filter(channel => channel.kind === 'public' && !isMember(channel)).length;

  const row = (channel) => {
    const person = channel.kind === 'direct' && otherPerson(channel);
    const button = h('button', {
      type: 'button', className: channel.unread ? 'row unread' : 'row', onclick: () => openChannel(channel.id), data: { channel: channel.id }
    },
      person ? avatar(person, state.online.has(person.username)) : icon(channel.kind === 'private' ? 'lock' : 'hash'),
      h('span', {}, channelName(channel)),
      channel.unread > 0 && h('b', { ariaLabel: plural(channel.unread, 'unread message') }, channel.unread > 99 ? '99+' : channel.unread));
    if (channel.id === state.active) button.setAttribute('aria-current', 'true');
    return button;
  };

  $('lists').replaceChildren(
    h('div', { className: 'list-head' }, h('h2', {}, 'Channels'), iconButton('plus', 'New channel', () => createChannel(openChannel))),
    ...channels.map(row),
    others > 0 && h('button', { type: 'button', className: 'row quiet', onclick: () => browseChannels(openChannel) }, icon('plus'), h('span', {}, `Join ${plural(others, 'more channel')}`)) || '',
    h('div', { className: 'list-head' }, h('h2', {}, 'Direct chats'), iconButton('plus', 'New direct chat', () => findPerson('Start a direct chat', async (username) => {
      const id = await attempt(() => ask('channel:direct', { username }));
      if (id) openChannel(id);
    }))),
    ...direct.map(row),
    direct.length ? '' : h('p', { className: 'quiet hint' }, 'Message one person privately.'));

  const unread = mine.reduce((sum, channel) => sum + (channel.unread || 0), 0);
  document.title = unread ? `(${unread}) TechCom` : 'TechCom';
}

function drawProfile() {
  const user = me();
  $('profileButton').replaceChildren(avatar(user, true),
    h('span', {}, h('strong', {}, user.name), h('small', {}, user.status || 'Set a status')));
}

// A small live map: you on the left, the servers on the right, and the line you are using.
export function networkMap(servers, current, down = []) {
  const all = [...servers, ...down].sort();
  const y = (i) => all.length === 1 ? 32 : 12 + i * 40 / (all.length - 1);
  return svg('svg', { viewBox: '0 0 120 64', class: 'map', 'aria-hidden': 'true' },
    ...all.map((name, i) => svg('path', { d: `M18 32C56 32 60 ${y(i)} 100 ${y(i)}`, class: name === current ? 'wire live' : 'wire' })),
    ...all.map((name, i) => svg('circle', { cx: 102, cy: y(i), r: 7, class: down.includes(name) ? 'node down' : name === current ? 'node live' : 'node' })),
    svg('circle', { cx: 16, cy: 32, r: 9, class: 'you' }));
}

function drawNetwork() {
  const { server, servers } = state;
  for (const name of servers) state.knownServers.add(name);
  const down = [...state.knownServers].filter(name => !servers.includes(name));
  const others = servers.length - 1;
  $('network').classList.toggle('lost', !server);
  $('network').replaceChildren(networkMap(servers, server, down), h('p', {},
    h('strong', {}, server ? `On ${server}` : 'Reconnecting…'),
    h('small', {}, !server ? 'Messages you write now are kept and sent later.'
      : down.length ? `${down.join(', ')} is down. You are still connected.`
        : others ? `${plural(others, 'other server')} ready to take over` : 'The only server running')));
}
