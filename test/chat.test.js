import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Accounts } from '../src/accounts.js';
import { Chat } from '../src/chat.js';
import { clientId, createStores } from './helpers.js';

let store, accounts, chat;

before(async () => {
  [store] = await createStores(1);
  accounts = new Accounts(store);
  chat = new Chat(store, accounts);
  await chat.createDefaults();
  for (const username of ['aina', 'ben', 'chong']) {
    await accounts.register({ username, name: username, password: 'a long password' }, 'test');
    await chat.welcome(username);
  }
});
after(() => store.close());

const say = (user, text, more = {}, channel = 'general') => chat.send(user, channel, { clientId: clientId(), text, ...more });
const latest = async (id, channel = 'general') => (await chat.history('aina', channel)).messages.find(message => message.id === id);

test('refuses bad and taken usernames, and short passwords', async () => {
  const register = (username, password) => accounts.register({ username, password }, 'test');
  await assert.rejects(register('a b', 'a long password'), /3 to 20 letters/);
  await assert.rejects(register('dina', 'short'), /at least 8/);
  await assert.rejects(register('AINA', 'a long password'), /taken/);
});

test('signs in with the right password only, and never shows it', async () => {
  const user = await accounts.login({ username: 'Aina', password: 'a long password' }, 'ip');
  assert.deepEqual(Object.keys(user).sort(), ['colour', 'name', 'status', 'username']);
  await assert.rejects(accounts.login({ username: 'aina', password: 'wrong password' }, 'ip'), /Wrong username or password/);
  await assert.rejects(accounts.login({ username: 'nobody', password: 'wrong password' }, 'ip'), /Wrong username or password/);
});

test('stops password guessing after ten tries', async () => {
  for (let i = 0; i < 10; i++) await assert.rejects(accounts.login({ username: 'ben', password: 'guess' }, 'thief'), /Wrong/);
  await assert.rejects(accounts.login({ username: 'ben', password: 'a long password' }, 'thief'), /Too many tries/);
  await accounts.login({ username: 'ben', password: 'a long password' }, 'home');
});

test('a message sent twice with the same id is saved once', async () => {
  const id = clientId();
  const first = await chat.send('aina', 'general', { clientId: id, text: 'Only once' });
  const second = await chat.send('aina', 'general', { clientId: id, text: 'Only once' });
  assert.equal(first.id, second.id);
  assert.equal((await chat.history('ben', 'general')).messages.filter(message => message.text === 'Only once').length, 1);
});

test('people outside a private channel cannot see, find or write in it', async () => {
  const secret = await chat.createChannel('aina', { name: 'Secret Plans', isPrivate: true });
  await say('aina', 'pineapple', {}, secret);
  for (const attempt of [
    () => chat.history('ben', secret), () => say('ben', 'hi', {}, secret), () => chat.join('ben', secret),
    () => chat.invite('ben', secret, 'ben'), () => chat.pinned('ben', secret), () => chat.typing('ben', secret)
  ]) await assert.rejects(attempt(), /not found/);
  assert.equal((await chat.listChannels('ben')).some(channel => channel.id === secret), false);
  assert.equal((await chat.search('ben', 'pineapple')).length, 0);

  await chat.invite('aina', secret, 'ben');
  assert.equal((await chat.search('ben', 'PINE')).length, 1);
  await chat.leave('ben', secret);
  await assert.rejects(chat.history('ben', secret), /not found/);
});

test('direct chats are shared by two people, whoever starts them', async () => {
  const id = await chat.openDirect('ben', 'aina');
  assert.equal(await chat.openDirect('aina', 'ben'), id);
  await assert.rejects(chat.history('chong', id), /not found/);
  await assert.rejects(chat.openDirect('aina', 'aina'), /not found/);
});

test('counts unread messages until they are read', async () => {
  const id = await chat.createChannel('aina', { name: 'counting' });
  const unread = async () => (await chat.listChannels('ben')).find(channel => channel.id === id).unread;
  await say('aina', 'before ben', {}, id);
  await chat.join('ben', id);
  assert.equal(await unread(), 0);
  await say('aina', 'one', {}, id);
  const last = await say('aina', 'two', {}, id);
  assert.equal(await unread(), 2);
  await chat.markRead('ben', id, last.id);
  assert.equal(await unread(), 0);
});

