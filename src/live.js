import { Server } from 'socket.io';
import { ChatError } from './errors.js';

const BEAT = 2000;
const ALIVE = 7000; // a server silent for this long counts as down

// The live connections of one server. Everything the servers must agree on goes through the store:
// each one publishes what happens, and passes what it hears on to its own connections.
export class Live {
  #sockets = new Map(); // username -> number of open connections on this server
  #lastPresence = '';

  constructor({ server, store, accounts, chat, name, readSession }) {
    Object.assign(this, { store, accounts, chat, name });
    // Without long polling, one user can use any server at any time.
    this.io = new Server(server, { transports: ['websocket'], maxHttpBufferSize: 100_000, serveClient: true });

    this.io.use(async (socket, next) => {
      try {
        const found = await accounts.fromSession(readSession(socket.request));
        if (!found) return next(new Error('signed-out'));
        socket.data.username = found.user.username;
        socket.data.session = found.session;
        next();
      } catch (error) {
        console.error(error);
        next(new Error('unavailable'));
      }
    });
    this.io.on('connection', (socket) => this.#connected(socket));
  }

  async start() {
    this.unsubscribe = await this.store.subscribe((event) => this.#heard(event));
    await this.#beat();
    this.timer = setInterval(() => this.#beat().catch(error => console.error('Beat:', error.message)), BEAT);
  }

  async stop() {
    clearInterval(this.timer);
    await this.unsubscribe?.();
    await this.store.zrem('servers', this.name).catch(() => {});
    for (const username of this.#sockets.keys()) await this.store.zrem('presence', `${this.name}|${username}`).catch(() => {});
    await this.io.close();
  }

  async #connected(socket) {
    const { username, session } = socket.data;
    this.#handle(socket);
    socket.on('disconnect', () => this.#disconnected(username));
    this.#sockets.set(username, (this.#sockets.get(username) ?? 0) + 1);
    try {
      await socket.join([`user:${username}`, `session:${session}`, ...await this.chat.roomsFor(username)]);
      await this.#beat();
      await this.store.publish({ type: 'presence' });
      const [users, channels, presence] = await Promise.all([
        this.accounts.list(), this.chat.listChannels(username), this.#presence()
      ]);
      socket.emit('ready', { me: username, server: this.name, users, channels, ...presence });
    } catch (error) {
      console.error(error);
      socket.disconnect(true);
    }
  }

  async #disconnected(username) {
    const left = this.#sockets.get(username) - 1;
    if (left > 0) return this.#sockets.set(username, left);
    this.#sockets.delete(username);
    try {
      await this.store.zrem('presence', `${this.name}|${username}`);
      await this.store.publish({ type: 'presence' });
    } catch (error) {
      console.error('Presence:', error.message);
    }
  }

  // Every request gets an answer: { ok: true, data } or { ok: false, error, code }.
  #handle(socket) {
    const { chat } = this;
    const { username } = socket.data;
    const actions = {
      'message:send': ({ channelId, ...message }) => chat.send(username, channelId, message),
      'message:edit': ({ channelId, id, text }) => chat.edit(username, channelId, id, text),
      'message:remove': ({ channelId, id }) => chat.remove(username, channelId, id),
      'message:react': ({ channelId, id, emoji }) => chat.react(username, channelId, id, emoji),
      'message:vote': ({ channelId, id, option }) => chat.vote(username, channelId, id, option),
      'message:pin': ({ channelId, id }) => chat.pin(username, channelId, id),
      'channel:history': ({ channelId, before }) => chat.history(username, channelId, { before: before ?? Infinity }),
      'channel:pinned': ({ channelId }) => chat.pinned(username, channelId),
      'channel:read': ({ channelId, id }) => chat.markRead(username, channelId, id),
      'channel:typing': ({ channelId }) => chat.typing(username, channelId),
      'channel:create': (channel) => chat.createChannel(username, channel),
      'channel:direct': ({ username: other }) => chat.openDirect(username, other),
      'channel:join': ({ channelId }) => chat.join(username, channelId),
      'channel:leave': ({ channelId }) => chat.leave(username, channelId),
      'channel:invite': ({ channelId, username: other }) => chat.invite(username, channelId, other),
      'channel:topic': ({ channelId, topic }) => chat.setTopic(username, channelId, topic),
      search: ({ query }) => chat.search(username, query),
      profile: async (changes) => {
        const user = await this.accounts.updateProfile(username, changes);
        await this.store.publish({ type: 'send', to: 'everyone', event: 'user', data: user });
      }
    };
    for (const [name, action] of Object.entries(actions)) {
      socket.on(name, async (data, answer) => {
        const reply = typeof answer === 'function' ? answer : () => {};
        try {
          reply({ ok: true, data: await action(data && typeof data === 'object' ? data : {}) });
        } catch (error) {
          const known = error instanceof ChatError;
          if (!known) console.error(name, error);
          reply({ ok: false, code: known ? error.code : 'server', error: known ? error.message : 'Something went wrong. Try again.' });
        }
      });
    }
  }

  // Something was published by this server or another one.
  #heard({ type, to, event, data, username, room, session }) {
    if (type === 'send') (to === 'everyone' ? this.io : this.io.to(to)).emit(event, data);
    if (type === 'join') this.io.in(`user:${username}`).socketsJoin(room);
    if (type === 'leave') this.io.in(`user:${username}`).socketsLeave(room);
    if (type === 'signout') this.io.in(`session:${session}`).disconnectSockets(true);
    if (type === 'presence') this.#showPresence().catch(error => console.error('Presence:', error.message));
  }

  // Says that this server and the people on it are still here. If the server crashes,
  // the entries grow old, and the other servers stop counting them.
  async #beat() {
    const now = Date.now();
    await this.store.zadd('servers', now, this.name);
    await Promise.all([...this.#sockets.keys()].map(username => this.store.zadd('presence', now, `${this.name}|${username}`)));
    await this.#showPresence();
  }

  async #presence() {
    const min = Date.now() - ALIVE;
    const [people, servers] = await Promise.all([this.store.zrange('presence', { min }), this.store.zrange('servers', { min })]);
    return { online: [...new Set(people.map(entry => entry.split('|')[1]))].sort(), servers: servers.sort() };
  }

  async #showPresence() {
    const presence = await this.#presence();
    const seen = JSON.stringify(presence);
    if (seen !== this.#lastPresence) this.io.emit('presence', presence);
    this.#lastPresence = seen;
  }
}
