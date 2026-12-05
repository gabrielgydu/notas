# Plan — code references in notes: hover shows the code, a button opens it in nvim

Written 2026-12-04; revised the same day after a review by a Fable agent (15 findings, all folded in below).

Status: phases 0–3 built and deployed (2026-12-04); phase 4 written as a patch for review, not applied (see its section).

## Goal

In a note, an inline code span that names a code file — `` `services/api/core/src/modules/inbox/inbox.service.ts:206` `` — shows, on hover, a popup with the code around that line, highlighted.

The popup has an open button that opens the file in nvim (a new `st` window) at that line.

Everything else stays as it is: Notas remains a reader.

## Non-goals

No editing code, no repository file tree, no code search, no go-to-definition.

No GitHub links, and nothing on the phone: code previews exist only on this PC.

No links for the inline references to other *notes* (`` `days/20260115.md` ``); that is a separate idea.

## What the notes contain (measured 2026-12-04)

Method: every inline code span outside fenced blocks in `~/notes/acme/**/*.md`, matched against a code-file pattern, then looked up as an exact path or a path suffix in `git ls-files` of `~/acme/*` and `~/development/conductor`.

- Many code references, most of them in the notes' `_raw/` files.
- Some carry no line number, some a range (`useSettings.ts:12-30`), some no directory.
- Most resolve to exactly one file, almost all in `acme-services`.
- Some match several files.

  Most are two versions of one frontend side by side, such as `src/proxy.ts`; `next.config.ts` sits in several repositories.
- Some resolve nowhere: mostly files of the notes themselves (`ops/report.sh`).
- Some point into hidden folders such as `.github/workflows/_tests.yml:30`.
- Many more spans are a bare `:207` or `:516-527` that continue the reference before them (`` `inbox.service.ts:206` and `:207` ``).

  The census pattern did not see them, nor the spans with `(group)` route folders or `~/` paths.

Line numbers drift: `acme-services` was cloned here at `9c3a7e5d2` and pulled once, on 12-04, to `4e8d2a150`; that one pull already moved the files of many references.

### The baseline after phase 1 (2026-12-04, 23:33)

Every Acme note through the browser's own walk (marked, then `codeview.js`'s exclusions), `coderefs.js` and `code.js`; an independent re-count (the real renderer and `scan()`, its own resolver) matched it item by item.

- More references than the census found: the grammar also accepts `(group)` route folders, `.tf`, `~/` and `…/`, and the walk reads the notes in dot folders the census skipped; finding spans with marked instead of a regex per line changed nothing, and nor did exact-beats-suffix.
- Most resolve to exactly one file, most of those by their exact path.
- More match several files than the census counted, mostly pairs of the two frontend versions (`src/app/(group)/…`).
- Most bare `:207` spans continue a reference; the rest stay plain code.
- Some spans name code the grammar refuses on purpose or by design: repository `.md` docs, extensions it does not list (`nginx.conf`, `Dockerfile`, `.tfvars`), commands or paths with words around them.
- No pins yet.

So phase 4 has more ambiguous references to look at than the census suggested; most need the `services/web/{,v2/}frontend/` prefix.

## Decisions

Taken on 2026-12-04:

1. **Notas opens nvim itself**: `st -e nvim +<line> <file>`, as the text-file handler does today.

   No browser prompt; refused from the tailnet and from other websites.
2. **The open action is an icon button in the popup** (a box with an arrow leaving it, titled `abrir no nvim`), not a click on the reference.

   So a double-click still selects a filename, and a click on a highlighted reference still opens the highlight's popover.
3. **The commit is pinned in the note** with a hidden comment, `<!-- code: acme-services@9c3a7e5d2 -->`.

   The popup shows the file as it was at that commit; a note without a pin shows today's file.
4. **With a pin, the button opens today's file at the line the pinned line became**, computed from `git diff`.
5. **This PC only.**

   The code endpoints refuse proxied requests; on the phone the references stay plain code.
6. **Ambiguity is fixed on the writing side.**

   The Acme notes convention requires full paths; Notas shows no popup for a reference that still matches several files.
