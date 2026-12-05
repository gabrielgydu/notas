'use strict';
// Code references, server side: /api/code/resolve and /api/code/snippet on
// scratch git repositories made here. The server runs with a hostile git
// config (colours forced, an external diff that fails, hunks merged, an
// fsmonitor) to show that no user setting changes what it reads.
//
//   npm test

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { scratchDir, startServer, stopServer, postJSON, request, until, cleanEnv } = require('./support.js');
const { mapLine, parseHunks, createCode } = require('../code.js');

const data = fs.realpathSync(scratchDir());
const P = (...p) => path.join(data, ...p);
let s;
let A; // svc's first commit
let B; // svc's second commit
let G; // gone's second commit, garbage-collected by its test

const GIT_ENV = {
  ...cleanEnv(),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: GIT_ENV }).toString().trim();
const REAL_GIT = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
const gitCalls = (verb) => {
  const log = fs.existsSync(P('git.log')) ? fs.readFileSync(P('git.log'), 'utf8') : '';
  return log.split('\n').filter((l) => l.split(' ').includes(verb)).length;
};

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const numbered = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join('\n') + '\n';

function makeRepo(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  for (const [f, text] of Object.entries(files)) write(path.join(dir, f), text);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'first');
  return git(dir, 'rev-parse', 'HEAD');
}

