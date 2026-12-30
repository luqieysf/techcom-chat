import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Accounts } from './accounts.js';
import { Chat, IMAGE_LIMIT } from './chat.js';
import { ChatError } from './errors.js';
import { Live } from './live.js';

const COOKIE = 'techcom_session';
const folder = (path) => fileURLToPath(new URL(path, import.meta.url));

function readSession(request) {
  const cookies = (request.headers.cookie ?? '').split(';').map(part => part.trim().split('='));
  return cookies.find(([name]) => name === COOKIE)?.[1];
}

// Builds one chat server. Several of them can share one store.
export async function createApp({ store, name, trustProxy = false, secureCookie = false }) {
  const accounts = new Accounts(store);
  const chat = new Chat(store, accounts);
  await chat.createDefaults();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy ? 1 : false);

  app.use((request, response, next) => {
    response.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    });
    next();
  });
  app.use(express.static(folder('../public')));
  app.use('/fonts', express.static(folder('../node_modules/@fontsource-variable'), { maxAge: '30d' }));

  const signIn = async (response, user) => {
    const { token, seconds } = await accounts.startSession(user.username);
    response.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: secureCookie, maxAge: seconds * 1000 });
    response.json({ user });
  };
  const signedIn = async (request, response, next) => {
    const found = await accounts.fromSession(readSession(request));
    if (!found) return response.status(401).json({ error: 'Sign in first.' });
    request.username = found.user.username;
    request.session = found.session;
    next();
  };

  app.get('/health', async (request, response) => {
    await store.get('health');
    response.json({ ok: true, server: name });
  });
  app.post('/api/register', express.json({ limit: '10kb' }), async (request, response) => {
    const user = await accounts.register(request.body ?? {}, request.ip);
    await chat.welcome(user.username);
    await signIn(response, user);
  });
  app.post('/api/login', express.json({ limit: '10kb' }), async (request, response) => {
    await signIn(response, await accounts.login(request.body ?? {}, request.ip));
  });
  app.post('/api/logout', signedIn, async (request, response) => {
    await accounts.endSession(readSession(request));
    await store.publish({ type: 'signout', session: request.session });
    response.clearCookie(COOKIE).json({ ok: true });
  });
  app.get('/api/me', async (request, response) => {
    response.json({ user: (await accounts.fromSession(readSession(request)))?.user ?? null });
  });
  app.post('/api/images', signedIn, express.raw({ type: 'image/*', limit: IMAGE_LIMIT }), async (request, response) => {
    const id = await chat.saveImage(request.username, request.query.channel, request.headers['content-type'], request.body);
    response.json({ id });
  });
  app.get('/images/:id', signedIn, async (request, response) => {
    const image = await chat.image(request.username, request.params.id);
    if (!image) return response.status(404).json({ error: 'That picture was not found.' });
    response.set({ 'Content-Type': image.type, 'Cache-Control': 'private, max-age=86400' }).send(image.data);
  });

  app.use((error, request, response, next) => {
    if (response.headersSent) return next(error);
    if (error instanceof ChatError) return response.status(error.code === 'slow' ? 429 : 400).json({ error: error.message });
    if (error.type === 'entity.too.large') return response.status(413).json({ error: 'That picture is too big. The limit is 3 MB.' });
    if (error.status >= 400 && error.status < 500) return response.status(error.status).json({ error: 'That request could not be read.' });
    console.error(error);
    response.status(500).json({ error: 'Something went wrong. Try again.' });
  });

  const server = createServer(app);
  const live = new Live({ server, store, accounts, chat, name, readSession });
  await live.start();
  return { server, chat, accounts, close: () => live.stop() };
}
