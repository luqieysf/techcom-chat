import { test } from 'node:test';
import assert from 'node:assert/strict';

// Just enough of a page for format.js to build its nodes.
globalThis.document = {
  createElement: (tag) => ({ tag, dataset: {}, children: [], append(...children) { this.children.push(...children); } })
};
const { format, mentions } = await import('../public/js/format.js');

const people = { me: 'aina', users: new Map([['ben', { username: 'ben', name: 'Ben Tan' }], ['aina', { username: 'aina', name: 'Aina' }]]) };
const show = (node) => typeof node === 'string' ? node : `<${node.tag}>${node.children.map(show).join('')}</${node.tag}>`;
const shown = (text) => format(text, people).map(show).join('');

test('formats bold, italic, code and links', () => {
  assert.equal(shown('**big *small* news**'), '<strong>big <em>small</em> news</strong>');
  assert.equal(shown('run `a*b*c` now'), 'run <code>a*b*c</code> now');
  assert.equal(shown('```\nconst a = `**x**`;\n```'), '<pre><code>const a = `**x**`;</code></pre>');
  assert.equal(shown('see https://example.com/a_b, ok'), 'see <a>https://example.com/a_b</a>, ok');
  assert.equal(shown('2 * 3 * 4'), '2 * 3 * 4');
});

test('keeps HTML as text, and only links web addresses', () => {
  assert.equal(format('<img src=x onerror=alert(1)>', people)[0], '<img src=x onerror=alert(1)>');
  assert.equal(shown('javascript:alert(1)'), 'javascript:alert(1)');
});

test('shows mentions of people who exist', () => {
  assert.equal(shown('hi @ben and @nobody'), 'hi <span>@Ben Tan</span> and @nobody');
  assert.equal(shown('mail me@ben.com'), 'mail me@ben.com');
  assert.equal(mentions('ask @Aina!', 'aina'), true);
  assert.equal(mentions('ask @ainas', 'aina'), false);
});
