# Plan — code references in notes: hover shows the code, click opens nvim

Written 2026-12-04.

Status: decided, not built.

## Goal

In a note, an inline code span that names a code file — `` `services/api/core/src/modules/inbox/inbox.service.ts:206` `` — gets two behaviours.

Hovering it shows a popup with the code around that line, highlighted.

Clicking it opens the file in nvim (a new `st` window) at that line.

Everything else stays as it is: Notas remains a reader.

## Non-goals

No editing code, no repository file tree, no code search, no go-to-definition.

No GitHub links, and nothing on the phone: code previews exist only on this PC.

No links for the inline references to other *notes* (`` `days/20260115.md` ``); that is a separate idea.

## What the notes contain (measured 2026-12-04)

Method: every inline code span outside fenced blocks in `~/notes/acme/**/*.md`, matched against a code-file pattern, then looked up as an exact path or a path suffix in `git ls-files` of `~/acme/*` and `~/development/conductor`.

- Many code references, in many notes.

  Most carry a line, some a range (`useSettings.ts:12-30`); some are a bare filename.
- Most of them sit in the notes' `_raw/` files, the rest in topic and day notes.
- Most resolve to exactly one file, almost all in `acme-services`.
- Some match several files.

  Most are two versions of one frontend side by side, such as `src/proxy.ts`; `next.config.ts` sits in several repositories.
- Some resolve nowhere.

  Most are files of the notes themselves (`ops/report.sh`).

Line numbers drift: a cited file can change on the very day the first references to it are written.

## Decisions

Taken on 2026-12-04:

1. **Click opens nvim, started by Notas itself**: `st -e nvim +<line> <file>`, as the text-file handler does today.

   No browser prompt; refused from the tailnet and from other websites.
2. **The commit is pinned in the note** with a hidden comment, `<!-- code: acme-services@4e8d2a1 -->`.

   The popup shows the file as it was at that commit; a note without a pin shows today's file.
3. **Click with a pin opens today's file at the line the pinned line became**, computed from `git diff`.
4. **This PC only.**

   The endpoints refuse proxied requests; on the phone the references stay plain code.
5. **Ambiguity is fixed on the writing side.**

   The Acme notes convention requires full paths; Notas shows no popup for a reference that still matches several files.
6. **Existing notes are backfilled once**: a pin in every note that cites code, and the ambiguous references rewritten to full paths, as a reviewed commit in `~/notes`.
7. **The existing `/api/raw` exposure is fixed first**, in its own commit (phase 0).

Defaults I picked where the choice was local — say if any is wrong:

- **Pins are positional.**

  A pin applies to the references after it, until the next pin for the same repository.

  Day files are written by several sessions over a day while the code moves; one pin per file would date the morning's references with the evening's commit.
- **Repositories come from a new config file**, `coderoots.json`, keyed by notes folder rather than by Notas project, so an Acme note resolves the same whether it is opened through `Acme` or through `Notes`.
- **The notes folder itself is a root too**, so `ops/report.sh` resolves inside `~/notes/acme`.

  It has no pins: always today's file.
- **Resolved references get a faint dotted underline**; anything else looks as it does now.
- **References inside an mdt embed are left alone**: their pins live in another file.
- **A click on a reference inside an annotation mark opens nvim**; the mark's popover stays reachable by clicking the marked text outside the code span.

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

### Reference grammar (`public/coderefs.js`)

A new module shared verbatim by server and browser, like `public/tasks.js`.

```
ref  := [repo "/"] path [ (":" | "#L") line [ ("-" | "–" | "-L") line ] ]
```

- `path` ends in a code extension (ts, tsx, js, go, py, php, sql, json, yaml, sh, css, …); `[id]` and `(group)` segments are allowed, for Next.js routes.
- A first segment equal to a configured repository's name selects that repository.
- An absolute or `~/` path counts only when it lies inside a configured root.
- Only inline code counts: never fenced blocks, never link text.

