import { createApp } from './app.js';
import { MemoryStore } from './stores/memory.js';
import { RedisStore } from './stores/redis.js';

const { PORT = 3000, REDIS_URL, SERVER_NAME = `server-${PORT}`, TRUST_PROXY, SECURE_COOKIE } = process.env;

const store = REDIS_URL ? await RedisStore.connect(REDIS_URL) : new MemoryStore();
const app = await createApp({
  store,
  name: SERVER_NAME,
  trustProxy: TRUST_PROXY === '1',
  secureCookie: SECURE_COOKIE === '1'
});

app.server.listen(PORT, () => {
  console.log(`TechCom (${SERVER_NAME}) is running on http://localhost:${PORT}`);
  if (!REDIS_URL) console.log('No REDIS_URL, so messages are kept in memory and are lost when it stops.');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    setTimeout(() => process.exit(1), 5000).unref();
    await app.close();
    await store.close();
    process.exit(0);
  });
}
