'use strict';
/* Notas — code references, the server side.

   A note cites code as inline code (`inbox.service.ts:206`); public/coderefs.js
   is the grammar, shared with the browser. This module answers three things
   for such a reference: which file it names, the lines around it, and (for
   the open button) where those lines are today.

   Which repositories a note may cite comes from coderoots.json, keyed by notes
   folder (see README). Only files git tracks resolve, and every file read or
   opened here comes from git's own listing of a configured repository, never
   from the note's text: the note only picks among them.

   A pin (`<!-- code: repo@sha -->`) dates the references after it: their file
   is read as it was at that commit. Line numbers drift; `git diff` against
   the working tree says where a pinned line is today.

   No git call here may write to the repository: no index refresh (a hover
   must never touch `.git/index`), no locks, no external diff drivers. */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const CodeRefs = require('./public/coderefs.js');

const MAX_FILE = 5 * 1024 * 1024; // bigger files are refused
const SNIFF = 8192; // a NUL in the first 8 KB means binary
const BEFORE = 6; // lines of context around a reference
const AFTER = 6;
const MAX_RANGE = 40; // longer ranges are cut
const HEAD = 20; // lines shown for a reference without a line
const MAX_LINE = 1000; // characters of a line sent; a minified file is cut
const TREES = 12; // commit listings kept (one can run to megabytes parsed)
// How long an answer is reused, in ms. A test passes its own, and its own clock.
const TTL = {
  today: 5000, // a working-tree listing
  repos: 10000, // the repositories of a `dir/*`
  sha: 30000, // a pin's commit, found or not: a pull can bring it, a gc take it
};
const OPEN_WAIT = 5000; // ms an open command may run before it counts as started

const expandHome = (p) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);
const within = (root, abs) => abs === root || abs.startsWith(root + path.sep);

function realSync(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/* ---------- config: coderoots.json ----------
 *
 * { "~/notes/acme": ["~/acme/*", "~/development/conductor"] }
 *
 * The longest key that contains the note wins. `dir/*` is every git
 * repository directly inside dir. A repository's name is its folder's;
 * two with the same name in one entry are a config error, logged and
 * skipped. */

function createRoots(file, log, ttl, now) {
  let entries = [];
  const repoCache = new Map(); // entry key → { at, repos }
  const warned = new Set();
  const warn = (msg) => {
    if (warned.has(msg)) return;
    warned.add(msg);
    log(msg);
  };

  function load() {
    entries = [];
    repoCache.clear();
    warned.clear();
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') warn(`coderoots: ${file}: ${e.message}`);
      return;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return warn(`coderoots: ${file} is not an object`);
    for (const [key, specs] of Object.entries(raw)) {
      if (!Array.isArray(specs) || !specs.every((s) => typeof s === 'string')) {
        warn(`coderoots: "${key}" needs a list of folders`);
        continue;
      }
      entries.push({ key, dir: realSync(path.resolve(expandHome(key))), specs });
    }
  }

  const isRepo = (dir) => fs.existsSync(path.join(dir, '.git'));

  function expand(spec) {
    const abs = path.resolve(expandHome(spec));
    if (spec.endsWith('/*')) {
      const dir = abs.slice(0, -2);
      let names;
      try {
        names = fs.readdirSync(dir).sort();
      } catch {
        warn(`coderoots: ${spec}: no such folder`);
        return [];
      }
      return names
        .filter((n) => !n.startsWith('.'))
        .map((n) => path.join(dir, n))
        .filter((p) => {
          try {
            return fs.statSync(p).isDirectory() && isRepo(p);
          } catch {
            return false;
          }
        });
    }
    if (!isRepo(abs)) {
      warn(`coderoots: ${spec} is not a git repository`);
      return [];
    }
    return [abs];
  }

  function reposOf(entry) {
    const hit = repoCache.get(entry.key);
    if (hit && now() - hit.at < ttl.repos) return hit.repos;
    const byName = new Map();
    for (const given of entry.specs.flatMap(expand)) {
      const name = path.basename(given);
      const root = realSync(given);
      const list = byName.get(name) || [];
      if (!list.some((r) => r.root === root)) list.push({ name, root, given });
      byName.set(name, list);
    }
    const repos = [];
    for (const [name, list] of byName) {
      if (list.length > 1) warn(`coderoots: two repositories named ${name} under "${entry.key}", both skipped`);
      else repos.push(list[0]);
    }
    repoCache.set(entry.key, { at: now(), repos });
    return repos;
  }

  // The entry for a note's real path, with its repositories; null for none.
  function entryFor(noteReal) {
    let best = null;
    for (const e of entries) {
      if (within(e.dir, noteReal) && (!best || e.dir.length > best.dir.length)) best = e;
    }
    return best ? { key: best.key, repos: reposOf(best) } : null;
  }

  load();
  // Reloaded on change, like projects.json. The watch alone does not keep a
  // process alive: a script that reads a few references can end.
  fs.watchFile(file, { interval: 2000 }, () => {
    load();
    log(`coderoots: ${file} reloaded`);
  }).unref();
  return { entryFor, warn };
}

/* ---------- git ---------- */

// The service's environment, minus anything that would point git at another
// repository, plus what keeps every call read-only and literal: pathspecs
// are paths (a Next.js `[id]` folder is not a glob), and no optional locks.
const GIT_ENV = (() => {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR']) delete env[k];
  return env;
})();
const GIT_OPTS = ['-c', 'core.fsmonitor=false', '-c', 'diff.autoRefreshIndex=false', '-c', 'core.untrackedCache=false'];

function git(cwd, args, { maxBuffer = 64 * 1024 * 1024, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...GIT_OPTS, ...args],
      { cwd, env: GIT_ENV, encoding: 'buffer', maxBuffer, timeout },
      (err, stdout, stderr) => {
        if (err) {
          err.stderr = String(stderr || '').trim();
          return reject(err);
        }
        resolve(stdout);
      }
    );
  });
}

