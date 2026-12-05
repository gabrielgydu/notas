'use strict';
// The grammar of code references (public/coderefs.js), shared by the server
// and the browser: what counts as a reference, a continuation, a pin, and
// which pin and file each reference of a page gets.
//
//   npm test

const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/coderefs.js');

const ref = (text) => {
  const r = R.parseRef(text);
  return r && { path: r.path, line: r.line, end: r.end, suffix: r.suffix, home: r.home, absolute: r.absolute };
};
const plain = { suffix: false, home: false, absolute: false };

test('a path from the repository root, with a line or a range in every spelling', () => {
  const p = 'services/api/core/src/modules/inbox/inbox.service.ts';
  assert.deepEqual(ref(`${p}:206`), { path: p, line: 206, end: null, ...plain });
  assert.deepEqual(ref(p), { path: p, line: null, end: null, ...plain });
  assert.deepEqual(ref('useSettings.ts:12-30'), { path: 'useSettings.ts', line: 12, end: 30, ...plain });
  assert.deepEqual(ref('a.ts:61–79'), { path: 'a.ts', line: 61, end: 79, ...plain });
  assert.deepEqual(ref('a.ts#L61'), { path: 'a.ts', line: 61, end: null, ...plain });
  assert.deepEqual(ref('a.ts#L61-L79'), { path: 'a.ts', line: 61, end: 79, ...plain });
  assert.deepEqual(ref('a.ts#L61-79'), { path: 'a.ts', line: 61, end: 79, ...plain });
  // A compiler's line:column: the column is dropped.
  assert.deepEqual(ref('a.ts:61:7'), { path: 'a.ts', line: 61, end: null, ...plain });
  // A one-line range is the line.
  assert.deepEqual(ref('a.ts:61-61'), { path: 'a.ts', line: 61, end: null, ...plain });
  // Surrounding space is not part of it.
  assert.deepEqual(ref('  a.ts:3 '), { path: 'a.ts', line: 3, end: null, ...plain });
});

test('route folders, hidden folders, unicode, many extensions', () => {
  for (const p of [
    'src/app/(dashboard)/report/[id]/page.tsx',
    'src/app/[...slug]/page.tsx',
    'src/app/@modal/(.)photo/[id]/page.tsx',
    'routes/$postId.tsx',
    '.github/workflows/_tests.yml',
    'k8s/web_prod.yaml',
    'cmd/server/serve.go',
    'prisma/schema.prisma',
    'go.mod',
    'docs/über/ação.py',
    'a+b/c.sql',
  ]) {
    assert.ok(R.parseRef(`${p}:2`), p);
  }
});

test('a repository prefix is just the first segment here; the server knows the names', () => {
  assert.deepEqual(ref('conductor/src/speccer/cli.py:40'), { path: 'conductor/src/speccer/cli.py', line: 40, end: null, ...plain });
});

test('~/ and absolute paths, a suffix asked for with …/, and ./', () => {
  assert.deepEqual(ref('~/acme/svc/a.ts:3'), { path: '~/acme/svc/a.ts', line: 3, end: null, suffix: false, home: true, absolute: false });
  assert.deepEqual(ref('/home/x/svc/a.ts'), { path: '/home/x/svc/a.ts', line: null, end: null, suffix: false, home: false, absolute: true });
  assert.deepEqual(ref('…/report/[id]/ReportPage.tsx'), { path: 'report/[id]/ReportPage.tsx', line: null, end: null, suffix: true, home: false, absolute: false });
  assert.deepEqual(ref('.../x/y.ts:9'), { path: 'x/y.ts', line: 9, end: null, suffix: true, home: false, absolute: false });
  assert.deepEqual(ref('./run.sh'), { path: 'run.sh', line: null, end: null, ...plain });
  // `head` is what a continuation borrows: the text before the lines.
  assert.equal(R.parseRef('…/a/b.ts:3').head, '…/a/b.ts');
});

