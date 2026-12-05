/* Notas — code references in the page: the underline, the popup, the open
   button.

   After every render, the page's inline code spans and comments go through
   the grammar (coderefs.js) in document order, which says which spans are
   references, which pin dates each, and what a bare `:207` continues. The
   server says which of them name exactly one file (/api/code/resolve); those
   get a faint dotted underline. Hovering one for a moment opens a popup with
   the lines around it, from the file as it was at the pin.

   This is a reader for this PC: on any other host (the phone, through the
   tailnet) nothing here runs, and the server would refuse it anyway.

   A reference inside an mdt embed is left alone (its pins live in another
   file), and so is one inside a code block, a link or the annotations
   section. */

(function () {
  'use strict';

  const App = window.NotasApp;
  const Refs = window.NotasCodeRefs;
  if (!App || !Refs) return;

  const { els, apiPost, toast } = App;

  const LOCAL = ['notas', '127.0.0.1', 'localhost'].includes(location.hostname);
  // Subtrees a reference is never looked for in.
  const SKIP = 'pre, a, .mdt-embed, .mdt-val, .ann-section';
  // What a continuation must share with its reference.
  const BLOCK = 'p, li, td, th, h1, h2, h3, h4, h5, h6, dt, dd';
  const HOVER_MS = 250;
  const LEAVE_MS = 200;
  // highlight.js names for extensions it does not know as aliases.
  const LANG = { jsonc: 'json', zsh: 'bash', sh: 'bash', mts: 'typescript', cts: 'typescript', mod: 'go' };

  const OPEN_ICON =
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">' +
    '<path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M11.5 9.5v3.25a.75.75 0 0 1-.75.75h-7.5a.75.75 0 0 1-.75-.75v-7.5a.75.75 0 0 1 .75-.75H6.5" ' +
    'fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const st = {
    gen: 0, // bumped by every render: an answer for an older one is dropped
    project: null,
    path: null,
    results: new Map(), // pin \n text → resolve result, for this note
    refs: new WeakMap(), // <code> → { text, pin, result }
    pop: null,
    ui: null,
    popFor: null, // the <code> the popup shows
    hoverFor: null, // the <code> a pending open is for
    hoverTimer: null,
    leaveTimer: null,
    muted: null, // a <code> pressed on: no popup until the pointer leaves it
    opening: false, // an open request is on its way
  };

  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const keyOf = (r) => `${r.pin}\n${r.text}`;

  /* ---------- finding references ---------- */

  // One walk over elements and comments, in document order: a comment may be
  // a pin, a <code> may be a reference. textContent is the unescaped text,
  // and annotation marks inside a <code> leave it whole.
  function scan(md) {
    const items = [];
    const codes = [];
    const walker = document.createTreeWalker(md, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_COMMENT, {
      acceptNode: (n) =>
        n.nodeType === Node.ELEMENT_NODE && n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === Node.COMMENT_NODE) {
        items.push({ pin: n.nodeValue });
      } else if (n.tagName === 'CODE') {
        codes[items.length] = n;
        items.push({ code: n.textContent, block: n.closest(BLOCK) || md });
      }
    }
    return Refs.assign(items).map((r) => ({ ...r, el: codes[r.at] }));
  }

  function apply(ref, result) {
    const ok = result.status === 'ok';
    ref.el.classList.toggle('coderef', ok);
    if (ok) st.refs.set(ref.el, { text: ref.text, pin: ref.pin, result });
    else st.refs.delete(ref.el);
  }

  // Every render: what is already known is applied at once, so the underline
  // does not flicker on each autoreload; then everything is asked again, for
  // a file that was added or a pull that moved one.
  async function onFileRendered(md, project, relPath) {
    closePop();
    const gen = ++st.gen;
    if (!LOCAL || !md) return;
    if (st.project !== project || st.path !== relPath) {
      st.project = project;
      st.path = relPath;
      st.results.clear();
    }
    const refs = scan(md);
    if (!refs.length) return;
    for (const r of refs) {
      const known = st.results.get(keyOf(r));
      if (known) apply(r, known);
    }
    let answer;
    try {
      answer = await apiPost('/api/code/resolve', {
        project,
        path: relPath,
        refs: refs.map((r, i) => ({ i, text: r.text, pin: r.pin })),
      });
    } catch {
      return; // the references stay as they were drawn
    }
    if (gen !== st.gen) return;
    for (const result of answer.results || []) {
      const r = refs[result.i];
      if (!r) continue;
      st.results.set(keyOf(r), result);
      apply(r, result);
    }
  }

  /* ---------- the popup ---------- */

  function ensurePop() {
    if (st.pop) return;
    st.pop = document.createElement('div');
    st.pop.className = 'code-pop';
    st.pop.hidden = true;
    st.pop.innerHTML =
      '<div class="code-pop-head">' +
      '<span class="code-pop-title"></span>' +
      '<span class="code-pop-at"></span>' +
      `<button type="button" class="code-pop-open" title="abrir no nvim" aria-label="abrir no nvim">${OPEN_ICON}</button>` +
      '</div>' +
      '<div class="code-pop-note" hidden></div>' +
      '<div class="code-pop-body"></div>';
    st.ui = {
      title: st.pop.querySelector('.code-pop-title'),
      at: st.pop.querySelector('.code-pop-at'),
      open: st.pop.querySelector('.code-pop-open'),
      note: st.pop.querySelector('.code-pop-note'),
      body: st.pop.querySelector('.code-pop-body'),
    };
    st.ui.open.addEventListener('click', openInEditor);
    st.pop.addEventListener('pointerenter', () => clearTimeout(st.leaveTimer));
    st.pop.addEventListener('pointerleave', scheduleClose);
    document.body.append(st.pop);
  }

  // The commit a reference's pin names for its repository, as written.
  function pinFor(info) {
    const pair = (Refs.parsePairs(info.pin || '') || []).find((p) => p.repo === info.result.repo);
    return pair ? pair.sha : null;
  }

  function lineLabel(line, end) {
    if (!line) return '';
    return end ? `:${line}-${end}` : `:${line}`;
  }

  function fillHead(info) {
    const r = info.result;
    const base = r.path.slice(r.path.lastIndexOf('/') + 1);
    const shown = r.path.includes('/') ? `…/${base}` : base;
    st.ui.title.innerHTML =
      `<span class="code-pop-repo">${esc(r.repo)}</span> · ` +
      `<span class="code-pop-file" title="${esc(r.path)}">${esc(shown)}${esc(lineLabel(r.line, r.end))}</span>`;
    st.ui.at.textContent = r.sha ? `@${r.at}` : 'hoje';
    st.ui.at.title = r.sha || 'o arquivo como está agora';
  }

  // What the reader should know before trusting the lines.
  function notes(info, data) {
    const pin = pinFor(info);
    const out = [];
    if (data.notice === 'pin-missing') out.push(`o commit ${pin} não está neste clone — mostrando o arquivo de hoje`);
    if (data.notice === 'absent-at-pin') out.push(`o arquivo não existia em @${pin} — mostrando o de hoje`);
    if (data.gone) out.push(`movido ou apagado desde @${data.at}`);
    else if (data.changed) out.push(`${data.end ? 'estas linhas mudaram' : 'esta linha mudou'} desde @${data.at}`);
    if (data.cut) out.push(`intervalo cortado em ${data.end - data.line + 1} linhas`);
    if (data.clipped) out.push('linhas longas cortadas em 1.000 caracteres');
    return out;
  }

  function langOf(ext) {
    const lang = LANG[ext] || ext;
    return window.hljs && lang && hljs.getLanguage(lang) ? lang : null;
  }

  // highlight.js answers one string of spans; a line can open a span the
  // next one closes (a comment over three lines). Each line is closed and
  // the next one reopens what was still open.
  function splitLines(html) {
    const out = [];
    const open = [];
    let cur = '';
    for (const m of html.matchAll(/<span[^>]*>|<\/span>|\n|[^<\n]+|</g)) {
      const t = m[0];
      if (t === '\n') {
        out.push(cur + '</span>'.repeat(open.length));
        cur = open.join('');
      } else if (t.startsWith('<span')) {
        open.push(t);
        cur += t;
      } else if (t === '</span>') {
        open.pop();
        cur += t;
      } else {
        cur += t;
      }
    }
    out.push(cur + '</span>'.repeat(open.length));
    return out;
  }

  function linesHTML(data) {
    // A cut line is a minified file's: colouring it would only cost time.
    const lang = data.clipped ? null : langOf(data.ext);
    let rows = null;
    if (lang) {
      try {
        rows = splitLines(hljs.highlight(data.lines.join('\n'), { language: lang, ignoreIllegals: true }).value);
      } catch {
        rows = null;
      }
    }
    if (!rows || rows.length !== data.lines.length) rows = data.lines.map(esc);
    const last = data.end || data.line;
    return (
      '<table class="code-pop-lines"><tbody>' +
      rows
        .map((html, k) => {
          const n = data.from + k;
          const hit = data.line && n >= data.line && n <= last;
          return `<tr${hit ? ' class="hit"' : ''}><td class="ln">${n}</td><td class="src">${html || ' '}</td></tr>`;
        })
        .join('') +
      '</tbody></table>'
    );
  }

  function setNotes(list) {
    st.ui.note.hidden = !list.length;
    st.ui.note.innerHTML = list.map((t) => `<div>${esc(t)}</div>`).join('');
  }

  // Asked afresh at every open: the file may have been edited since the last
  // one (the open button invites exactly that), and a pinned answer's
  // `changed` is measured against today's file. A late answer for another
  // reference is dropped by openPop.
  const snippetOf = (info) => apiPost('/api/code/snippet', { project: st.project, path: st.path, ref: info.text, pin: info.pin });

  // The open button: nvim at the line, mapped from the pin to today's file.
  // Quiet when it simply opens; a toast for an error, or a line that changed.
  async function openInEditor() {
    const info = st.popFor && st.refs.get(st.popFor);
    if (!info || st.opening) return;
    st.opening = true;
    st.ui.open.classList.add('busy');
    try {
      const r = await apiPost('/api/code/open', { project: st.project, path: st.path, ref: info.text, pin: info.pin });
      if (r.changed) toast(`a linha ${r.from} mudou desde o pin; aberto na ${r.line}`);
    } catch (e) {
      toast(e.message || 'não abriu');
    } finally {
      st.opening = false;
      st.ui.open.classList.remove('busy');
    }
  }

  // A file moved or deleted since the pin cannot be opened.
  function setOpenable(data) {
    const gone = Boolean(data && data.gone);
    st.ui.open.disabled = gone;
    st.ui.open.title = gone ? 'movido ou apagado desde o pin' : 'abrir no nvim';
  }

  async function openPop(el) {
    const info = st.refs.get(el);
    if (!info || !el.isConnected) return;
    ensurePop();
    clearTimeout(st.leaveTimer);
    st.popFor = el;
    fillHead(info);
    setNotes([]);
    setOpenable(null);
    st.ui.body.innerHTML = '<div class="code-pop-msg">carregando…</div>';
    place(el);
    let data;
    try {
      data = await snippetOf(info);
    } catch (e) {
      if (st.popFor !== el) return;
      st.ui.body.innerHTML = `<div class="code-pop-msg">${esc(e.message)}</div>`;
      place(el);
      return;
    }
    if (st.popFor !== el) return;
    setNotes(notes(info, data));
    setOpenable(data);
    st.ui.body.innerHTML = linesHTML(data);
    place(el);
    // A long range or a reference deep in a big window: start at its first
    // line, three lines down, or fewer when place() left the body less room.
    const body = st.ui.body;
    const hit = body.querySelector('tr.hit');
    if (hit && body.scrollHeight > body.clientHeight) {
      const lead = Math.min(3 * hit.offsetHeight, Math.max(0, body.clientHeight - hit.offsetHeight) / 2);
      body.scrollTop = Math.max(0, hit.offsetTop - lead);
    }
  }

  // Under the reference when it fits, else on the side with more room, its
  // body cut to that room: the popup never covers the line it explains. The
  // side is decided once; testing again after the cut fails on fractions.
  // In a window too short for even its head and notes it stays inside the
  // window, over the reference.
  function place(el) {
    const margin = 10;
    const r = el.getBoundingClientRect();
    const pop = st.pop;
    const body = st.ui.body;
    pop.hidden = false;
    pop.style.visibility = 'hidden';
    pop.style.left = '0px';
    pop.style.top = '0px';
    body.style.maxHeight = '';
    const w = pop.offsetWidth;
    let h = pop.offsetHeight;
    const below = window.innerHeight - margin - (r.bottom + 6);
    const above = r.top - 6 - margin;
    const up = h > below && (h <= above || above > below);
    const room = Math.max(0, up ? above : below);
    if (h > room) {
      body.style.maxHeight = `${Math.max(0, Math.floor(body.offsetHeight - (h - room)))}px`;
      h = pop.offsetHeight;
    }
    const left = Math.max(margin, Math.min(r.left, window.innerWidth - w - margin));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(up ? Math.max(margin, r.top - 6 - h) : r.bottom + 6)}px`;
    pop.style.visibility = '';
  }

  function hidePop() {
    clearTimeout(st.leaveTimer);
    st.popFor = null;
    if (st.pop) st.pop.hidden = true;
  }

  function closePop() {
    clearTimeout(st.hoverTimer);
    st.hoverFor = null;
    hidePop();
  }

  // Leaving a reference or the popup only hides it: a hover already pending
  // on the next reference (`:206`, then `:207`) still opens.
  function scheduleClose() {
    clearTimeout(st.leaveTimer);
    st.leaveTimer = setTimeout(hidePop, LEAVE_MS);
  }

  const isOpen = () => Boolean(st.pop && !st.pop.hidden);

  /* ---------- pointer and keys ---------- */

  const refAt = (node) => (node && node.closest ? node.closest('code.coderef') : null);

  // A move, not pointerover: a re-render or a scroll that brings a reference
  // under a still pointer fires pointerover too, and must not open a popup
  // (it would also hold the autoreload). The first real move over it does,
  // unless Esc, a press or a drag has quieted that reference.
  els.page.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    const el = refAt(e.target);
    if (!el) return;
    if (el === st.popFor) {
      clearTimeout(st.leaveTimer);
      return;
    }
    // A button held down is a selection being dragged: the reference it ends
    // on stays quiet, like a pressed one, until the pointer has left it.
    if (e.buttons) st.muted = el;
    if (el === st.muted || el === st.hoverFor) return;
    clearTimeout(st.hoverTimer);
    st.hoverFor = el;
    st.hoverTimer = setTimeout(() => {
      st.hoverFor = null;
      openPop(el);
    }, HOVER_MS);
  });

  els.page.addEventListener('pointerout', (e) => {
    const el = refAt(e.target);
    if (!el || el.contains(e.relatedTarget)) return; // still on it, e.g. onto a mark inside
    if (st.hoverFor === el) {
      clearTimeout(st.hoverTimer);
      st.hoverFor = null;
    }
    if (st.muted === el) st.muted = null;
    if (st.popFor === el) scheduleClose();
  });

  // A press anywhere but the popup closes it: a double-click selecting a
  // filename, a click on a highlight inside a reference (its own popover
  // opens), the start of a selection to annotate.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (st.pop && st.pop.contains(e.target)) return;
      const el = refAt(e.target);
      if (el) st.muted = el;
      clearTimeout(st.hoverTimer);
      st.hoverFor = null;
      if (isOpen()) closePop();
    },
    true
  );

  // Window capture runs before annotate.js's and app.js's listeners, so Esc
  // here is the popup's alone.
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || !isOpen()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      // Closed for good: the next move on the same reference must not open
      // it again. Leaving the reference ends that.
      st.muted = st.popFor;
      closePop();
    },
    true
  );

  // A popup is pinned to where its reference was; once the page scrolls it
  // points at nothing. Leaving the window must not leave one open either:
  // an open popup holds the autoreload.
  els.scroll.addEventListener('scroll', () => isOpen() && closePop(), { passive: true });
  window.addEventListener('blur', closePop);
  document.addEventListener('visibilitychange', () => document.hidden && closePop());

  /* ---------- the seam app.js calls ---------- */

  function clear() {
    closePop();
    st.gen++;
  }

  // True while a popup is open: the autoreload waits, as it does for a
  // selection, so a session writing the day file does not pull the popup
  // out from under the reader.
  const holdsPage = () => isOpen();

  window.NotasCode = { onFileRendered, clear, holdsPage };
})();