7. **Existing notes are backfilled once**: pins in every note that cites code, and the ambiguous references outside `_raw/` rewritten to full paths, reviewed before anything is written.
8. **Exposure fixes come first** (phase 0): `~` and hidden files, and a Host check on every request.

Defaults I picked where the choice was local — say if any is wrong:

- **Pins are positional.**

  A pin applies to the references after it, until the next pin for the same repository.

  Day files are written by several sessions over a day while the checkout moves; one pin per file would date the morning's references with the evening's commit.

  A pin stands on its own line between blank lines, after any frontmatter: inside a paragraph it would split it, inside a table break it.
- **A bare `:207` continues the nearest reference before it in the same block** (paragraph, list item, table cell), with that reference's file and pin.
- **Repositories come from a new config file**, `coderoots.json`, keyed by notes folder rather than by Notas project, so an Acme note resolves the same whether it is opened through `Acme` or through `Notes`.
- **Only tracked files resolve.**

  A file the agents just created shows up after `git add`.
- **Resolved references get a faint dotted underline**; anything else looks as it does now.
- **References inside an mdt embed are left alone**: their pins live in another file.
- **An open popup holds the 2 s autoreload**, the way a held selection does, so it does not vanish while a session writes the day file.
- **nvim starts through a login shell** (`zsh -lc`), so it gets the `PATH` from `~/.zprofile`; the service's own `PATH` is only `/usr/local/bin:/usr/bin`.
- **Two opens of the same file are two nvims**, and the second shows nvim's swap-file prompt.

## Design

### Config: `coderoots.json`

Untracked personal config next to `projects.json`, with a tracked `coderoots.example.json`, reloaded on change the same way.

```json
{
  "~/notes/acme": ["~/acme/*", "~/development/conductor"]
}
```

The longest key that contains the note's absolute path wins.

`dir/*` means every git repository directly inside `dir`.

A repository's name is its folder name (`acme-services`, `conductor`); two repositories with the same name in one entry are a config error, logged and skipped.

`NOTAS_CODEROOTS` points the server at another file, for tests.

### Reference grammar (`public/coderefs.js`)

A new module shared verbatim by server and browser, like `public/tasks.js`; it goes into `index.html` and into the `SHELL` list of `sw.js`.

```
ref   := [repo "/"] path [ (":" | "#L") line [ ("-" | "–" | "-L") line ] ]
cont  := ":" line [ "-" line ]          (continues the previous ref in the same block)
```

- `path` ends in a code extension (ts, tsx, js, go, py, php, sql, json, yaml, sh, css, …); `[id]` and `(group)` segments are allowed, for Next.js routes.
- A first segment equal to a configured repository's name selects that repository.
- An absolute or `~/` path counts only when it lies inside a configured root.

Pin grammar, one or more `repo@sha` per comment:

```markdown
<!-- code: acme-services@9c3a7e5d2 -->

<!-- code: acme-services@4e8d2a150 conductor@ab12cd3 -->
```

### Finding references in the page

After render, on the DOM, not in marked's renderer.

One `TreeWalker` over the elements and comments of `.md`, in document order, the way `markTransclusions` already walks comments (`app.js:314`):

- a `code` element counts unless it is inside `pre`, `a`, `.mdt-embed`, `.mdt-val` or `.ann-section`;
- a comment node under the same exclusions is a pin when it matches the pin grammar.

It reads unescaped `textContent`, needs no coupling to marked, and knows each span's block, which the continuation rule needs.

Annotation marks do not disturb it: they wrap text nodes inside the `<code>`, so the element and its text stay (`annotate.js:169-197`).

### Resolution

For each reference, with the pin that applies to it:

- A pin is turned into a full sha (`git rev-parse --verify <sha>^{commit}`); caches are keyed on the full sha.

  As built: the answer must start with the pin, else `--disambiguate` lists the objects themselves (a branch or tag named like the hex is never read), an annotated tag's id counting as its commit; the answer is asked again after 30 s.

  A pin naming an unknown repository is ignored and logged; a sha missing from the local repository falls back to today's file, and the popup says so.
