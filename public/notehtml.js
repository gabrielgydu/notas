/* Notas — what a note's rendered HTML may not bring into the page.

   A note is markdown, and markdown lets raw HTML through. Scripts and event
   handlers are stopped by the page's Content-Security-Policy; these two are
   not, so they are taken out of the HTML before it is inserted:

   - <style>: notes made for the printer carry their own (near-black ink,
     tight margins). In the page it would restyle Notas itself, so it is
     dropped.
   - <meta>: a <meta http-equiv="refresh"> navigates as soon as it is
     inserted, and no CSP can stop it: a note could send the reader anywhere
     with no click. A raw <meta> tag is shown as text instead.

   A <style> or <meta> shown in a code span or block is already escaped and
   doesn't match. The <meta> escape runs after the <style> cut, whose cut
   could join the halves of one (`<me<style></style>ta`).

   Only the HTML that goes into the page as a whole is cleaned here: nothing
   taken out of the page (an id, a text) may go back in as HTML.

   Loaded by the browser (<script>) and by the tests (require). */

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NotasNoteHTML = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STYLE_BLOCK = /<style\b[^>]*>[\s\S]*?<\/style\s*>/gi;
  const META_TAG = /<(?=meta\b)/gi;

  const clean = (html) => html.replace(STYLE_BLOCK, '').replace(META_TAG, '&lt;');

  return { clean };
});
