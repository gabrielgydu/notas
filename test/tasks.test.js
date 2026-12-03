'use strict';
// Task-list checkboxes: the browser names a box by its line's key and which
// copy of that line it is; the server must find that same line on disk. The
// round-trip test below names every box the way app.js does, through the
// vendored marked, and checks that flipping it on disk flips that box and no
// other.
//
//   node --test          (from the repo root)

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { marked } = require('../vendor/marked.min.js');
const Tasks = require('../public/tasks.js');

marked.use({ gfm: true });

// What app.js does: keys in marked's order, then a count per key.
function boxes(md) {
  const out = [];
  const seen = new Map();
  marked.walkTokens(marked.lexer(md), (t) => {
    if (t.type !== 'list_item' || !t.task) return;
    const key = Tasks.taskKey(t.raw.split('\n')[0]);
    const n = seen.get(key) || 0;
    seen.set(key, n + 1);
    out.push({ key, n, checked: Boolean(t.checked) });
  });
  return out;
}

const DOC = [
  '# Day',
  '',
  '- [ ] plain',
  '- [x] done **bold** `code`',
  '',
  '- [ ] loose',
  '',
  '- [X] capital',
  '  - [ ] nested',
  '    - [x] deeper',
  '',
  '> - [ ] quoted',
  '> > * [x] twice quoted',
  '',
  '1. [ ] ordered',
  '2) [x] paren',
  '',
  '```',
  '- [ ] plain',
  '```',
  '',
  '~~~~md',
  '- [ ] plain',
  '```',
  '~~~~',
  '',
  '<!--',
  '- [ ] plain',
  '-->',
  '',
  '- [ ] plain',
  '- [ ]',
  '- [ ] ',
  '-   [ ]   wide',
  '+ [ ] plus',
  '',
  'Not a task: [ ] in prose.',
].join('\n');

test('taskKey: empty box, no lead, no trailing space; null for other lines', () => {
  assert.equal(Tasks.taskKey('- [x] done'), '- [ ] done');
  assert.equal(Tasks.taskKey('  > > * [X] deep  '), '* [ ] deep');
  assert.equal(Tasks.taskKey('\t1. [ ] one\r'), '1. [ ] one');
  assert.equal(Tasks.taskKey('- [ ] '), '- [ ]');
  assert.equal(Tasks.taskKey('- [ ]'), null); // marked: a plain item
  assert.equal(Tasks.taskKey('- [y] no'), null);
  assert.equal(Tasks.taskKey('[ ] no bullet'), null);
  assert.equal(Tasks.taskKey('- plain item'), null);
});

test('findTasks skips fenced code and HTML comments, as marked does', () => {
  const keys = Tasks.findTasks(DOC).map((t) => t.key);
  assert.deepEqual(keys, boxes(DOC).map((b) => b.key));
  assert.equal(keys.filter((k) => k === '- [ ] plain').length, 2);
});

test('every box marked draws flips that box on disk, and only that one', () => {
  const before = boxes(DOC);
  assert.equal(before.length, 14);
  before.forEach((b, i) => {
    const out = Tasks.toggleTask(DOC, b.key, b.n, b.checked);
    assert.ok(out.text, `box ${i} (${b.key} #${b.n}): ${out.error}`);
    assert.equal(out.text.length, DOC.length);
    const after = boxes(out.text);
    assert.deepEqual(
      after.map((a) => a.checked),
      before.map((x, j) => (j === i ? !x.checked : x.checked)),
      `box ${i} (${b.key} #${b.n})`
    );
    // And back again; a box ticked here is written `[x]`, whatever it was before.
    const back = Tasks.toggleTask(out.text, b.key, b.n, !b.checked).text;
    assert.equal(back.replace('[X]', '[x]'), DOC.replace('[X]', '[x]'));
  });
});

test('a box only flips from the state the reader saw', () => {
  assert.deepEqual(Tasks.toggleTask(DOC, '- [ ] plain', 0, true), { error: 'changed' });
  assert.deepEqual(Tasks.toggleTask(DOC, '- [ ] plain', 2, false), { error: 'not found' });
  assert.deepEqual(Tasks.toggleTask(DOC, '- [ ] gone', 0, false), { error: 'not found' });
});

test('the second copy of a line is the second one outside code', () => {
  const out = Tasks.toggleTask(DOC, '- [ ] plain', 1, false);
  const lines = out.text.split('\n');
  assert.equal(lines[2], '- [ ] plain');
  assert.equal(lines[18], '- [ ] plain'); // in the fence
  assert.equal(lines[30], '- [x] plain');
});

test('CRLF files keep their line ends; an X is unticked to a space', () => {
  const crlf = '- [X] a\r\n- [ ] b\r\n';
  assert.equal(Tasks.toggleTask(crlf, '- [ ] a', 0, true).text, '- [ ] a\r\n- [ ] b\r\n');
  assert.equal(Tasks.toggleTask(crlf, '- [ ] b', 0, false).text, '- [X] a\r\n- [x] b\r\n');
});

test('a ticked box keeps its key, so the page can tick it back without a redraw', () => {
  const doc = '- [ ] a\n';
  const key = Tasks.taskKey('- [ ] a');
  const ticked = Tasks.toggleTask(doc, key, 0, false).text;
  assert.equal(ticked, '- [x] a\n');
  assert.equal(Tasks.toggleTask(ticked, key, 0, true).text, doc);
});
