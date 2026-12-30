import { randomBytes } from 'node:crypto';
import { ChatError } from './errors.js';

const PAGE = 40;
const KEEP = 5000; // messages per channel
const SEARCH_DEPTH = 1000; // newest messages searched per channel
const IMAGE_TYPES = {
  'image/png': [0x89, 0x50, 0x4e, 0x47],
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/gif': [0x47, 0x49, 0x46, 0x38],
  'image/webp': [0x52, 0x49, 0x46, 0x46]
};
export const IMAGE_LIMIT = 3 * 1024 * 1024;

const text = (value, length) => (typeof value === 'string' ? value : '').trim().slice(0, length);
const room = (channelId) => `channel:${channelId}`;
const personal = (username) => `user:${username}`;

// Channels, messages and who may see them. Every change is saved in the store,
// then published so that every server can pass it on to the people connected to it.
export class Chat {
  constructor(store, accounts) {
    this.store = store;
    this.accounts = accounts;
  }

  async createDefaults() {
    await this.#addChannel({ id: 'general', name: 'general', topic: 'Say hello and share news', kind: 'public' });
    await this.#addChannel({ id: 'random', name: 'random', topic: 'Anything that is not work', kind: 'public' });
  }

  async welcome(username) {
    await Promise.all(['general', 'random'].map(id => this.store.sadd(`members:${id}`, username)));
    await this.#send('everyone', 'user', (await this.accounts.list()).find(user => user.username === username));
    for (const id of ['general', 'random']) await this.#announce(await this.#channel(id));
  }

  // ---- Channels ----

  async listChannels(username) {
    const all = Object.values(await this.store.hgetall('channels')).map(value => JSON.parse(value));
    const views = await Promise.all(all.map(async channel => {
      const members = await this.store.smembers(`members:${channel.id}`);
      if (channel.kind !== 'public' && !members.includes(username)) return null;
      const view = { ...channel, members };
      if (members.includes(username)) {
        const read = Number(await this.store.hget(`reads:${channel.id}`, username));
        view.unread = await this.store.zcount(`order:${channel.id}`, read + 1);
        const [last] = await this.store.zrange(`order:${channel.id}`, { limit: 1, reverse: true });
        view.lastId = Number(last ?? 0);
        view.reads = channel.kind === 'direct' ? await this.store.hgetall(`reads:${channel.id}`) : {};
      }
      return view;
    }));
    return views.filter(Boolean);
  }