before(async () => {
  write(P('notes', 'acme', 'day.md'), '# day\n');
  write(P('notes', 'other', 'x.md'), '# other\n');
  write(P('notes', '.hidden', 'h.md'), '# hidden\n');
  write(P('outside', 'secret.ts'), 'outside\n');
  write(P('outside', 'x.ts'), 'outside x\n');
  fs.mkdirSync(P('repos', 'notrepo'), { recursive: true });

  const svc = P('repos', 'svc');
  A = makeRepo(svc, {
    'services/core/src/inbox.service.ts': numbered('svc line', 30),
    'services/v1/src/proxy.ts': 'v1\n',
    'services/v2/src/proxy.ts': 'v2\n',
    '.github/workflows/_tests.yml': numbered('step', 5),
    'app/(group)/[id]/page.tsx': 'the id page\n',
    'app/(group)/i/page.tsx': 'glob bait\n',
    'next.config.ts': 'svc config\n',
    'old.ts': 'old\n',
    'range.ts': numbered('r', 100),
    'big.json': 'a'.repeat(5 * 1024 * 1024 + 10),
    'bin.ts': 'abc\0def\n',
    'dir/x.ts': 'inside x\n',
    'crlf.ts': numbered('crlf', 10).replace(/\n/g, '\r\n'),
    'nonl.ts': numbered('nonl', 10).slice(0, -1),
  });
  fs.symlinkSync('../../outside/secret.ts', path.join(svc, 'link.ts'));
  git(svc, 'add', 'link.ts');
  git(svc, 'commit', '-q', '-m', 'a link');
  A = git(svc, 'rev-parse', 'HEAD');
  // B: two lines on top, line 10 changed, new.ts in, old.ts out.
  const inbox = numbered('svc line', 30).split('\n');
  inbox[9] = 'svc line 10 changed';
  write(path.join(svc, 'services/core/src/inbox.service.ts'), ['new top 1', 'new top 2', ...inbox].join('\n'));
  write(path.join(svc, 'new.ts'), 'new\n');
  fs.rmSync(path.join(svc, 'old.ts'));
  // What `[id]` would match as a glob changes; the [id] page itself does not.
  write(path.join(svc, 'app/(group)/i/page.tsx'), 'glob bait changed\n');
  // Line endings turned to LF, and a last line added after one that had no
  // newline: neither changes a line that was there.
  write(path.join(svc, 'crlf.ts'), numbered('crlf', 10));
  write(path.join(svc, 'nonl.ts'), numbered('nonl', 11));
  git(svc, 'add', '-A');
  git(svc, 'commit', '-q', '-m', 'second');
  B = git(svc, 'rev-parse', 'HEAD');
  // A tag named like A's short id, on B: git reads it before the commit.
  git(svc, 'tag', A.slice(0, 11), B);
  // The working tree: an untracked file, and a tracked folder swapped for a
  // link that leads out of the repository.
  write(path.join(svc, 'untracked.ts'), 'untracked\n');
  fs.rmSync(path.join(svc, 'dir'), { recursive: true });
  fs.symlinkSync('../../outside', path.join(svc, 'dir'));

  makeRepo(P('repos', 'web'), { 'next.config.ts': 'web config\n', 'src/proxy.ts': 'web proxy\n' });
  makeRepo(P('repos', 'gone'), { 'vanish.ts': 'today\n' });
  write(P('repos', 'gone', 'vanish.ts'), 'at the pin\n');
  git(P('repos', 'gone'), 'commit', '-q', '-am', 'to be lost');
  G = git(P('repos', 'gone'), 'rev-parse', 'HEAD');
  git(P('repos', 'gone'), 'reset', '-q', '--hard', 'HEAD~1');
  makeRepo(P('tools', 'cond'), { 'src/speccer/cli.py': numbered('cli', 3) });

  // More repositories than the server keeps commit listings for (12).
  for (let k = 1; k <= 13; k++) makeRepo(P('many', `m${k}`), { [`only${k}.ts`]: `m${k}\n` });
  write(P('notes', 'many', 'n.md'), '# many\n');

  // Two repositories named svc for one folder: a config error.
  makeRepo(P('dup', 'svc'), { 'dup.ts': 'dup\n' });
  write(P('notes', 'dup', 'n.md'), '# dup\n');

  // The shorter key first: the longest one must win by length, not order.
  write(P('coderoots.json'), JSON.stringify({
    [P('notes')]: [P('tools', 'cond')],
    [P('notes', 'many')]: [P('many', '*')],
    [P('notes', 'acme')]: [P('repos', '*'), P('tools', 'cond')],
    [P('notes', 'dup')]: [P('repos', 'svc'), P('dup', 'svc')],
  }));
  write(P('projects.json'), JSON.stringify({ Notes: P('notes'), Acme: P('notes', 'acme') }));
  write(P('gitconfig'), [
    '[color]', '\tui = always', '\tdiff = always',
    '[diff]', '\texternal = /bin/false', '\tinterHunkContext = 10', '\tnoprefix = true', '\trenames = copies',
    '[core]', '\tquotePath = true', '\tfsmonitor = true', '\tuntrackedCache = true', `\tattributesFile = ${P('attributes')}`,
  ].join('\n') + '\n');
  write(P('attributes'), '* -diff\n');
  // Every git the server starts, logged: what a request costs.
  write(P('bin', 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${P('git.log')}'\nexec '${REAL_GIT}' "$@"\n`);
  fs.chmodSync(P('bin', 'git'), 0o755);

  s = await startServer({
    NOTAS_PROJECTS: P('projects.json'),
    NOTAS_BROWSE_ROOT: data,
    NOTAS_CODEROOTS: P('coderoots.json'),
    GIT_CONFIG_GLOBAL: P('gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    PATH: `${P('bin')}:${process.env.PATH}`,
    HOME: data,
  });
});

after(async () => {
  const crashed = s && s.proc.exitCode !== null ? s.log() : null;
  await stopServer(s);
  assert.equal(crashed, null, 'the server died during the tests');
});

const ACME = { project: 'Acme', path: 'day.md' };

async function resolve(refs, note = ACME) {
  const r = await postJSON(s, '/api/code/resolve', { ...note, refs: refs.map((x, i) => (typeof x === 'string' ? { i, text: x } : { i, ...x })) });
  assert.equal(r.status, 200, r.body);
  return r.json.results;
}
const one = async (text, pin, note) => (await resolve([{ text, pin }], note))[0];
const snippet = (ref, pin, note = ACME) => postJSON(s, '/api/code/snippet', { ...note, ref, pin });

/* ---------- resolve ---------- */

test('a path from the root, a suffix, a repository prefix', async () => {
  const inbox = 'services/core/src/inbox.service.ts';
  assert.deepEqual(await one(`${inbox}:5`), { i: 0, status: 'ok', repo: 'svc', path: inbox, line: 5, end: null, sha: null, at: null, notice: null });
  assert.equal((await one('inbox.service.ts:5-7')).path, inbox);
  assert.equal((await one('core/src/inbox.service.ts')).path, inbox);
  assert.equal((await one('…/src/inbox.service.ts')).path, inbox);
  assert.equal((await one(`…/${inbox}`)).path, inbox);
  assert.deepEqual(await one('cond/src/speccer/cli.py:2'), { i: 0, status: 'ok', repo: 'cond', path: 'src/speccer/cli.py', line: 2, end: null, sha: null, at: null, notice: null });
  const prefixed = await one('svc/next.config.ts');
  assert.equal(prefixed.status, 'ok');
  assert.equal(prefixed.repo, 'svc');
});

test('a path from a root beats a suffix; several of either are ambiguous', async () => {
  // web has src/proxy.ts at its root; svc has two that end in it.
  const exact = await one('src/proxy.ts');
  assert.equal(exact.repo, 'web');
  assert.equal(exact.path, 'src/proxy.ts');
  assert.deepEqual(await one('proxy.ts'), { i: 0, status: 'ambiguous', count: 3 });
  assert.deepEqual(await one('next.config.ts'), { i: 0, status: 'ambiguous', count: 2 });
  assert.equal((await one('v2/src/proxy.ts')).path, 'services/v2/src/proxy.ts');
});

test('absolute and ~/ paths count inside a repository only, and exactly', async () => {
  const r = await one(`${P('repos', 'svc', 'services', 'core', 'src', 'inbox.service.ts')}:3`);
  assert.equal(r.status, 'ok');
  assert.equal(r.path, 'services/core/src/inbox.service.ts');
  assert.equal((await one(P('outside', 'secret.ts'))).status, 'none');
  assert.equal((await one(P('repos', 'svc') + '/')).status, 'none');
  // No suffix for an absolute path: this one names a file that is not there.
  assert.equal((await one(P('repos', 'svc', 'inbox.service.ts'))).status, 'none');
  // The server runs with HOME set to the scratch folder.
  const home = await one('~/repos/svc/services/core/src/inbox.service.ts:3');
  assert.deepEqual([home.status, home.repo, home.path, home.line], ['ok', 'svc', 'services/core/src/inbox.service.ts', 3]);
  assert.equal((await one('~/outside/secret.ts')).status, 'none');
  assert.equal((await one('~/repos/svc/inbox.service.ts')).status, 'none');
});

test('a suffix starts at a /; …/ never picks a repository by name', async () => {
  assert.equal((await one('core/src/inbox.service.ts')).status, 'ok');
  assert.equal((await one('re/src/inbox.service.ts')).status, 'none');
  assert.equal((await one('…/svc/next.config.ts')).status, 'none');
  assert.deepEqual(await one('…/src/proxy.ts'), { i: 0, status: 'ambiguous', count: 3 });
});

test('two repositories with one name are both skipped, and logged', async () => {
  const dup = { project: 'Notes', path: 'dup/n.md' };
  assert.equal((await one('inbox.service.ts', '', dup)).status, 'none');
  assert.equal((await one('dup.ts', '', dup)).status, 'none');
  assert.match(s.log(), /two repositories named svc under ".*dup", both skipped/);
});

test('hidden folders and route folders resolve; [id] is not a glob', async () => {
  assert.equal((await one('.github/workflows/_tests.yml:2')).path, '.github/workflows/_tests.yml');
  assert.equal((await one('app/(group)/[id]/page.tsx')).path, 'app/(group)/[id]/page.tsx');
  assert.equal((await one('[id]/page.tsx')).path, 'app/(group)/[id]/page.tsx');
});

test('only tracked regular files resolve', async () => {
  for (const t of ['untracked.ts', 'link.ts', 'nope.ts', 'services', 'old.ts', 'not a ref', 'x.md']) {
    assert.equal((await one(t)).status, 'none', t);
  }
});

test('the note decides the repositories: longest folder wins, whatever the project', async () => {
  const other = { project: 'Notes', path: 'other/x.md' };
  assert.equal((await one('inbox.service.ts', '', other)).status, 'none');
  assert.equal((await one('src/speccer/cli.py', '', other)).repo, 'cond');
  const texts = ['inbox.service.ts:5', 'src/proxy.ts', 'proxy.ts', 'cond/src/speccer/cli.py'];
  const viaAcme = await resolve(texts);
  assert.deepEqual(await resolve(texts, { project: 'Notes', path: 'acme/day.md' }), viaAcme);
  assert.deepEqual(await resolve(texts, { project: '~', path: 'notes/acme/day.md' }), viaAcme);
});

test('a pin reads the file at its commit', async () => {
  const short = A.slice(0, 9);
  const r = await one('services/core/src/inbox.service.ts:5', `svc@${short}`);
  assert.equal(r.sha, A);
  assert.equal(r.at, short);
  assert.equal(r.notice, null);
  // Gone since the pin: found at the pin, not today.
  assert.equal((await one('old.ts', `svc@${short}`)).sha, A);
  // New since the pin: today's file, and a notice.
  const fresh = await one('new.ts', `svc@${short}`);
  assert.deepEqual([fresh.status, fresh.sha, fresh.notice], ['ok', null, 'absent-at-pin']);
  // A pin only dates its own repository.
  const web = await one('src/proxy.ts', `svc@${short}`);
  assert.deepEqual([web.repo, web.sha], ['web', null]);
  // Ambiguity counts every repository at its own commit.
  assert.deepEqual(await one('proxy.ts', `svc@${short}`), { i: 0, status: 'ambiguous', count: 3 });
});

test('a pin is a commit id, even where a tag has the same name', async () => {
  const pin = `svc@${A.slice(0, 11)}`;
  const r = await one('inbox.service.ts:5', pin);
  assert.deepEqual([r.sha, r.at], [A, A.slice(0, 11)]);
  assert.equal((await snippet('inbox.service.ts:5', pin)).json.lines[5 - 1], 'svc line 5');
});

test('one listing per commit per request, however many pins a note carries', async () => {
  // Each reference is looked for in all 13 repositories, each at its pin.
  const pins = Array.from({ length: 13 }, (_, k) => `m${k + 1}@${git(P('many', `m${k + 1}`), 'rev-parse', '--short=9', 'HEAD')}`).join(' ');
  const refs = Array.from({ length: 52 }, (_, i) => ({ text: `only${(i % 13) + 1}.ts:1`, pin: pins }));
  const note = { project: 'Notes', path: 'many/n.md' };
  for (let round = 0; round < 3; round++) {
    const before = gitCalls('ls-tree');
    const out = await resolve(refs, note);
    assert.ok(out.every((r) => r.status === 'ok' && r.sha), JSON.stringify(out[0]));
    const listed = gitCalls('ls-tree') - before;
    assert.ok(listed <= 13, `round ${round}: ${listed} listings`);
  }
});

test('a pinned commit that leaves the clone reads as missing at once', async () => {
  const pin = `gone@${G.slice(0, 9)}`;
  const before = (await snippet('vanish.ts:1', pin)).json;
  assert.deepEqual([before.lines, before.sha], [['at the pin'], G]);
  // The commit leaves: unreachable, then pruned.
  git(P('repos', 'gone'), 'reflog', 'expire', '--expire=now', '--all');
  git(P('repos', 'gone'), 'gc', '-q', '--prune=now');
  const after = await snippet('vanish.ts:1', pin);
  assert.equal(after.status, 200, after.body);
  assert.deepEqual([after.json.lines, after.json.sha, after.json.notice], [['today'], null, 'pin-missing']);
  const r = await one('vanish.ts:1', pin);
  assert.deepEqual([r.status, r.sha, r.notice], ['ok', null, 'pin-missing']);
});

test('a pin this repository lacks falls back to today, and says so; an unknown repository is ignored', async () => {
  const missing = await one('inbox.service.ts:5', 'svc@deadbeef0');
  assert.deepEqual([missing.status, missing.sha, missing.notice], ['ok', null, 'pin-missing']);
  const unknown = await one('inbox.service.ts:5', `nosuch@${A.slice(0, 9)}`);
  assert.deepEqual([unknown.status, unknown.sha, unknown.notice], ['ok', null, null]);
  const full = await one('inbox.service.ts:5', `svc@${A}`);
  assert.equal(full.at, A);
  // A short sha matching several objects is no pin at all.
  const malformed = await one('inbox.service.ts:5', 'svc@zzzzzzz');
  assert.deepEqual([malformed.status, malformed.sha], ['ok', null]);
});

/* ---------- snippet ---------- */

test('a snippet: the lines around the reference, from today', async () => {
  const r = await snippet('inbox.service.ts:10');
  assert.equal(r.status, 200, r.body);
  const b = r.json;
  assert.deepEqual([b.repo, b.path, b.ext, b.line, b.end, b.from, b.total, b.sha, b.at], ['svc', 'services/core/src/inbox.service.ts', 'ts', 10, null, 4, 32, null, null]);
  assert.equal(b.lines.length, 13);
  // Today two lines sit on top: line 10 is the old line 8.
  assert.equal(b.lines[10 - b.from], 'svc line 8');
});

test('a pinned snippet shows the pinned file, and whether its lines changed since', async () => {
  const pin = `svc@${A.slice(0, 9)}`;
  const changed = (await snippet('inbox.service.ts:10', pin)).json;
  assert.equal(changed.lines[10 - changed.from], 'svc line 10');
  assert.deepEqual([changed.sha, changed.changed, changed.gone], [A, true, false]);
  const moved = (await snippet('inbox.service.ts:5', pin)).json;
  assert.deepEqual([moved.changed, moved.gone], [false, false]);
  const gone = (await snippet('old.ts:1', pin)).json;
  assert.deepEqual([gone.lines, gone.gone, gone.changed], [['old'], true, null]);
  // The diff names the file literally: `[id]` is not a glob for `i`.
  const route = (await snippet('app/(group)/[id]/page.tsx:1', pin)).json;
  assert.deepEqual([route.lines, route.changed], [['the id page'], false]);
  // A range changed if any of its lines did.
  assert.equal((await snippet('inbox.service.ts:8-10', pin)).json.changed, true);
  assert.equal((await snippet('inbox.service.ts:4-6', pin)).json.changed, false);
  // Line endings, or a newline given to the last line, change no line.
  const crlf = (await snippet('crlf.ts:5', pin)).json;
  assert.deepEqual([crlf.lines[5 - crlf.from], crlf.changed], ['crlf 5', false]);
  assert.equal((await snippet('nonl.ts:10', pin)).json.changed, false);
});

test('a line longer than 1,000 characters is cut, and says so', async () => {
  const pin = `svc@${A.slice(0, 9)}`;
  const short = (await snippet('inbox.service.ts:5', pin)).json;
  assert.equal(short.clipped, false);
  write(P('repos', 'web', 'min.js'), 'x'.repeat(5000) + '\n');
  git(P('repos', 'web'), 'add', 'min.js');
  git(P('repos', 'web'), 'commit', '-q', '-m', 'a minified file');
  const r = await until(async () => {
    const x = await snippet('min.js:1');
    return x.status === 200 && x.json;
  }, 7000, 'min.js to be listed');
  assert.deepEqual([r.lines[0].length, r.clipped], [1000, true]);
});

test('ranges up to 40 lines come whole, longer ones cut; no line shows the top', async () => {
  const whole = (await snippet('range.ts:10-30')).json;
  assert.deepEqual([whole.from, whole.end, whole.cut, whole.lines.length], [4, 30, false, 33]);
  const cut = (await snippet('range.ts:10-80')).json;
  assert.deepEqual([cut.from, cut.end, cut.cut, cut.lines.length], [4, 49, true, 52]);
  const top = (await snippet('range.ts')).json;
  assert.deepEqual([top.from, top.line, top.lines.length, top.lines[0]], [1, null, 20, 'r 1']);
  const near = (await snippet('range.ts:98')).json;
  assert.deepEqual([near.from, near.lines.length, near.lines.at(-1)], [92, 9, 'r 100']);
});

test('refused: a line past the end, big files, binary files, links out of the repository', async () => {
  const past = await snippet('inbox.service.ts:999');
  assert.equal(past.status, 422);
  assert.match(past.json.error, /linha 999 não existe/);
  for (const pin of [undefined, `svc@${A.slice(0, 9)}`]) {
    const big = await snippet('big.json', pin);
    assert.equal(big.status, 422);
    assert.match(big.json.error, /grande demais/);
    const bin = await snippet('bin.ts:1', pin);
    assert.equal(bin.status, 422);
    assert.match(bin.json.error, /binário/);
  }
  // dir/ is a link out of the repository today; at a commit it is git's copy.
  const out = await snippet('dir/x.ts:1');
  assert.equal(out.status, 422);
  assert.match(out.json.error, /fora do repositório/);
  assert.equal((await snippet('dir/x.ts:1', `svc@${B.slice(0, 9)}`)).json.lines[0], 'inside x');
  assert.equal((await snippet('proxy.ts')).status, 404);
  assert.equal((await snippet('nope.ts')).status, 404);
});

// Today's calls would leave the index alone even without GIT_OPTIONAL_LOCKS
// and diff.autoRefreshIndex (checked with git 2.56: `git diff <sha> -- f`
// does not refresh it; `git diff -- f` and `git status` do). This catches the
// day a call that refreshes is added without them.
test('a hover never writes the repository: .git/index stays as it was', async () => {
  const svc = P('repos', 'svc');
  const file = path.join(svc, 'services/core/src/inbox.service.ts');
  // Same bytes, new mtime: a git that refreshes its index would write it now.
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(file, later, later);
  const index = path.join(svc, '.git', 'index');
  const hash = () => crypto.createHash('sha256').update(fs.readFileSync(index)).digest('hex');
  const before = { hash: hash(), mtime: fs.statSync(index).mtimeMs };
  // Nothing new in .git either: no lock, and no fsmonitor daemon (the hostile
  // config switches it on; each git call would start one).
  const entries = fs.readdirSync(path.join(svc, '.git')).sort();
  assert.equal((await snippet('inbox.service.ts:10', `svc@${A.slice(0, 9)}`)).status, 200);
  await resolve(['inbox.service.ts:3', 'proxy.ts']);
  assert.deepEqual({ hash: hash(), mtime: fs.statSync(index).mtimeMs }, before);
  assert.deepEqual(fs.readdirSync(path.join(svc, '.git')).sort(), entries);
  assert.deepEqual(entries.filter((f) => f.startsWith('fsmonitor--daemon') || f.endsWith('.lock')), []);
});

/* ---------- who may ask ---------- */

test('only a direct JSON POST from a known Host gets code', async () => {
  const body = { ...ACME, refs: [{ i: 0, text: 'inbox.service.ts' }] };
  const proxied = await postJSON(s, '/api/code/resolve', body, { 'X-Forwarded-For': '100.64.0.7', 'Tailscale-User-Login': 'writer@example.com' });
  assert.equal(proxied.status, 403);
  assert.equal(proxied.json.error, 'código só neste PC');
  assert.equal((await postJSON(s, '/api/code/snippet', { ...ACME, ref: 'inbox.service.ts' }, { Host: 'evil.example' })).status, 403);
  const text = await request(s, 'POST', '/api/code/resolve', { headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) });
  assert.equal(text.status, 415);
  assert.equal((await request(s, 'GET', '/api/code/resolve')).status, 405);
  assert.equal((await postJSON(s, '/api/code/other', body)).status, 404);
});

test('a bad note or a bad body is refused', async () => {
  const refs = [{ i: 0, text: 'inbox.service.ts' }];
  const cases = [
    [{ project: 'Nope', path: 'day.md', refs }, 404],
    [{ project: 'Acme', path: 'missing.md', refs }, 404],
    [{ project: 'Acme', path: '../outside/secret.ts', refs }, 400],
    [{ project: 'Acme', path: 'day.txt', refs }, 400],
    // The code endpoints answer this PC only, and this PC reads hidden notes.
    [{ project: 'Notes', path: '.hidden/h.md', refs }, 200],
    [{ ...ACME, refs: 'x' }, 400],
    [{ ...ACME, refs: [{ i: 'a', text: 'x.ts' }] }, 400],
    [{ ...ACME, refs: [{ i: 0, text: 'x'.repeat(1001) }] }, 400],
    [{ ...ACME, refs: [{ i: 0, text: 'x.ts', pin: 7 }] }, 400],
    [{ ...ACME, refs: Array.from({ length: 5001 }, (_, i) => ({ i, text: 'x.ts' })) }, 400],
  ];
  for (const [body, status] of cases) {
    const r = await postJSON(s, '/api/code/resolve', body);
    assert.equal(r.status, status, JSON.stringify(body).slice(0, 120));
  }
  assert.equal((await postJSON(s, '/api/code/snippet', { ...ACME, ref: '' })).status, 400);
  const garbage = await request(s, 'POST', '/api/code/resolve', { headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(garbage.status, 400);
});

/* ---------- line mapping ---------- */

test('mapLine: before, after and inside hunks', () => {
  const h = (text) => parseHunks(text);
  // Two lines inserted after line 0 (at the top), line 10 changed.
  const top = h('@@ -0,0 +1,2 @@\n+a\n+b\n@@ -10 +12 @@\n-x\n+y\n');
  assert.deepEqual(mapLine(top, 1), { line: 3, changed: false });
  assert.deepEqual(mapLine(top, 9), { line: 11, changed: false });
  assert.deepEqual(mapLine(top, 10), { line: 12, changed: true });
  assert.deepEqual(mapLine(top, 11), { line: 13, changed: false });
  // A pure insertion after line 5: line 5 stays, line 6 moves.
  const ins = h('@@ -5,0 +6,3 @@\n');
  assert.deepEqual(mapLine(ins, 5), { line: 5, changed: false });
  assert.deepEqual(mapLine(ins, 6), { line: 9, changed: false });
  // A deletion of lines 3-4: line 5 moves up two.
  const del = h('@@ -3,2 +2,0 @@\n');
  assert.deepEqual(mapLine(del, 2), { line: 2, changed: false });
  assert.deepEqual(mapLine(del, 3), { line: 2, changed: true });
  assert.deepEqual(mapLine(del, 5), { line: 3, changed: false });
  // The first line deleted: +0,0 is clamped to 1.
  const first = h('@@ -1 +0,0 @@\n');
  assert.deepEqual(mapLine(first, 1), { line: 1, changed: true });
  assert.deepEqual(mapLine(first, 2), { line: 1, changed: false });
  // Two lines replaced by five.
  const grow = h('@@ -4,2 +4,5 @@\n');
  assert.deepEqual(mapLine(grow, 4), { line: 4, changed: true });
  assert.deepEqual(mapLine(grow, 6), { line: 9, changed: false });
  assert.deepEqual(mapLine([], 7), { line: 7, changed: false });
});

/* ---------- what is re-read, and when ---------- */

// In this process, on a clock the test moves: the server's lifetimes are
// seconds long.
test('a new repository, a new commit and a changed config are all seen', async () => {
  const dir = P('ttl');
  const note = path.join(dir, 'notes', 'n.md');
  makeRepo(path.join(dir, 'repos', 't1'), { 'a1.ts': 'a\n' });
  const roots = path.join(dir, 'coderoots.json');
  write(roots, JSON.stringify({ [path.join(dir, 'notes')]: [path.join(dir, 'repos', '*')] }));
  let clock = 0;
  const code = createCode({ file: roots, log: () => {}, ttl: { repos: 40, today: 40 }, now: () => clock });
  const status = async (text) => (await code.resolveAll(note, [{ i: 0, text }]))[0].status;
  assert.equal(await status('a1.ts'), 'ok');
  // A repository added under dir/*: seen once the list of them expires.
  makeRepo(path.join(dir, 'repos', 't2'), { 'b2.ts': 'b\n' });
  assert.equal(await status('b2.ts'), 'none');
  clock += 40;
  assert.equal(await status('b2.ts'), 'ok');
  // A file committed today: seen once the listing expires.
  write(path.join(dir, 'repos', 't1', 'c1.ts'), 'c\n');
  git(path.join(dir, 'repos', 't1'), 'add', 'c1.ts');
  git(path.join(dir, 'repos', 't1'), 'commit', '-q', '-m', 'c1');
  assert.equal(await status('c1.ts'), 'none');
  clock += 40;
  assert.equal(await status('c1.ts'), 'ok');
  // The config itself, rewritten: watched every 2 s, whatever the clock.
  makeRepo(path.join(dir, 'other', 'o1'), { 'o1.ts': 'o\n' });
  write(roots, JSON.stringify({ [path.join(dir, 'notes')]: [path.join(dir, 'repos', '*'), path.join(dir, 'other', 'o1')] }));
  await until(async () => (await status('o1.ts')) === 'ok', 6000, 'the config to be reloaded');
});

/* ---------- pins, in this process ----------
 *
 * Each test has repositories of its own under dir/repos, for notes under
 * dir/notes, and a resolver of its own. */

function inproc(name, opts = {}) {
  const dir = P('inproc', name);
  const roots = path.join(dir, 'coderoots.json');
  write(roots, JSON.stringify({ [path.join(dir, 'notes')]: [path.join(dir, 'repos', '*')] }));
  const code = createCode({ file: roots, log: () => {}, ...opts });
  const note = path.join(dir, 'notes', 'n.md');
  const one = async (text, pin) => (await code.resolveAll(note, [{ i: 0, text, pin }]))[0];
  return { dir, repo: (n) => path.join(dir, 'repos', n), code, note, one };
}

// A loose object's file.
const objectFile = (repo, id) => path.join(repo, '.git', 'objects', id.slice(0, 2), id.slice(2));

// Unreachable, then pruned.
function dropUnreachable(repo) {
  git(repo, 'reflog', 'expire', '--expire=now', '--all');
  git(repo, 'gc', '-q', '--prune=now');
}

test('a pin is asked about again once its answer expires: a commit a pull brings is seen', async () => {
  let clock = 0;
  const t = inproc('late', { ttl: { sha: 50 }, now: () => clock });
  const repo = t.repo('late');
  makeRepo(repo, { 'k.ts': 'first\n' });
  // The commit is made in another clone and fetched later, as a pull would.
  const other = path.join(t.dir, 'elsewhere');
  git(t.dir, 'clone', '-q', repo, other);
  write(path.join(other, 'k.ts'), 'from the pull\n');
  git(other, 'commit', '-q', '-am', 'pulled');
  const N = git(other, 'rev-parse', 'HEAD');
  const pin = `late@${N.slice(0, 9)}`;
  const at = async () => {
    const r = await t.one('k.ts:1', pin);
    return [r.status, r.sha, r.notice];
  };
  assert.deepEqual(await at(), ['ok', null, 'pin-missing']);
  git(repo, 'fetch', '-q', other);
  assert.deepEqual(await at(), ['ok', null, 'pin-missing'], 'the answer is kept until it expires');
  clock += 50;
  assert.deepEqual(await at(), ['ok', N, null]);
});

test('a commit git fails to list but still has leaves the reference plain, not missing', async () => {
  const t = inproc('unlisted');
  const repo = t.repo('h');
  const H = makeRepo(repo, { 'k.ts': 'l1\nl2\n' });
  write(path.join(repo, 'k.ts'), 'top\nl1\nl2\n');
  git(repo, 'commit', '-q', '-am', 'a line on top');
  const pin = `h@${H.slice(0, 9)}`;
  // The commit's tree unreadable for a while: git fails to list a commit it
  // still has, as a timeout or a listing too long for the buffer would.
  const tree = objectFile(repo, git(repo, 'rev-parse', `${H}^{tree}`));
  fs.renameSync(tree, `${tree}.away`);
  try {
    assert.equal((await t.one('k.ts:1', pin)).status, 'none');
    assert.equal((await t.code.locate(t.note, 'k.ts:1', pin)).status, 404);
    assert.equal((await t.code.snippet(t.note, 'k.ts:1', pin)).status, 404);
  } finally {
    fs.renameSync(`${tree}.away`, tree);
  }
  const r = await t.one('k.ts:1', pin);
  assert.deepEqual([r.status, r.sha, r.notice], ['ok', H, null]);
  const at = await t.code.locate(t.note, 'k.ts:1', pin);
  assert.deepEqual([at.status, at.line, at.from], [200, 2, 1]);
});

test('a commit that leaves the clone after its id was looked up reads as missing', async () => {
  const t = inproc('lost');
  const repo = t.repo('l');
  makeRepo(repo, { 'v.ts': 'today\n' });
  write(path.join(repo, 'v.ts'), 'at the pin\n');
  git(repo, 'commit', '-q', '-am', 'to be lost');
  const L = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'reset', '-q', '--hard', 'HEAD~1');
  // Its id is known, its files not yet listed; then it is pruned.
  assert.equal(await t.code.git.fullSha(repo, L.slice(0, 9)), L);
  dropUnreachable(repo);
  const r = await t.one('v.ts:1', `l@${L.slice(0, 9)}`);
  assert.deepEqual([r.status, r.sha, r.notice], ['ok', null, 'pin-missing']);
});

test('a reference that turns ambiguous once its pin has left says so', async () => {
  const t = inproc('twin');
  const repo = t.repo('w');
  // Today two twin.ts; at the pin, one, at the root.
  makeRepo(repo, { 'a/twin.ts': 'a\n', 'b/twin.ts': 'b\n' });
  git(repo, 'rm', '-q', '-r', 'a', 'b');
  write(path.join(repo, 'twin.ts'), 'one\n');
  git(repo, 'add', 'twin.ts');
  git(repo, 'commit', '-q', '-m', 'one twin');
  const T = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'reset', '-q', '--hard', 'HEAD~1');
  const pin = `w@${T.slice(0, 9)}`;
  const before = await t.code.snippet(t.note, 'twin.ts:1', pin);
  assert.deepEqual([before.status, before.body && before.body.lines], [200, ['one']]);
  dropUnreachable(repo);
  assert.deepEqual(await t.code.snippet(t.note, 'twin.ts:1', pin), { status: 404, error: 'referência ambígua' });
  assert.equal((await t.one('twin.ts:1', pin)).status, 'ambiguous');
});

test('a pin naming an annotated tag reads at its commit', async () => {
  const t = inproc('tagged');
  const repo = t.repo('tg');
  const C = makeRepo(repo, { 'a.ts': 'at the tag\n' });
  git(repo, 'tag', '-a', 'v1', '-m', 'v1');
  const tag = git(repo, 'rev-parse', 'v1'); // the tag object's own id
  assert.notEqual(tag, C);
  write(path.join(repo, 'a.ts'), 'today\n');
  git(repo, 'commit', '-q', '-am', 'later');
  for (const p of [tag.slice(0, 9), tag]) {
    const r = await t.one('a.ts:1', `tg@${p}`);
    assert.deepEqual([r.status, r.sha, r.notice], ['ok', C, null], p);
  }
  const sn = await t.code.snippet(t.note, 'a.ts:1', `tg@${tag.slice(0, 9)}`);
  assert.deepEqual(sn.body.lines, ['at the tag']);
});

test('the longest folder wins wherever it stands in the file', async () => {
  // The longer key first here; the server's config has it after the shorter.
  const roots = P('inproc', 'order', 'coderoots.json');
  write(roots, JSON.stringify({
    [P('notes', 'acme')]: [P('repos', '*')],
    [P('notes')]: [P('tools', 'cond')],
  }));
  const code = createCode({ file: roots, log: () => {} });
  const [acme] = await code.resolveAll(P('notes', 'acme', 'day.md'), [{ i: 0, text: 'inbox.service.ts:5' }]);
  assert.deepEqual([acme.status, acme.repo], ['ok', 'svc']);
  const [other] = await code.resolveAll(P('notes', 'other', 'x.md'), [{ i: 0, text: 'src/speccer/cli.py:1' }]);
  assert.deepEqual([other.status, other.repo], ['ok', 'cond']);
});
