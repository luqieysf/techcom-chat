import { h } from './dom.js';

// What can be written in a message, in the order it is looked for.
const RULES = [
  { find: /```\n?([\s\S]+?)\n?```/, make: ([, code]) => h('pre', {}, h('code', {}, code)) },
  { find: /`([^`\n]+)`/, make: ([, code]) => h('code', {}, code) },
  { find: /https?:\/\/[^\s<>"]*[^\s<>".,!?;:)']/, make: ([url]) => h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url) },
  { find: /\*\*(\S(?:.*?\S)?)\*\*/, make: ([, text], people) => h('strong', {}, ...format(text, people)) },
  { find: /(?<![\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?!\w)/, make: ([, text], people) => h('em', {}, ...format(text, people)) },
  {
    find: /(?<!\w)@([a-z0-9_]{3,20})/i,
    make: ([all, name], people) => {
      const user = people.users.get(name.toLowerCase());
      return user ? h('span', { className: user.username === people.me ? 'mention me' : 'mention' }, `@${user.name}`) : all;
    }
  }
];

// Turns message text into page nodes. `people` is { users, me }, for mentions.
export function format(text, people) {
  for (const { find, make } of RULES) {
    const match = text.match(find);
    if (!match) continue;
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    return [...format(before, people), make(match, people), ...format(after, people)];
  }
  return text ? [text] : [];
}

export const mentions = (text, username) => new RegExp(`(?<!\\w)@${username}(?!\\w)`, 'i').test(text);
