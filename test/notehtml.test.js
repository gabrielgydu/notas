'use strict';
// What a note's rendered HTML may not bring into the page
// (public/notehtml.js): a <style>, and a <meta> that would navigate.
//
//   npm test

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { clean } = require('../public/notehtml.js');

test('a <meta> tag is shown as text, in any case', () => {
  assert.equal(clean('<meta http-equiv="refresh" content="0;url=https://example.com">'), '&lt;meta http-equiv="refresh" content="0;url=https://example.com">');
  assert.equal(clean('<p>a</p><META HTTP-EQUIV=refresh content=0>'), '<p>a</p>&lt;META HTTP-EQUIV=refresh content=0>');
  assert.equal(clean('<svg><meta http-equiv="refresh"></svg>'), '<svg>&lt;meta http-equiv="refresh"></svg>');
});

test('a <style> block is dropped, and its cut cannot join a <meta>', () => {
  assert.equal(clean('<p>a</p><style>body { color: red }</style><p>b</p>'), '<p>a</p><p>b</p>');
  assert.equal(clean('<STYLE media="print">x</STYLE >'), '');
  // Escaping first would leave `<meta` once the <style> between is cut.
  assert.equal(clean('<me<style>x</style>ta http-equiv="refresh" content="0;url=x">'), '&lt;meta http-equiv="refresh" content="0;url=x">');
});

test('what is no <meta> or <style> tag is left alone', () => {
  const kept = [
    '<code>&lt;meta http-equiv="refresh"&gt;</code>', // a code span: already escaped
    '<pre><code>&lt;style&gt;x&lt;/style&gt;</code></pre>',
    '<metadata>x</metadata>',
    '<!-- code: svc@abc1234 -->', // a pin, read by the code-reference scanner
    '<p>meta and style, as words</p>',
  ];
  for (const html of kept) assert.equal(clean(html), html);
});