  async createChannel(username, { name, topic, isPrivate }) {
    const slug = text(name, 60).toLowerCase().replace(/[\s_]+/g, '-').replace(/[^\p{L}\p{N}-]/gu, '').replace(/^-+|-+$/g, '');
    if (slug.length < 2 || slug.length > 30) throw new ChatError('Use a channel name with 2 to 30 letters or numbers.');

    const channel = {
      id: randomBytes(6).toString('hex'),
      name: slug,
      topic: text(topic, 120),
      kind: isPrivate ? 'private' : 'public',
      createdBy: username
    };
    if (!await this.#addChannel(channel)) throw new ChatError(`There is already a channel called ${slug}.`);
    await this.#addMember(channel, username);
    return channel.id;
  }

  async openDirect(username, other) {
    if (username === other || !await this.accounts.exists(other)) throw new ChatError('That person was not found.');
    const pair = [username, other].sort();
    const channel = { id: `dm:${pair.join(':')}`, name: '', topic: '', kind: 'direct' };
    if (await this.store.hsetnew('channels', channel.id, JSON.stringify(channel))) {
      for (const member of pair) await this.#addMember(channel, member);
    }
    return channel.id;
  }

  async join(username, channelId) {
    const channel = await this.#channel(channelId);
    if (channel?.kind !== 'public') throw new ChatError('That channel was not found.');
    await this.#addMember(channel, username);
  }

  async invite(username, channelId, other) {
    const channel = await this.#openTo(username, channelId);
    if (channel.kind === 'direct') throw new ChatError('Only two people can be in a direct chat.');
    if (!await this.accounts.exists(other)) throw new ChatError('That person was not found.');
    await this.#addMember(channel, other);
  }

  async leave(username, channelId) {
    const channel = await this.#openTo(username, channelId);
    if (channel.kind === 'direct') throw new ChatError('You cannot leave a direct chat.');
    await this.store.srem(`members:${channelId}`, username);
    await this.store.publish({ type: 'leave', username, room: room(channelId) });
    await this.#send(personal(username), 'channel:left', { channelId });
    await this.#announce(channel);
  }

  async setTopic(username, channelId, topic) {
    const channel = await this.#openTo(username, channelId);
    if (channel.kind === 'direct') throw new ChatError('A direct chat has no topic.');
    channel.topic = text(topic, 120);
    await this.store.hset('channels', channelId, JSON.stringify(channel));
    await this.#announce(channel);
  }

  async roomsFor(username) {
    const channels = await this.listChannels(username);
    return channels.filter(channel => channel.members.includes(username)).map(channel => room(channel.id));
  }

  // ---- Messages ----

  // clientId is made by the sender. If the connection drops before the answer arrives, the
  // sender tries again with the same clientId, and the message is still only saved once.
  async send(username, channelId, { clientId, text: body, replyTo, image, poll }) {
    await this.#openTo(username, channelId);
    if (typeof clientId !== 'string' || !/^[\w-]{8,64}$/.test(clientId)) throw new ChatError('This message has no valid id.');
    if (await this.store.incr(`rate:${username}:${Math.floor(Date.now() / 5000)}`, 10) > 15) {
      throw new ChatError('You are sending messages too quickly.', 'slow');
    }

    const message = { user: username, text: text(body, 4000), at: Date.now() };
    if (replyTo) {
      const original = await this.#stored(channelId, replyTo);
      if (original && !original.deleted) {
        message.replyTo = { id: original.id, user: original.user, text: (original.text || original.poll?.question || 'Picture').slice(0, 140) };
      }
    }
    if (image) {
      const saved = JSON.parse(await this.store.get(`image:${image}`) ?? 'null');
      if (saved?.channelId !== channelId || saved.user !== username) throw new ChatError('That picture was not found.');
      message.image = image;
    }
    if (poll) message.poll = Chat.#cleanPoll(poll);
    if (!message.text && !message.image && !message.poll) throw new ChatError('Write a message first.');

    const claim = `sent:${username}:${clientId}`;
    let id = await this.store.incr('last-message-id');
    if (!await this.store.set(claim, String(id), { ttl: 86400, onlyNew: true })) {
      id = Number(await this.store.get(claim));
      const saved = await this.#stored(channelId, id);
      if (saved) return this.#view(saved);
    }

    message.id = id;
    message.channelId = channelId;
    message.clientId = clientId;
    await this.store.hset(`messages:${channelId}`, String(id), JSON.stringify(message));
    await this.store.zadd(`order:${channelId}`, id, String(id));
    await this.markRead(username, channelId, id);
    const view = await this.#view(message);
    await this.#send(room(channelId), 'message', view);
    await this.#trim(channelId);
    return view;
  }

  async edit(username, channelId, id, body) {
    const message = await this.#own(username, channelId, id);
    message.text = text(body, 4000);
    if (!message.text) throw new ChatError('Write a message first.');
    message.editedAt = Date.now();
    await this.#save(message);
  }

  async remove(username, channelId, id) {
    const { at, clientId, image } = await this.#own(username, channelId, id);
    if (image) await this.store.del(`image:${image}`);
    await this.store.hdel(`pins:${channelId}`, String(id));
    await this.#save({ id: Number(id), channelId, user: username, at, clientId, text: '', deleted: true });
  }

  async react(username, channelId, id, emoji) {
    const message = await this.#visible(username, channelId, id);
    if (typeof emoji !== 'string' || emoji.length > 16 || !/^\p{Extended_Pictographic}/u.test(emoji)) {
      throw new ChatError('Choose an emoji.');
    }
    const member = `${username}|${emoji}`;
    const key = `reactions:${message.id}`;
    if (!await this.store.srem(key, member)) await this.store.sadd(key, member);
    await this.#update(message);
  }

  async vote(username, channelId, id, option) {
    const message = await this.#visible(username, channelId, id);
    if (!message.poll?.options[option]) throw new ChatError('That choice was not found.');
    const key = `votes:${message.id}`;
    if (await this.store.hget(key, username) === String(option)) await this.store.hdel(key, username);
    else await this.store.hset(key, username, String(option));
    await this.#update(message);
  }

  async pin(username, channelId, id) {
    const message = await this.#visible(username, channelId, id);
    const key = `pins:${channelId}`;
    if (!await this.store.hsetnew(key, String(message.id), username)) await this.store.hdel(key, String(message.id));
    await this.#update(message);
  }

  async pinned(username, channelId) {
    await this.#openTo(username, channelId);
    return this.#load(channelId, Object.keys(await this.store.hgetall(`pins:${channelId}`)));
  }

  // One page of messages, oldest first, ending just before the message with id `before`.
  async history(username, channelId, { before = Infinity } = {}) {
    await this.#openTo(username, channelId);
    const max = Number.isFinite(before) ? before - 1 : undefined;
    const ids = await this.store.zrange(`order:${channelId}`, { max, limit: PAGE + 1, reverse: true });
    return {
      messages: await this.#load(channelId, ids.slice(0, PAGE).reverse()),
      hasMore: ids.length > PAGE
    };
  }

  async markRead(username, channelId, id) {
    await this.#openTo(username, channelId);
    const before = Number(await this.store.hget(`reads:${channelId}`, username));
    if (!Number.isInteger(id) || id <= before) return;
    await this.store.hset(`reads:${channelId}`, username, String(id));
    await this.#send(room(channelId), 'read', { channelId, username, id });
  }

  async typing(username, channelId) {
    await this.#openTo(username, channelId);
    await this.#send(room(channelId), 'typing', { channelId, username });
  }

  async search(username, query) {
    const words = text(query, 100).toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const mine = (await this.listChannels(username)).filter(channel => channel.members.includes(username));
    const found = await Promise.all(mine.map(async ({ id }) => {
      const ids = await this.store.zrange(`order:${id}`, { limit: SEARCH_DEPTH, reverse: true });
      return (await this.store.hmget(`messages:${id}`, ids)).filter(Boolean).map(value => JSON.parse(value))
        .filter(message => words.every(word => `${message.text} ${message.poll?.question ?? ''}`.toLowerCase().includes(word)));
    }));
    return found.flat().sort((a, b) => b.id - a.id).slice(0, 25);
  }

  // ---- Pictures ----

  async saveImage(username, channelId, type, data) {
    await this.#openTo(username, channelId);
    const start = IMAGE_TYPES[type];
    // The first bytes must match the type, so another kind of file cannot pass as a picture.
    if (!start || !Buffer.isBuffer(data) || !start.every((byte, i) => data[i] === byte)) {
      throw new ChatError('Use a PNG, JPEG, GIF or WebP picture.');
    }
    if (await this.store.incr(`uploads:${username}`, 60) > 10) throw new ChatError('Wait a minute before adding more pictures.', 'slow');
    const id = randomBytes(12).toString('hex');
    await this.store.set(`image:${id}`, JSON.stringify({ channelId, user: username, type, data: data.toString('base64') }));
    return id;
  }

  async image(username, id) {
    const saved = JSON.parse(await this.store.get(`image:${id}`) ?? 'null');
    if (!saved || !await this.store.sismember(`members:${saved.channelId}`, username)) return null;
    return { type: saved.type, data: Buffer.from(saved.data, 'base64') };
  }

  // ---- Helpers ----

  async #channel(channelId) {
    const value = typeof channelId === 'string' && await this.store.hget('channels', channelId);
    return value ? JSON.parse(value) : null;
  }

