'use strict';
// Shared by the server tests: start notas on a free port against scratch data,
// talk to it, stop it. Not a test file itself; `npm test` runs test/*.test.js.
//
// A server started here never reads the real projects.json, the real home
// folder or the real coderoots.json: each defaults to an empty scratch copy
// unless the test passes its own. Nor does it open a real editor: the open
// command defaults to one that fails.

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(cond, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await cond();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${typeof what === 'function' ? what() : what}`);
    await sleep(10);
  }
}

function freePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, host, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

// A scratch folder that goes away when the test process ends.
function scratchDir(prefix = 'notas-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// This process's environment without the variables that point git at a
// repository (GIT_DIR, GIT_INDEX_FILE, …): git exports them to its hooks, and
// tests run from one would read and write the repository being committed.
function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return env;
}

async function startServer(env = {}, { host = '127.0.0.1' } = {}) {
  const port = await freePort(host);
  const scratch = scratchDir('notas-server-');
  const projects = path.join(scratch, 'projects.json');
  const coderoots = path.join(scratch, 'coderoots.json');
  fs.writeFileSync(projects, '{}\n');
  fs.writeFileSync(coderoots, '{}\n');
  fs.mkdirSync(path.join(scratch, 'home'));
  const proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      ...cleanEnv(),
      NOTAS_PORTS: String(port),
      NOTAS_HOST: host,
      NOTAS_PROJECTS: projects,
      NOTAS_BROWSE_ROOT: path.join(scratch, 'home'),
      NOTAS_CODEROOTS: coderoots,
      NOTAS_ORIGINS: '',
      NOTAS_WRITERS: '',
      NOTAS_OPEN_CMD: '/bin/false {line} {file}',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', (d) => (log += d));
  proc.stderr.on('data', (d) => (log += d));
  await until(() => log.includes(`http://${host}:${port}`) || proc.exitCode !== null, 5000, 'notas to start');
  assert.equal(proc.exitCode, null, `notas did not start:\n${log}`);
  return { port, host, proc, log: () => log };
}

async function stopServer(s) {
  if (!s || s.proc.exitCode !== null) return;
  s.proc.kill('SIGTERM');
  await once(s.proc, 'exit');
}

// One request; answers { status, headers, body, json }. `headers` is merged
// over the defaults, so a test can send any Host; for no Host at all, use
// rawRequest.
function request(s, method, pathname, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: s.host,
        port: s.port,
        method,
        path: pathname,
        headers: { Host: `127.0.0.1:${s.port}`, ...headers },
        setHost: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json;
          try {
            json = JSON.parse(text);
          } catch { /* not JSON */ }
          resolve({ status: res.statusCode, headers: res.headers, body: text, json });
        });
      }
    );
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

const get = (s, pathname, headers) => request(s, 'GET', pathname, { headers });
const postJSON = (s, pathname, body, headers = {}) =>
  request(s, 'POST', pathname, { headers: { 'Content-Type': 'application/json', ...headers }, body });

// Bytes as they are, for requests a polite client never sends.
function rawRequest(s, text) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ port: s.port, host: s.host });
    const chunks = [];
    socket.on('data', (d) => chunks.push(d));
    socket.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.on('error', reject);
    socket.write(text);
  });
}

const query = (params) => new URLSearchParams(params).toString();

module.exports = {
  ROOT, sleep, until, freePort, scratchDir, startServer, stopServer,
  request, get, postJSON, rawRequest, query,
  cleanEnv,
};
