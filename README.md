# Notas

Tiny local markdown *reader*. One Node server, zero dependencies, no build step.
Sidebar = mono file tree (terminal); content pane = book page (Literata/Fraunces).

## Run

```sh
node server.js          # → http://notas/ and http://127.0.0.1:7777
```

`http://notas/` works because of two system-level pieces (set up 2026-06-10):
- `/etc/hosts` has `127.0.0.1 notas`
- `/etc/sysctl.d/80-notas-unprivileged-port.conf` sets
  `net.ipv4.ip_unprivileged_port_start=80` so the server can bind port 80
  without root. Note: this allows *any* local process to bind ports ≥ 80.

Ports come from `NOTAS_PORTS` (default `80,7777`); a port that can't be bound
is skipped with a warning, the rest still work.

Or as a service (already set up):

```sh
systemctl --user status notas    # start/stop/restart/disable also work
```

## Projects

Projects are declared in `projects.json` (name → folder).

That file is personal config and is not tracked — copy the example and edit it:

```sh
cp projects.example.json projects.json
```

```json
{
  "Notes": "~/notes",
  "Reading": "~/Documents/reading"
}
```

The server reloads `projects.json` on change, so edits apply without a restart.

Without it, Notas falls back to `projects.example.json` rather than refusing to boot.

## iPhone (PWA over Tailscale)

Set up 2026-07-02. `tailscale serve` proxies HTTPS to the local server:

```sh
tailscale serve --bg --https=8443 http://127.0.0.1:7777
# → https://<machine>.<tailnet>.ts.net:8443  (tailnet only, persists across reboots)
# to remove: tailscale serve --https=8443 off
```

(Port 443 was already taken by another serve; PWAs need HTTPS for the
service worker, which tailscale provides with a valid ts.net cert.)

Then put that URL in `NOTAS_ORIGINS` in the service unit (`Environment=NOTAS_ORIGINS=https://<machine>.<tailnet>.ts.net:8443`): Notas answers only the names it knows, and without it every request through the tailnet gets 403 `host não permitido`.

On the iPhone: open the URL in Safari → Share → **Add to Home Screen**.
Installs as a standalone app (manifest + icons in `public/`). A service
worker (`public/sw.js`) precaches the app shell and keeps every note read
online available offline; strategy is network-first, so content is always
fresh when the PC is reachable. `/api/stat` (the autoreload poll) is never
cached. To force-refresh the shell after big changes, bump `VERSION` in
`sw.js`.

On phones (≤ 900 px) the sidebar becomes a drawer behind the ☰ button.

## Who may read what

Every request must name notas in its `Host`: `notas`, `127.0.0.1`, `localhost` (any port), or a name in `NOTAS_ORIGINS`.

Anything else gets a 403, the dictation socket included.

A website that rebinds its own name to 127.0.0.1 would otherwise be same-origin with Notas, and pass every other check; its `Host` still carries its own name.

`tailscale serve` forwards the tailnet name, so that name must be in `NOTAS_ORIGINS` (it already is, for dictation).

`~` (the whole home folder) answers only this PC: a request without `X-Forwarded-For` that comes from a loopback address.

Through the tailnet it is an unknown project, and `/api/projects` lists it (as `{ "name": "~", "root": "<home>", "browse": true }`) only where it can be opened, so the phone shows no `~` pill; a `~` link opened there says so and shows Recentes.

A named project serves a hidden path (`.git`, `.env`, `.obsidian/…`) to this PC only: through the tailnet `/api/ls`, `/api/file`, `/api/stat` and `/api/raw` answer 403 `caminho oculto`.

Its listings hide them everywhere.

This PC reads the same files through `~` anyway, and `notas-open` maps a file to the deepest named project, hidden folders included (`~/notes/.claude/…`, `~/notes/acme/misc/.snap/…`).

`~` keeps hidden paths for this PC too, because `notas-open` links into `~/.claude/skills/…`, `~/.cache/…` and `~/.local/state/…`.

### What a project holds is not the app

A note may carry raw HTML (marked passes it through), and a project may hold web pages, SVGs and scripts: `~/Downloads` is a project.

Run on Notas' origin, any of them would have every right the reader has, `~` included; the checks above cannot tell them from the app.