Pin grammar, anywhere in the note, one or more `repo@sha` per comment:

```markdown
<!-- code: acme-services@4e8d2a150 -->
<!-- code: acme-services@4e8d2a150 conductor@ab12cd3 -->
```

### Resolution

For each reference, with the pin that applies to it:

- **Pinned:** look the path up in `git ls-tree -r --name-only <sha>` of the pinned repository, as an exact path, then as a suffix.

  A tree never changes, so this is cached per sha, and a reference that is unique at its pin stays unique forever.
- **Unpinned:** the same lookup in `git ls-files --cached --others --exclude-standard` of every root, cached per repository until its index changes.
- Exactly one match → resolved.

  Several → `ambiguous`, no popup.

  None → plain code.
- A sha missing from the local repository (a gc'd branch) falls back to today's file, and the popup says so.

### Endpoints

All under `/api/code/`, all refused (403) for proxied requests whatever `NOTAS_WRITERS` says.

- `POST /api/code/resolve` — `{ project, path, refs: [{ i, text, pin }] }` → the status of each, with repository, file and lines.

  The browser sends the references it found in the rendered page, in source order, so the server never re-parses the note.
- `GET /api/code/snippet?project&path&ref&pin` → the lines around the reference (6 before, 6 after; a range up to 40 lines shown whole, longer ones cut), the language for highlight.js, whether the file is pinned, and whether those lines changed since the pin.
- `POST /api/code/open` — `{ project, path, ref, pin }` → re-resolves, maps the line, starts nvim.

  It takes a reference, never a path: only a file the resolver finds can be opened.

The POSTs are JSON-only, like every write, so another website cannot send them without a preflight Notas never answers.

### Mapping a pinned line to today's file

`git diff -U0 --no-color <sha> -- <file>` against the working tree; walk the hunks.

A line before every hunk keeps its number; after a hunk it shifts by that hunk's added minus removed lines.

A line inside a changed hunk maps to the start of the new hunk, and the open reports that it changed.

A file renamed since the pin is followed with `git diff -M --name-status <sha>`; a deleted one is refused with a message.

### Opening nvim

``spawn('/usr/local/bin/st', ['-e', 'nvim', `+${line}`, '--', file], { detached: true, stdio: 'ignore' })``, then `unref()`.

No shell.

The command template comes from `NOTAS_OPEN_CMD`, so tests point it at a stub that only records its arguments and never open a real window.

The systemd user environment already carries `DISPLAY=:0` and `XAUTHORITY` (checked), so the service can open an X window.

### Browser

- `renderMarkdown` gets a `codespan` renderer: a span the shared parser accepts becomes `<code class="coderef-candidate" data-cr="i">`, numbered in source order.

  The same token walk notes which pin applies to each.
- After render, and only on `notas`, `127.0.0.1` or `localhost`, one `/api/code/resolve` call; resolved spans get `class="coderef"`.
- Hover for 250 ms shows the popup: header `acme-services · inbox.service.ts:206 · @4e8d2a1` (or `hoje`), line numbers, the referenced lines tinted.

  It stays open while the pointer is on it; `Esc`, leaving it, or a re-render closes it.
- A click with no selection in progress opens nvim; an error comes back as a toast.

  The selection guard is the lightbox's, so selecting a reference to annotate it still works.
- `sw.js` never caches `/api/code/`; `VERSION` is bumped.

### Security

- Reads stay inside configured roots: hidden path segments are refused, symlinks are resolved and re-checked against the root.
- Files over 5 MB, or with a NUL byte in their first 8 KB, are refused.
- git runs through `execFile` with an argument list, a `--` before paths, a sha that must match `^[0-9a-f]{7,40}$`, and a timeout.

## Phases

Each phase ends with `npm test` green, the README updated, a commit pushed to `origin main`, and `systemctl --user restart notas` followed by `curl` returning 200, as `CLAUDE.md` says.

### Phase 0 — scratch test data, then the `/api/raw` exposure (own commits)

Today the server always reads the real `projects.json` from its own folder, so the existing server tests start against your live notes.

That is harmless today (they only call `/api/projects`), but this feature's tests read and resolve files, so first:

- `NOTAS_PROJECTS` (and later `NOTAS_CODEROOTS`) env vars point the server at a scratch config; every server test uses one.

Then the exposure.

Checked 2026-12-04: `/api/raw?project=~&path=.config/user-dirs.dirs` answers 200, and `tailscale serve` proxies `https://pc.tailnet.ts.net:8443` to Notas; every device on the tailnet is yours.

- Refuse any path with a hidden segment in `/api/raw`, `/api/file`, `/api/stat` and `/api/ls`, in every project (listings already hide them, so nothing visible changes).
- The `~` pseudo-project answers only direct localhost requests; through the tailnet it is gone from the phone.
- Tests: a hidden file in a scratch home, read through each endpoint, direct and with `X-Forwarded-For`.

Needs your OK — my addition, not yet agreed: **check the `Host` header on every request.**

A website can rebind its own name to 127.0.0.1 and then read anything Notas serves, as if it were Notas; the dictation socket already guards against this, the rest of the server does not.

Allowed would be `notas`, `127.0.0.1`, `localhost` and the names in `NOTAS_ORIGINS`; what Host `tailscale serve` passes on gets checked first.

### Phase 1 — parser, config, resolver, read endpoints (no UI)

- `public/coderefs.js` with unit tests: the grammar above, every form found in the census, things that must not match.
- `coderoots.json` loading, `/api/code/resolve`, `/api/code/snippet`.
- Tests on scratch git repositories made in the test: exact, suffix, ambiguous, unresolved, pinned vs unpinned, missing sha, path escapes, hidden paths, big and binary files, proxied requests refused.
- Check against the real notes: the resolution must agree with the census above.

### Phase 2 — the Acme notes convention, then the backfill (in `~/notes`)

The convention goes into `~/notes/acme/CLAUDE.md` as soon as phase 1 has fixed the grammar in code.

Draft:

```markdown
## Code references

Write a code reference as inline code: the path from the repository root, then `:line` or `:start-end`.

Never a bare filename: `services/web/frontend/src/proxy.ts:42`, not `proxy.ts:42`.

A file outside acme-services starts with its repository's folder name: `conductor/src/speccer/cli.py:40`.

Before the first reference you write, put the commit you read the lines at: `<!-- code: acme-services@<short sha> -->`, one `repo@sha` per repository.

Write a new pin when the checkout has moved since the last one in the file; a pin applies to the references after it.

Notas reads these to show the code on hover and open it in nvim.
```

Agent prompts get the same rule, if they tell their agents how to cite code.

The backfill, once:

- A pin in each note that cites code: the last `develop` commit before the end of the note's date (from the filename, else the note's first commit in `~/notes`).

  A `_raw/` run that recorded the commit it read uses that one.
- The ambiguous references rewritten to full paths where the note's own text settles which file; the rest listed for you, not guessed.
- `_raw/` files get pins only; their text is never rewritten.
- Verified with the phase 1 resolver over every note, then shown to you as a diff before it is committed.

### Phase 3 — hover popup

Renderer hook, resolve call, popup, styles in both themes, `sw.js`.

Checked with playwright-cli on a real Acme note: popup content, both themes, autoreload while a popup is open, a reference inside a mark, selecting a reference to annotate it.

### Phase 4 — click opens nvim

`/api/code/open`, line mapping, `NOTAS_OPEN_CMD`.

Tests with the stub command: the exact arguments, mapping across insertions, deletions, a changed hunk, a rename and a deleted file; refused when proxied, when not JSON, for an unresolved reference.

Then one real click from Brave, on a pinned reference whose file has changed since its pin.

## Size

About 120 lines for `coderefs.js`, 300 for the server, 200 for the browser plus 60 of CSS, and 400 of tests.
