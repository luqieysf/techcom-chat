import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { ChatError } from './errors.js';

const hashPassword = promisify(scrypt);
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const COLOURS = 6;

const sessionKey = (token) => `session:${createHash('sha256').update(token).digest('hex')}`;
const clean = (value, length) => String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, length);

// Users, passwords and sessions.
export class Accounts {
  constructor(store) {
    this.store = store;
  }

  async register({ username, name, password }, ip) {
    await this.#limit(`joins:${ip}`, 30, 3600);
    const id = clean(username, 30).toLowerCase();
    if (!/^[a-z0-9_]{3,20}$/.test(id)) {
      throw new ChatError('Use 3 to 20 letters, numbers or underscores for your username.');
    }
    this.#checkPassword(password);

    const salt = randomBytes(16).toString('hex');
    const hash = await hashPassword(password, salt, 64);
    const user = {
      username: id,
      name: clean(name, 40) || id,
      status: '',
      colour: [...id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % COLOURS,
      password: `${salt}:${hash.toString('hex')}`
    };
    if (!await this.store.hsetnew('users', id, JSON.stringify(user))) {
      throw new ChatError('That username is taken. Try another one.');
    }
    return Accounts.publicView(user);
  }

  async login({ username, password }, ip) {
    const id = clean(username, 30).toLowerCase();
    const tries = `tries:${ip}:${id}`;
    await this.#limit(tries, 10, 900);

    const user = await this.#load(id);
    // An unknown username takes as long as a wrong password, so neither can be guessed from the time.
    const [salt, hash] = (user?.password ?? `none:${'0'.repeat(128)}`).split(':');
    const given = await hashPassword(String(password ?? '').slice(0, 200), salt, 64);
    if (!timingSafeEqual(given, Buffer.from(hash, 'hex')) || !user) {
      throw new ChatError('Wrong username or password.');
    }
    await this.store.del(tries);
    return Accounts.publicView(user);
  }

  // Only a hash of the token is stored, so a leaked database cannot be used to sign in.
  async startSession(username) {
    const token = randomBytes(32).toString('base64url');
    await this.store.set(sessionKey(token), username, { ttl: SESSION_SECONDS });
    return { token, seconds: SESSION_SECONDS };
  }

  async fromSession(token) {
    const username = token && await this.store.get(sessionKey(token));
    const user = username && await this.#load(username);
    return user ? { user: Accounts.publicView(user), session: sessionKey(token) } : null;
  }

  async endSession(token) {
    if (token) await this.store.del(sessionKey(token));
  }

  async updateProfile(username, { name, status, colour }) {
    const user = await this.#load(username);
    user.name = clean(name, 40) || username;
    user.status = clean(status, 60);
    if (Number.isInteger(colour) && colour >= 0 && colour < COLOURS) user.colour = colour;
    await this.store.hset('users', username, JSON.stringify(user));
    return Accounts.publicView(user);
  }

  async exists(username) {
    return typeof username === 'string' && Boolean(await this.store.hget('users', username));
  }

  async list() {
    return Object.values(await this.store.hgetall('users')).map(text => Accounts.publicView(JSON.parse(text)));
  }

  async #load(username) {
    const text = await this.store.hget('users', username);
    return text && JSON.parse(text);
  }

  #checkPassword(password) {
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
      throw new ChatError('Use a password with at least 8 characters.');
    }
  }

  async #limit(key, most, seconds) {
    if (await this.store.incr(key, seconds) > most) {
      throw new ChatError('Too many tries. Wait a few minutes and try again.', 'slow');
    }
  }

  static publicView({ username, name, status, colour }) {
    return { username, name, status, colour };
  }
}
