'use strict';
// The open button, server side: /api/code/open finds the file, maps a pinned
// line to today's file and runs the open command. The command here is a stub
// that records its arguments and never opens a window.
//
//   npm test

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { scratchDir, startServer, stopServer, postJSON, request, cleanEnv } = require('./support.js');
const { OPEN_CMD, splitArgs, fillArgs, openCommand, launch } = require('../code.js');

const data = fs.realpathSync(scratchDir());
const P = (...p) => path.join(data, ...p);
const repo = P('repos', 'm');
const LOG = P('stub.log');
let s;
let pin; // the commit the note was written against

const GIT_ENV = {
  ...cleanEnv(),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const git = (...args) => execFileSync('git', args, { cwd: repo, env: GIT_ENV }).toString().trim();

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const lines = (prefix, from, to) => Array.from({ length: to - from + 1 }, (_, k) => `${prefix} ${from + k}`);

// Records its arguments; fails like a broken terminal for a file named fail.ts.
const STUB = `
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.NOTAS_STUB_LOG, JSON.stringify(args) + '\\n');
if (args[args.length - 1].endsWith('fail.ts')) {
  process.stderr.write('stub: something broke\\nstub: no display\\n');
  process.exit(3);
}
`;

before(async () => {
  write(P('notes', 'day.md'), '# day\n');
  write(P('outside', 'x.ts'), 'outside\n');
  write(P('stub.js'), STUB);
  write(LOG, '');

  // The pin: what the note was written against.
  write(path.join(repo, 'src/map.ts'), lines('m', 1, 20).join('\n') + '\n');
  write(path.join(repo, 'src/plain.ts'), lines('p', 1, 10).join('\n') + '\n');
  write(path.join(repo, 'src/with space/spaced.ts'), lines('s', 1, 5).join('\n') + '\n');
  write(path.join(repo, 'src/moved.ts'), lines('mv', 1, 3).join('\n') + '\n');
  write(path.join(repo, 'src/bin.ts'), 'a\0b\n');
  write(path.join(repo, 'src/fail.ts'), 'f 1\n');
  write(path.join(repo, 'a/dup.ts'), 'a\n');
  write(path.join(repo, 'b/dup.ts'), 'b\n');
  write(path.join(repo, 'dir/x.ts'), 'inside\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'pin');
  pin = git('rev-parse', '--short=9', 'HEAD');

  // Today: in map.ts, line 1 deleted, two lines inserted after line 5, line
  // 10 changed, lines 15-16 deleted; moved.ts renamed.
  const today = [...lines('m', 2, 5), 'ins a', 'ins b', ...lines('m', 6, 9), 'm 10 changed', ...lines('m', 11, 14), ...lines('m', 17, 20)];
  write(path.join(repo, 'src/map.ts'), today.join('\n') + '\n');
  git('mv', 'src/moved.ts', 'src/moved2.ts');
  git('add', '-A');
  git('commit', '-q', '-m', 'today');
  // In the working tree only: a tracked folder swapped for a link out of the
  // repository.
  fs.rmSync(path.join(repo, 'dir'), { recursive: true });
  fs.symlinkSync('../../outside', path.join(repo, 'dir'));

  write(P('coderoots.json'), JSON.stringify({ [P('notes')]: [repo] }));
  write(P('projects.json'), JSON.stringify({ N: P('notes') }));
  s = await startServer({
    NOTAS_PROJECTS: P('projects.json'),
    NOTAS_BROWSE_ROOT: data,
    NOTAS_CODEROOTS: P('coderoots.json'),
    NOTAS_OPEN_CMD: `'${process.execPath}' '${P('stub.js')}' nvim +{line} -- {file}`,
    NOTAS_STUB_LOG: LOG,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  });
});

after(async () => {
  const crashed = s && s.proc.exitCode !== null ? s.log() : null;
  await stopServer(s);
  assert.equal(crashed, null, 'the server died during the tests');
});

const NOTE = { project: 'N', path: 'day.md' };
const open = (ref, withPin = true, headers, server = s) =>
  postJSON(server, '/api/code/open', { ...NOTE, ref, pin: withPin ? `m@${pin}` : '' }, headers);

// The stub calls made while `fn` runs.
async function calls(fn) {
  const before = fs.readFileSync(LOG, 'utf8').length;
  await fn();
  return fs.readFileSync(LOG, 'utf8').slice(before).split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

const todayLine = (file, n) => fs.readFileSync(path.join(repo, file), 'utf8').split('\n')[n - 1];

/* ---------- the command ---------- */

test('the default command, as arguments', () => {
  const argv = splitArgs(OPEN_CMD);
  assert.deepEqual(argv, [
    'systemd-run', '--user', '--collect', '--quiet', '--',
    '/usr/local/bin/st', '-e', 'zsh', '-lc', 'exec nvim "+$1" -- "$2"', 'notas', '{line}', '{file}',
  ]);
  // Filled after the split: a path with spaces or braces stays one argument,
  // and never reaches the script text.
  const filled = fillArgs(argv, { line: 206, file: '/x/a {line} b; rm -rf ~.ts' });
  assert.deepEqual(filled.slice(-3), ['notas', '206', '/x/a {line} b; rm -rf ~.ts']);
  assert.equal(filled[9], 'exec nvim "+$1" -- "$2"');
});

test('splitting a template', () => {
  assert.deepEqual(splitArgs(`a\\ b "c \\" d" 'e \\ f' "" x"y"z  `), ['a b', 'c " d', 'e \\ f', '', 'xyz']);
  assert.deepEqual(splitArgs('  '), []);
  assert.throws(() => splitArgs('"open'), /aspas sem fechar/);
  assert.throws(() => splitArgs("'open"), /aspas sem fechar/);
  assert.match(openCommand('"open {file}').error, /NOTAS_OPEN_CMD inválido/);
  assert.match(openCommand('   ').error, /NOTAS_OPEN_CMD vazio/);
  assert.deepEqual(openCommand(undefined).argv, splitArgs(OPEN_CMD));
});

test('launch: exit 0 opens, a failure says its last stderr line, a long run counts as started', async () => {
  const node = process.execPath;
  assert.deepEqual(await launch([node, '-e', 'process.exit(0)'], {}), { ok: true });
  assert.deepEqual(
    await launch([node, '-e', 'console.error("one\\ntwo"); process.exit(2)'], {}),
    { ok: false, error: 'two' }
  );
  assert.deepEqual(await launch([node, '-e', 'process.exit(4)'], {}), { ok: false, error: 'saiu com 4' });
  assert.deepEqual(await launch(['/nonexistent/editor'], {}), { ok: false, error: 'comando não encontrado: /nonexistent/editor' });
  const t0 = Date.now();
  assert.deepEqual(await launch([node, '-e', 'setTimeout(() => {}, 3000)'], {}, { wait: 200 }), { ok: true });
  assert.ok(Date.now() - t0 < 2000);
});

/* ---------- what opens where ---------- */

test('an unpinned reference opens today\'s file at the line written, with these exact arguments', async () => {
  let r;
  const made = await calls(async () => {
    r = await open('src/plain.ts:7', false);
  });
  assert.equal(r.status, 200, r.body);
  assert.deepEqual(r.json, { line: 7, changed: false, from: null });
  assert.deepEqual(made, [['nvim', '+7', '--', path.join(repo, 'src/plain.ts')]]);
});

test('a path with a space stays one argument', async () => {
  let r;
  const made = await calls(async () => {
    r = await open('spaced.ts:3');
  });
  assert.equal(r.status, 200, r.body);
  assert.deepEqual(made, [['nvim', '+3', '--', path.join(repo, 'src/with space/spaced.ts')]]);
});

test('a pinned line is mapped to today\'s file', async () => {
  // [line at the pin, line today, changed]
  const cases = [
    [1, 1, true], // deleted at line 1: git says +0,0, clamped to 1
    [4, 3, false], // before the insertion, after the deletion
    [5, 4, false], // the pure insertion's anchor does not move
    [6, 7, false], // after the insertion
    [10, 11, true], // a changed line
    [15, 15, true], // inside a deletion: the line before it
    [16, 15, true],
    [17, 16, false], // after everything
    [20, 19, false],
  ];
  for (const [n, line, changed] of cases) {
    let r;
    const made = await calls(async () => {
      r = await open(`src/map.ts:${n}`);
    });
    assert.equal(r.status, 200, `${n}: ${r.body}`);
    assert.deepEqual(r.json, { line, changed, from: n }, `line ${n}`);
    assert.deepEqual(made, [['nvim', `+${line}`, '--', path.join(repo, 'src/map.ts')]], `line ${n}`);
    if (!changed) assert.equal(todayLine('src/map.ts', line), `m ${n}`, `line ${n} lands on its own text`);
  }
  // A range opens at its first line.
  assert.deepEqual((await open('src/map.ts:6-9')).json, { line: 7, changed: false, from: 6 });
  // A reference without a line opens at the top.
  assert.deepEqual((await open('src/map.ts')).json, { line: 1, changed: false, from: null });
});

test('a file moved or deleted since the pin is not opened', async () => {
  let r;
  const made = await calls(async () => {
    r = await open('src/moved.ts:2');
  });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'movido ou apagado desde o pin');
  assert.deepEqual(made, []);
});

/* ---------- refusals ---------- */

test('refused: proxied, foreign Host, not JSON, not POST, not a file the resolver finds', async () => {
  const made = await calls(async () => {
    const proxied = await open('src/plain.ts:7', false, { 'X-Forwarded-For': '100.64.0.7' });
    assert.equal(proxied.status, 403);
    assert.equal(proxied.json.error, 'código só neste PC');
    const foreign = await open('src/plain.ts:7', false, { Host: 'evil.example' });
    assert.equal(foreign.status, 403);
    assert.equal(foreign.json.error, 'host não permitido');
    const text = await request(s, 'POST', '/api/code/open', {
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ ...NOTE, ref: 'src/plain.ts:7' }),
    });
    assert.equal(text.status, 415);
    assert.equal((await request(s, 'GET', '/api/code/open')).status, 405);

    const cases = [
      ['src/nope.ts:1', 404, 'referência não encontrada'],
      ['dup.ts', 404, 'referência ambígua'],
      ['src/bin.ts', 422, 'arquivo binário'],
      ['dir/x.ts', 422, 'link aponta para fora do repositório'],
      ['/etc/passwd', 404, 'referência não encontrada'],
      ['../outside/x.ts', 404, 'referência não encontrada'],
    ];
    for (const [ref, status, error] of cases) {
      const r = await open(ref, false);
      assert.equal(r.status, status, ref);
      assert.equal(r.json.error, error, ref);
    }
    assert.equal((await postJSON(s, '/api/code/open', { ...NOTE })).status, 400);
    assert.equal((await postJSON(s, '/api/code/open', { ...NOTE, ref: 'src/plain.ts', pin: 7 })).status, 400);
    assert.equal((await postJSON(s, '/api/code/open', { project: 'N', path: 'nope.md', ref: 'src/plain.ts' })).status, 404);
  });
  assert.deepEqual(made, []);
});

