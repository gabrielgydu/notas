/* Notas — code references in notes: the grammar.

   Shared verbatim by the server (require) and the browser (<script>), like
   tasks.js. The browser finds the references in a rendered page and sends
   their text; the server resolves that text against the repositories in
   coderoots.json. Both must read a span the same way.

     ref   := [repo "/"] path [ (":" | "#L") line [ ("-" | "–" | "-L") line ] ]
     cont  := ":" line [ "-" line ]      continues the reference before it,
                                          in the same block
     pin   := "<!-- code: " repo "@" sha { " " repo "@" sha } " -->"

   A path ends in a code extension. `[id]`, `(group)` and `@slot` segments
   are allowed, for Next.js routes; a leading `…/` asks for a suffix match
   only. Whether a first segment names a repository, or a `~/` path lies
   inside one, is for the server to say: only it knows the repositories.

   A pin applies to the references after it, until the next pin for the same
   repository. */

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NotasCodeRefs = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const EXTS = new Set([
    'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'go', 'py', 'php', 'rb', 'rs', 'java', 'kt',
    'kts', 'swift', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'lua', 'sql', 'prisma', 'proto', 'graphql',
    'gql', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'xml', 'sh', 'bash', 'zsh', 'css', 'scss',
    'sass', 'less', 'html', 'vue', 'svelte', 'tf', 'hcl', 'gradle', 'mod', 'env',
  ]);

  // One path segment. No spaces, quotes, globs (`*`, `?`, `{}`), `:` or `#`.
  const SEG = String.raw`[\p{L}\p{N}_.@()\[\]+$-]+`;
  const REF_RE = new RegExp(
    String.raw`^(?<lead>…\/|\.\.\.\/|\.\/)?(?<path>(?:~\/|\/)?(?:${SEG}\/)*${SEG})` +
      String.raw`(?:(?::|#L)(?<line>\d{1,7})(?:(?:-L|-|–)(?<end>\d{1,7})|:\d{1,5})?)?$`,
    'u'
  );
  const CONT_RE = /^:(\d{1,7})(?:[-–](\d{1,7}))?$/;
  const PAIR = '[A-Za-z0-9._-]+@[0-9a-fA-F]{7,40}';
  const PIN_RE = new RegExp(`^\\s*code:\\s*(${PAIR}(?:\\s+${PAIR})*)\\s*$`);
  const PAIR_RE = /^([A-Za-z0-9._-]+)@([0-9a-fA-F]{7,40})$/;

  // Lines: {} for none, null when they make no sense (0, or a range that ends
  // before it starts) — a reference to the wrong lines is worse than none.
  function lines(l, e) {
    if (l === undefined) return {};
    const line = Number(l);
    const end = e === undefined ? null : Number(e);
    if (line < 1 || (end !== null && end < line)) return null;
    return { line, end: end === line ? null : end };
  }

  /* `{ head, path, line, end, suffix, home, absolute }`, or null when the
     text is not a code reference. `head` is the text before the line part,
     which a continuation borrows; `path` is the path with any leading
     `…/` or `./` taken off. */
  function parseRef(text) {
    const s = String(text).trim();
    const m = REF_RE.exec(s);
    if (!m) return null;
    const p = m.groups.path;
    const segs = p.replace(/^~?\//, '').split('/');
    // `.` and `..` would step around in the tree; a reference never does.
    if (segs.some((seg) => seg === '.' || seg === '..')) return null;
    const base = segs[segs.length - 1];
    const dot = base.lastIndexOf('.');
    if (dot <= 0 || !EXTS.has(base.slice(dot + 1).toLowerCase())) return null;
    const ln = lines(m.groups.line, m.groups.end);
    if (!ln) return null;
    const lead = m.groups.lead || '';
    const home = p.startsWith('~/');
    const absolute = p.startsWith('/');
    // `…/~/x` or `.//x` name nothing a note means.
    if (lead && (home || absolute)) return null;
    return {
      head: lead + p,
      path: p,
      line: ln.line ?? null,
      end: ln.end ?? null,
      suffix: lead === '…/' || lead === '.../',
      home,
      absolute,
    };
  }

  // `{ line, end }` for a bare `:207` or `:516-527`, else null.
  function parseCont(text) {
    const m = CONT_RE.exec(String(text).trim());
    if (!m) return null;
    const ln = lines(m[1], m[2]);
    return ln ? { line: ln.line, end: ln.end ?? null } : null;
  }

  // The text a continuation stands for: its reference's path, its own lines.
  const joinCont = (ref, cont) => `${ref.head}:${cont.line}${cont.end ? `-${cont.end}` : ''}`;

  // `[{ repo, sha }]` from a comment's text (what is between `<!--` and
  // `-->`), or null when the comment is not a pin.
  function parsePin(comment) {
    const m = PIN_RE.exec(String(comment));
    return m ? parsePairs(m[1]) : null;
  }

  // `repo@sha repo@sha` → `[{ repo, sha }]`; null when any pair is malformed.
  function parsePairs(text) {
    const out = [];
    for (const pair of String(text).trim().split(/\s+/).filter(Boolean)) {
      const m = PAIR_RE.exec(pair);
      if (!m) return null;
      out.push({ repo: m[1], sha: m[2].toLowerCase() });
    }
    return out;
  }

  // The pins in force, as one string: what a reference carries to the server
  // and what the browser keys its results by. '' when there are none.
  const pinKey = (pins) =>
    [...pins].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([repo, sha]) => `${repo}@${sha}`).join(' ');

  /* Walks a page's items in document order and says which are references.
     An item is `{ pin: text }` for a comment, or `{ code: text, block }` for
     an inline code span, where `block` is anything that names its paragraph,
     list item or table cell. Answers `[{ at, text, pin, cont }]`: `at` is the
     item's index, `text` what to resolve (a continuation's is its
     reference's path with its own lines), `pin` the pins in force for it. */
  // A file and a line that is no reference: a note (`days/x.md#L40`), a
  // `Dockerfile:12`. Its last segment has an extension or is a *file name;
  // a host and port, an image tag or a time (`localhost:3000`, `node:20`,
  // `14:30`) is no file and leaves the chain alone.
  const FILE_LINE = /^(?:\S*\/)?(?:[^\s/:#]*\.[A-Za-z]\w*|[A-Z]\w*file|makefile|justfile)(?::|#L)\d/;

  function assign(items) {
    const pins = new Map();
    const last = new Map(); // block → { ref, pin }
    const out = [];
    items.forEach((item, at) => {
      if (item.pin !== undefined) {
        for (const { repo, sha } of parsePin(item.pin) || []) pins.set(repo, sha);
        return;
      }
      const ref = parseRef(item.code);
      if (ref) {
        const pin = pinKey(pins);
        last.set(item.block, { ref, pin });
        out.push({ at, text: String(item.code).trim(), pin, cont: false });
        return;
      }
      const cont = parseCont(item.code);
      // A file:line that is no reference (a note, a Dockerfile) still ends
      // the chain: a `:52` after it means its line, not an older file's.
      if (!cont && FILE_LINE.test(String(item.code).trim())) last.delete(item.block);
      const prev = cont && last.get(item.block);
      if (prev) out.push({ at, text: joinCont(prev.ref, cont), pin: prev.pin, cont: true });
    });
    return out;
  }

  return { EXTS, parseRef, parseCont, joinCont, parsePin, parsePairs, pinKey, assign };
});