So the app page is served with a Content-Security-Policy: script only from Notas' own files and the one mermaid build it loads, no inline script, no event-handler attributes, no `javascript:` links, no plugins, no `<base>`.

The policy goes with the file, not the address, so `/index.html/` carries it too.

A policy cannot stop `<meta http-equiv="refresh">`, which would send the reader to another address with no click; a raw `<meta>` tag in a note is shown as text, and a `<style>` is dropped (`public/notehtml.js`).

Nothing taken out of a rendered note goes back into the page as HTML: the table of contents is built from the headings as elements, so a heading's `id` stays text.

`/api/raw` sandboxes everything it serves except a PDF (`Content-Security-Policy: sandbox`, so a page or SVG opened from a note renders without script), and serves `.js`, `.css` and `.json` as plain text.

Every answer carries `X-Content-Type-Options: nosniff`, so a note or a JSON reply never runs as a script even when a page asks for one.

The theme script that runs before first paint is a file, `public/theme.js`, for the same reason.

## Features

- **Recentes** (landing view): files changed in the last 7 days across all projects,
  deduped when projects nest.
- Rendering: GFM via marked (same engine family as the Markdown Viewer extension),
  syntax highlighting (highlight.js), `[[wikilinks]]` (click resolves by filename),
  YAML frontmatter as a card, relative images/links served from the project,
  mermaid diagrams (lazy-loaded from CDN when present).
- ToC on wide screens with scroll-spy.
- Image size hint in the alt text, Obsidian style: `![Name|140](img/x.jpg)` renders 140 px wide, `![Name|140x100](img/x.jpg)` sets width and height.

  The hint is stripped from the alt and works for local and external images.

  Inside a table cell the pipe must be escaped: `![Name\|140](img/x.jpg)`.

- Tracked changes: raw `<ins>added</ins>` renders green and `<del class="cut">removed</del>` renders red and struck through, in both themes.

  A bare `<del>` (what `~~strike~~` produces) stays a plain strikethrough.

  Marks and claude instructions work on such text like on any other.

- Click or tap an image to enlarge it in a lightbox (alt text as caption).

  Esc, a click or a tap closes it.

  Images inside a link keep the link's behaviour.
- Autoreload: open file re-renders in place ~2 s after it changes on disk, with no message.

  The page stays on the line you were reading, even when something above it changed height; at the end of the page it follows the end, so a note written live (call notes) stays in view as it grows.

  While you hold a selection in the text (or are dragging one), the reload waits; it lands on the first tick after the selection is gone.
- Task lists: click a `- [ ]` box and it is ticked in the `.md` itself (`- [x]`); click again to untick.

  The box flips at once and the page redraws from disk, staying where you were reading.

  If the file changed under the page and that line is no longer what you saw, nothing is written: a message says so and the page redraws.

  Boxes inside an embed (mdt) and in the `~` browser cannot be clicked; on the tailnet without `NOTAS_WRITERS` a click is refused with a message.
- PDFs are listed alongside the notes and open in a new browser tab. See below.
- Search: `/` focuses the box, Enter searches the current project (server-side grep).
- Dark/light: follows the OS, toggle bottom-left, persisted.
- "copiar caminho" button copies the absolute file path.
- Anotações: select a passage and `h`/`g` (or `1`–`4`) marks it in one of four colours, with an optional comment; `n`/`b` is the same with the comment box focused first, `c` an instruction for Claude. Typed or dictated, stored in the `.md` itself. See below.

## PDFs

`.pdf` files show up wherever `.md` files do — the tree, **Recentes**, search results — tagged `pdf` so you can tell before clicking.

Clicking one **opens it in a new tab**, in the browser's own PDF viewer. Notas never renders it and never leaves the page you were reading.

Under the hood every one of those rows is a plain `target="_blank"` link to `/api/raw`, so the click itself opens the tab and the router is never involved.

`/api/raw` answers `Range` requests. Chrome's viewer reads the trailer first and then only the pages on screen, so a 300 MB scan starts drawing immediately instead of downloading whole — which is the difference between usable and not over the tailnet.

A typed or bookmarked `#/p/…/file.pdf` URL (the `notas-open` skill produces these) lands on a small card that offers the tab, and tries to open it for you. Popup blockers make the attempt unreliable, never the link.

