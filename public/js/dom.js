export const $ = (id) => document.getElementById(id);
export const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// Builds elements from text, never from HTML, so a message cannot run as code.
export function h(tag, properties = {}, ...children) {
  const { data, ...rest } = properties;
  const element = Object.assign(document.createElement(tag), rest);
  Object.assign(element.dataset, data);
  element.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
  return element;
}

const ICONS = {
  back: 'M15 5l-7 7 7 7', close: 'M6 6l12 12M18 6L6 18', plus: 'M12 5v14M5 12h14',
  send: 'M12 19V6M6 11l6-6 6 6', image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9h.01',
  poll: 'M5 20v-8M12 20V4M19 20v-5', emoji: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9 10h.01M15 10h.01M8.5 14.5q3.5 3.5 7 0',
  reply: 'M10 6l-6 6 6 6M4 12h10q6 0 6 6', edit: 'M4 20l1-4L16 5l3 3L8 19z', remove: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  pin: 'M9 4h6l-1 6 3 3v2H7v-2l3-3zM12 15v6', people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20q0-6 6-6t6 6M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5q3 1 3 5.5',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19',
  moon: 'M20 14A8 8 0 1 1 10 4a6.5 6.5 0 0 0 10 10z', lock: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3', hash: 'M9 4L7 20M17 4l-2 16M4 9h17M3 15h17'
};
export function svg(tag, attributes, ...children) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children);
  return element;
}
export const icon = (name) => svg('svg', { viewBox: '0 0 24 24', class: 'line-icon', 'aria-hidden': 'true' }, svg('path', { d: ICONS[name] }));

export const iconButton = (name, label, onclick) =>
  h('button', { type: 'button', className: 'icon', ariaLabel: label, title: label, onclick }, icon(name));

export function avatar(user, online) {
  const initials = (user?.name ?? '?').split(' ').filter(Boolean).slice(0, 2).map(word => [...word][0]).join('').toUpperCase();
  const element = h('span', { className: 'avatar', ariaHidden: 'true', data: { colour: user?.colour ?? 0 } }, initials);
  if (online !== undefined) element.append(h('i', { className: online ? 'online' : '' }));
  return element;
}

// Shown in the top layer, so messages are visible above dialogs too.
export function toast(message, isError = false) {
  const element = h('p', { className: isError ? 'error-toast' : '' }, message);
  $('toasts').append(element);
  $('toasts').hidePopover();
  $('toasts').showPopover();
  setTimeout(() => {
    element.remove();
    if (!$('toasts').childElementCount) $('toasts').hidePopover();
  }, isError ? 6000 : 3000);
}

// Runs something the user asked for, and shows them the reason if it fails.
export async function attempt(action) {
  try {
    return await action();
  } catch (error) {
    toast(error.message, true);
    return undefined;
  }
}

export const timeOf = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function dayOf(at) {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 864e5);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return new Date(at).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
}
