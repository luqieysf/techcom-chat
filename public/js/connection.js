import { io } from '/socket.io/socket.io.esm.min.js';
import { toast } from './dom.js';
import { changed, state } from './state.js';

let socket;
let sending = false;

// `handlers` maps the names of server events to functions.
export function connect(handlers) {
  socket = io({ transports: ['websocket'], reconnectionDelay: 300, reconnectionDelayMax: 2000 });
  for (const [name, handler] of Object.entries(handlers)) socket.on(name, handler);

  socket.on('disconnect', (reason) => {
    state.server = null;
    changed('network');
    // The server closes the connection on purpose after signing out.
    if (reason === 'io server disconnect') socket.connect();
  });
  socket.on('connect_error', (error) => {
    if (error.message === 'signed-out') location.reload();
    // Errors sent by the server itself are not retried by Socket.IO.
    else if (!socket.active) setTimeout(() => socket.connect(), 1000);
  });
}

// Asks the server for something and waits for the answer.
export async function ask(name, data = {}) {
  if (!socket?.connected) throw Object.assign(new Error('You are not connected. Try again in a moment.'), { code: 'offline' });
  let answer;
  try {
    answer = await socket.timeout(5000).emitWithAck(name, data);
  } catch {
    throw Object.assign(new Error('The server did not answer. Try again.'), { code: 'offline' });
  }
  if (!answer.ok) throw Object.assign(new Error(answer.error), { code: answer.code });
  return answer.data;
}

// ---- Outbox: a message stays here until a server confirms it, even if the connection or page is lost ----

const boxKey = () => `outbox:${state.me}`;
const saveOutbox = () => sessionStorage.setItem(boxKey(), JSON.stringify(state.outbox));

export function openOutbox() {
  state.outbox = JSON.parse(sessionStorage.getItem(boxKey()) ?? '[]');
}

export function queueMessage(message) {
  state.outbox.push({ ...message, clientId: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`, at: Date.now() });
  saveOutbox();
  changed('messages');
  sendOutbox();
}

export function clearFromOutbox(clientId) {
  const count = state.outbox.length;
  state.outbox = state.outbox.filter(message => message.clientId !== clientId);
  if (state.outbox.length !== count) saveOutbox();
}

// Sends in order, one at a time. The clientId lets the server ignore a message it already has.
export async function sendOutbox() {
  if (sending) return;
  sending = true;
  while (state.outbox.length && state.server) {
    const [message] = state.outbox;
    const { at, ...request } = message;
    try {
      await ask('message:send', request);
      clearFromOutbox(message.clientId);
    } catch (error) {
      if (error.code === 'offline' || error.code === 'server') await new Promise(resolve => setTimeout(resolve, 1000));
      else if (error.code === 'slow') await new Promise(resolve => setTimeout(resolve, 2500));
      else {
        clearFromOutbox(message.clientId);
        toast(`Not sent: ${error.message}`, true);
        changed('messages');
      }
    }
  }
  sending = false;
}
