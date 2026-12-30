import { createClient } from 'redis';

const PREFIX = 'techcom:';
const EVENTS = `${PREFIX}events`;

// Keeps everything in Redis, so any number of servers can share one chat.
export class RedisStore {
  static async connect(url) {
    const store = new RedisStore();
    // A connection that is subscribed cannot run commands, so there are two.
    store.client = createClient({ url, RESP: 2 });
    store.subscriber = store.client.duplicate();
    for (const client of [store.client, store.subscriber]) {
      client.on('error', (error) => console.error('Redis:', error.message));
    }
    await Promise.all([store.client.connect(), store.subscriber.connect()]);
    return store;
  }

  get(key) {
    return this.client.get(PREFIX + key);
  }

  async set(key, value, { ttl, onlyNew } = {}) {
    const options = [];
    if (ttl) options.push('EX', String(ttl));
    if (onlyNew) options.push('NX');
    return await this.client.sendCommand(['SET', PREFIX + key, value, ...options]) === 'OK';
  }

  del(key) {
    return this.client.del(PREFIX + key);
  }

  async incr(key, ttl) {
    const count = await this.client.incr(PREFIX + key);
    if (ttl && count === 1) await this.client.expire(PREFIX + key, ttl);
    return count;
  }

  async hget(key, field) {
    return await this.client.hGet(PREFIX + key, field) ?? null;
  }

  async hmget(key, fields) {
    return fields.length ? this.client.hmGet(PREFIX + key, fields) : [];
  }

  async hgetall(key) {
    return { ...await this.client.hGetAll(PREFIX + key) };
  }

  hset(key, field, value) {
    return this.client.hSet(PREFIX + key, field, value);
  }

  async hsetnew(key, field, value) {
    return Boolean(await this.client.hSetNX(PREFIX + key, field, value));
  }

  hdel(key, field) {
    return this.client.hDel(PREFIX + key, field);
  }

  async sadd(key, member) {
    return Boolean(await this.client.sAdd(PREFIX + key, member));
  }

  async srem(key, member) {
    return Boolean(await this.client.sRem(PREFIX + key, member));
  }

  smembers(key) {
    return this.client.sMembers(PREFIX + key);
  }

  async sismember(key, member) {
    return Boolean(await this.client.sIsMember(PREFIX + key, member));
  }

  zadd(key, score, member) {
    return this.client.zAdd(PREFIX + key, { score, value: member });
  }

  zrem(key, member) {
    return this.client.zRem(PREFIX + key, member);
  }

  zcount(key, min) {
    return this.client.zCount(PREFIX + key, min, '+inf');
  }

  zrange(key, { min = '-inf', max = '+inf', limit, reverse = false } = {}) {
    const [from, to] = reverse ? [max, min] : [min, max];
    return this.client.zRange(PREFIX + key, String(from), String(to), {
      BY: 'SCORE',
      ...(reverse && { REV: true }),
      ...(limit && { LIMIT: { offset: 0, count: limit } })
    });
  }

  publish(event) {
    return this.client.publish(EVENTS, JSON.stringify(event));
  }

  async subscribe(handler) {
    const listener = (text) => handler(JSON.parse(text));
    await this.subscriber.subscribe(EVENTS, listener);
    return () => this.subscriber.unsubscribe(EVENTS, listener);
  }

  async close() {
    await Promise.allSettled([this.client.close(), this.subscriber.close()]);
  }
}