/* A listing: the regular files git has (no links, no submodules), with an
 * index by basename so a suffix match never scans every path. Parses both
 * `ls-files -s` ("mode sha stage\tpath") and `ls-tree -r` ("mode type
 * sha\tpath"), NUL-separated: without -z git C-quotes unusual names. */
function parseListing(buf) {
  const files = new Set();
  const byBase = new Map();
  for (const rec of buf.toString('utf8').split('\0')) {
    const tab = rec.indexOf('\t');
    if (tab < 0) continue;
    const mode = rec.slice(0, 6);
    if (mode !== '100644' && mode !== '100755') continue;
    const p = rec.slice(tab + 1);
    if (files.has(p)) continue; // a conflicted file is listed once per stage
    files.add(p);
    const base = p.slice(p.lastIndexOf('/') + 1);
    const list = byBase.get(base);
    if (list) list.push(p);
    else byBase.set(base, [p]);
  }
  return { files, byBase };
}

function createGit(ttl, now) {
  const today = new Map(); // root → { at, listing: Promise }
  const trees = new Map(); // root\0sha → Promise, oldest first
  const shas = new Map(); // root\0pin → { at, full: Promise }

  // The tracked files of the working tree, re-listed after ttl.today.
  function todayListing(root) {
    const hit = today.get(root);
    if (hit && now() - hit.at < ttl.today) return hit.listing;
    const listing = git(root, ['ls-files', '-z', '-s']).then(parseListing);
    const entry = { at: now(), listing };
    today.set(root, entry);
    listing.catch(() => today.get(root) === entry && today.delete(root));
    return listing;
  }

  // The files of a commit. A commit never changes, so this is kept, LRU.
  function treeListing(root, sha) {
    const key = `${root}\0${sha}`;
    let listing = trees.get(key);
    if (listing) {
      trees.delete(key);
      trees.set(key, listing);
      return listing;
    }
    listing = git(root, ['ls-tree', '-r', '-z', '--full-tree', sha]).then(parseListing);
    trees.set(key, listing);
    listing.catch(() => trees.get(key) === listing && trees.delete(key));
    while (trees.size > TREES) trees.delete(trees.keys().next().value);
    return listing;
  }

  // A pin's sha as the full commit id, or null when this repository has no
  // such commit (or the short form is ambiguous). Asked again after ttl.sha
  // either way: a missing commit may arrive with the next pull, and a found
  // one may leave with a re-clone or a gc.
  function fullSha(root, sha) {
    if (!/^[0-9a-f]{7,40}$/.test(sha)) return Promise.resolve(null);
    const key = `${root}\0${sha}`;
    const hit = shas.get(key);
    if (hit && now() - hit.at < ttl.sha) return hit.full;
    const entry = { at: now(), full: commitOf(root, sha).catch(() => null) };
    shas.set(key, entry);
    return entry.full;
  }

  // rev-parse reads a branch or tag named like the hex before the commit it
  // abbreviates. Such an answer is set aside for the objects themselves,
  // which --disambiguate lists without reading any ref.
  async function commitOf(root, sha) {
    const isFull = (s) => /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(s);
    const out = String(await git(root, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]).catch(() => '')).trim();
    if (isFull(out) && out.startsWith(sha)) return out;
    const ids = String(await git(root, ['rev-parse', `--disambiguate=${sha}`]).catch(() => ''))
      .split('\n')
      .filter(isFull);
    const commits = new Set();
    for (const id of ids) {
      const type = String(await git(root, ['cat-file', '-t', id])).trim();
      if (type === 'commit') commits.add(id);
      // An annotated tag's own id, as `git rev-parse v1.2` prints it, stands
      // for its commit. A full id is read as an object, never as a ref.
      if (type === 'tag') {
        const peeled = String(await git(root, ['rev-parse', '--verify', '--quiet', `${id}^{commit}`]).catch(() => '')).trim();
        if (isFull(peeled)) commits.add(peeled);
      }
    }
    return commits.size === 1 ? [...commits][0] : null;
  }

  // After git failed to read a pinned commit (gone with a re-clone or a gc),
  // it is asked about again on the next look, not after ttl.sha.
  function forget(root, pin, sha) {
    shas.delete(`${root}\0${pin}`);
    if (sha) trees.delete(`${root}\0${sha}`);
  }

  // The hunks between a commit's copy of a file and the working tree's.
  async function hunks(root, sha, file) {
    // --inter-hunk-context=0: a user's diff.interHunkContext would merge
    // nearby hunks, and a moved line between them would read as changed.
    // --text: a -diff or binary attribute would answer "Binary files differ",
    // no hunks, every line in place; both copies are known to be text.
    // --ignore-cr-at-eol: a file turned from CRLF to LF, or given its last
    // newline, has not changed a line.
    const out = await git(root, [
      'diff', '-U0', '--inter-hunk-context=0', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames',
      '--text', '--ignore-cr-at-eol', sha, '--', file,
    ]);
    return parseHunks(String(out));
  }

  return { todayListing, treeListing, fullSha, forget, hunks };
}