- Without a repository prefix, every root of the note's entry is searched: a pinned repository at its pin, the others at today's tracked files.
- As built, every lookup uses a listing with file modes, `git ls-tree -r -z <sha>` or `git ls-files -z -s` for today (cached for 5 s), since only regular files may resolve; commit listings are kept in an LRU of 12 and listed once per request.
- Exactly one match → resolved; several → `ambiguous`, no popup; none at the pin but one today → today's file, with the `absent-at-pin` notice; a pin the clone lacks → today's file, with the `pin-missing` notice; none anywhere → plain code.

A reference unique at its pin stays unique forever, because the tree at a commit never changes.

### Endpoints

Three JSON POSTs under `/api/code/`, behind one gate:

- the Host check of phase 0;
- no `X-Forwarded-For` (not through `tailscale serve`), whatever `NOTAS_WRITERS` says;
- a loopback `req.socket.remoteAddress`, so a future `NOTAS_HOST=0.0.0.0` does not make LAN clients look direct;
- `application/json`, so another website cannot send them without a preflight Notas never answers.

Being POSTs, they are also never cached by `sw.js`, which only handles GET (`sw.js:76`).

- `POST /api/code/resolve` — `{ project, path, refs: [{ i, text, pin }] }` → each reference's status, repository, file and lines.

  The browser sends what it found in the page, so the server never re-parses the note.
- `POST /api/code/snippet` — `{ project, path, ref, pin }` → the lines around the reference (6 before, 6 after; a range up to 40 lines whole, longer ones cut), the file extension, whether it is pinned, and whether those lines changed since the pin.
- `POST /api/code/open` — `{ project, path, ref, pin }` → re-resolves, maps the line, starts nvim.

  It takes a reference, never a path: only a file the resolver finds can be opened.

### git calls