test('a command that fails is reported with its last line, and notas stays up', async () => {
  const r = await open('src/fail.ts', false);
  assert.equal(r.status, 500);
  assert.equal(r.json.error, 'não abriu: stub: no display');
  assert.equal((await open('src/plain.ts:1', false)).status, 200);
  assert.equal(s.proc.exitCode, null);
});

test('a missing or broken command is reported, not fatal', async () => {
  const env = {
    NOTAS_PROJECTS: P('projects.json'),
    NOTAS_BROWSE_ROOT: data,
    NOTAS_CODEROOTS: P('coderoots.json'),
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
  const missing = await startServer({ ...env, NOTAS_OPEN_CMD: '/nonexistent/editor +{line} {file}' });
  const broken = await startServer({ ...env, NOTAS_OPEN_CMD: '"unclosed {file}' });
  try {
    const a = await open('src/plain.ts', false, {}, missing);
    assert.equal(a.status, 500);
    assert.equal(a.json.error, 'não abriu: comando não encontrado: /nonexistent/editor');
    assert.equal(missing.proc.exitCode, null);
    const b = await open('src/plain.ts', false, {}, broken);
    assert.equal(b.status, 500);
    assert.equal(b.json.error, 'NOTAS_OPEN_CMD inválido: aspas sem fechar');
    assert.match(broken.log(), /NOTAS_OPEN_CMD inválido/);
  } finally {
    await stopServer(missing);
    await stopServer(broken);
  }
});
