import { once } from 'node:events';
import { io } from 'socket.io-client';
import { createApp } from '../src/app.js';
import { MemoryStore } from '../src/stores/memory.js';
import { RedisStore } from '../src/stores/redis.js';

const { REDIS_URL } = process.env;
let shared;

// A store for each server. With REDIS_URL they are separate connections to a real Redis.
// Without it, the servers of one test share a MemoryStore, which behaves the same way.
export async function createStores(count) {
  if (!REDIS_URL) {
    shared = new MemoryStore();
    return Array(count).fill(shared);
  }
  const stores = await Promise.all(Array.from({ length: count }, () => RedisStore.connect(REDIS_URL)));
  await stores[0].client.flushDb();
  return stores;
}

export async function startServers(count = 1) {
  const stores = await createStores(count);
  const servers = [];
  for (const [i, store] of stores.entries()) {
    const app = await createApp({ store, name: `server-${i + 1}` });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    servers.push({ ...app, store, url: `http://127.0.0.1:${app.server.address().port}` });
  }
  return {
    servers,
    stop: async () => {
      for (const server of servers) await server.close();
      for (const store of new Set(stores)) await store.close();
    }
  };
}

export async function post(url, path, body, headers = {}) {
  const response = await fetch(url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
  });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

export async function signUp(url, username) {
  return (await post(url, '/api/register', { username, name: username, password: 'a long password' })).cookie;
}

// Connects like the browser does. `events` collects everything the server sends.
export async function connect(url, cookie) {
  const socket = io(url, { transports: ['websocket'], extraHeaders: { cookie }, forceNew: true, reconnection: false });
  const events = [];
  socket.onAny((name, data) => events.push({ name, data }));
  const ready = await new Promise((resolve, reject) => {
    socket.once('ready', resolve);
    socket.once('connect_error', reject);
  });
  const ask = async (name, data) => {
    const answer = await socket.timeout(3000).emitWithAck(name, data);
    if (!answer.ok) throw Object.assign(new Error(answer.error), { code: answer.code });
    return answer.data;
  };
  return { socket, events, ready, ask, waitFor: (name, test) => waitFor(() => events.find(e => e.name === name && (!test || test(e.data)))?.data) };
}

export async function waitFor(check, time = 3000) {
  const end = Date.now() + time;
  while (Date.now() < end) {
    const found = await check();
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('Waited too long');
}

let count = 0;
export const clientId = () => `test-message-${++count}`;
