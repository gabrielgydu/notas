'use strict';
// Who may read what: every request must name notas in its Host, "~" (the home
// folder) answers only this PC, a named project serves a hidden path to this
// PC only, and what a project holds is never served as active content on the
// app's origin. All against scratch folders made here.
//
//   npm test

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scratchDir, startServer, stopServer, get, postJSON, rawRequest, query } = require('./support.js');

const data = scratchDir();
const home = path.join(data, 'home');
const proj = path.join(data, 'proj');
const PROXIED = { 'X-Forwarded-For': '100.64.0.7' };
let s;

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

before(async () => {
  write(path.join(home, 'note.md'), '# home note\n');
  write(path.join(home, '.config', 'secret.md'), '# hidden in home\n');
  write(path.join(proj, 'a', 'note.md'), '# project note\n');
  write(path.join(proj, '.hidden', 'x.md'), '# hidden in project\n');
  write(path.join(proj, 'a', '.env.md'), '# hidden file\n');
  write(path.join(data, 'projects.json'), JSON.stringify({ Proj: proj }));
  s = await startServer({
    NOTAS_PROJECTS: path.join(data, 'projects.json'),
    NOTAS_BROWSE_ROOT: home,
    NOTAS_ORIGINS: 'https://box.tail.example:8443',
  });
});

after(async () => {
  const crashed = s && s.proc.exitCode !== null ? s.log() : null;
  await stopServer(s);
  assert.equal(crashed, null, 'the server died during the tests');
});

const api = (pathname, params, headers) => get(s, `${pathname}?${query(params)}`, headers);

/* ---------- Host ---------- */

test('the names notas knows are let in, on any port', async () => {
  for (const host of ['notas', 'notas:80', `127.0.0.1:${s.port}`, 'localhost:7777', 'LOCALHOST', 'box.tail.example:8443']) {
    const r = await get(s, '/api/projects', { Host: host });
    assert.equal(r.status, 200, host);
  }
});

test('any other Host is refused, on every path', async () => {
  for (const pathname of ['/api/projects', '/', '/app.js', `/api/file?${query({ project: 'Proj', path: 'a/note.md' })}`]) {
    for (const host of ['evil.example', `evil.example:${s.port}`, 'notas.evil.example', '127.0.0.2', '[::1]:80', 'notas.']) {
      const r = await get(s, pathname, { Host: host });
      assert.equal(r.status, 403, `${host} ${pathname}`);
      assert.equal(r.json.error, 'host não permitido');
    }
  }
});

test('a write with a foreign Host is refused before it is read', async () => {
  // The case the Host check exists for: a rebound page is same-origin, so it
  // can send JSON without a preflight.
  const bodies = {
    '/api/create': { project: 'Proj', path: 'a', name: 'rebound' },
    '/api/annotate': { project: 'Proj', path: 'a/note.md', type: 'hl', quote: 'project note' },
    '/api/annotate/delete': { project: 'Proj', path: 'a/note.md', id: 'zzzz' },
    '/api/annotate/color': { project: 'Proj', path: 'a/note.md', id: 'zzzz', color: 'green' },
    '/api/annotate/edit': { project: 'Proj', path: 'a/note.md', id: 'zzzz', note: 'x' },
    '/api/task': { project: 'Proj', path: 'a/note.md', index: 0, done: true },
    '/api/code/resolve': { project: 'Proj', path: 'a/note.md', refs: [] },
  };
  const before = fs.readFileSync(path.join(proj, 'a', 'note.md'), 'utf8');
  for (const [pathname, body] of Object.entries(bodies)) {
    for (const host of ['evil.example', `evil.example:${s.port}`]) {
      const r = await postJSON(s, pathname, body, { Host: host });
      assert.equal(r.status, 403, `${host} ${pathname}`);
      assert.equal(r.json.error, 'host não permitido');
    }
  }
  assert.equal(fs.readFileSync(path.join(proj, 'a', 'note.md'), 'utf8'), before);
  assert.deepEqual(fs.readdirSync(path.join(proj, 'a')).sort(), ['.env.md', 'note.md']);
});