- `execFile` with an argument list, `--` before paths, a timeout, and `maxBuffer` raised well above the 1 MiB default (a large repository's tree listing runs to megabytes).
- `-z` on every listing; without it git C-quotes unusual names.
- `git -c diff.autoRefreshIndex=false diff --no-ext-diff --no-textconv`, with `GIT_OPTIONAL_LOCKS=0`, so a hover never writes the code repository's `.git/index`.
- A pin must match `^[0-9a-f]{7,40}$` before it reaches git.

### Mapping a pinned line to today's file

`git diff -U0 <sha> -- <file>` against the working tree; walk the hunks `@@ -a,b +c,d @@`.

- A missing count means 1.
- A line before a hunk keeps its offset; after it, it shifts by `d - b`.
- With `b = 0` (pure insertion) the hunk sits *after* old line `a`: line `a` itself is unchanged and does not shift.
- A line inside a changed hunk maps to `c`, clamped to at least 1 (a pure deletion can report `+0,0`), and the open reports that the line changed.

The review ran this walk over the references moved by the 12-04 pull: all land on a line with the same text, some on a different number.

A file renamed or deleted since the pin is reported as "moved or deleted since the pin" and not opened; whole-repository rename detection gives up on a repository this size.

### Opening nvim

`systemd-run --user --collect --quiet -- /usr/local/bin/st -e zsh -lc 'exec nvim "+$1" -- "$2"' notas <line> <file>`, as an argument list, with no shell around it.

`systemd-run` puts the editor in its own unit: started directly, it would sit in `notas.service`'s control group, and `KillMode=control-group` would close every editor opened from a note at each Notas restart or crash.

The file and line reach `zsh` as positional arguments, never inside the script text.

The user manager carries `DISPLAY=:0` and `XAUTHORITY`, which `st` needs.

`NOTAS_OPEN_CMD` replaces the command: the template is split into arguments first and the placeholders filled after, so a path with a space stays one argument.

Tests point it at a stub that records its arguments and never opens a window.

The child gets an `error` listener: without one, a missing binary would end Notas.

### Popup

- Resolve runs after every render, only on `notas`, `127.0.0.1` or `localhost`.

  A generation counter drops an answer that arrives after the next render, and a client map `pin|text → result` re-applies known results at once, so the underline does not flicker on each autoreload.
- Hovering a resolved reference for 250 ms opens the popup; it stays while the pointer is on the reference or the popup, and `Esc` closes it.
- Header: `acme-services · …/inbox.service.ts:206 · @9c3a7e5d2` (or `hoje`), and the open button at the right.

  Below: line numbers, the referenced lines tinted, highlighted by the vendored highlight.js when `hljs.getLanguage(ext)` knows the extension, plain otherwise (it lacks prisma, proto, env, vue).
- After the open button, a toast only when there is something to say: an error, or that the line changed since the pin.
- `app.js:629` waits on an open popup the way it waits on `NotasAnnUI.holdsPage()`.

### Security, in one place

- Read endpoints of named projects refuse hidden path segments; `~` answers only direct requests (phase 0).
- Every request must carry an allowed Host (phase 0).
- The code endpoints pass the gate above; the files they read or open come from git's listing of a configured repository, never from the note's text, and are re-checked inside the repository after symlinks.
- Files over 5 MB, or with a NUL byte in their first 8 KB, are refused.

## Phases

Each phase ends with `npm test` green, the README updated, a commit pushed to `origin main`, and `systemctl --user restart notas` followed by `curl` returning 200, as `CLAUDE.md` says.

Each phase waits for your go-ahead before the next starts.

### Phase 0 — test isolation, then the exposure fixes (own commits)

**0a. Scratch data for tests.**

Today the server always reads the real `projects.json` from its own folder, so the server tests start against your live notes; harmless so far (they only call `/api/projects` and the dictation socket), but the next phases read files.

`NOTAS_PROJECTS` (the projects file) and `NOTAS_BROWSE_ROOT` (the root of `~`, default home) point the server at scratch data; every server test uses them.

A fake `HOME` would not do: it also moves the mdt and stt paths (`server.js:19`, `server.js:762`).

**0b. Host check on every request.**

Checked 2026-12-04: Notas answers any Host (`curl -H 'Host: evil.example' http://127.0.0.1:7777/api/projects` → 200).

A website that rebinds its own name to 127.0.0.1 is then same-origin with Notas: it sends JSON without a preflight, carries no `X-Forwarded-For`, and passes every gate, the future open endpoint included.

The hostname, port stripped, must be `notas`, `127.0.0.1`, `localhost`, or a hostname in `NOTAS_ORIGINS`.

`tailscale serve` forwards `pc.tailnet.ts.net:8443`, which the live unit already lists in `NOTAS_ORIGINS` (`notas.service.d/origins.conf`), so the phone keeps working.

The check runs before `new URL(...)` (`server.js:1213`), which today sits outside the `try`: a malformed Host such as `[` ends the process (the review reproduced it on a separate copy, not on the live server).

It also covers the WebSocket upgrade, which already checks Origin.

**0c. `~` only from this PC.**

Checked 2026-12-04: `/api/raw?project=~&path=.config/user-dirs.dirs` answers 200, locally and through `https://pc.tailnet.ts.net:8443`; every device on the tailnet is yours.

`/api/ls`, `/api/file`, `/api/stat`, `/api/raw` and `/api/resolve` refuse `project=~` when proxied, through one helper.

`/api/projects` says whether `~` is available, and the client hides the `~` pill when it is not (`app.js:869-873` always draws it).

`sw.js` `VERSION` is bumped, so the phone drops its cached `~` answers.

**0d. Hidden paths.**

Named projects refuse any hidden segment in those endpoints; listings already hide them, and no note links into one.

*Changed after review (2026-12-04): the refusal holds for tailnet requests only. `notas-open` maps a file to the deepest named project, hidden folders included (hundreds of notes under `~/notes` alone, e.g. `~/notes/.claude/commands/…`), so a refusal on this PC broke it while protecting nothing: this PC reads the same files through `~`.*

`~` keeps hidden paths for direct requests: `notas-open` links into `~/.claude/skills/…`, `~/.cache/…` and `~/.local/state/…` (25 such links in past sessions), and with 0b and 0c in place a refusal there would protect nothing.

Tests: a hidden file in a scratch browse root and in a scratch project, through each endpoint, direct, proxied, and with a foreign Host; a malformed Host.

### Phase 1 — grammar, config, resolver, read endpoints (no UI)

- `public/coderefs.js` with unit tests: the grammar, every form above (continuations, ranges, `#L`, `(group)` and `[id]` folders, repo prefixes, `~/` paths), and things that must not match.
- `coderoots.json`, `/api/code/resolve`, `/api/code/snippet`.
- Tests on scratch git repositories made by the test: exact, suffix, ambiguous, unresolved; pinned, unpinned, short sha, missing sha, file absent at the pin; hidden-folder files; path escapes and symlinks; big and binary files; proxied, foreign-Host and non-JSON requests refused; no write to the scratch repository's `.git/index` after a snippet.
- A new baseline: every Acme note through `coderefs.js` and the resolver, the results written into this plan (§ The baseline after phase 1).

### Phase 2 — hover popup

Resolve call, popup, styles in both themes, the hold on autoreload; the open button is drawn but disabled.

Checked with playwright-cli on a real Acme note: popup content in both themes, autoreload while a popup is open, a reference inside a highlight, a double-click on a reference, selecting one to annotate it.

### Phase 3 — the open button

`/api/code/open`, line mapping, `systemd-run`, `NOTAS_OPEN_CMD`.

Tests with the stub command: the exact arguments, a path with a space, mapping across an insertion, a deletion, a pure-insertion anchor line, a change hunk, a deletion at line 1, a moved file; refused when proxied, with a foreign Host, when not JSON, for an unresolved reference.

Then one real open from Brave, and a `systemctl --user restart notas` with that nvim still open, to see it survive.

### Phase 4 — the Acme notes convention, then the backfill (in `~/notes`)

After phase 2, so the popup checks the backfilled pins and the pin syntax has been used before it goes into every note that cites code.

The convention, in `~/notes/acme/CLAUDE.md`, and in any agent prompts that say how to cite code.

Draft:

```markdown
## Code references

Write a code reference as inline code: the path from the repository root, then `:line` or `:start-end`.

Never a bare filename: `services/web/frontend/src/proxy.ts:42`, not `proxy.ts:42`.

A file outside acme-services starts with its repository's folder name: `conductor/src/speccer/cli.py:40`.

Before the first reference you write, put the commit you read the lines at, on its own line between blank lines: `<!-- code: acme-services@<sha> -->`, one `repo@sha` per repository.

Take the sha from the checkout you read (`git rev-parse --short HEAD`), and write a new pin when it has moved since the last one in the file; a pin applies to the references after it.

A bare `:207` after a reference means the same file; prefer a range, `file.ts:206-207`.

Notas reads these to show the code on hover and open it in nvim.
```

The backfill, once:

- **Which commit:** the commit this checkout had when the reference was written, from the reflog (`git rev-parse 'HEAD@{<time>}'`), not `develop`'s history on GitHub.

  The last `develop` commit of 12-03 is already ahead of what the agents read that day, and most notes predate the 12-04 pull, so their pin is `9c3a7e5d2`.
- **When a reference was written:** for tracked notes, the daily commit its line first appears in (lines already in `5a0b1c2`, 12-03 23:30, were written against `9c3a7e5d2`); for `_raw/`, the file's mtime.
- **Where pins go:** before the first block whose references need a different commit than the one in force.
- **Which notes:** only those with at least one reference that resolves in a pinned repository; older notes cite other things.
- **Ambiguous references:** only those outside `_raw/` can be fixed, because the text under `_raw/` is never rewritten.

  Rewritten to a full path only where the note's own text settles which file; the rest listed for you, not guessed.
- **Checks that need no judgment:** every pinned reference resolves at its pin, and its line exists in the file at that commit.
- **Review and undo:** `_raw/` is gitignored, so its files cannot be undone with git.

  Everything is written first as a patch file you review, with a copy of the affected files kept beside it.
- **Timing:** `notes-autocommit.timer` commits `~/notes` at 23:30 every day, and `acme/` has uncommitted work right now.

  Commit the day's notes first, and run and review the backfill well before 23:30, so it never lands unreviewed inside the daily commit.

## Later, not in this plan

- The notes folder itself as a root, so `ops/report.sh` resolves: some of the unresolved references would.
- Inline references to other notes as links into Notas.
- Reusing one nvim instead of a new window per open.

## Size

About 150 lines for `coderefs.js`, 350 for the server (phase 0 included), 250 for the browser plus 70 of CSS, and 600 of tests.