### Search matches the filename, not the contents

Nothing is ever read out of a PDF. `Downloads` alone holds ~700 of them at ~3 GB, and search fires live on every keystroke — extracting text on that path is not a trade worth making.

So a PDF is only ever a **name hit**, it never contributes to the occurrence count, and the search header says how many of the results were PDFs.

The two kinds get separate budgets, because they cost nothing alike: 400 markdown *occurrences* (one file read each) and 100 PDF filename hits (one string compare each). Spending the markdown budget stops the reading, not the walk — otherwise a handful of chatty notes would swallow the counter and every PDF the walk had not reached yet would vanish silently. Either cap being hit shows as `(parcial)`.

Within the filename tier notes sort above PDFs. A folder like `~/Downloads` would otherwise bury every note under its own filenames.

Everything else stays markdown-only on purpose: `/api/file` refuses a PDF with a 415 rather than reading 300 MB as utf-8, annotations already refuse anything that is not `.md`, and `[[wikilinks]]` prefer a markdown file over a same-named PDF.

The service worker will not cache a PDF either — one of them would blow the origin's storage quota and evict every note in it.

## Transclusion (mdt)

If **mdt** is installed alongside Notas, `/api/file` resolves `![[file#section]]` embeds and
`{{@value}}` inline values before returning the content, so a note can borrow text
from another file instead of repeating it. Notas still boots and serves files
literally if mdt is missing or throws.

Which files this applies to is decided by mdt, not here: the engine walks up from
the file to the nearest `mdt.json`, and **a file with no `mdt.json` above it is
served raw**. That is what keeps the `~` browse project safe — real Obsidian vaults
and template files using `![[…]]` / `{{…}}` for their own purposes pass through
untouched.

Two things follow from it:

- `/api/stat` reports the newest mtime **across the whole dependency set**, not just
  the file's own. Otherwise editing `key_figures.md` would never re-render the open
  runsheet — the autoreload poll would be watching the wrong file. `/api/file`
  returns the same number, or the poll would reload in a loop.
- Borrowed text is wrapped client-side in `<figure class="mdt-embed">` with a caption
  that links to the source; substituted values get a faint dotted underline. Edit the
  source, never the copy.

**Search greps raw files**, so transcluded text does not match in the embedding file.
Correct behaviour — the source is where it lives.

Full syntax, config and hard rules live in mdt's own documentation.

## Anotações

Select text in the rendered page and press a key — the annotation is written into the `.md` file itself, not into a sidecar database.

There are two kinds:

- **marca** — the passage in one of four colours, with a comment when you write one.

  It stays in the file.
- **claude** — an instruction for a later Claude session, which applies it and removes it.

The keys:

- `h` or `g` — mark the passage (yellow).

  `1`–`4` mark it in a colour: **yellow**, **green**, **blue**, **pink**.
- `n` or `b` — a mark with a comment: the comment box opens focused, green by default.
- `c` — a claude instruction.

Pressing the key without a selection arms the page (crosshair cursor); the next selection is what it acts on.

`Esc` cancels at any point.

### Marks

`h`, `g` and `1`–`4` write the mark at once and open nothing.

Click the mark to open its popover: the four swatches, a comment box, and `apagar`.

The box is not focused, so `1`–`4` recolour, and `Esc` or a click anywhere else closes the popover with nothing more written.

Click the box and type, and the comment saves with `Enter` or `salvar`.

`n` and `b` open that popover with the box focused and the mic on, but write nothing until it is saved: an empty comment writes nothing at all.

A swatch there picks the colour the save will use.

On a passage that is already marked, `n` opens that mark's popover instead of nesting a second mark inside it, and `h`/`1`–`4` recolour it in place: same entry, same id.

Clicking a mark is where a comment is added to a highlight later, reworded, or emptied.

Emptying the box removes the comment and leaves the highlight.

`apagar` removes the mark altogether, and asks first.

While something typed in the box is unsaved, a click elsewhere leaves the popover open; `fechar` or `Esc` discards it.

A mark with a comment is underlined in its own colour, so you can tell which ones have something to read.

It gets a card in the rail too (`✎` on the card opens the popover with the box focused).

