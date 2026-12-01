'use strict';
// Checks the French catalog (web/static/i18n-fr.js) against the sources:
//   * every T('literal', ...) in app.js, flasher.js and host.js is translated;
//   * every static text of index.html (text nodes and title / aria-label /
//     placeholder / alt attributes) is translated, except names and symbols;
//   * a translation keeps the {n} placeholders of its key and holds no
//     ASCII ' or " (it may land in an HTML attribute).
// Run: node --test scripts/i18n/   (part of scripts/test-js.sh)
// I18N_REPORT=1 prints the missing keys as a catalog fragment.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function catalog() {
  const win = { navigator: { languages: ['fr'] }, localStorage: { getItem: () => null } };
  win.window = win;
  const ctx = vm.createContext(win);
  vm.runInContext(read('web/static/i18n.js'), ctx);
  const cats = {};
  const add = win.EasyVNAi18n.add;
  win.EasyVNAi18n.add = (l, d) => { cats[l] = Object.assign(cats[l] || {}, d); add(l, d); };
  for (const f of fs.readdirSync(path.join(root, 'web/static')).filter((n) => /^i18n-fr[\w-]*\.js$/.test(n)).sort()) vm.runInContext(read('web/static/' + f), ctx);
  return { fr: cats.fr || {}, i18n: win.EasyVNAi18n };
}

// unquote a JS string literal body ('...', "..." or `...` without ${}).
function unq(q, body) {
  if (q === '`') return body.replace(/\\`/g, '`').replace(/\\\\/g, '\\').replace(/\\n/g, '\n');
  return JSON.parse('"' + body.replace(/\\'/g, "'").replace(/"/g, '\\"').replace(/\\\\"/g, '\\"') + '"');
}
function jsKeys(file) {
  const src = read(file);
  const keys = [];
  const re = /(?<![\w$.])T\(\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\$]|\\.|\$(?!\{))*)`)/g;
  let m;
  while ((m = re.exec(src))) {
    const q = m[1] !== undefined ? "'" : m[2] !== undefined ? '"' : '`';
    keys.push(unq(q, m[1] ?? m[2] ?? m[3]));
  }
  return keys;
}
const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n));
// Texts that need no translation: symbols, numbers, units, names.
const KEEP = /^(?:[\s\d.,:;+\-−–—·×/%()[\]<>|›‹←→↑↓✓✕✗…Ω°µ#=*?!'"&]*|EasyVNA Web|NanoVNA[\w\s/-]*|OPEN|SHORT|LOAD|DONE|SAVE|CAL \?|REF|S11|S21|SWR|MHz|GHz|kHz|dB|ps|mm|cm|pF|nH|LoRa|CSV|PDF|QR|USB|DFU|\.s\dp|github\.com\/[\w.\/-]+|[A-Z]?\d+[\w\s.]*)$/;
function htmlKeys(file) {
  let src = read(file).replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '');
  src = src.replace(/<head>[\s\S]*?<\/head>/i, '');
  const keys = new Set();
  const skip = /<[^>]*data-noi18n[^>]*>[\s\S]*?<\/[^>]+>/g;
  src = src.replace(skip, '');
  for (const m of src.matchAll(/\b(?:title|aria-label|placeholder|alt)="([^"]*)"/g)) keys.add(decode(m[1]).trim());
  for (const m of src.matchAll(/>([^<]+)</g)) keys.add(decode(m[1]).trim());
  return [...keys].filter((k) => k && !KEEP.test(k));
}

const { fr, i18n } = catalog();
const report = (missing) => {
  if (process.env.I18N_REPORT && missing.length) {
    console.log(missing.map((k) => `  ${JSON.stringify(k)}: '',`).join('\n'));
  }
};

for (const f of ['web/static/app.js', 'web/static/flasher.js', 'web/browser/host.js']) {
  test(`T() keys of ${f} are translated`, () => {
    const missing = [...new Set(jsKeys(f))].filter((k) => !Object.prototype.hasOwnProperty.call(fr, k));
    report(missing);
    assert.deepStrictEqual(missing, [], `${missing.length} untranslated`);
  });
}

test('static texts of index.html are translated', () => {
  const missing = htmlKeys('web/static/index.html').filter((k) => !Object.prototype.hasOwnProperty.call(fr, k));
  report(missing);
  assert.deepStrictEqual(missing, [], `${missing.length} untranslated`);
});

test('translations keep placeholders and have no ASCII quotes', () => {
  const bad = [];
  const ph = (s) => (s.match(/\{\d+\}/g) || []).sort().join();
  for (const [k, v] of Object.entries(fr)) {
    if (typeof v !== 'string' || !v.trim()) bad.push(`${k}: empty`);
    else if (ph(k) !== ph(v)) bad.push(`${k}: placeholders ${ph(k)} vs ${ph(v)}`);
    else if (/["']/.test(v.replace(/<[^>]*>/g, '')) && !/["']/.test(k.replace(/<[^>]*>/g, ''))) bad.push(`${k}: ASCII quote in ${v}`);
  }
  assert.deepStrictEqual(bad, []);
});

test('T formats placeholders', () => {
  assert.strictEqual(i18n.lang, 'fr');
  assert.strictEqual(i18n.t('No such text {0} {1}', 'a', 2), 'No such text a 2');
  assert.strictEqual(i18n.t('Language'), 'Langue');
});
