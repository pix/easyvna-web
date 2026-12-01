'use strict';
// EasyVNA Web translations. English is the source language: the English
// text itself is the key (gettext style), so a missing translation shows
// the English text, never a blank or a key name.
//
//   T('Open file')                       -> 'Ouvrir un fichier'
//   T('Cut {0} mm at {1} MHz', a, b)     -> positional placeholders
//
// T is global (window.T) and is used by app.js, flasher.js and host.js.
//
// The language is, in order: the viewer's choice saved in localStorage
// (selector in the header), else the browser's preferred languages
// (navigator.languages, i.e. Accept-Language), else English. Static text of
// index.html is translated by translateDOM (exact match of a text node or a
// title / aria-label / placeholder / alt attribute, whitespace kept).
// The language is sent to the Go app with every API call (X-EasyVNA-Lang
// header), which translates the texts it computes (warnings, advice,
// reports).
//
// Translation rules for the catalogs: never an ASCII ' or " inside a
// translation (the text may land in an HTML attribute): use ’ and « ».
(function (root) {
  const KEY = 'easyvna.lang';
  const LANGS = { en: 'English', fr: 'Français' };
  const cats = { en: {} };

  function saved() {
    try { const v = root.localStorage.getItem(KEY); return v && LANGS[v] ? v : ''; } catch { return ''; }
  }
  function fromBrowser() {
    const list = (root.navigator && (root.navigator.languages || [root.navigator.language])) || [];
    for (const l of list) {
      const p = String(l || '').toLowerCase().split('-')[0];
      if (LANGS[p]) return p;
    }
    return 'en';
  }
  const lang = saved() || fromBrowser();

  function fmt(s, args) {
    return args.length ? s.replace(/\{(\d+)\}/g, (m, i) => (i < args.length ? String(args[i]) : m)) : s;
  }
  function t(en, ...args) {
    const c = cats[lang];
    const s = c && Object.prototype.hasOwnProperty.call(c, en) ? c[en] : en;
    return fmt(s, args);
  }
  function add(l, dict) { cats[l] = Object.assign(cats[l] || {}, dict); }

  const ATTRS = ['title', 'aria-label', 'placeholder', 'alt'];
  const SKIP = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, CODE: 1, PRE: 1 };
  function tr(s) {
    const k = s.trim();
    if (!k) return s;
    const c = cats[lang];
    if (!c || !Object.prototype.hasOwnProperty.call(c, k)) return s;
    const i = s.indexOf(k);
    return s.slice(0, i) + c[k] + s.slice(i + k.length);
  }
  // translateDOM translates static text under el in place (idempotent).
  function translateDOM(el) {
    if (lang === 'en' || !el) return;
    const walk = (n) => {
      if (n.nodeType === 3) { const v = tr(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; return; }
      if (n.nodeType !== 1 || SKIP[n.nodeName] || n.hasAttribute('data-noi18n')) return;
      for (const a of ATTRS) {
        const v = n.getAttribute(a);
        if (v) { const w = tr(v); if (w !== v) n.setAttribute(a, w); }
      }
      for (let c = n.firstChild; c; c = c.nextSibling) walk(c);
    };
    walk(el);
  }
  // choose saves the viewer's choice ('' = follow the browser) and reloads.
  function choose(l) {
    try { if (l && LANGS[l]) root.localStorage.setItem(KEY, l); else root.localStorage.removeItem(KEY); } catch { /* private mode */ }
    root.location.reload();
  }
  // selector fills a <select>: Auto (browser language), then each language.
  function selector(sel) {
    if (!sel) return;
    const cur = saved();
    const auto = t('Auto ({0})', LANGS[fromBrowser()]);
    sel.innerHTML = '';
    sel.append(new Option(auto, ''));
    for (const [k, name] of Object.entries(LANGS)) sel.append(new Option(name, k));
    sel.value = cur;
    sel.addEventListener('change', () => choose(sel.value));
  }

  if (root.document && root.document.documentElement) root.document.documentElement.lang = lang;
  root.EasyVNAi18n = { lang, langs: LANGS, t, add, translateDOM, selector, choose };
  root.T = t;
  if (typeof module !== 'undefined' && module.exports) module.exports = root.EasyVNAi18n;
})(typeof window !== 'undefined' ? window : globalThis);