A mark without a comment gets no card, because there would be nothing on it, unless its quote stopped matching: then the card shows the passage it lost, so there is still something to delete.

A claude instruction and a mark can cover the same passage — the marks nest and both tints show.

Clicking lands on the innermost one.

### Claude instructions

`c` opens a comment popover: `Enter` saves, and an empty instruction writes nothing at all.

Instructions can be typed or dictated (see below).

To reword one, click `✎` on its card in the rail (it shows on hover, next to `×`), or `editar` in the popover its mark opens when the window is too narrow for the rail.

The same editor opens over the card, filled with the current text.

`Enter` saves, `Esc` cancels, and saving unchanged text writes nothing.

The mic does not start on its own here: the text is already there, and `● ditar` adds to it.

Emptying the field does not delete the instruction — it is refused, and `apagar` is the way to remove one.

Only the comment changes.

The quoted passage, the id and the date stay as they were.

### On a phone

There are no keys to press, so a selection made with a finger brings up a bar along the bottom of the screen: `nota`, `claude`, and the four colours.

A swatch marks the passage like `1`–`4` and opens nothing; tap the mark to comment on it or change its colour.

`nota` and `claude` work like `n` and `c`.

The bar sits at the bottom rather than beside the passage because iOS draws its own copy/look-up menu next to the selection, and a page can neither move nor extend that one.

It never appears for a mouse selection: on a desktop the keys are the interface.

When the keyboard comes up, the popover moves into the part of the screen the keyboard leaves visible.

Tapping a mark works like clicking one.

### The convention

**`ann:claude` entries are instructions, not notes.** A later Claude session
reading the file applies each one to the quoted passage and then *removes that
entry* — and removes the `## Annotations` section when the last one goes. That is
the whole point: the file carries its own revision requests.

**`ann:hl` entries stay.** Nothing removes them but you.

Their comment, when there is one, is your own note on the passage.

**`ann:note` is the old way a comment was stored**, before a mark could carry one.

Old entries keep working: they show as green marks with their comment.

The first recolour or edit rewrites the marker as `ann:hl` (body untouched), and nothing writes a new `ann:note`.

### Storage

Everything is appended to the end of the file, under one `## Annotations` heading:

```markdown
## Annotations

<!-- ann:hl id=k3f9 2026-08-10 color="green" -->
> the text you selected as a quote
> second line of a multi-line selection

My personal note about this passage.
<!-- /ann -->

<!-- ann:claude id=x7q2 2026-08-10 before="ctx…" after="…ctx" -->
> another selected passage

Rewrite this section to be more concise, keep the numbers.
<!-- /ann -->

<!-- ann:hl id=m4t8 2026-08-10 -->
> a passage that is only highlighted
<!-- /ann -->

<!-- ann:hl id=b9p1 2026-08-10 color="blue" -->
> and one in a colour that is not the default
<!-- /ann -->
```

The section renders as ordinary markdown at the foot of the page — that is
deliberate, the annotations are part of the note now.

It renders **folded shut**, though: it is storage, and the same annotations are already on the page as marks and cards.

Its own heading is the lever — click it, or Enter/Space it, and the count beside it says how many entries are folded away.

It stays open while the file re-renders under it (a save, the 2 s autoreload), and folds again for the next file.

A mark without a comment is the quote and nothing else: no blank line, no body.

With one, a blank line and the comment follow the quote, as in a claude entry.

Yellow is never written out, so a bare `ann:hl` marker *is* a yellow highlight.

The quote is what re-finds the passage on every render: nothing stores a position,
so text you add above it does not break the link. `before`/`after` (≤ 32 chars) are
written only when the quoted text appears more than once, to say *which* one.

Recolouring rewrites the marker line and nothing else — it is not a delete plus an append, so the entry keeps its id and its place in the section.

Rewording a comment works the same way: it replaces the lines between the quote and `<!-- /ann -->`, and every other byte of the file comes back as it was.

Emptying a mark's comment removes those lines and leaves the bare form above.

An entry without its terminator is refused for this too (409), since its body has no end that can be trusted.

When a quote no longer matches, the card says `trecho não encontrado`; when it
matches several times with no way to tell them apart, `trecho ambíguo`. Neither
highlights anything — a highlight on the wrong passage is worse than none.