/* ---------- line mapping ----------
 *
 * Where old line n is in the new file, from `git diff -U0` hunks
 * (`@@ -a,b +c,d @@`, a missing count meaning 1). A line before a hunk keeps
 * its place; after it, it moves by d - b. A pure insertion (b = 0) sits
 * after old line a, so line a itself does not move. A line inside a changed
 * hunk lands on the hunk's first new line (at least 1: a pure deletion can
 * say +0,0), and is reported as changed. */

function parseHunks(text) {
  const out = [];
  for (const m of text.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    out.push({ a: +m[1], b: m[2] === undefined ? 1 : +m[2], c: +m[3], d: m[4] === undefined ? 1 : +m[4] });
  }
  return out;
}

function mapLine(hunks, n) {
  let shift = 0;
  for (const { a, b, c, d } of hunks) {
    if (b === 0) {
      if (n <= a) break;
    } else {
      if (n < a) break;
      if (n < a + b) return { line: Math.max(1, c), changed: true };
    }
    shift += d - b;
  }
  return { line: n + shift, changed: false };
}

/* ---------- reading a file ---------- */

function textOf(buf) {
  if (buf.subarray(0, SNIFF).includes(0)) return { error: 'binary' };
  return { text: buf.toString('utf8') };
}

// A commit's copy through git; today's from disk, after symlinks, and only
// while it still lies inside the repository.
async function readAt(repo, file, sha) {
  if (sha) {
    try {
      return textOf(await git(repo.root, ['cat-file', 'blob', `${sha}:${file}`], { maxBuffer: MAX_FILE }));
    } catch (e) {
      if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { error: 'too-big' };
      throw e;
    }
  }
  const disk = await todayFile(repo, file);
  if (disk.error) return disk;
  return textOf(await fsp.readFile(disk.abs));
}