test('what is not a code reference', () => {
  for (const t of [
    'x.md', // a note, not code
    'notes/days/20260115.md:4',
    '.json', // an extension, not a file
    'x.ts.', 'x.', 'x',
    'scripts/deploy-*.sh', // a glob
    'src/{a,b}.ts',
    'a?.ts',
    'tools/md2pdf.py --no-toc', // a command
    'ops/report.sh --since yesterday',
    'git show 5e9c0b7a2:…/auth/token.guard.ts',
    'x-powered-by: Node.js',
    'https://example.com/a.js',
    'C:\\src\\a.ts',
    'a.ts:0', // no line 0
    'a.ts:9-3', // a range that ends before it starts
    'a.ts:1-2-3',
    'a.ts:12,',
    'a.ts:x',
    'a/../b.ts', // stepping around the tree
    'a/./b.ts',
    '../b.ts',
    '~foo/x.ts',
    '…/~/x.ts', // a suffix of a home path
    '…//x.ts',
    './/etc/x.ts',
    '//x.ts',
    'a//b.ts',
    ':207', // a continuation is not a reference on its own
    '',
    'two words.ts',
  ]) {
    assert.equal(R.parseRef(t), null, t);
  }
});

test('continuations', () => {
  assert.deepEqual(R.parseCont(':207'), { line: 207, end: null });
  assert.deepEqual(R.parseCont(' :516-527 '), { line: 516, end: 527 });
  assert.deepEqual(R.parseCont(':516–527'), { line: 516, end: 527 });
  for (const t of ['207', ':0', ':9-3', ':a', 'L207', '#L207', ':207:', 'x.ts:207']) assert.equal(R.parseCont(t), null, t);
  assert.equal(R.joinCont(R.parseRef('…/a/b.ts:206'), R.parseCont(':207-209')), '…/a/b.ts:207-209');
  assert.equal(R.joinCont(R.parseRef('a.ts'), R.parseCont(':4')), 'a.ts:4');
});

test('pins', () => {
  assert.deepEqual(R.parsePin(' code: acme-services@9c3a7e5d2 '), [{ repo: 'acme-services', sha: '9c3a7e5d2' }]);
  assert.deepEqual(R.parsePin(' code: acme-services@4e8d2a150 conductor@AB12CD3 '), [
    { repo: 'acme-services', sha: '4e8d2a150' },
    { repo: 'conductor', sha: 'ab12cd3' },
  ]);
  assert.deepEqual(R.parsePin('code:a.b_c-d@0123456789abcdef0123456789abcdef01234567'), [
    { repo: 'a.b_c-d', sha: '0123456789abcdef0123456789abcdef01234567' },
  ]);
  for (const t of [
    ' code: ', ' code: svc ', ' code: svc@xyz1234 ', ' code: svc@123456 ',
    ' code: svc@1234567 junk ', ' code:svc@1234567, web@1234567 ', ' ann:hl id=k3f9 2026-08-10 ',
    ' mdt:embed src="x" ', ' code svc@1234567 ', ' code: svc@0123456789abcdef0123456789abcdef012345678 ',
  ]) {
    assert.equal(R.parsePin(t), null, t);
  }
  assert.equal(R.pinKey(new Map([['web', '2222222'], ['svc', '1111111']])), 'svc@1111111 web@2222222');
  assert.equal(R.pinKey(new Map()), '');
  assert.deepEqual(R.parsePairs('svc@1111111 web@2222222'), [{ repo: 'svc', sha: '1111111' }, { repo: 'web', sha: '2222222' }]);
  assert.deepEqual(R.parsePairs(''), []);
  assert.equal(R.parsePairs('svc@zzz'), null);
});