The grammar lives in `public/annotations.js`, shared verbatim by the server and the
browser. Hand-editing is fine; an entry left without its `<!-- /ann -->` is parsed
but refused for deletion (409) rather than risk excising the wrong span.

### Where it works

The marks themselves render at every width. The margin rail (left, opposite the ToC) appears only at ≥ 1180 px.

Clicking a mark always opens its popover, rail or no rail.

Below that width, clicking a `claude` mark opens a popover with the instruction, an edit button and a delete button — and a lost entry, which exists only as a card, is out of reach until the window is wide enough again.

Writes need a trusted caller: `/api/annotate`, `/api/annotate/delete`, `/api/annotate/color`, `/api/annotate/edit`, `/api/task`, `/api/create` and the dictation socket `/api/dictate` accept a direct localhost request, or a tailnet request whose Tailscale login is listed in `NOTAS_WRITERS`.

`tailscale serve` sets `X-Forwarded-For` on everything it proxies, which a direct localhost request never carries.

For tailnet users it also sets `Tailscale-User-Login`, after deleting any copy the client sent, so the login can't be forged through the proxy; tagged nodes and Funnel traffic get no login at all.

With `NOTAS_WRITERS` unset, the tailnet PWA stays a reader.

The `~` browse pseudo-project is refused too — annotations are for files inside a declared project.

Every write (`/api/annotate*`, `/api/task`, `/api/create`) must also arrive as `application/json`, or it is refused with 415.

That is the guard against other websites: any page you visit can POST `text/plain` to `127.0.0.1` without asking, and before this it could append annotations to your notes.

A JSON POST from another origin needs a CORS preflight first, which Notas never answers, so the browser never sends it. The client's `apiPost` always sets the header.

### Ditado (dictation)

The popover records straight into the comment box.

The browser sends the mic's audio (16 kHz mono PCM) over a WebSocket to `/api/dictate`, and the notas server runs one `stt stream` per session and passes its JSON lines back unchanged.

stt (`~/development/stt`) is the speech-to-text tool every transcriber on this machine shares: Soniox by default, AssemblyAI selectable.

It owns the provider, the API key, the language hints and the key terms, all in `~/.config/stt/config`; notas reads no speech config and holds no key.

Two prerequisites:

- stt installed (`~/development/stt/install.sh` links `~/.local/bin/stt`), with python-websockets and a key for its provider; `stt check` says whether live transcription is ready.

  notas runs `~/.local/bin/stt` by absolute path, because the systemd user manager's PATH has no `~/.local/bin`; `NOTAS_STT_BIN` points it elsewhere.
- The mic needs a secure context.

  `http://notas/` is not one, so Brave is launched with `--unsafely-treat-insecure-origin-as-secure=http://notas`.

  Without the flag the popover just says `ditado indisponível — digite` and typing still works.

The socket takes the same trusted callers as a write (see *Where it works*).

It also checks the Origin, because a WebSocket handshake is not covered by CORS: without the check, any page open in the browser could stream audio through the paid provider and read the transcript.

Allowed are no Origin (a local client that is not a browser), `http://notas`, `http://127.0.0.1` and `http://localhost` (with or without `:7777`), and whatever `NOTAS_ORIGINS` lists; anything else gets a 403 before stt starts.

Dictating from the phone through `tailscale serve` therefore needs the tailnet URL in `NOTAS_ORIGINS`, e.g. `Environment=NOTAS_ORIGINS=https://<machine>.<tailnet>.ts.net:8443` in the service unit.

On one of those names, an Origin with another port passes too when it matches the request's own Host, as when notas listens on another port.

Any other name is refused even when it matches the Host: after DNS rebinding, a hostile page's own name points at 127.0.0.1, and its Host and Origin agree.

Closing the socket cancels the session: notas sends stt a SIGTERM, then a SIGKILL 2 s later if it is still running.

A session that gets no audio for 30 s, such as a phone that went to sleep, is ended the same way, so a paid session never outlives its page.

stt sends as many key terms as the provider takes, most important first; when it has to cut the list, its note saying how many went out shows up in the browser console.