test('a malformed or missing Host is refused, and the server stays up', async () => {
  for (const host of ['[', '[::1', 'a b', ':80', 'notas:x', 'notas/x', '']) {
    const raw = await rawRequest(s, `GET /api/projects HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
    assert.match(raw, /^HTTP\/1\.1 4\d\d /, JSON.stringify(host));
  }
  const old = await rawRequest(s, 'GET /api/projects HTTP/1.0\r\n\r\n');
  assert.match(old, /^HTTP\/1\.1 403 /);
  // A request target that no URL parser accepts.
  const target = await rawRequest(s, 'GET http://[ HTTP/1.1\r\nHost: notas\r\nConnection: close\r\n\r\n');
  assert.match(target, /^HTTP\/1\.1 400 /);
  assert.equal((await get(s, '/api/projects')).status, 200);
  assert.equal(s.proc.exitCode, null);
});

test('a WebSocket handshake with a foreign Host is refused', async () => {
  const raw = await rawRequest(
    s,
    'GET /api/dictate HTTP/1.1\r\nHost: evil.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'
  );
  assert.match(raw, /^HTTP\/1\.1 403 /);
  assert.match(raw, /host não permitido/);
});

/* ---------- "~" ---------- */

test('/api/projects lists "~" for a direct request only', async () => {
  const direct = (await get(s, '/api/projects')).json;
  assert.deepEqual(direct, [
    { name: 'Proj', root: proj },
    { name: '~', root: home, browse: true },
  ]);
  const proxied = (await get(s, '/api/projects', PROXIED)).json;
  assert.deepEqual(proxied, [{ name: 'Proj', root: proj }]);
});

test('"~" answers a direct request on every endpoint, and no proxied one', async () => {
  const calls = [
    ['/api/ls', { project: '~', path: '' }],
    ['/api/file', { project: '~', path: 'note.md' }],
    ['/api/stat', { project: '~', path: 'note.md' }],
    ['/api/raw', { project: '~', path: 'note.md' }],
    ['/api/resolve', { project: '~', name: 'note' }],
  ];
  for (const [pathname, params] of calls) {
    assert.equal((await api(pathname, params)).status, 200, `direct ${pathname}`);
    const r = await api(pathname, params, PROXIED);
    assert.equal(r.status, 404, `proxied ${pathname}`);
    assert.equal(r.json.error, 'unknown project');
  }
  for (const pathname of ['/api/tree', '/api/search']) {
    assert.equal((await api(pathname, { project: '~', q: 'note' }, PROXIED)).status, 404, `proxied ${pathname}`);
  }
});

test('"~" keeps its hidden paths for a direct request', async () => {
  const r = await api('/api/file', { project: '~', path: '.config/secret.md' });
  assert.equal(r.status, 200);
  assert.match(r.json.content, /hidden in home/);
  // notas-open checks every link it builds through /api/stat.
  for (const pathname of ['/api/file', '/api/stat', '/api/raw']) {
    const params = { project: '~', path: '.config/secret.md' };
    assert.equal((await api(pathname, params)).status, 200, `direct ${pathname}`);
    assert.equal((await api(pathname, params, PROXIED)).status, 404, `proxied ${pathname}`);
    assert.equal((await api(pathname, params, { Host: 'evil.example' })).status, 403, `foreign Host ${pathname}`);
  }
  assert.equal((await api('/api/ls', { project: '~', path: '.config' })).status, 200);
  assert.equal((await api('/api/ls', { project: '~', path: '.config' }, PROXIED)).status, 404);
});

/* ---------- hidden paths in a named project ---------- */

test('a named project serves a hidden path to this PC only', async () => {
  // notas-open maps a file to the deepest named project, hidden folders
  // included (~/notes/.claude/…); this PC reads the same file through "~".
  const hidden = ['.hidden/x.md', 'a/.env.md', 'a/../.hidden/x.md', './.hidden/x.md'];
  for (const rel of hidden) {
    for (const pathname of ['/api/file', '/api/stat', '/api/raw']) {
      const params = { project: 'Proj', path: rel };
      assert.equal((await api(pathname, params)).status, 200, `direct ${pathname} ${rel}`);
      const r = await api(pathname, params, PROXIED);
      assert.equal(r.status, 403, `proxied ${pathname} ${rel}`);
      assert.equal(r.json.error, 'caminho oculto');
      assert.equal((await api(pathname, params, { Host: 'evil.example' })).status, 403, `foreign Host ${pathname} ${rel}`);
    }
  }
  assert.equal((await api('/api/ls', { project: 'Proj', path: '.hidden' })).status, 200);
  assert.equal((await api('/api/ls', { project: 'Proj', path: '.hidden' }, PROXIED)).status, 403);
  // What is not hidden still reads through the tailnet.
  assert.equal((await api('/api/file', { project: 'Proj', path: 'a/note.md' }, PROXIED)).status, 200);
  assert.equal((await api('/api/ls', { project: 'Proj', path: 'a' }, PROXIED)).status, 200);
});

test('the listings never show a hidden path', async () => {
  const tree = JSON.stringify((await api('/api/tree', { project: 'Proj' })).json);
  assert.doesNotMatch(tree, /hidden|\.env/);
  const ls = (await api('/api/ls', { project: 'Proj', path: 'a' })).json.map((n) => n.name);
  assert.deepEqual(ls, ['note.md']);
});

/* ---------- what a project holds is not the app ---------- */

test('the app page allows no inline script; every answer is nosniff', async () => {
  // Every address that serves the page carries the policy, the odd spellings
  // of index.html included: the page works at any of them.
  for (const pathname of ['/', '/index.html', '/p/x', '/index.html/', '/index.html//', '/vendor/../index.html']) {
    const r = await get(s, pathname);
    assert.equal(r.status, 200, pathname);
    const csp = r.headers['content-security-policy'];
    assert.match(csp, /script-src 'self' https:\/\/cdn\.jsdelivr\.net\/npm\/mermaid@11\/dist\/mermaid\.min\.js(;|$)/, pathname);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /base-uri 'none'/);
    // Nothing inline in the page itself: the theme script is a file.
    assert.doesNotMatch(r.body, /<script>|<script\s[^>]*>\s*[^<\s]/);
  }
  for (const pathname of ['/', '/app.js', '/api/projects', `/api/file?${query({ project: 'Proj', path: 'a/note.md' })}`]) {
    assert.equal((await get(s, pathname)).headers['x-content-type-options'], 'nosniff', pathname);
  }
});

test('/api/raw serves nothing that runs on this origin', async () => {
  const files = {
    'raw/page.html': ['<script>fetch("/api/projects")</script>', 'text/html; charset=utf-8', 'sandbox'],
    'raw/pic.svg': ['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 'image/svg+xml', 'sandbox'],
    'raw/run.js': ['fetch("/api/projects")', 'text/plain; charset=utf-8', 'sandbox'],
    'raw/look.css': ['body{}', 'text/plain; charset=utf-8', 'sandbox'],
    'raw/data.json': ['{}', 'text/plain; charset=utf-8', 'sandbox'],
    'raw/note.md': ['# n', 'text/plain; charset=utf-8', 'sandbox'],
    'raw/odd.xyz': ['x', 'application/octet-stream', 'sandbox'],
    'raw/pic.png': ['png', 'image/png', 'sandbox'],
    // The browser's own viewer is the point of a PDF, and its script has no
    // access to the origin.
    'raw/doc.pdf': ['%PDF-1.4', 'application/pdf', undefined],
  };
  for (const [rel, [text]] of Object.entries(files)) write(path.join(proj, rel), text);
  for (const [rel, [, type, csp]] of Object.entries(files)) {
    const r = await api('/api/raw', { project: 'Proj', path: rel });
    assert.equal(r.status, 200, rel);
    assert.equal(r.headers['content-type'], type, rel);
    assert.equal(r.headers['content-security-policy'], csp, rel);
    assert.equal(r.headers['x-content-type-options'], 'nosniff', rel);
  }
  // A range request carries the same headers.
  const part = await api('/api/raw', { project: 'Proj', path: 'raw/page.html' }, { Range: 'bytes=0-3' });
  assert.equal(part.status, 206);
  assert.equal(part.headers['content-security-policy'], 'sandbox');
  // The app's own files keep their types.
  assert.equal((await get(s, '/app.js')).headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal((await get(s, '/app.js')).headers['content-security-policy'], undefined);
});

/* ---------- the projects file ---------- */

test('a missing NOTAS_PROJECTS file serves no project, not the example', async () => {
  const bare = await startServer({ NOTAS_PROJECTS: path.join(data, 'no-such-projects.json'), NOTAS_BROWSE_ROOT: home });
  try {
    assert.deepEqual((await get(bare, '/api/projects')).json, [{ name: '~', root: home, browse: true }]);
    assert.match(bare.log(), /no projects file at/);
  } finally {
    await stopServer(bare);
  }
});

/* ---------- a LAN client is not "this PC" ---------- */

// Bound to a non-loopback address of this machine (a container bridge when
// there is one, so nothing outside the PC can reach the scratch server), and
// asked over it: no X-Forwarded-For, but not from loopback either.
function lanAddress() {
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    (list || []).filter((a) => a.family === 'IPv4' && !a.internal).map((a) => ({ name, address: a.address })));
  const bridge = all.find((a) => /^(docker|br-|virbr)/.test(a.name));
  return (bridge || all[0] || {}).address;
}

test('a request from another address is not direct, even without the proxy', async (t) => {
  const address = lanAddress();
  if (!address) return t.skip('no non-loopback IPv4 address on this machine');
  const lan = await startServer({ NOTAS_PROJECTS: path.join(data, 'projects.json'), NOTAS_BROWSE_ROOT: home }, { host: address });
  try {
    const list = (await get(lan, '/api/projects', { Host: 'notas' })).json;
    assert.deepEqual(list.map((p) => p.name), ['Proj']);
    const r = await get(lan, `/api/file?${query({ project: '~', path: 'note.md' })}`, { Host: 'notas' });
    assert.equal(r.status, 404);
    // The code endpoints answer this PC only, whatever the Host says.
    for (const [p, body] of [
      ['/api/code/resolve', { project: 'Proj', path: 'a/note.md', refs: [] }],
      ['/api/code/snippet', { project: 'Proj', path: 'a/note.md', ref: 'x.ts' }],
      ['/api/code/open', { project: 'Proj', path: 'a/note.md', ref: 'x.ts' }],
    ]) {
      const c = await postJSON(lan, p, body, { Host: 'notas' });
      assert.deepEqual([c.status, c.json.error], [403, 'código só neste PC'], p);
    }
  } finally {
    await stopServer(lan);
  }
});
