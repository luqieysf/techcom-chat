// Everything the page knows. The views read it, and redraw when they hear that a part changed.
export const state = {
  me: '',
  server: null, // the server this page is connected to, or null
  servers: [],
  knownServers: new Set(),
  users: new Map(),
  online: new Set(),
  channels: new Map(),
  active: '', // id of the open channel
  messages: new Map(), // channel id -> { byId: Map, hasMore }
  firstUnread: 0,
  outbox: [] // messages waiting to be sent
};

const changes = new EventTarget();
export const on = (part, listener) => changes.addEventListener(part, listener);
export const changed = (...parts) => parts.forEach(part => changes.dispatchEvent(new Event(part)));

export const me = () => state.users.get(state.me);
export const activeChannel = () => state.channels.get(state.active);
export const isMember = (channel) => channel.members.includes(state.me);
export const nameOf = (username) => state.users.get(username)?.name ?? username;

export function otherPerson(channel) {
  return state.users.get(channel.members.find(member => member !== state.me));
}

export function channelName(channel) {
  return channel.kind === 'direct' ? otherPerson(channel)?.name ?? 'Direct chat' : channel.name;
}

export function messagesOf(channelId) {
  return [...state.messages.get(channelId)?.byId.values() ?? []].sort((a, b) => a.id - b.id);
}
