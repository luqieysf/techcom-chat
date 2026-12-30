import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { clientId, connect, post, signUp, startServers, waitFor } from './helpers.js';

let one, two, stop;
const cookies = {};

before(async () => {
  ({ servers: [one, two], stop } = await startServers(2));
  for (const username of ['aina', 'ben']) cookies[username] = await signUp(one.url, username);
});
after(() => stop());

test('people on different servers share one chat', async () => {
  const aina = await connect(one.url, cookies.aina);
  const ben = await connect(two.url, cookies.ben);
  assert.deepEqual([aina.ready.server, ben.ready.server], ['server-1', 'server-2']);
  await aina.waitFor('presence', ({ online }) => online.join() === 'aina,ben');

  const sent = await aina.ask('message:send', { channelId: 'general', clientId: clientId(), text: 'Hello from server 1' });
  assert.equal((await ben.waitFor('message', message => message.id === sent.id)).text, 'Hello from server 1');
  await ben.ask('message:react', { channelId: 'general', id: sent.id, emoji: '👋' });
  assert.deepEqual((await aina.waitFor('message:update')).reactions, { '👋': ['ben'] });
  await ben.ask('channel:typing', { channelId: 'general' });
  assert.equal((await aina.waitFor('typing')).username, 'ben');
  aina.socket.disconnect();
  ben.socket.disconnect();
});

test('a new private channel reaches an invited person on the other server, and nobody else', async () => {
  cookies.chong = await signUp(two.url, 'chong');
  const [aina, ben, chong] = await Promise.all([connect(one.url, cookies.aina), connect(two.url, cookies.ben), connect(two.url, cookies.chong)]);
  const channelId = await aina.ask('channel:create', { name: 'project-x', isPrivate: true });
  await aina.ask('channel:invite', { channelId, username: 'ben' });
  await ben.waitFor('channel', channel => channel.id === channelId);
  await aina.ask('message:send', { channelId, clientId: clientId(), text: 'Just us' });
  await ben.waitFor('message', message => message.text === 'Just us');
  assert.equal(chong.events.some(({ data }) => JSON.stringify(data).includes(channelId)), false);
  for (const person of [aina, ben, chong]) person.socket.disconnect();
});

test('needs a session to connect, and signing out closes the connection', async () => {
  await assert.rejects(connect(one.url, 'techcom_session=made-up'), /signed-out/);
  const cookie = (await post(one.url, '/api/login', { username: 'ben', password: 'a long password' })).cookie;
  const ben = await connect(two.url, cookie);
  await post(one.url, '/api/logout', {}, { cookie });
  await waitFor(() => !ben.socket.connected);
  await assert.rejects(connect(two.url, cookie), /signed-out/);
});

test('answers bad requests without breaking', async () => {
  const aina = await connect(one.url, cookies.aina);
  await assert.rejects(aina.ask('message:send', null), /not found/);
  await assert.rejects(aina.ask('channel:history', { channelId: { a: 1 } }), /not found/);
  await assert.rejects(aina.ask('message:send', { channelId: 'general', clientId: clientId(), text: { a: 1 } }), /Write a message/);
  assert.equal((await fetch(`${one.url}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' })).status, 400);
  assert.equal((await fetch(`${one.url}/images/abc`)).status, 401);
  assert.equal((await (await fetch(`${two.url}/health`)).json()).server, 'server-2');
  aina.socket.disconnect();
});

test('when a server stops, its people carry on with the other one', async () => {
  const aina = await connect(one.url, cookies.aina);
  const ben = await connect(two.url, cookies.ben);
  await ben.waitFor('presence', ({ servers }) => servers.length === 2);
  await one.close();
  await waitFor(() => !aina.socket.connected);
  await ben.waitFor('presence', ({ servers }) => servers.join() === 'server-2');

  const missed = await ben.ask('message:send', { channelId: 'general', clientId: clientId(), text: 'Are you there?' });
  const back = await connect(two.url, cookies.aina);
  assert.equal(back.ready.channels.find(channel => channel.id === 'general').lastId, missed.id);
  assert.equal((await back.ask('channel:history', { channelId: 'general' })).messages.at(-1).text, 'Are you there?');
  back.socket.disconnect();
  ben.socket.disconnect();
});
