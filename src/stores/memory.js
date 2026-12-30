import { EventEmitter } from 'node:events';

// Keeps everything in this process. Used for `npm start` without Redis, and by the tests.
// It has the same methods as RedisStore, so the rest of the app cannot tell them apart.
export class MemoryStore {
  #data = new Map();
  #expiry = new Map();
  #bus = new EventEmitter().setMaxListeners(0);

  #read(key, create) {
    if (this.#expiry.get(key) <= Date.now()) {
      this.#data.delete(key);
      this.#expiry.delete(key);
    }
    if (!this.#data.has(key) && create) this.#data.set(key, create());
    return this.#data.get(key);
  }

  // Values, with an optional lifetime in seconds. onlyNew refuses to replace a value.
  async get(key) {
    return this.#read(key) ?? null;
  }

  async set(key, value, { ttl, onlyNew } = {}) {
    if (onlyNew && this.#read(key) !== undefined) return false;
    this.#data.set(key, value);
    if (ttl) this.#expiry.set(key, Date.now() + ttl * 1000);
    else this.#expiry.delete(key);
    return true;
  }

  async del(key) {
    this.#data.delete(key);
    this.#expiry.delete(key);
  }

  // Counts up from 1. The lifetime starts at the first count.
  async incr(key, ttl) {
    const count = Number(this.#read(key) ?? 0) + 1;
    this.#data.set(key, String(count));
    if (ttl && count === 1) this.#expiry.set(key, Date.now() + ttl * 1000);
    return count;
  }

  // Hashes
  async hget(key, field) {
    return this.#read(key)?.get(field) ?? null;
  }

  async hmget(key, fields) {
    return fields.map(field => this.#read(key)?.get(field) ?? null);
  }

  async hgetall(key) {
    return Object.fromEntries(this.#read(key) ?? []);
  }

  async hset(key, field, value) {
    this.#read(key, () => new Map()).set(field, value);
  }

  async hsetnew(key, field, value) {
    const hash = this.#read(key, () => new Map());
    if (hash.has(field)) return false;
    hash.set(field, value);
    return true;
  }

  async hdel(key, field) {
    this.#read(key)?.delete(field);
  }

  // Sets
  async sadd(key, member) {
    const set = this.#read(key, () => new Set());
    const isNew = !set.has(member);
    set.add(member);
    return isNew;
  }

  async srem(key, member) {
    return this.#read(key)?.delete(member) ?? false;
  }

  async smembers(key) {
    return [...this.#read(key) ?? []];
  }

  async sismember(key, member) {
    return this.#read(key)?.has(member) ?? false;
  }

  // Sorted sets: members ordered by a number
  async zadd(key, score, member) {
    this.#read(key, () => new Map()).set(member, score);
  }

  async zrem(key, member) {
    this.#read(key)?.delete(member);
  }

  async zcount(key, min) {
    return [...this.#read(key)?.values() ?? []].filter(score => score >= min).length;
  }

  async zrange(key, { min = -Infinity, max = Infinity, limit = Infinity, reverse = false } = {}) {
    const found = [...this.#read(key) ?? []]
      .filter(([, score]) => score >= min && score <= max)
      .sort((a, b) => a[1] - b[1]);
    if (reverse) found.reverse();
    return found.slice(0, limit).map(([member]) => member);
  }

  // Sends an event to every server, this one included.
  async publish(event) {
    this.#bus.emit('event', JSON.stringify(event));
  }

  async subscribe(handler) {
    const listener = (text) => handler(JSON.parse(text));
    this.#bus.on('event', listener);
    return async () => { this.#bus.off('event', listener); };
  }

  async close() {}
}