async function todayFile(repo, file) {
  let abs;
  try {
    abs = await fsp.realpath(path.join(repo.root, file));
  } catch {
    return { error: 'missing' };
  }
  if (!within(repo.root, abs)) return { error: 'outside' };
  let st;
  try {
    st = await fsp.stat(abs);
  } catch {
    return { error: 'missing' };
  }
  if (!st.isFile()) return { error: 'missing' };
  if (st.size > MAX_FILE) return { error: 'too-big' };
  return { abs, size: st.size };
}

// The first bytes of a file, to tell text from binary.
async function headOf(abs) {
  const fh = await fsp.open(abs, 'r');
  try {
    const buf = Buffer.alloc(SNIFF);
    const { bytesRead } = await fh.read(buf, 0, SNIFF, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

const READ_ERRORS = {
  binary: 'arquivo binário',
  'too-big': 'arquivo grande demais (máx. 5 MB)',
  missing: 'arquivo ausente do disco',
  outside: 'link aponta para fora do repositório',
};

/* ---------- the resolver ---------- */

function createCode({ file, log = (m) => console.warn(`[notas] ${m}`), ttl = {}, now = Date.now } = {}) {
  const ttls = { ...TTL, ...ttl };
  const roots = createRoots(file, log, ttls, now);
  const g = createGit(ttls, now);

  // `{ status: 'ok', repo, path, line, end, sha, at, notice }`, or
  // `{ status: 'ambiguous', count }`, or `{ status: 'none' }`.
  //   sha    — the full commit the file is read at; null for today's file
  //   at     — the pin as the note wrote it, for display; null if none
  //   notice — 'pin-missing' (the repository has no such commit) or
  //            'absent-at-pin' (no such file there; today's is shown)
  // `memo`: one listing per commit for a whole request, whatever the LRU
  // drops meanwhile; a note may pin more commits than it keeps.
  async function resolve(entry, text, pinText, memo = new Map()) {
    const ref = CodeRefs.parseRef(text);
    if (!ref || !entry || !entry.repos.length) return { status: 'none' };
    const pins = new Map();
    for (const { repo, sha } of CodeRefs.parsePairs(pinText || '') || []) {
      if (entry.repos.some((r) => r.name === repo)) pins.set(repo, sha);
      else roots.warn(`code: a pin names ${repo}, which is not a repository under "${entry.key}"; ignored`);
    }

    // The repositories to look in, and the path inside each.
    let targets;
    if (ref.home || ref.absolute) {
      const abs = path.resolve(ref.home ? path.join(os.homedir(), ref.path.slice(2)) : ref.path);
      const repo = entry.repos.find((r) => within(r.root, abs) || within(r.given, abs));
      if (!repo) return { status: 'none' };
      const rel = path.relative(within(repo.root, abs) ? repo.root : repo.given, abs).split(path.sep).join('/');
      if (!rel) return { status: 'none' };
      targets = [{ repo, rel, exactOnly: true }];
    } else {
      const slash = ref.path.indexOf('/');
      const named = !ref.suffix && slash > 0 && entry.repos.find((r) => r.name === ref.path.slice(0, slash));
      targets = named
        ? [{ repo: named, rel: ref.path.slice(slash + 1), exactOnly: false }]
        : entry.repos.map((repo) => ({ repo, rel: ref.path, exactOnly: false }));
    }

    const treeOf = (root, sha) => {
      const key = `${root}\0${sha}`;
      if (!memo.has(key)) memo.set(key, g.treeListing(root, sha));
      return memo.get(key);
    };

    // Each repository at its pin, or today when it has none (or when asked).
    // A commit git cannot list is asked about afresh: gone (a re-clone, a
    // gc), it counts as missing; still there, git failed for another reason
    // (a timeout, a listing over the buffer) and the reference stays plain.
    const look = (today) =>
      Promise.all(
        targets.map(async (t) => {
          const pinned = !today && pins.get(t.repo.name);
          let sha = pinned ? await g.fullSha(t.repo.root, pinned) : null;
          let listing = null;
          if (sha) {
            try {
              listing = await treeOf(t.repo.root, sha);
            } catch (e) {
              g.forget(t.repo.root, pinned, sha);
              if (await g.fullSha(t.repo.root, pinned)) throw e;
              roots.warn(`code: ${t.repo.name}@${pinned}: ${e.stderr || e.message}`);
              sha = null;
            }
          }
          if (!listing) listing = await g.todayListing(t.repo.root);
          return { ...t, sha, missing: Boolean(pinned && !sha), listing };
        })
      );

    // A path from the repository root beats a suffix anywhere. A `…/` asks
    // for suffixes only, the whole path being one of them.
    const find = (states) => {
      const exact = [];
      const suffix = [];
      for (const s of states) {
        if (!ref.suffix && s.listing.files.has(s.rel)) exact.push({ s, file: s.rel });
        else if (!s.exactOnly) {
          const base = s.rel.slice(s.rel.lastIndexOf('/') + 1);
          for (const f of s.listing.byBase.get(base) || []) {
            if (f.endsWith(`/${s.rel}`) || f === s.rel) suffix.push({ s, file: f });
          }
        }
      }
      return exact.length ? exact : suffix;
    };

    let hits = find(await look(false));
    let notice = null;
    if (!hits.length && targets.some((t) => pins.has(t.repo.name))) {
      hits = find(await look(true));
      if (hits.length) notice = 'absent-at-pin';
    }
    if (!hits.length) return { status: 'none' };
    if (hits.length > 1) return { status: 'ambiguous', count: hits.length };
    const { s, file: hit } = hits[0];
    return {
      status: 'ok',
      repo: s.repo.name,
      path: hit,
      line: ref.line,
      end: ref.end,
      sha: s.sha,
      at: s.sha ? pins.get(s.repo.name) : null,
      notice: notice || (s.missing ? 'pin-missing' : null),
      _repo: s.repo,
    };
  }

  // A failure inside one reference (a broken repository, a git that times
  // out) leaves it plain code; the note still renders.
  async function resolveSafe(entry, text, pinText, memo) {
    try {
      return await resolve(entry, text, pinText, memo);
    } catch (e) {
      roots.warn(`code: ${text}: ${e.stderr || e.message}`);
      return { status: 'none' };
    }
  }

  const publicOf = ({ _repo, ...r }) => r;

  async function resolveAll(noteReal, refs) {
    const entry = roots.entryFor(noteReal);
    const memo = new Map();
    return Promise.all(refs.map(async ({ i, text, pin }) => ({ i, ...publicOf(await resolveSafe(entry, text, pin, memo)) })));
  }

  // A pinned read that git fails (the commit left with a re-clone or a gc,
  // after the pin was resolved) is tried once more, with the pin asked about
  // afresh: it then reads as missing, and today's file is shown.
  const unresolved = (r) => ({ status: 404, error: r.status === 'ambiguous' ? 'referência ambígua' : 'referência não encontrada' });

  async function withRetry(noteReal, text, pin, work) {
    const r = await resolveSafe(roots.entryFor(noteReal), text, pin);
    if (r.status !== 'ok') return unresolved(r);
    try {
      return await work(r);
    } catch (e) {
      if (!r.sha) throw e;
      roots.warn(`code: ${text} at ${r.at}: ${e.stderr || e.message}`);
      g.forget(r._repo.root, r.at, r.sha);
      const again = await resolveSafe(roots.entryFor(noteReal), text, pin);
      if (again.status !== 'ok') return unresolved(again);
      return work(again);
    }
  }

  // Whether a pinned file's lines moved or changed since the pin. `gone`:
  // git no longer tracks the file under that path (renamed or deleted).
  // Today's copy is diffed only when it is text and not too big; one that
  // became binary has changed every line, one too big is not known.
  async function sincePin(r, lines) {
    const today = await g.todayListing(r._repo.root);
    if (!today.files.has(r.path)) return { gone: true, changed: null, hunks: null };
    const disk = await todayFile(r._repo, r.path);
    if (disk.error) return { gone: disk.error === 'missing', changed: null, hunks: null };
    if ((await headOf(disk.abs)).includes(0)) return { gone: false, changed: lines.length ? true : null, hunks: null };
    const hunks = await g.hunks(r._repo.root, r.sha, r.path);
    return { gone: false, changed: lines.length ? lines.some((n) => mapLine(hunks, n).changed) : null, hunks };
  }

  const snippet = (noteReal, text, pin) => withRetry(noteReal, text, pin, snippetOf);

  async function snippetOf(r) {
    const read = await readAt(r._repo, r.path, r.sha);
    if (read.error) return { status: 422, error: READ_ERRORS[read.error] || read.error };
    const all = read.text.split('\n');
    if (all.length > 1 && all[all.length - 1] === '') all.pop(); // the file's last newline
    const total = all.length;
    let from = 1;
    let to = Math.min(total, HEAD);
    let end = r.end;
    let cut = false;
    if (r.line) {
      if (r.line > total) return { status: 422, error: `a linha ${r.line} não existe (o arquivo tem ${total})` };
      end = Math.min(r.end || r.line, total);
      if (end - r.line + 1 > MAX_RANGE) {
        end = r.line + MAX_RANGE - 1;
        cut = true;
      }
      from = Math.max(1, r.line - BEFORE);
      to = Math.min(total, end + AFTER);
    }
    let clipped = false;
    const lines = all.slice(from - 1, to).map((l) => {
      l = l.replace(/\r$/, '');
      if (l.length <= MAX_LINE) return l;
      clipped = true;
      return l.slice(0, MAX_LINE);
    });
    const out = {
      repo: r.repo,
      path: r.path,
      ext: path.extname(r.path).slice(1).toLowerCase(),
      line: r.line,
      end: r.line && end !== r.line ? end : null,
      cut,
      clipped,
      total,
      from,
      lines,
      at: r.at,
      sha: r.sha,
      notice: r.notice,
      gone: false,
      changed: null,
    };
    if (r.sha) {
      const span = r.line ? Array.from({ length: end - r.line + 1 }, (_, k) => r.line + k) : [];
      const since = await sincePin(r, span);
      out.gone = since.gone;
      out.changed = since.changed;
    }
    return { status: 200, body: out };
  }

  // Where a reference is today, to open it: the file on disk (after
  // symlinks, inside its repository) and the line, mapped from the pin.
  //   line    — the line to open (1 for a reference without one)
  //   changed — the pinned line itself changed since the pin
  //   from    — the line as the note wrote it, when it was mapped from a pin
  const locate = (noteReal, text, pin) => withRetry(noteReal, text, pin, locateOf);

  async function locateOf(r) {
    let line = r.line || 1;
    let changed = false;
    if (r.sha) {
      const since = await sincePin(r, []);
      if (since.gone) return { status: 409, error: 'movido ou apagado desde o pin' };
      if (r.line && since.hunks) ({ line, changed } = mapLine(since.hunks, r.line));
    }
    const disk = await todayFile(r._repo, r.path);
    if (disk.error) return { status: 422, error: READ_ERRORS[disk.error] };
    if ((await headOf(disk.abs)).includes(0)) return { status: 422, error: READ_ERRORS.binary };
    return { status: 200, file: disk.abs, line, changed, from: r.sha && r.line ? r.line : null };
  }

  return { resolveAll, snippet, locate, resolveSafe, entryFor: roots.entryFor, sincePin, git: g };
}

/* ---------- opening a file ----------
 *
 * The command is a template: split into arguments first, the placeholders
 * {line} and {file} filled after, so a path with a space stays one argument.
 * A placeholder written inside a `sh -c` script would still be read by that
 * shell; a template passes them after the script, as positional arguments. The default runs nvim in a new st window
 * through systemd-run, which puts it in its own unit: started directly it
 * would sit in notas.service's control group, and KillMode=control-group
 * would close it at every restart. zsh -l gives nvim the PATH from
 * ~/.zprofile; the file and line reach it as positional arguments, never
 * inside the script text. NOTAS_OPEN_CMD replaces it. */

const OPEN_CMD = `systemd-run --user --collect --quiet -- /usr/local/bin/st -e zsh -lc 'exec nvim "+$1" -- "$2"' notas {line} {file}`;

// Shell-like splitting, without a shell: blanks separate; '…' is literal;
// "…" takes \" and \\ as escapes; a backslash elsewhere escapes the next
// character. Throws on an unclosed quote.
function splitArgs(text) {
  const out = [];
  let cur = '';
  let has = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (has) out.push(cur);
      cur = '';
      has = false;
      continue;
    }
    has = true;
    if (ch === "'") {
      const j = text.indexOf("'", i + 1);
      if (j < 0) throw new Error('aspas sem fechar');
      cur += text.slice(i + 1, j);
      i = j;
    } else if (ch === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] === '\\' && (text[j + 1] === '"' || text[j + 1] === '\\')) j++;
        cur += text[j];
      }
      if (j >= text.length) throw new Error('aspas sem fechar');
      i = j;
    } else if (ch === '\\' && i + 1 < text.length) {
      cur += text[++i];
    } else {
      cur += ch;
    }
  }
  if (has) out.push(cur);
  return out;
}