test('only the writer can edit or delete a message', async () => {
  const { id } = await say('aina', 'helo');
  await assert.rejects(chat.edit('ben', 'general', id, 'mine now'), /your own/);
  await assert.rejects(chat.remove('ben', 'general', id), /your own/);
  await chat.edit('aina', 'general', id, 'hello');
  assert.equal((await latest(id)).text, 'hello');
  await chat.pin('ben', 'general', id);
  await chat.remove('aina', 'general', id);
  const gone = await latest(id);
  assert.deepEqual([gone.text, gone.deleted, gone.pinned], ['', true, false]);
  assert.equal((await chat.pinned('ben', 'general')).length, 0);
});

test('reactions switch on and off for each person', async () => {
  const { id } = await say('aina', 'cake?');
  await Promise.all([chat.react('ben', 'general', id, '🎂'), chat.react('chong', 'general', id, '🎂')]);
  assert.deepEqual((await latest(id)).reactions, { '🎂': ['ben', 'chong'] });
  await chat.react('ben', 'general', id, '🎂');
  assert.deepEqual((await latest(id)).reactions, { '🎂': ['chong'] });
  await assert.rejects(chat.react('ben', 'general', id, '<b>'), /Choose an emoji/);
});

test('a poll keeps one vote for each person', async () => {
  const { id } = await say('aina', '', { poll: { question: 'Lunch?', options: ['Nasi lemak', 'Laksa', 'Laksa', ' '] } });
  await chat.vote('ben', 'general', id, 0);
  await chat.vote('ben', 'general', id, 1);
  await chat.vote('chong', 'general', id, 1);
  const poll = await latest(id);
  assert.deepEqual(poll.poll.options, ['Nasi lemak', 'Laksa']);
  assert.deepEqual(poll.votes, { ben: '1', chong: '1' });
  await assert.rejects(chat.vote('ben', 'general', id, 7), /not found/);
  await assert.rejects(say('aina', '', { poll: { question: 'Lunch?', options: ['One'] } }), /2 to 6/);
});

test('replies keep a short copy of the original', async () => {
  const original = await say('ben', 'Where is the meeting?');
  const reply = await say('aina', 'Room 4', { replyTo: original.id });
  assert.deepEqual(reply.replyTo, { id: original.id, user: 'ben', text: 'Where is the meeting?' });
});

test('history comes in pages without gaps or repeats', async () => {
  const id = await chat.createChannel('chong', { name: 'long-story' });
  for (let i = 0; i < 90; i++) {
    await store.zadd(`order:${id}`, i + 1, String(i + 1));
    await store.hset(`messages:${id}`, String(i + 1), JSON.stringify({ id: i + 1, channelId: id, user: 'chong', text: `${i}` }));
  }
  const seen = [];
  let page = await chat.history('chong', id);
  seen.unshift(...page.messages);
  while (page.hasMore) {
    page = await chat.history('chong', id, { before: seen[0].id });
    seen.unshift(...page.messages);
  }
  assert.deepEqual(seen.map(message => message.text), Array.from({ length: 90 }, (_, i) => `${i}`));
});

test('pictures must be real pictures, and stay inside their channel', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  await assert.rejects(chat.saveImage('aina', 'general', 'image/png', Buffer.from('<script>')), /PNG, JPEG/);
  await assert.rejects(chat.saveImage('aina', 'general', 'image/svg+xml', png), /PNG, JPEG/);
  const channel = await chat.createChannel('aina', { name: 'photos', isPrivate: true });
  const image = await chat.saveImage('aina', channel, 'image/png', png);
  assert.deepEqual((await chat.image('aina', image)).data, png);
  assert.equal(await chat.image('ben', image), null);
  await assert.rejects(say('aina', '', { image }), /not found/);
  const message = await say('aina', '', { image }, channel);
  await chat.remove('aina', channel, message.id);
  assert.equal(await chat.image('aina', image), null);
});

test('slows down someone who floods a channel', async () => {
  await accounts.register({ username: 'flood', password: 'a long password' }, 'test');
  await chat.welcome('flood');
  const results = await Promise.allSettled(Array.from({ length: 40 }, () => say('flood', 'spam')));
  assert.ok(results.some(result => result.reason?.code === 'slow'));
});
