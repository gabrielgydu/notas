/* Notas — task-list checkboxes.

   Shared verbatim by the server (require) and the browser (<script>), like
   annotations.js. The browser names a box by the source line it stands on and
   by which copy of that line it is; the server finds that line on disk and
   flips the box. Both ends must agree on what "the same line" is, or a click
   would land on a different task.

   A line that cannot be found, or whose box is no longer in the state the
   reader saw, is refused: the reader gets a message and a fresh page, never a
   guess. */

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NotasTasks = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // What stands in front of a task's bullet: indentation and blockquote markers.
  const LEAD_RE = /^(?:[ \t]*>)*[ \t]*/;
  // The bullet, then the box. marked makes a task only when a space follows the
  // box (`- [ ]` alone is a plain item), so this asks for one too.
  const TASK_RE = /^((?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\](?= )/;
  // As in annotations.js: the indent is not bounded at 3, because inside a list
  // item a fence is measured from the item's content column.
  const FENCE_RE = /^([ \t]*)(`{3,}|~{3,})(.*)$/;

  /* The line a task stands on, reduced to what both ends see the same way: no
     indentation, no blockquote markers, no trailing space, and the box always
     empty, so a box keeps its name after it is ticked. null for any other line.
     The browser hands in the first line of marked's token, which marked has
     already taken out of its list and blockquote; the server hands in the line
     from disk. */
  function taskKey(line) {
    const s = String(line).replace(/\r$/, '').replace(LEAD_RE, '');
    const m = TASK_RE.exec(s);
    if (!m) return null;
    return (m[1] + '[ ]' + s.slice(m[0].length)).replace(/\s+$/, '');
  }

  /* Every task line on disk, in order, with the offset of its box character.
     Fenced code and HTML comments are skipped: marked draws no box there, so
     counting them would shift every later copy of the same line. */
  function findTasks(text) {
    const lines = String(text).split('\n');
    const out = [];
    let offset = 0;
    let fence = null;
    let comment = false;
    for (const line of lines) {
      const start = offset;
      offset += line.length + 1;
      const inner = line.replace(/^(?:[ \t]*>)*/, '');

      if (comment) {
        if (line.includes('-->')) comment = false;
        continue;
      }
      const f = FENCE_RE.exec(inner);
      if (fence) {
        if (f && f[2][0] === fence.mark && f[2].length >= fence.len &&
            f[1].length <= fence.indent + 3 && /^\s*$/.test(f[3])) {
          fence = null;
        }
        continue;
      }
      if (f) {
        fence = { mark: f[2][0], len: f[2].length, indent: f[1].length };
        continue;
      }
      const open = inner.indexOf('<!--');
      if (open >= 0 && /^\s*$/.test(inner.slice(0, open)) && !inner.includes('-->', open + 4)) {
        comment = true;
        continue;
      }

      const key = taskKey(line);
      if (key === null) continue;
      const lead = LEAD_RE.exec(line)[0].length;
      const m = TASK_RE.exec(line.slice(lead));
      const box = start + lead + m[1].length + 1;
      out.push({ key, box, checked: text[box] !== ' ' });
    }
    return out;
  }

  /* Flip the box on the n-th (0-based) task line whose key is `key`, provided
     it still shows `checked`. Returns { text } with that one character
     changed, or { error: 'not found' | 'changed' }. */
  function toggleTask(text, key, n, checked) {
    const hit = findTasks(text).filter((t) => t.key === key)[n];
    if (!hit) return { error: 'not found' };
    if (hit.checked !== Boolean(checked)) return { error: 'changed' };
    return { text: text.slice(0, hit.box) + (checked ? ' ' : 'x') + text.slice(hit.box + 1) };
  }

  return { taskKey, findTasks, toggleTask };
});