// `{ argv }` for a template, or `{ error }` when it cannot be used.
function openCommand(template) {
  let argv;
  try {
    argv = splitArgs(template || OPEN_CMD);
  } catch (e) {
    return { error: `NOTAS_OPEN_CMD inválido: ${e.message}` };
  }
  if (!argv.length) return { error: 'NOTAS_OPEN_CMD vazio' };
  return { argv };
}

// One pass, so a path that contains "{line}" stays as it is.
const fillArgs = (argv, vals) => argv.map((a) => a.replace(/\{(line|file)\}/g, (_, k) => String(vals[k])));

// Runs the command; `{ ok: true }` once it exits 0, or once it has run for
// `wait` ms (an editor started directly, not through systemd-run), else
// `{ ok: false, error }` with the last line it wrote to stderr.
function launch(argv, vals, { wait = OPEN_WAIT } = {}) {
  const args = fillArgs(argv, vals);
  return new Promise((resolve) => {
    let err = '';
    let timer = null;
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    let child;
    try {
      child = spawn(args[0], args.slice(1), { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) {
      return finish({ ok: false, error: e.message });
    }
    // Without this listener a missing binary would end Notas.
    child.on('error', (e) => finish({ ok: false, error: e.code === 'ENOENT' ? `comando não encontrado: ${args[0]}` : e.message }));
    child.stderr.on('data', (d) => {
      if (err.length < 4000) err += d;
    });
    child.on('close', (code, signal) => {
      if (code === 0) return finish({ ok: true });
      const last = err.trim().split('\n').pop();
      finish({ ok: false, error: last || `saiu com ${code === null ? signal : code}` });
    });
    timer = setTimeout(() => {
      child.unref();
      finish({ ok: true });
    }, wait);
  });
}

module.exports = { createCode, parseHunks, mapLine, parseListing, OPEN_CMD, splitArgs, openCommand, fillArgs, launch };