test('assign: a pin applies to the references after it, per repository', () => {
  const A = {};
  const B = {};
  const out = R.assign([
    { code: 'a.ts:1', block: A }, // before any pin
    { pin: ' code: svc@1111111 web@2222222 ' },
    { code: 'b.ts:2', block: A },
    { pin: ' code: svc@3333333 ' }, // svc moves on, web keeps its pin
    { code: 'c.ts:3', block: B },
    { pin: ' not a pin ' },
    { code: 'd.ts:4', block: B },
  ]);
  assert.deepEqual(out, [
    { at: 0, text: 'a.ts:1', pin: '', cont: false },
    { at: 2, text: 'b.ts:2', pin: 'svc@1111111 web@2222222', cont: false },
    { at: 4, text: 'c.ts:3', pin: 'svc@3333333 web@2222222', cont: false },
    { at: 6, text: 'd.ts:4', pin: 'svc@3333333 web@2222222', cont: false },
  ]);
});

test('assign: a bare :207 continues the nearest reference before it, in its block', () => {
  const P1 = {};
  const P2 = {};
  const out = R.assign([
    { code: ':1', block: P1 }, // nothing before it: plain code
    { code: 'svc/x/inbox.service.ts:206', block: P1 },
    { code: 'foo()', block: P1 }, // not a reference: skipped over
    { code: ':207', block: P1 },
    { pin: ' code: svc@1111111 ' }, // a pin between keeps the reference's own
    { code: ':516-527', block: P1 },
    { code: ':9', block: P2 }, // another block: plain code
    { code: 'b.ts', block: P2 },
    { code: ':9', block: P2 },
    { code: 'not:9', block: P2 },
  ]);
  assert.deepEqual(out, [
    { at: 1, text: 'svc/x/inbox.service.ts:206', pin: '', cont: false },
    { at: 3, text: 'svc/x/inbox.service.ts:207', pin: '', cont: true },
    { at: 5, text: 'svc/x/inbox.service.ts:516-527', pin: '', cont: true },
    { at: 7, text: 'b.ts', pin: 'svc@1111111', cont: false },
    { at: 8, text: 'b.ts:9', pin: 'svc@1111111', cont: true },
  ]);
});

test('assign: a file:line that is no reference ends the chain', () => {
  const P1 = {};
  const out = R.assign([
    { code: 'services/api/src/app.ts:5', block: P1 },
    { code: 'Dockerfile:12', block: P1 }, // not a code file, but a file and a line
    { code: ':14', block: P1 }, // means the Dockerfile's line: plain code
    { code: 'inbox.service.ts:206', block: P1 },
    { code: 'days/20260115.md#L40', block: P1 },
    { code: ':52-60', block: P1 },
    { code: 'inbox.service.ts:206', block: P1 },
    { code: 'foo()', block: P1 }, // no line: skipped over, as before
    { code: ':207', block: P1 },
  ]);
  assert.deepEqual(out, [
    { at: 0, text: 'services/api/src/app.ts:5', pin: '', cont: false },
    { at: 3, text: 'inbox.service.ts:206', pin: '', cont: false },
    { at: 6, text: 'inbox.service.ts:206', pin: '', cont: false },
    { at: 8, text: 'inbox.service.ts:207', pin: '', cont: true },
  ]);
});

test('assign: a host and port, an image tag or a time is no file, and the chain goes on', () => {
  for (const between of ['localhost:3000', '127.0.0.1:7777', 'node:20-alpine', 'redis:7', '14:30', 'http://localhost:3000/x']) {
    const P1 = {};
    const out = R.assign([
      { code: 'server.ts:40', block: P1 },
      { code: between, block: P1 },
      { code: ':52', block: P1 },
    ]);
    assert.deepEqual(out.map((o) => o.text), ['server.ts:40', 'server.ts:52'], between);
  }
  // Files without a code extension still end it.
  for (const file of ['Makefile:3', 'Jenkinsfile:9', 'notes/x.txt:2', '.env:3']) {
    const P1 = {};
    const out = R.assign([
      { code: 'server.ts:40', block: P1 },
      { code: file, block: P1 },
      { code: ':52', block: P1 },
    ]);
    assert.deepEqual(out.map((o) => o.text), ['server.ts:40'], file);
  }
});