  // Returns the channel, or refuses if the user is not in it. A hidden channel looks like a missing one.
  async #openTo(username, channelId) {
    const channel = await this.#channel(channelId);
    if (!channel || !await this.store.sismember(`members:${channelId}`, username)) {
      throw new ChatError('That channel was not found.', 'missing');
    }
    return channel;
  }

  async #addChannel(channel) {
    if (!await this.store.hsetnew('channel-names', channel.name, channel.id)) return false;
    await this.store.hset('channels', channel.id, JSON.stringify(channel));
    return true;
  }

  async #addMember(channel, username) {
    if (await this.store.sadd(`members:${channel.id}`, username)) {
      // Messages from before someone joined are not unread for them.
      const [last] = await this.store.zrange(`order:${channel.id}`, { limit: 1, reverse: true });
      if (last) await this.store.hset(`reads:${channel.id}`, username, last);
      await this.store.publish({ type: 'join', username, room: room(channel.id) });
      await this.#announce(channel);
    }
  }

  // Tells everyone who may see a channel what it looks like now.
  async #announce(channel) {
    const view = { ...channel, members: await this.store.smembers(`members:${channel.id}`) };
    await this.#send(channel.kind === 'public' ? 'everyone' : room(channel.id), 'channel', view);
  }

  #send(to, event, data) {
    return this.store.publish({ type: 'send', to, event, data });
  }

  async #stored(channelId, id) {
    const value = await this.store.hget(`messages:${channelId}`, String(id));
    return value && JSON.parse(value);
  }

  async #visible(username, channelId, id) {
    await this.#openTo(username, channelId);
    const message = await this.#stored(channelId, id);
    if (!message || message.deleted) throw new ChatError('That message was not found.', 'missing');
    return message;
  }

  async #own(username, channelId, id) {
    const message = await this.#visible(username, channelId, id);
    if (message.user !== username) throw new ChatError('You can only change your own messages.');
    return message;
  }

  async #save(message) {
    await this.store.hset(`messages:${message.channelId}`, String(message.id), JSON.stringify(message));
    await this.#update(message);
  }

  async #update(message) {
    await this.#send(room(message.channelId), 'message:update', await this.#view(message));
  }

  async #load(channelId, ids) {
    const values = await this.store.hmget(`messages:${channelId}`, ids);
    return Promise.all(values.filter(Boolean).map(value => this.#view(JSON.parse(value))));
  }

  // Reactions, votes and pins are kept apart from the message, so two people
  // changing them at the same moment on different servers cannot undo each other.
  async #view(message) {
    if (message.deleted) return { ...message, reactions: {}, pinned: false };
    const [reactions, votes, pinnedBy] = await Promise.all([
      this.store.smembers(`reactions:${message.id}`),
      message.poll ? this.store.hgetall(`votes:${message.id}`) : {},
      this.store.hget(`pins:${message.channelId}`, String(message.id))
    ]);
    const view = { ...message, reactions: {}, pinned: Boolean(pinnedBy) };
    for (const member of reactions.sort()) {
      const [username, emoji] = member.split('|');
      (view.reactions[emoji] ??= []).push(username);
    }
    if (message.poll) view.votes = votes;
    return view;
  }

  async #trim(channelId) {
    const count = await this.store.zcount(`order:${channelId}`, 0);
    if (count <= KEEP) return;
    for (const id of await this.store.zrange(`order:${channelId}`, { limit: count - KEEP })) {
      const old = await this.#stored(channelId, id);
      if (old?.image) await this.store.del(`image:${old.image}`);
      await this.store.zrem(`order:${channelId}`, id);
      await this.store.hdel(`messages:${channelId}`, id);
      await this.store.hdel(`pins:${channelId}`, id);
      await this.store.del(`reactions:${id}`);
      await this.store.del(`votes:${id}`);
    }
  }

  static #cleanPoll({ question, options }) {
    const choices = [...new Set((Array.isArray(options) ? options : []).map(option => text(option, 80)).filter(Boolean))];
    const asked = text(question, 200);
    if (!asked || choices.length < 2 || choices.length > 6) throw new ChatError('A poll needs a question and 2 to 6 different choices.');
    return { question: asked, options: choices };
  }
}