Typing while the mic is live pauses it and folds the transcript into what you have; the mic button re-arms with a fresh session that appends.

Saving mid-sentence ends the audio and waits up to 2 s for stt's last turn, then writes.

## Code references

A note that cites code as inline code, `` `services/api/core/src/modules/inbox/inbox.service.ts:206` ``, names a file in a repository on this PC.

When Notas finds exactly one such file, the reference gets a faint dotted underline, and hovering it for a moment opens a popup with the code around that line.

Everything else looks as it did, and Notas stays a reader: there is no editing, no file tree of the repository, no search in it.

### The popup

The header says the repository, the file and line, and either the pin (`@9c3a7e5d2`) or `hoje` for today's file; the full path is in the file name's tooltip.

Below it come the lines around the reference (6 before, 6 after), the referenced ones tinted and with their numbers marked, highlighted by highlight.js when it knows the language.

A range up to 40 lines comes whole, a longer one is cut with a note; a reference without a line shows the top of the file.

It opens under the reference when it fits, else on the side with more room, its code cut to that room: it never covers the line it explains.

The lines are read afresh at each opening, so a file edited since the last one shows its edit.

A note above the code says when the lines may not be what the note meant: the pin is missing from the clone, the file did not exist at the pin, it was moved or deleted since, or the referenced lines changed since the pin.

The popup stays while the pointer is on the reference or on the popup, and closes when it leaves both, on `Esc`, on a click anywhere else, or when the page scrolls.

After `Esc` it stays closed until the pointer has left the reference.

Moving straight from one reference to the next (`:206`, then `:207`) opens the next one.

It opens on a move of the pointer: a reference that comes under a still pointer, after an autoreload or a scroll, waits for the pointer to move.

While it is open the 2 s autoreload waits, the way it waits for a selection, so a session writing the note does not pull it away.

A double-click still selects a filename, a selection over a reference can still be annotated, and a click on a highlighted reference opens the highlight's popover: none of them opens the code popup, nor does a nudge of the pointer after them, until it has left the reference.

In a short window the code is cut to the room beside the reference, scrolled so the referenced line shows; in a window too short even for the popup's head, the popup covers the reference rather than leave the window.

### Opening the file

The button at the right of the popup's header (a box with an arrow leaving it) opens the file in nvim, in a new `st` window, at the line.

A pinned line is first mapped to today's file through `git diff -U0 <pin>`: a line that only moved lands on its own text, and one that changed lands where the change starts, with a toast saying so (`a linha 206 mudou desde o pin; aberto na 210`).

A file renamed or deleted since the pin is not opened; the button is greyed out in its popup.

Otherwise the open is silent: the new window is the answer.

Two opens of the same file are two nvims, and the second shows nvim's swap-file prompt.

The editor runs through `systemd-run --user` in its own unit, so restarting Notas does not close it.

All of this happens only on `http://notas`, `127.0.0.1` and `localhost`; on the phone references stay plain code.

References inside an mdt embed are left alone (their pins live in another file), as are those in code blocks, links and the annotations section.

### Which repositories

`coderoots.json`, next to `projects.json`, says which repositories the notes in a folder may cite.

It is personal config and not tracked; `coderoots.example.json` is the committed example, and without the file no reference resolves.

```json
{
  "~/notes/acme": ["~/acme/*", "~/development/conductor"]
}
```

The longest key that contains the note wins, so an Acme note resolves the same whether it is opened through `Acme`, `Notes` or `~`.

`dir/*` is every git repository directly inside `dir`, looked at again every 10 s, so a new clone shows up on its own.

A repository's name is its folder's name; two repositories with the same name under one key are a config error, logged and both skipped.

The file is reloaded on change; `NOTAS_CODEROOTS` points the server at another one.

### What counts as a reference

The grammar lives in `public/coderefs.js`, shared verbatim by the server and the browser:

```
ref   := [repo "/"] path [ (":" | "#L") line [ ("-" | "–" | "-L") line ] ]
cont  := ":" line [ "-" line ]          (continues the previous ref in the same block)
```

- The path ends in a code extension (`ts`, `tsx`, `js`, `go`, `py`, `php`, `sql`, `json`, `yaml`, `sh`, `css`, …; never `md`).

  `[id]`, `(group)` and `@slot` folders are fine, for Next.js routes, and so are hidden folders such as `.github/`.
- A first segment that is a repository's name picks that repository: `conductor/src/speccer/cli.py:40`.
- An absolute or `~/` path counts only when it lies inside one of the note's repositories.
- `…/report/[id]/ReportPage.tsx` asks for a suffix match only.
- A bare `` `:207` `` or `` `:516-527` `` continues the nearest reference before it in the same paragraph, list item or table cell, with that reference's file and pin.

  A `file:line` that is no reference, such as `Dockerfile:12` or a note's `days/x.md:40`, ends the chain: a `:14` after it is plain code.

  A host and port, an image tag or a time (`localhost:3000`, `node:20`, `14:30`) names no file and does not end it.

Globs (`*.sh`), commands (`md2pdf.py --no-toc`), `..` and line 0 are not references.

### Resolving

A path from the repository root is looked up as it is; failing that, it is matched as a suffix of every tracked path (`inbox.service.ts:206` finds `services/…/inbox.service.ts`).

A path from a root beats a suffix elsewhere.

Exactly one match resolves; several are *ambiguous* and show nothing, which is fixed on the writing side by writing the full path.

Only files git tracks resolve, and only regular ones: no links, no submodules.

### Pins

Line numbers drift as the code moves on, so a note can say which commit its references were read at:

```markdown
<!-- code: acme-services@9c3a7e5d2 -->

<!-- code: acme-services@4e8d2a150 conductor@ab12cd3 -->
```

A pin applies to the references after it, until the next pin for the same repository; it stands on its own line between blank lines.

A pinned reference reads the file as it was at that commit.

When the repository has no such commit, today's file is read and the popup says so; when the file did not exist at the pin, today's is read too, with a notice.

A pin's commit is asked about again every 30 s, so one that arrives with a pull is found, and one that leaves with a re-clone or a gc is reported missing at the next read.

When git fails to read a commit the clone still has (a timeout, a listing too long), the reference stays plain code for that read instead.

A pin is a commit id, even where a branch or a tag has the same name; an annotated tag's own id, as `git rev-parse v1.2` prints it, reads as its commit.

A note without pins reads today's files.

### Endpoints

Three JSON POSTs, for this PC only:

- `POST /api/code/resolve` with `{ project, path, refs: [{ i, text, pin }] }` answers each reference's `status` (`ok`, `ambiguous`, `none`), and for `ok` its `repo`, `path`, `line`, `end`, the commit it is read at (`sha`, null for today) and any `notice`.

  The browser sends what it found in the page; the server never reads the note.
- `POST /api/code/snippet` with `{ project, path, ref, pin }` answers the lines around the reference (6 before, 6 after; a range up to 40 lines whole, longer ones cut; the first 20 lines when there is no line), and for a pinned reference whether those lines changed since the pin (`changed`) and whether the file is gone today (`gone`).

  A line over 1,000 characters is cut, and says so (`clipped`), so a minified file cannot stall the page.

  New line endings, or a newline given to the last line, change no line; a file that became binary has changed.
- `POST /api/code/open` with `{ project, path, ref, pin }` resolves the reference again, maps a pinned line to today's file, and runs the open command; it answers `{ line, changed, from }` (`from`: the line as the note wrote it, when it was mapped).

  It takes a reference, never a path, so it can only open a file the resolver finds.

  A file moved or deleted since the pin answers 409; a command that fails answers 500 with the last line it wrote to stderr.

They refuse anything but a direct request (no `X-Forwarded-For`, a loopback address), whatever `NOTAS_WRITERS` says, and anything that is not `application/json`, so no other website can send them.

The files they read come from git's own listing of a configured repository, never from the note's text; today's copy is re-checked inside the repository after symlinks.

Files over 5 MB, or with a NUL byte in their first 8 KB, are refused.

No git call writes to the repository: no index refresh, no optional locks, no external diff or textconv, and pathspecs are literal, so an `[id]` folder is not a glob.

## Creating files (`/api/create`)

`POST /api/create` with `{ project, path, content }` writes a new markdown file and **never touches one that already exists**.

Answers `201 { created: true, path }` for a new file, `200 { created: false, path }` when something is already there. The existing file is left byte-for-byte alone.

It is meant for clients that derive the path from the content: saving the same thing twice just tells you where the first copy is, and annotations already written into it survive.

"Already exists" is decided by `link(2)`, not by a stat that could race: the text goes to a tmp file and is linked into place, which fails atomically with `EEXIST`.

A reader never sees a half-written file either.

The folder must already exist inside the project (symlinks resolved, same rule as annotations). Hidden paths, non-markdown files and the `~` pseudo-project are refused.

Like every write it is localhost-only and JSON-only (see *Where it works* above). A browser extension with host permission can send JSON without the preflight a web page would need.

Its one client today is the hablarcondios extension (`~/development/hablarcondios/extension`).

## Config

Env vars:

- `NOTAS_PORTS` (default `80,7777`; `NOTAS_PORT` is still read as a one-port alias).
- `NOTAS_HOST` (default 127.0.0.1 — set `0.0.0.0` to reach it from the phone on the same network; there is no auth, so only do that on trusted networks).
- `NOTAS_WRITERS` (comma-separated Tailscale logins allowed to write through `tailscale serve`; default none — see the write rules above).
- `NOTAS_STT_BIN` (default `~/.local/bin/stt`; the stt command dictation runs).
- `NOTAS_ORIGINS` (comma-separated extra origins, e.g. the tailnet URL `https://<machine>.<tailnet>.ts.net:8443`): their host names are the only extra `Host` values Notas answers, on every request, and the origins may open the dictation socket.
- `NOTAS_DICTATE_IDLE_MS` (default 30000; how long a dictation session may go without audio before it is ended).
- `NOTAS_PROJECTS` (default `projects.json` next to `server.js`; the projects file. Unlike the default, a file named here never falls back to the example).
- `NOTAS_BROWSE_ROOT` (default the home folder; the root of `~`).
- `NOTAS_CODEROOTS` (default `coderoots.json` next to `server.js`; which repositories notes may cite).
- `NOTAS_OPEN_CMD` (what the open button runs; default `systemd-run --user --collect --quiet -- /usr/local/bin/st -e zsh -lc 'exec nvim "+$1" -- "$2"' notas {line} {file}`).

  The template is split into arguments the way a shell would, quotes included, and `{line}` and `{file}` are filled in after, so each is always one argument to the command.

  Inside a shell script (after `-c`) a placeholder would become part of the script's text, and the shell would read the path: pass them as positional arguments (`"$1"`, `"$2"`) after the script, as the default does.

  The default goes through `systemd-run` so the editor is not in `notas.service`'s control group, and through `zsh -l` so nvim gets the `PATH` from `~/.zprofile`.

Only `.md`/`.markdown` and `.pdf` files are listed. Hidden dirs, `node_modules`, `.git`,
`.obsidian`, `.sync`, `.claude` are skipped. Path traversal outside project
roots is blocked server-side.

## Tests

```sh
npm test         # node --test test/*.test.js
```

Every server a test starts runs on scratch data made by the test (`test/support.js`): its own projects file, its own `~` root and its own code roots, through `NOTAS_PROJECTS`, `NOTAS_BROWSE_ROOT` and `NOTAS_CODEROOTS`.

The code-reference tests build their git repositories in a scratch folder and run the server with a hostile git config (colours forced, an external diff that fails, hunks merged, every file marked `-diff`), so no user setting can change what it reads.

None of them ever reads the notes this server serves day to day.

The dictation tests start notas on free ports and drive `/api/dictate` with Node's own WebSocket client, through the real `stt` and its fake provider: no network, no key, never the real config.

A generated stand-in for stt covers what the fake provider cannot show, such as the exact bytes stt received or an stt that ignores SIGTERM.

`NOTAS_TEST_STT` points them at another stt (default `~/development/stt/bin/stt`).

## License

MIT — see [`LICENSE`](LICENSE).

Vendored third-party assets under `vendor/` keep their own licenses:

- [marked](https://github.com/markedjs/marked) v9.1.6 — MIT
- [highlight.js](https://github.com/highlightjs/highlight.js) v11.9.0 — BSD-3-Clause
- Literata, Fraunces and IBM Plex Mono — SIL Open Font License 1.1
