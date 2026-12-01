'use strict';
// EasyVNA Web browser UI: vanilla JS + canvas, no external dependencies.

const $ = (id) => document.getElementById(id);
// Translations (i18n.js): T(englishText, ...args); LANG is 'en' or 'fr'.
const I18N = window.EasyVNAi18n || { lang: 'en', t: (s, ...a) => s.replace(/\{(\d+)\}/g, (m, i) => (i < a.length ? String(a[i]) : m)), translateDOM() {}, selector() {} };
const T = I18N.t, LANG = I18N.lang;
I18N.translateDOM(document.body);
I18N.selector($('langSel'));
const S = {
  state: null, res: null, ref: null, refKey: '', refName: '',
  cursorIdx: null, tab: 'smith', swrMaxUser: null, snapshots: [], lastCfgKey: '',
  hold: { version: -1, traces: {}, highlight: 0, lastCaptured: 0 },
  calOpen: false, trim: null, trimList: [], tone: null, cmpName: 'B', cmpAName: 'A',
};
// Set only in the single-file browser build (web/browser/host.js), where the
// app runs in WebAssembly inside the page: USB via Web Serial, reports as
// blob pages. Undefined when served by the easyvna-web program.
const HOST = window.EasyVNAHost || null;
const CUSTOM_SLOT = 2; // matches the EasyVNA firmware's CUSTOM slot (CUSTOM2: 3)
const CUSTOM_IDS = ['custom', 'custom2'], CUSTOM_NAMES = ['CUSTOM', 'CUSTOM2'];
const customIdx = (st) => (st.config.profile === 'custom2' ? 1 : 0); // the custom in use (or a new range: CUSTOM)
const LORA_TARGETS = [433.92e6, 869e6, 915e6];

// ---------- helpers ----------
const mhz = (f, d = 2) => (f / 1e6).toFixed(d);
const mhzR = (f) => String(+(f / 1e6).toFixed(3));
const sgn = (v, d = 1) => { const a = Math.abs(v).toFixed(d); return (Number(a) === 0 ? '' : v > 0 ? '+' : '−') + a; };
function fmtZ(r, x) {
  const big = (v) => Math.abs(v) >= 1e4 ? v.toExponential(1) : v.toFixed(1);
  return `${big(r)} ${x < 0 ? '−' : '+'} j${big(Math.abs(x))} Ω`;
}
function fmtLC(x, f) {
  const w = 2 * Math.PI * f;
  if (x > 0) { const l = x / w; return l >= 1e-6 ? (l * 1e6).toFixed(2) + ' µH' : (l * 1e9).toFixed(2) + ' nH'; }
  if (x < 0) { const c = -1 / (w * x); return c >= 1e-9 ? (c * 1e9).toFixed(2) + ' nF' : (c * 1e12).toFixed(2) + ' pF'; }
  return '—';
}
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function swrText(v) { return v >= 99 ? '>99' : v.toFixed(2); }
function mlFromSWR(s) { const g = (s - 1) / (s + 1); return g >= 1 ? 60 : -10 * Math.log10(1 - g * g); }
// The band SWR limit of the acceptance setting (2 by default): BAD from
// the limit on, GOOD below half its excess over 1:1 (1.5 for 2).
function lim() { const a = S.state && S.state.acceptance; return (a && a.limit) || 2; }
const goodLim = (l) => 1 + (l - 1) / 2;
const fmtL = (l) => (+l).toFixed(1);
const mhz2 = (hz) => (Math.round(hz / 1e4 + 1e-6) / 100).toFixed(2); // like the server: ± 4.35, not 4.34
const rlOf = (s) => 20 * Math.log10((s + 1) / (s - 1));
function grade(swr, l = lim()) { return swr <= 0 ? 'na' : swr < goodLim(l) ? 'good' : swr < l ? 'ok' : 'bad'; }
function resLim(r) { const b = r && r.summary && r.summary.bands && r.summary.bands[0]; return (b && b.limit) || lim(); }
const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

async function api(method, path, body) {
  const opt = { method, headers: { 'X-EasyVNA-Lang': LANG } };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(path, opt);
  const ct = r.headers.get('Content-Type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error((data && data.error) || r.statusText);
  return data;
}
let toastTimer;
function toast(msg, opts = {}) {
  const t = $('toast');
  $('toastText').textContent = msg;
  t.className = 'toast' + (opts.err ? ' err' : '');
  const u = $('toastUndo');
  u.hidden = !opts.undo;
  u.onclick = opts.undo ? async () => { t.hidden = true; await run(opts.undo); } : null;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, opts.undo ? 9000 : opts.err ? 7000 : 2800);
}
async function run(fn) { try { return await fn(); } catch (e) { toast(e.message, { err: true }); } }
function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } }

// ask shows what an action will do and resolves true on OK. fields (HTML,
// optional) adds inputs to the dialog: read them before the next ask.
function ask(title, text, ok = 'OK', fields = '') {
  return new Promise((resolve) => {
    $('askTitle').textContent = title; $('askText').textContent = text; $('askYes').textContent = ok;
    const f = $('askFields'); f.innerHTML = fields; f.hidden = !fields;
    const v = $('askView'); v.hidden = false;
    const first = fields && f.querySelector('input, select');
    (first || $('askYes')).focus();
    const done = (x) => { v.hidden = true; resolve(x); };
    $('askYes').onclick = () => done(true); $('askNo').onclick = () => done(false);
    f.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); done(true); } };
  });
}

// ---------- theme ----------
function applyTheme(t) { if (t) document.documentElement.dataset.theme = t; }
applyTheme(store('easyvna-theme'));
$('btnTheme').onclick = () => {
  const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  applyTheme(next); store('easyvna-theme', next); drawAll();
};
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', drawAll);

// ---------- server events ----------
function connectEvents() {
  const es = new EventSource('api/events?lang=' + LANG);
  es.addEventListener('state', (e) => { S.state = JSON.parse(e.data); renderState(); });
  es.addEventListener('sweep', (e) => { setResult(JSON.parse(e.data)); });
  es.addEventListener('snapshots', (e) => { S.snapshots = JSON.parse(e.data); renderSnaps(); });
  es.onerror = () => { showBanner(T('Lost connection to the EasyVNA Web server, retrying…')); };
  es.onopen = () => { showBanner(''); };
}
function showBanner(msg) { const b = $('banner'); b.textContent = msg; b.hidden = !msg; }

// ---------- state rendering ----------
const STEPS = ['open', 'short', 'load', 'done', 'save'];
const STEP_HELP = {
  open: T('Fit the OPEN standard at the end of the pigtail (where the antenna goes), then tap OPEN. OPEN starts a new calibration.'),
  short: T('Fit the SHORT, then tap SHORT.'),
  load: T('Fit the 50 Ω LOAD, then tap LOAD.'),
  done: T('Tap DONE to compute and apply the correction.'),
  save: T('Tap SAVE to keep it for this profile.'),
};
function currentProfile() {
  const st = S.state; if (!st) return null;
  return st.profiles.find((p) => p.id === st.config.profile) || null;
}

function renderState() {
  const st = S.state; if (!st) return;
  const pill = $('devpill');
  pill.classList.toggle('on', st.connected);
  if (st.connected && st.info) {
    const easy = st.info.fork && /easyvna|pix/i.test(st.info.fork);
    $('devtext').textContent = `${st.info.model} · fw ${st.info.version}${easy ? ' · EasyVNA' : ''}${st.info.experimental ? ' · ' + T('EXPERIMENTAL') : ''}${st.info.mock ? ' · ' + T('SIMULATED') : ''}`;
  } else $('devtext').textContent = T('not connected');
  pill.title = st.info ? T('{0}, {1} points/scan', st.info.port, st.info.maxPoints) + (st.info.fork ? T(', fork: {0}', st.info.fork) : '') : (st.error || '');
  $('ropill').hidden = !st.readOnly;
  const cal = st.cal.status, cp = $('calpill');
  cp.className = 'pill ' + (!st.connected || !cal.known ? '' : cal.applied ? 'calon' : 'caloff');
  cp.textContent = !st.connected ? 'CAL –' : !cal.known ? 'CAL ?' : cal.applied ? 'CAL ON' : 'CAL OFF';
  cp.title = T('Firmware reports: {0}', cal.raw || T('(nothing)'));
  showBanner(!st.connected && st.error ? T('Device: {0}', st.error) : '');
  const cb = $('btnConnect');
  if (cb.dataset.idle == null) cb.dataset.idle = cb.textContent; // "Connect" (browser) or "Reconnect"
  cb.textContent = st.connected ? T('Disconnect') : cb.dataset.idle;
  cb.title = st.connected ? T('Release the NanoVNA: while EasyVNA Web is connected, its own screen is paused and its menus are slow')
    : (HOST ? T('Choose the NanoVNA (USB) and connect') : T('Connect to the NanoVNA'));

  renderProfiles(); renderCal(); renderTiles(); renderAdvanced(); renderDevice(); renderMeasureBar();
  if (!$('setupView').hidden) renderSetup();
  $('tabS21').hidden = !st.config.s21;
  if (!st.config.s21 && S.tab === 's21') selectTab('smith');
  const key = st.config.profile + st.config.start + st.config.stop;
  if (key !== S.lastCfgKey && !st.tune.active) { S.lastCfgKey = key; S.swrMaxUser = null; }
  syncRef();
  if (!$('tuneView').hidden) renderTune();
  if (!st.tune.active && !$('tuneView').hidden && Date.now() - (S.tuneOpenedAt || 0) > 2000) closeTuneUI();
  if (!$('cmpView').hidden) renderCompare();
  if (bview() && S.batch) { if (st.batch.active !== S.batch.id) run(() => (st.batch.active ? loadBatch(st.batch.active) : (S.batch = null, renderBatchHome()))); else updateBatchLive(); }
  updateScaleButtons();
}

function renderProfiles() {
  const st = S.state, box = $('profiles');
  box.innerHTML = '';
  for (const p of st.profiles) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'profile';
    b.setAttribute('aria-pressed', String(st.config.profile === p.id));
    const meta = st.cal.settings.slots && st.cal.settings.slots[p.calSlot];
    const dp = st.deviceProfiles && st.deviceProfiles.profiles.find((d) => d.name === p.id);
    const saved = dp ? dp.cal : !!(meta && meta.start === p.start && meta.stop === p.stop);
    const big = p.identify ? esc(p.label) : `${esc(p.label)}<small>MHz</small>`;
    b.innerHTML = `<span class="big">${big}</span><span class="sub">${esc(p.sub)}</span>
      <span class="calnote ${saved ? 'ok' : ''}">${saved ? T('✓ calibrated') : T('not calibrated yet')}</span>`;
    b.onclick = () => selectProfile(p.id);
    box.appendChild(b);
  }
  for (const n of [0, 1]) {
    const sv = savedCustom(st, n), cb = document.createElement('button');
    cb.type = 'button'; cb.className = 'profile'; cb.id = n ? 'custom2Card' : 'customCard';
    cb.setAttribute('aria-pressed', String(!currentProfile() && customIdx(st) === n));
    cb.innerHTML = `<span class="big">${n ? 'Custom 2' : 'Custom'}</span><span class="sub">${sv ? `${mhzR(sv.start)}–${mhzR(sv.stop)} MHz` : T('your own range')}</span>
      <span class="calnote ${sv ? 'ok' : ''}">${sv ? T('✓ calibrated') + (sv.points > 1 ? ' · ' + sv.points + ' pts' : '') : T('nothing saved yet')}</span>`;
    cb.onclick = () => customPanel(n);
    box.appendChild(cb);
  }
}
async function selectProfile(id) {
  await run(async () => {
    const r = await api('POST', 'api/profile', { id });
    if (r.message) toast(r.message);
    S.hold.key = '';
    if (!r.state.continuous && r.state.connected) await api('POST', 'api/sweep');
  });
}

// ---------- calibration strip ----------
// A calibration is valid over its own range and points only: it belongs to the
// slot of the profile with exactly that sweep, else to CUSTOM.
// The name of a calibration slot: the profile that owns it, CUSTOM, or "slot N" (free)
function slotName(st, n) {
  const p = st.profiles.find((q) => q.calSlot === n);
  return p ? p.label : n === CUSTOM_SLOT ? 'CUSTOM' : n === CUSTOM_SLOT + 1 ? 'CUSTOM2' : T('slot {0}', n);
}
function calSlotFor(st) {
  const c = st.config;
  const p = st.profiles.find((q) => Math.abs(q.start - c.start) < 1 && Math.abs(q.stop - c.stop) < 1 && q.points === c.points);
  return p ? p.calSlot : CUSTOM_SLOT + customIdx(st);
}
// The saved range of custom n (0: CUSTOM, 1: CUSTOM2): the device's custom profile, or this
// app's slot record (stock firmware, or a firmware without CUSTOM2), null: none
function savedCustom(st, n = customIdx(st)) {
  const dc = st.deviceProfiles && st.deviceProfiles[CUSTOM_IDS[n]];
  const meta = st.cal.settings.slots && st.cal.settings.slots[CUSTOM_SLOT + n];
  return dc ? (dc.cal ? dc : null) : (meta || null);
}
// Before OPEN on a custom range: the range and points to calibrate, the saved
// custom range offered when it differs. false: cancelled.
// opts.change: CUSTOM > Change range (starts from the saved range, only sets it)
async function askCustomRange(opts = {}) {
  const st = S.state, n = opts.n === undefined ? customIdx(st) : opts.n, sv = savedCustom(st, n), name = CUSTOM_NAMES[n];
  const c = opts.change && sv ? { start: sv.start, stop: sv.stop, points: sv.points > 1 ? sv.points : st.config.points } : st.config;
  const differs = !opts.change && !!sv && (Math.abs(sv.start - c.start) >= 1 || Math.abs(sv.stop - c.stop) >= 1 || (sv.points > 1 && sv.points !== c.points));
  const choices = [...new Set([...(st.pointChoices || []), c.points, ...(sv && sv.points > 1 ? [sv.points] : [])])].sort((a, b) => a - b);
  const f = `<label class="stepsub">${T('Start, MHz')} <input id="ccStart" type="number" step="0.001" min="0" inputmode="decimal" value="${mhzR(c.start)}"></label>
    <label class="stepsub">${T('Stop, MHz')} <input id="ccStop" type="number" step="0.001" min="0" inputmode="decimal" value="${mhzR(c.stop)}"></label>
    <label class="stepsub">${T('Points')} <select id="ccPts">${choices.map((n) => `<option value="${n}" ${n === c.points ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    ${differs ? `<p class="stepsub">${T('Saved {0} calibration: {1}–{2} MHz{3}.', name, mhzR(sv.start), mhzR(sv.stop), sv.points > 1 ? T(', {0} points', sv.points) : '')} <button type="button" id="ccSaved">${T('Use this range')}</button></p>` : ''}`;
  const text = opts.change ? T('The {0} range to sweep and calibrate next (OPEN → SHORT → LOAD → DONE → SAVE, saved as {0}).', name)
    : T('The calibration is valid only over this range and these points.') + ' ' +
    (differs ? T('It is saved as {0}, replacing the saved {0} calibration, which covers another range.', name) : (sv ? T('It is saved as {0}, replacing the saved one.', name) : T('It is saved as {0}.', name))) +
    (st.cal.status.applied ? ' ' + T('OPEN resets the calibration in the NanoVNA\'s memory.') : '');
  const pr = ask(opts.change ? T('{0} range', name) : T('Calibrate a custom range'), text, opts.change ? T('Set range') : T('Measure OPEN'), f);
  if (differs) $('ccSaved').onclick = () => {
    $('ccStart').value = mhzR(sv.start); $('ccStop').value = mhzR(sv.stop);
    if (sv.points > 1) $('ccPts').value = String(sv.points);
  };
  if (!(await pr)) return false;
  const start = Math.round(parseFloat(String($('ccStart').value).replace(',', '.')) * 1e6);
  const stop = Math.round(parseFloat(String($('ccStop').value).replace(',', '.')) * 1e6);
  const points = Number($('ccPts').value);
  if (!(start > 0 && stop > start)) throw new Error(T('give a start below the stop'));
  const cur = S.state.config;
  if (start !== cur.start || stop !== cur.stop || points !== cur.points || cur.profile !== CUSTOM_IDS[n]) {
    await api('POST', 'api/config', { start, stop, points, profile: CUSTOM_IDS[n] });
  }
  return true;
}

// A choice dialog: the ask overlay with one button per choice ({key, label, primary, disabled});
// resolves to the key, null when cancelled.
function askChoice(title, text, choices) {
  return new Promise((resolve) => {
    $('askTitle').textContent = title; $('askText').textContent = text;
    const f = $('askFields'); f.innerHTML = ''; f.hidden = true;
    const box = document.querySelector('#askView .askbtns'), yes = $('askYes');
    yes.hidden = true;
    const btns = choices.map((c) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = c.primary ? 'primary' : ''; b.textContent = c.label; b.disabled = !!c.disabled;
      b.dataset.choice = c.key;
      box.appendChild(b);
      return b;
    });
    const v = $('askView'); v.hidden = false;
    const done = (x) => { v.hidden = true; btns.forEach((b) => b.remove()); yes.hidden = false; resolve(x); };
    btns.forEach((b, i) => { b.onclick = () => done(choices[i].key); });
    $('askNo').onclick = () => done(null);
    (btns.find((b) => !b.disabled) || $('askNo')).focus();
  });
}

// The CUSTOM card: the saved CUSTOM range, use it, change it, or calibrate it again
// The CUSTOM / CUSTOM2 card (n = 0 / 1): its saved range, use it, change it, or calibrate it again
async function customPanel(n = 0) {
  const st = S.state, sv = savedCustom(st, n), name = CUSTOM_NAMES[n], id = CUSTOM_IDS[n];
  const text = sv ? T('Saved {0} range: {1}–{2} MHz{3}, saved with its calibration.', name, mhzR(sv.start), mhzR(sv.stop), sv.points > 1 ? T(', {0} points', sv.points) : '')
    : T('No {0} range saved yet: set one, then calibrate it (OPEN → SAVE).', name);
  const k = await askChoice(name, text, [
    { key: 'use', label: T('Use it'), primary: true, disabled: !sv },
    { key: 'change', label: sv ? T('Change range…') : T('Set range…'), primary: !sv },
    { key: 'recal', label: T('Recalibrate'), disabled: !sv },
  ]);
  if (!k) return;
  await run(async () => {
    if (k === 'use') { await selectProfile(id); return; }
    if (k === 'change') {
      if (!(await askCustomRange({ change: true, n }))) return;
      if (!S.state.continuous && S.state.connected) await api('POST', 'api/sweep');   // results of the new range, not the old one
    }
    else await selectProfile(id);
    const c = S.state.config;
    S.customOk = `${c.start}/${c.stop}/${c.points}`;          // range just confirmed: OPEN does not ask again
    S.calOpen = true; renderCal();
    $('calstrip').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    toast(k === 'change' ? T('{0} range set: now calibrate it, OPEN → SAVE', name) : T('Calibrate {0}: OPEN → SAVE', name));
  });
}

function renderCal() {
  const st = S.state, c = st.cal, cfg = st.config, p = currentProfile();
  const name = p ? T('the {0} profile', p.identify ? p.label : p.label + ' MHz')
    : T('the {0} range {1}–{2} MHz ({3} points)', customIdx(st) ? 'CUSTOM2' : 'custom', mhzR(cfg.start), mhzR(cfg.stop), cfg.points);
  const a = c.active;
  const good = st.connected && a && c.matches && c.status.applied;
  const flow = c.flow || { steps: {} };
  const flowCurrent = flow.profile === cfg.profile && flow.start === cfg.start && flow.stop === cfg.stop && (!flow.points || flow.points === cfg.points);
  const steps = flowCurrent ? flow.steps || {} : {};
  const inFlow = Object.keys(steps).length > 0 && steps.save !== 'done';
  const open = !st.readOnly && st.connected && (S.calOpen || !good || inFlow);
  const strip = $('calstrip');
  strip.classList.toggle('ok', !!good);
  strip.classList.toggle('need', st.connected && !good && !st.readOnly);
  let sum;
  if (!st.connected) sum = `<span class="muted">${T('Calibration: connect a NanoVNA.')}</span>`;
  else if (good) sum = `<b style="color:var(--good-ink)">${T('✓ Calibrated')}</b> ${T('for {0}', esc(name))} <span class="muted">(${esc(a.source)}, ${mhzR(a.start)}–${mhzR(a.stop)} MHz)</span>`;
  else if (a) sum = `<b style="color:var(--warn-ink)">${T('! Calibrate {0}', esc(name))}</b>${T(': the active calibration is for {0}–{1} MHz. Each profile needs its own.', mhzR(a.start), mhzR(a.stop))}`;
  else sum = c.status.applied ? `<b style="color:var(--warn-ink)">${T('! Calibration range unknown')}</b> ${T('(loaded by the firmware). Calibrate {0} to be sure.', esc(name))}`
    : `<b style="color:var(--bad-ink)">${T('! Not calibrated')}</b>. ${T('Calibrate {0}.', esc(name))}`;
  if (st.readOnly) sum += ` <span class="muted">· ${T('read-only: calibration disabled')}</span>`;
  if (st.connected && st.info && st.info.hostCal) sum += ` <span class="muted">· ${T('this NanoVNA sends raw data: EasyVNA Web calibrates it and keeps each SAVE in its data folder')}</span>`;
  $('calsummary').innerHTML = sum;
  const tg = $('btnCalToggle');
  tg.hidden = !good || st.readOnly || inFlow;
  tg.textContent = S.calOpen ? T('Hide') : T('Recalibrate');
  $('calbody').hidden = !open;

  const busy = !!st.busy;
  const next = STEPS.find((s) => steps[s] !== 'done');
  for (const btn of document.querySelectorAll('.calstep')) {
    const s = btn.dataset.step;
    btn.classList.remove('done', 'error', 'running', 'next');
    if (steps[s]) btn.classList.add(steps[s]);
    if (s === next && !steps[s]) btn.classList.add('next');
    btn.disabled = busy || !st.connected ||
      (s === 'done' && !(steps.open === 'done' && steps.short === 'done' && steps.load === 'done')) ||
      (s === 'save' && steps.done !== 'done' && !(c.active && c.matches));
  }
  const sel = $('slotSel'), n = (st.info && st.info.calSlots) || 7;
  const names = Array.from({ length: n }, (_, i) => slotName(st, i));
  if ([...sel.options].map((o) => o.text).join() !== names.join()) { sel.innerHTML = ''; names.forEach((t, i) => sel.add(new Option(t, String(i)))); }
  if (document.activeElement !== sel) sel.value = String(calSlotFor(st));
  $('slotlbl').textContent = '→ ' + slotName(st, Number(sel.value));
  $('btnRecall').disabled = busy || !st.connected;
  $('autoRecall').checked = !!c.settings.autoRecall;
  let msg;
  const running = Object.keys(steps).find((k) => steps[k] === 'running');
  if (running) msg = T('Measuring {0}…', running.toUpperCase());
  else if (flowCurrent && flow.message && flow.failed) msg = `<span class="bad">${esc(flow.message)}</span>`;
  else if (next) msg = (flowCurrent && flow.message ? esc(flow.message) + '. ' : '') + STEP_HELP[next];
  else msg = T('Calibration complete and saved.');
  $('calmsg').innerHTML = msg + ` <span class="muted small">${T('Firmware: {0}', esc(c.status.raw || T('no cal data')))}</span>`;
}
$('btnCalToggle').onclick = () => { S.calOpen = !S.calOpen; renderCal(); };
for (const btn of document.querySelectorAll('.calstep')) {
  btn.onclick = () => run(async () => {
    const s = btn.dataset.step;
    if (s === 'save') {
      const slot = $('slotSel').value, name = slotName(S.state, Number(slot));
      const dp = S.state.deviceProfiles;
      const hc = S.state.info && S.state.info.hostCal;
      if (!(await ask(T('Save as {0}?', name), hc ? T('This replaces the {0} calibration EasyVNA Web keeps for this NanoVNA (in {1}; the device itself stores none).', name, HOST ? T('this browser') : T('the data folder'))
        : T('This replaces the {0} calibration stored on the NanoVNA{1}. It cannot be undone from here.', name, dp ? ' ' + T('(the device\'s {0} profile will load it)', name) : ''), T('Save as {0}', name)))) return;
      await api('POST', 'api/cal/save', { slot: Number(slot) });
      toast(T('Calibration saved as {0}', name)); S.calOpen = false;
      return;
    }
    if (s === 'open' && S.state.tune.active) toast(T('TUNE closed: the calibration is for the profile range'));
    const cc = S.state.config;
    if (s === 'open' && !currentProfile() && S.customOk !== `${cc.start}/${cc.stop}/${cc.points}`) {
      if (!(await askCustomRange())) return;
    } else if (s === 'open' && S.state.cal.status.applied &&
        !(await ask(T('Start a new calibration?'), S.state.info && S.state.info.hostCal ? T('OPEN starts a new calibration (the saved slots are untouched until you tap SAVE).')
          : T('OPEN resets the calibration in the NanoVNA\'s memory (the saved slots are untouched until you tap SAVE).'), T('Reset and measure OPEN')))) return;
    await api('POST', 'api/cal/step/' + s, s === 'open' ? { fresh: true } : {});
    if (s === 'done' && S.state && !S.state.continuous) await api('POST', 'api/sweep');
  });
}
$('slotSel').onchange = () => run(async () => {
  const p = currentProfile();
  $('slotlbl').textContent = '→ ' + slotName(S.state, Number($('slotSel').value));
  if (p) await api('PUT', `api/profiles/${encodeURIComponent(p.id)}/slot`, { slot: Number($('slotSel').value) });
});
$('btnRecall').onclick = () => run(async () => {
  const slot = $('slotSel').value, name = slotName(S.state, Number(slot));
  if (!(await ask(T('Load the saved {0} calibration?', name), T('Loads it into the NanoVNA (replaces the calibration in use, nothing is saved).'), T('Load')))) return;
  await api('POST', 'api/cal/recall', { slot: Number(slot) });
  toast(T('Loaded the saved {0} calibration', name));
});
$('autoRecall').onchange = () => run(() => api('POST', 'api/settings', { autoRecall: $('autoRecall').checked }));

// ---------- action tiles ----------
function tile(id, title, sub, cls) {
  const t = $(id);
  t.querySelector('b').innerHTML = title;
  t.querySelector('span').textContent = sub;
  t.classList.remove('on', 'set');
  if (cls) t.classList.add(cls);
}
const posN = (n) => (n === 1 ? T('{0} position', n) : T('{0} positions', n));
function renderTiles() {
  const st = S.state, prof = st.config.profile;
  $('aSweep').disabled = !!st.busy;
  tile('aLive', '<i class="led"></i>' + T('LIVE'), st.continuous ? T('sweeping · tap to stop') : T('off · tap to start'), st.continuous ? 'on' : '');
  $('aLive').setAttribute('aria-pressed', String(st.continuous));
  const tgt = defaultTarget();
  tile('aTune', T('TUNE'), st.tune.active ? T('open · {0} MHz', mhzR(st.tune.target)) : tgt ? T('to {0} MHz', mhzR(tgt)) : T('trim to target'), st.tune.active ? 'on' : '');
  const ref = st.refs[prof];
  let refSub = S.res && S.res.source ? T('tap: use this file as REF') : T('tap: store this trace');
  if (ref) {
    const d = S.res && S.res.ref;
    refSub = (ref.file ? T('from {0}', ref.file) : T('set {0}', hhmm(ref.time))) + (d && d.df != null ? ' · ' + T('Δf {0} MHz', sgn(d.df / 1e6, 2)) : '') + ' · ' + T('tap: replace');
  }
  tile('aRef', ref ? 'REF ✓' : 'REF', refSub, ref ? 'set' : '');
  $('aRefClear').hidden = !ref;
  const hv = st.hold, hl = S.res && S.res.hold;
  let hsub = T('stable positions · off');
  if (hv.on) {
    if (!hl) hsub = T('on · waiting for a sweep');
    else if (hl.status === 'moving') hsub = T('moving… · {0}', posN(hl.positions));
    else if (hl.status === 'settling' || hl.status === 'waiting') hsub = T('settling {0}/{1} · keep still', hl.run, hl.need);
    else hsub = posN(hl.positions) + (hl.positions > 1 ? ' · ' + T('Δres {0} MHz', (hl.resSpread / 1e6).toFixed(1)) : '');
  }
  tile('aHold', T('HOLD'), hsub, hv.on ? 'on' : '');
  $('aHold').setAttribute('aria-pressed', String(hv.on));
  renderHoldPanel();
  const avg = st.config.avg || 1;
  tile('aAvg', T('AVG ×{0}', avg), avg > 1 ? T('averaging {0} · tap: ×{1}', avg, nextAvg(avg)) : T('off · tap: ×2'), avg > 1 ? 'on' : '');
  const c = st.compare;
  tile('aCompare', T('COMPARE'), c.hasA ? T('A: {0} · {1} tested', c.aName, Math.max(0, c.leaderboard.length - 1)) : T('S21 A vs B'), c.active ? 'on' : c.hasA ? 'set' : '');
  const hi = S.hist;
  const drift = hi && hi.drift && hi.drift.warnings.some((w) => w.level !== 'info');
  tile('aHist', drift ? T('HISTORY ⚠') : T('HISTORY'), hi && hi.history.length ? `${hi.name} · ${hi.history.length === 1 ? T('{0} log', hi.history.length) : T('{0} logs', hi.history.length)}${drift ? ' · ' + T('drift') : ''}` : T('log & drift'), drift ? 'set' : '');
  const bs = st.batch;
  tile('aBatch', T('BATCH'), bs.active ? `${bs.name} · ${T('{0} captured', bs.n)}${bs.auto ? ' · ' + T('auto') : ''}` : T('test a lot'), bs.auto ? 'on' : bs.active ? 'set' : '');
  tile('aReport', T('REPORT'), st.reportChoices.length ? (st.reportChoices.length > 1 ? T('{0} profile sweeps ready', st.reportChoices.length) : T('{0} profile sweep ready', st.reportChoices.length)) : T('sweep first'), '');
  const hint = $('hint');
  hint.innerHTML = ref
    ? T('<b>Detuning test:</b> REF in free air, then hold the antenna or put it in its enclosure and read <b>Δf</b> below.')
    : T('<b>Tip:</b> REF stores this trace as a dashed overlay. Use it before/after a trim, or for a detuning test (free air → hand/enclosure).');
}
const AVGS = [1, 2, 4, 8, 16];
const nextAvg = (n) => AVGS[(AVGS.indexOf(n) + 1) % AVGS.length];
$('aSweep').onclick = () => run(() => api('POST', 'api/sweep'));
$('aLive').onclick = () => run(() => api('POST', 'api/continuous', { on: !(S.state && S.state.continuous) }));
$('aAvg').onclick = () => run(() => api('POST', 'api/avg', { n: nextAvg((S.state && S.state.config.avg) || 1) }));
$('aHold').onclick = () => run(async () => {
  const on = !S.state.hold.on;
  if (!on && S.state.hold.positions > 0 &&
      !(await ask(T('Turn HOLD off?'), T('The {0} captured position(s) are discarded.', S.state.hold.positions), T('Turn off')))) return;
  const r = await api('POST', 'api/hold', { on });
  S.hold.highlight = 0; S.hold.traces = {};
  toast(r.message);
  if (on && !r.state.continuous) await api('POST', 'api/continuous', { on: true });
});
$('aRef').onclick = () => run(async () => {
  const r = await api('POST', 'api/ref');
  toast(r.message, { undo: async () => { await api('POST', 'api/ref/undo'); toast(T('REF restored')); } });
});
$('aRefClear').onclick = () => run(async () => {
  await api('DELETE', 'api/ref');
  toast(T('REF cleared'), { undo: async () => { await api('POST', 'api/ref/undo'); toast(T('REF restored')); } });
});
$('aTune').onclick = () => openTune();
$('aCompare').onclick = () => openCompare();
$('aReport').onclick = () => openReport();
$('btnConnect').onclick = () => run(async () => {
  if (S.state && S.state.connected) { // release the NanoVNA: its own sweep and menus come back
    await api('POST', 'api/disconnect'); toast(T('Disconnected: the NanoVNA runs on its own again'));
    return;
  }
  if (HOST) await HOST.beforeConnect(); // Web Serial: pick the port while the click still counts
  await api('POST', 'api/connect'); toast(T('Connected'));
});

// REF overlay follows the current profile's stored REF.
async function syncRef() {
  const st = S.state, ref = st.refs[st.config.profile];
  const key = ref ? st.config.profile + ref.time : '';
  if (key === S.refKey) return;
  S.refKey = key;
  if (!ref) { S.ref = null; S.refName = ''; drawAll(); return; }
  try { S.ref = normalize(await api('GET', 'api/ref?profile=' + encodeURIComponent(st.config.profile))); S.refName = 'REF ' + (ref.file || hhmm(ref.time)); } catch { S.ref = null; }
  drawAll();
}

// ---------- HOLD: stable positions (motion-rejecting envelope, server side) ----------
function onHoldResult(r) {
  const h = r.hold; if (!h) return;
  if (h.captured && h.captured !== S.hold.lastCaptured) {
    S.hold.lastCaptured = h.captured;
    toast(T('position {0} captured', h.captured) + (h.positions > 1 ? ' · ' + T('resonance spread {0} MHz', (h.resSpread / 1e6).toFixed(1)) : ''));
  }
  if (h.version !== S.hold.version) {
    S.hold.version = h.version;
    if (S.hold.highlight && !h.list.some((p) => p.id === S.hold.highlight)) S.hold.highlight = 0;
    if (S.hold.highlight) loadHoldTraces();
  }
}
async function loadHoldTraces() {
  try {
    const r = await api('GET', 'api/hold');
    S.hold.traces = {}; for (const p of r.positions) S.hold.traces[p.id] = p.swr;
  } catch { S.hold.traces = {}; }
  drawAll();
}
function renderHoldPanel() {
  const st = S.state, box = $('holdPanel');
  box.hidden = !st.hold.on;
  if (box.hidden) return;
  const h = S.res && S.res.hold;
  const n = h ? h.positions : 0;
  const status = !h ? T('waiting for a sweep') : h.status === 'moving' ? T('<b class="mv">moving…</b> (sweep rejected)')
    : h.status === 'settling' || h.status === 'waiting' ? T('settling {0}/{1}: keep it still', h.run, h.need)
    : h.status === 'captured' ? `<b class="ok">${T('position {0} captured', h.captured)}</b>`
    : h.status === 'duplicate' ? T('steady, same as position {0}', h.sameAs) : h.status === 'full' ? T('position list full: clear some')
    : T('steady at position {0}: now bend or move it to the next position', h.sameAs || n);
  const key = JSON.stringify([h && h.version, n, S.hold.highlight, st.hold.n, st.hold.sensitivity]);
  if (key === S.hold.panelKey && $('holdStatus')) { $('holdStatus').innerHTML = status; return; }
  S.hold.panelKey = key;
  const seg = (key, vals, cur) => vals.map((v) => `<button type="button" data-${key}="${v}" aria-pressed="${String(v) === String(cur)}">${{ low: T('low'), normal: T('normal'), high: T('high') }[v] || v}</button>`).join('');
  const chips = h && h.list.length ? h.list.map((p) => `<span class="pchip ${S.hold.highlight === p.id ? 'hl' : ''}" data-id="${p.id}">
      <button type="button" class="pmain" data-id="${p.id}" title="${T('Highlight on the plot')}">#${p.id} <b>${mhz(p.resFreq)}</b>${p.bandWorst ? ` · ${T('worst {0}', swrText(p.bandWorst))}` : ` · ${T('SWR {0}', swrText(p.minSWR))}`}</button>
      <button type="button" class="px" data-rm="${p.id}" aria-label="${T('Remove position {0}', p.id)}">×</button></span>`).join('') : `<span class="muted">${T('No positions yet.')}</span>`;
  box.innerHTML = `<div class="holdgrid">
    <div class="hstat"><div class="tl">${T('Positions')}</div><div class="hv">${n}</div></div>
    <div class="hstat"><div class="tl">${T('Resonance spread')}</div><div class="hv">${n > 1 ? (h.resSpread / 1e6).toFixed(1) + '<small> MHz</small>' : '–'}</div>
      <div class="small muted">${n ? `${mhz(h.resMin)}–${mhz(h.resMax)} MHz` : ''}</div></div>
    <div class="hstat ${n && h.worstBand ? grade(h.worstBand) : ''}"><div class="tl">${T('Worst in-band SWR')}</div><div class="hv">${n && h.worstBand ? swrText(h.worstBand) : '–'}</div>
      <div class="small muted">${n && h.worstBandId ? T('position #{0}', h.worstBandId) : ''}</div></div>
    <div class="hctl"><div class="hstatus" id="holdStatus">${status}</div>
      <div class="row small">${T('steady sweeps')} <span class="seg" id="holdN">${seg('n', [2, 3, 4, 5], st.hold.n)}</span>
      ${T('motion')} <span class="seg" id="holdSens">${seg('s', ['low', 'normal', 'high'], st.hold.sensitivity)}</span>
      <button type="button" class="ghost small" id="holdClear" ${n ? '' : 'disabled'}>${T('Clear')}</button></div></div>
  </div>
  <div class="pchips">${chips}</div>
  <div class="small muted">${T('Bend or move the antenna, hold it still for a moment, repeat. Only steady positions count. Sweeps taken while it moves are rejected.')}</div>`;
  for (const b of box.querySelectorAll('[data-n]')) b.onclick = () => run(() => api('POST', 'api/hold', { n: Number(b.dataset.n) }));
  for (const b of box.querySelectorAll('[data-s]')) b.onclick = () => run(() => api('POST', 'api/hold', { sensitivity: b.dataset.s }));
  for (const b of box.querySelectorAll('.pmain')) b.onclick = () => { const id = Number(b.dataset.id); S.hold.highlight = S.hold.highlight === id ? 0 : id; if (S.hold.highlight && !S.hold.traces[id]) loadHoldTraces(); renderHoldPanel(); drawAll(); };
  for (const b of box.querySelectorAll('[data-rm]')) b.onclick = () => run(async () => {
    const r = await api('POST', 'api/hold', { remove: Number(b.dataset.rm) });
    toast(r.message, { undo: async () => { await api('POST', 'api/hold', { undo: true }); } });
  });
  const cl = $('holdClear');
  if (cl) cl.onclick = () => run(async () => {
    const r = await api('POST', 'api/hold', { clear: true });
    toast(r.message, { undo: async () => { await api('POST', 'api/hold', { undo: true }); } });
  });
}

// ---------- advanced ----------
function renderAdvanced() {
  const st = S.state, cfg = st.config;
  const src = savedCustom(st, 0);
  const cb = $('btnCustom');
  cb.hidden = !src;
  if (src) cb.textContent = T('Load the saved CUSTOM range {0}–{1} MHz', mhzR(src.start), mhzR(src.stop));
  if ($('advForm').contains(document.activeElement) || st.tune.active) return;
  $('advStart').value = String(cfg.start / 1e6);
  $('advStop').value = String(cfg.stop / 1e6);
  const ps = $('advPoints');
  if (!ps.options.length) for (const n of st.pointChoices) ps.add(new Option(String(n), String(n)));
  if (![...ps.options].some((o) => o.value === String(cfg.points))) ps.add(new Option(String(cfg.points), String(cfg.points)));
  ps.value = String(cfg.points);
  $('advS21').checked = cfg.s21;
  updatePe();
}
function peDelayPs() {
  const len = parseFloat($('peLen').value) || 0, vf = parseFloat($('peVF').value) || 1;
  return len / 100 / (vf * 299792458) * 1e12;
}
function updatePe() { $('pePs').textContent = T('= {0} ps one-way (active: {1} ps)', peDelayPs().toFixed(1), S.state ? S.state.config.portExtPs.toFixed(1) : 0); }
$('btnCustom').onclick = () => selectProfile('custom');
$('peLen').oninput = updatePe; $('peVF').oninput = updatePe;
$('advForm').onsubmit = (e) => {
  e.preventDefault();
  run(async () => {
    await api('POST', 'api/config', {
      start: Math.round(parseFloat($('advStart').value) * 1e6), stop: Math.round(parseFloat($('advStop').value) * 1e6),
      points: Number($('advPoints').value), s21: $('advS21').checked, portExtPs: peDelayPs(),
    });
    document.activeElement.blur();
    toast(T('Sweep settings applied'));
    if (S.state && !S.state.continuous && S.state.connected) await api('POST', 'api/sweep');
  });
};

function renderDevice() {
  const st = S.state, cal = st.cal.status;
  const mb = $('mockbox');
  mb.hidden = !(st.mockScenarios && st.mockScenarios.length);
  if (!mb.hidden) {
    const box = $('mockBtns');
    if (box.childElementCount !== st.mockScenarios.length) {
      box.innerHTML = '';
      for (const n of st.mockScenarios) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'ghost small'; b.textContent = n; b.dataset.n = n;
        b.onclick = () => run(async () => { await api('POST', 'api/mock/antenna', { name: n }); if (!S.state.continuous) await api('POST', 'api/sweep'); });
        box.appendChild(b);
      }
    }
    for (const b of box.children) b.setAttribute('aria-pressed', String(b.dataset.n === st.mockAntenna));
  }
  $('devinfo').textContent = st.info
    ? [T('Driver: {0}', st.info.driver) + (st.info.experimental ? ' ' + T('(EXPERIMENTAL: written from the protocol description, not tested on real hardware)') : ''),
       st.info.hostCal ? T('Calibration: done by EasyVNA Web (the device sends uncalibrated data); saved slots are kept in the data folder') : '',
       T('Port: {0}', st.info.port), T('Max points per scan: {0}', st.info.maxPoints),
       T('Calibration slots: {0}', st.info.calSlots), T('Firmware cal status: {0}', cal.raw || T('(none)')),
       st.info.fork ? T('Fork: {0}', st.info.fork) : '', st.readOnly ? T('READ-ONLY mode: cal/save/recall/profile switching disabled') : '',
       st.deviceProfiles ? T('Device profiles (firmware `profile`):') + '\n' + [...st.deviceProfiles.profiles, ...(st.deviceProfiles.custom ? [st.deviceProfiles.custom] : [])]
         .map((d) => '  ' + T('{0} {1}–{2} MHz, {3} pts, slot {4}', d.name.padEnd(6), mhzR(d.start), mhzR(d.stop), d.points, d.slot) + `${d.cal ? ', ' + T('cal saved') : ''}${d.active ? ' ' + T('[active]') : ''}`).join('\n') +
         (st.deviceProfiles.boot ? '\n  ' + T('boot profile: {0}', st.deviceProfiles.boot.name) + (st.deviceProfiles.boot.ask ? ' ' + T('(asks)') : '') : '')
         : T('Device profiles: not supported by this firmware (using sweep + recall)'),
       T('Data dir: {0}', st.dataDir), '', ...(st.info.raw || [])].filter((l) => l !== '').join('\n')
    : (st.error || T('Not connected.')) + '\n' + T('Data dir: {0}', st.dataDir);
}

// ---------- snapshots ----------
async function loadSnaps() { S.snapshots = await api('GET', 'api/snapshots'); renderSnaps(); }
function renderSnaps() {
  const tb = $('snapList'); tb.innerHTML = '';
  if (!S.snapshots.length) { tb.innerHTML = `<tr><td colspan="5" class="muted">${T('No snapshots yet. For a quick before/after use REF instead.')}</td></tr>`; return; }
  for (const s of S.snapshots) {
    const tr = document.createElement('tr'), q = encodeURIComponent(s.name);
    tr.innerHTML = `<td>${esc(s.name)}</td><td>${new Date(s.time).toLocaleString()}</td><td>${esc(s.profile)}</td><td>${s.points}</td>
      <td class="act"><a class="btn ghost small" href="api/export?format=s1p&snapshot=${q}" download>.s1p</a>
      <a class="btn ghost small" href="api/export?format=csv&snapshot=${q}" download>CSV</a>
      <button class="ghost small" data-a="del" type="button">${T('Delete')}</button></td>`;
    tr.querySelector('[data-a=del]').onclick = () => run(async () => {
      if (!(await ask(T('Delete snapshot "{0}"?', s.name), T('It is removed from {0}. This cannot be undone.', HOST ? T('this browser') : T('the data directory')), T('Delete')))) return;
      await api('DELETE', 'api/snapshots/' + q);
    });
    tb.appendChild(tr);
  }
}
$('snapForm').onsubmit = (e) => {
  e.preventDefault();
  run(async () => {
    const name = $('snapName').value.trim();
    if (S.snapshots.some((x) => x.name === name) && !(await ask(T('Replace "{0}"?', name), T('A snapshot with this name exists and will be overwritten.'), T('Replace')))) return;
    const r = await api('POST', 'api/snapshots', { name });
    toast(T('Saved snapshot {0}', r.name)); $('snapName').value = '';
  });
};

// ---------- results ----------
function normalize(r) {
  r.summary = r.summary || {};
  r.summary.dips = r.summary.dips || [];
  r.summary.bands = r.summary.bands || [];
  r.summary.warnings = r.summary.warnings || [];
  r.config.bands = r.config.bands || [];
  return r;
}
function setResult(r) {
  normalize(r);
  const tuneRes = !!r.tune;
  const first = !S.res || S.res.config.profile !== r.config.profile || S.res.freq.length !== r.freq.length || !!S.res.tune !== tuneRes;
  S.res = r;
  onHoldResult(r);
  onBatchResult(r);
  if (first || S.cursorIdx == null || S.cursorIdx >= r.freq.length) S.cursorIdx = r.summary.minSWRIndex;
  $('expS2p').hidden = !(r.s21 && r.s21.length);
  renderFileBar(); renderWarnings(); renderVerdict(); renderTiles();
  if (!$('tuneView').hidden) renderTune();
  if (!$('cmpView').hidden) renderCompare();
  drawAll();
}

// A measurement opened from a file is shown like a sweep, but always
// labelled: file name, format, and "not live".
function renderFileBar() {
  const r = S.res, src = r && r.source, box = $('filebar');
  box.hidden = !src;
  if (!src) { box.innerHTML = ''; return; }
  const notes = (src.notes || []).join(' · ');
  box.innerHTML = `<span class="ftag">${T('FILE · NOT LIVE')}</span><span class="fname">${esc(src.file)}</span>
    <span class="muted">${esc(src.format)} · ${T('{0} points', r.freq.length)} · ${mhzR(r.freq[0])}–${mhzR(r.freq[r.freq.length - 1])} MHz · ${T('opened {0}', hhmm(src.loaded))}</span>
    <span class="sp"></span><button type="button" class="ghost small" id="fileAnother">${T('Open another file')}</button>
    <button type="button" class="small" id="fileLive">${T('Back to live: SWEEP')}</button>
    <div class="fnote">${T('This is the measurement stored in the file, not the NanoVNA. Verdict, plots, REF, report and sheet use it until the next sweep.')}${notes ? ' ' + T('Read as: {0}.', esc(notes)) : ''}</div>`;
  $('fileAnother').onclick = openMeasurementFile;
  $('fileLive').onclick = () => run(() => api('POST', 'api/sweep'));
}
// openMeasurementFile asks for a Touchstone or CSV file (works without a
// NanoVNA, also in browsers without Web Serial).
function openMeasurementFile() { const inp = $('fileInput'); inp.value = ''; inp.click(); }
$('fileInput').onchange = (e) => run(async () => {
  const f = e.target.files[0]; if (!f) return;
  if (f.size > 30e6) throw new Error(T('{0} is too large (over 30 MB)', f.name));
  if (S.state && S.state.tune.active) { closeTuneUI(); await api('POST', 'api/tune', { on: false }); }
  const r = await api('POST', 'api/file', { name: f.name, data: await f.text() });
  toast(T('Opened {0}: {1} points', r.source.file, r.freq.length));
});
$('btnOpenFile').onclick = openMeasurementFile;
$('btnOpenFile2').onclick = openMeasurementFile;

function renderWarnings() {
  const r = S.res, box = $('warnings');
  box.innerHTML = (r ? r.summary.warnings : []).map((w) =>
    `<div class="wbanner ${w.level}"><span class="wi">${w.level === 'bad' ? '!' : w.level === 'info' ? 'i' : '?'}</span><div><b>${esc(w.title)}</b>${esc(w.text)}</div></div>`).join('');
}

const VICON = { good: '✓', ok: '!', bad: '✕', 'n/a': '–' };
const VLABEL = { good: T('GOOD'), ok: T('OK'), bad: T('BAD'), 'n/a': T('N/A') };
function badge(v) {
  if (suspect()) return `<span class="badge na" title="${T('See the warning at the top: this verdict is not trustworthy')}">${T('? CHECK')}</span>`;
  const c = v === 'n/a' ? 'na' : v; return `<span class="badge ${c}">${VICON[v] || ''} ${VLABEL[v] || v}</span>`;
}
// suspect is true while an automatic warning says the measurement is not an antenna (or not calibrated).
function suspect() { return !!(S.res && !S.res.tune && S.res.summary.warnings.some((w) => w.level !== 'info')); }
function bandTitle(b) { return ['433', '869', '915'].includes(b.name) ? T('{0} MHz band', b.name) : T('{0} MHz sub-band', b.name); }

function renderVerdict() {
  const r = S.res, box = $('verdict');
  if (!r) {
    box.innerHTML = `<div class="empty">${T('Pick a profile above. Each tap runs one sweep.')}<br>${T('No NanoVNA here?')} <button type="button" class="ghost small" id="emptyOpen">${T('Open a measurement file')}</button> <span class="small">${T('(.s1p, .s2p or CSV)')}</span></div>`;
    $('emptyOpen').onclick = openMeasurementFile;
    return;
  }
  if (r.tune) return; // TUNE results do not replace the profile verdict
  const sm = r.summary;
  let html;
  if (r.config.identify) html = identifyCard(r);
  else if (!sm.bands.length) html = `<div class="vcard na wide"><div class="vtitle"><h3>${T('Custom sweep')}</h3><span class="range">${mhzR(r.freq[0])}–${mhzR(r.freq[r.freq.length - 1])} MHz</span></div>
      <div class="vmain"><div class="stat"><div class="v">${swrText(sm.minSWR)}</div><div class="l">${T('best SWR @ {0} MHz', mhz(sm.minSWRFreq))}</div></div>
      <div class="stat"><div class="v">${sm.mlAtMin.toFixed(2)}<small> dB</small></div><div class="l">${T('mismatch loss')}</div></div></div>${dipTable(sm.dips)}</div>`;
  else html = sm.bands.map((b, i) => bandCard(r, b, i === 0)).join('');
  box.innerHTML = refRow(r) + html + (r.config.identify ? '' : accBar(r));
  bindAccBar();
  for (const tr of document.querySelectorAll('.dips tr.click')) tr.onclick = () => { S.cursorIdx = Number(tr.dataset.idx); drawAll(); };
}

function refRow(r) {
  const d = r.ref; if (!d) return '';
  const parts = [`<span class="muted">${T('vs REF {0}', d.refFile ? esc(d.refFile) : hhmm(d.refTime))}</span>`];
  if (d.df != null) parts.push(`<span>Δf <span class="big">${sgn(d.df / 1e6, 2)}</span> MHz <span class="muted">(${mhz(d.refDipFreq)} → ${mhz(d.dipFreq)})</span></span>`);
  parts.push(`<span>${T('ΔSWR @ {0} MHz', mhzR(d.at))} <b>${sgn(d.dswr, 2)}</b> <span class="muted">(${swrText(d.refSWR)} → ${swrText(d.swr)})</span></span>`);
  if (d.dBandWorst != null) parts.push(`<span>${T('band worst')} <b>${sgn(d.dBandWorst, 2)}</b></span>`);
  return `<div class="refrow">${parts.join('')}${effectLine(d)}</div>`;
}

// effectLine shows what the change did in each band in view (and each
// dip of a WIDE / SURVEY sweep): "433: +3.1 MHz · 869: +12.4 MHz, SWR 1.8→1.3".
function effectLine(d) {
  if (!d || !d.bands || !d.bands.length) return '';
  return `<div class="effect"><span class="muted">${T('Per band vs REF:')}</span> ${d.bands.map((e) => `<span class="echip">${esc(e.text)}</span>`).join(' ')}</div>`;
}
function edgeHint(r) {
  const sm = r.summary, n = r.freq.length;
  if (sm.minSWRIndex === 0) return T('Lowest SWR is at the low edge ({0} MHz): the resonance is below this range. Try Find.', mhz(r.freq[0], 1));
  if (sm.minSWRIndex === n - 1) return T('Lowest SWR is at the high edge ({0} MHz): the resonance is above this range. Try Find.', mhz(r.freq[n - 1], 1));
  return T('No clear resonance dip in this sweep.');
}
function bandCard(r, b, primary) {
  const band = b.band, v = suspect() || b.verdict === 'n/a' ? 'na' : b.verdict, ref = band.ref || (band.lo + band.hi) / 2;
  let res;
  if (b.dipFreq != null) {
    const pos = b.dipEdgeOffset === 0 ? T('inside the band') : b.dipEdgeOffset < 0 ? T('{0} MHz below the band', Math.abs(b.dipEdgeOffset / 1e6).toFixed(1)) : T('{0} MHz above the band', Math.abs(b.dipEdgeOffset / 1e6).toFixed(1));
    const q = primary && r.summary.q ? ` · Q ≈ ${r.summary.q.toFixed(0)}` : '';
    res = T('Resonance <b>{0} MHz</b> (SWR {1}): {2}, {3} MHz from {4}{5}.', mhz(b.dipFreq), swrText(b.dipSWR), pos, sgn(b.dipOffset / 1e6), band.ref ? T('reference {0} MHz', mhzR(ref)) : T('centre {0} MHz', mhzR(ref)), q);
  } else res = edgeHint(r);
  const cov = b.covered ? '' : '<div class="vline" style="color:var(--warn-ink)">' + T('! The sweep does not cover the whole band.') + '</div>';
  // Outside the band but still covered at the limit: the trim is optional.
  const advice = primary && b.dipAdvice && b.dipEdgeOffset !== 0 ? `<div class="advice">${b.verdict === 'good' || b.verdict === 'ok' ? T('The band is covered at SWR &lt; {0}: trimming is optional.', fmtL(b.limit || 2)) + ' ' : ''}${esc(b.dipAdvice)}</div>` : '';
  return `<div class="vcard ${v} wide ${primary ? '' : 'compact'}">
    <div class="vtitle"><h3>${bandTitle(band)}</h3><span class="range">${mhz(band.lo, 2)}–${mhz(band.hi, 2)} MHz</span>${badge(b.verdict)}</div>
    <div class="vmain">
      <div class="stat"><div class="v">${swrText(b.worstSWR)}</div><div class="l">${T('worst SWR in band @ {0} MHz', mhz(b.worstSWRFreq))}</div></div>
      <div class="stat"><div class="v">${b.worstML.toFixed(2)}<small> dB</small></div><div class="l">${T('mismatch loss at worst')}</div></div>
      <div class="stat"><div class="v">${b.worstRL.toFixed(1)}<small> dB</small></div><div class="l">${T('return loss, worst')}</div></div>
      <div class="stat"><div class="v">${swrText(b.bestSWR)}</div><div class="l">${T('best SWR in band')}</div></div>
      ${b.zRefR != null ? `<div class="stat"><div class="v">${zStat(b.zRefR, b.zRefX)}</div><div class="l">${T('impedance @ {0} MHz', mhz(ref))}</div></div>` : ''}
      ${primary ? `<div class="stat"><div class="v">${(b.pctBelowLimit != null ? b.pctBelowLimit : b.pctBelow2).toFixed(0)}<small> %</small></div><div class="l">${T('of band with SWR &lt; {0}', fmtL(b.limit || 2))}</div></div>` : ''}
    </div>
    <div class="vline">${res}</div>${cov}${advice}${suspect() && primary ? '<div class="vline" style="color:var(--warn-ink)">' + T('<b>! Not trustworthy:</b> see the warning at the top of the page.') + '</div>' : ''}</div>`;
}
// zStat is an impedance for a stat tile: "49.8 − j3.9 Ω" with a smaller unit.
function zStat(r, x) {
  const big = (v) => Math.abs(v) >= 1e4 ? '>9999' : v.toFixed(1);
  return `${big(r)}<small> ${x < 0 ? '−' : '+'} j</small>${big(Math.abs(x))}<small> Ω</small>`;
}
function dipTable(dips) {
  if (!dips.length) return `<div class="vline">${T('No clear resonance (needs ≥ 3 dB return loss and 3 dB prominence).')}</div>`;
  const rows = dips.map((d, i) => `<tr class="click" data-idx="${d.index}">
    <td>${i + 1}</td><td><b>${mhz(d.freq)}</b></td><td>${swrText(d.swr)}</td><td>${d.ml.toFixed(2)} dB</td><td class="hide-sm">${d.rl.toFixed(1)} dB</td>
    <td class="hide-sm">${fmtZ(d.r, d.x)}</td><td class="hide-sm">${d.bw2.found ? (d.bw2.width / 1e6).toFixed(1) + ' MHz' : '–'}</td><td class="hide-sm">${d.q ? d.q.toFixed(0) : '–'}</td>
    <td>${d.inBand ? `<span style="color:var(--good-ink)">${T('✓ in {0} band.', esc(d.band))}</span> ` : ''}${esc(d.inBand ? d.advice.replace(/^(?:In the .*? band|Dans la bande \S+)\s*\([^)]*\)\.\s*/, '') : d.advice)}</td></tr>`).join('');
  return `<table class="dips"><thead><tr><th>#</th><th>MHz</th><th>${T('SWR')}</th><th>${T('ML')}</th><th class="hide-sm">RL</th><th class="hide-sm">Z</th><th class="hide-sm">${T('BW SWR&lt;2')}</th><th class="hide-sm">Q</th><th>${T('Nearest LoRa band')}</th></tr></thead><tbody>${rows}</tbody></table>`;
}
function identifyCard(r) {
  const sm = r.summary, nd = sm.dips.length;
  const chips = sm.bands.map((b) => `<span class="chip">${badge(b.verdict)} ${T('{0} MHz: worst SWR {1}', esc(b.band.name), swrText(b.worstSWR))}</span>`).join('');
  return `<div class="vcard na wide">
    <div class="vtitle"><h3>${T('Antenna identification')}</h3><span class="range">${mhzR(r.freq[0])}–${mhzR(r.freq[r.freq.length - 1])} MHz</span></div>
    <div class="vmain"><div class="stat"><div class="v">${nd}</div><div class="l">${nd === 1 ? T('resonance found') : T('resonances found')}</div></div>
    <div class="stat"><div class="v">${swrText(sm.minSWR)}</div><div class="l">${T('best SWR @ {0} MHz', mhz(sm.minSWRFreq))}</div></div>
    <div class="stat"><div class="v">${sm.mlAtMin.toFixed(2)}<small> dB</small></div><div class="l">${T('mismatch loss there')}</div></div></div>
    ${dipTable(sm.dips)}<div class="bandchips">${chips}</div>
    <div class="vline muted small">${T('Trim hints assume a length-tuned monopole, dipole or whip: resonance below the band means the radiator is too long.')}</div></div>`;
}

// ---------- drawing ----------
function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
let printDPR = 0; // fixed resolution while printing
let printState = null; // set while the page is prepared for printing
function setup(cv) {
  const dpr = printDPR || window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}
function niceTicks(lo, hi, maxN) {
  const span = hi - lo; if (!(span > 0)) return [lo];
  const raw = span / Math.max(1, maxN), mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
  const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

// drawLine renders a frequency plot of result r (default S.res).
function drawLine(cv, o) {
  const { ctx, w, h } = setup(cv);
  const r = o.r || S.res;
  const C = { grid: css('--grid'), axis: css('--axis'), base: css('--baseline'), ink: css('--ink'), ink2: css('--ink2'), band: css('--band'), band2: css('--band2'), muted: css('--muted') };
  const pad = { l: 46, r: 14, t: 18, b: 26 };
  const x0 = pad.l, x1 = w - pad.r, y0 = pad.t, y1 = h - pad.b;
  ctx.font = '11px system-ui, sans-serif';
  if (!r) { ctx.fillStyle = C.muted; ctx.textAlign = 'center'; ctx.fillText(T('No sweep yet'), w / 2, h / 2); cv._map = null; return; }
  const xmin = r.freq[0], xmax = r.freq[r.freq.length - 1];
  const fx = (f) => x0 + (f - xmin) / (xmax - xmin) * (x1 - x0);
  const fy = (v) => y1 - (v - o.ymin) / (o.ymax - o.ymin) * (y1 - y0);
  const clampY = (v) => fy(Math.max(o.ymin - (o.ymax - o.ymin), Math.min(o.ymax + (o.ymax - o.ymin), v)));
  for (const b of r.config.bands || []) {
    if (b.hi < xmin || b.lo > xmax) continue;
    const a = fx(Math.max(b.lo, xmin)), z = fx(Math.min(b.hi, xmax)), sub = b.hi - b.lo < 1e6;
    ctx.fillStyle = sub ? C.band2 : C.band; ctx.fillRect(a, y0, Math.max(1.5, z - a), y1 - y0);
    if (!sub && !o.noBandLabels) { ctx.fillStyle = C.ink2; ctx.textAlign = 'left'; ctx.fillText(b.name, a + 3, y0 - 5); }
  }
  ctx.strokeStyle = C.grid; ctx.lineWidth = 1; ctx.fillStyle = C.axis; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (const t of o.yticks) {
    const y = Math.round(fy(t)) + 0.5; if (y < y0 - 1 || y > y1 + 1) continue;
    ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke(); ctx.fillText(o.yfmt(t), x0 - 6, y);
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const t of niceTicks(xmin / 1e6, xmax / 1e6, Math.floor((x1 - x0) / 80))) {
    const x = Math.round(fx(t * 1e6)) + 0.5;
    ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y1); ctx.stroke(); ctx.fillText(String(+t.toFixed(3)), x, y1 + 6);
  }
  ctx.textAlign = 'left'; ctx.fillText('MHz', 2, y1 + 6);
  ctx.strokeStyle = C.base; ctx.beginPath(); ctx.moveTo(x0, y1 + 0.5); ctx.lineTo(x1, y1 + 0.5); ctx.stroke();
  ctx.setLineDash([4, 4]); ctx.textBaseline = 'bottom'; ctx.textAlign = 'right';
  for (const hl of o.hlines || []) {
    const y = Math.round(fy(hl.y)) + 0.5; if (y < y0 || y > y1) continue;
    ctx.strokeStyle = C.axis; ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
    ctx.fillStyle = C.axis; ctx.fillText(hl.label, x1 - 2, y - 2);
  }
  ctx.setLineDash([]);
  if (o.vline) { // target marker
    const x = Math.round(fx(o.vline.f)) + 0.5;
    if (x >= x0 && x <= x1) {
      ctx.strokeStyle = css('--accent'); ctx.lineWidth = 2; ctx.setLineDash([6, 3]);
      ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y1); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = css('--accent'); ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.font = '600 11px system-ui, sans-serif';
      ctx.fillText(o.vline.label, Math.min(x1 - 30, Math.max(x0 + 30, x)), y0 - 3); ctx.font = '11px system-ui, sans-serif';
    }
  }
  ctx.save(); ctx.beginPath(); ctx.rect(x0, y0 - 1, x1 - x0, y1 - y0 + 2); ctx.clip();
  if (o.envelope) { // HOLD min/max
    const { min, max } = o.envelope;
    ctx.fillStyle = css('--band2'); ctx.beginPath();
    r.freq.forEach((f, i) => { const x = fx(f), y = clampY(max[i]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    for (let i = r.freq.length - 1; i >= 0; i--) ctx.lineTo(fx(r.freq[i]), clampY(min[i]));
    ctx.closePath(); ctx.fill();
  }
  const plotSeries = (freq, ys, color, width, dash) => {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || []); ctx.lineJoin = 'round'; ctx.beginPath();
    let pen = false;
    for (let i = 0; i < freq.length; i++) {
      const v = ys[i]; if (v == null || !isFinite(v)) { pen = false; continue; }
      const x = fx(freq[i]), y = clampY(v);
      if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); pen = true; }
    }
    ctx.stroke(); ctx.setLineDash([]);
  };
  if (o.ref && S.ref) plotSeries(S.ref.freq, o.ref(S.ref), css('--series2'), 2, [6, 4]);
  for (const s of o.ys) plotSeries(r.freq, s.y, s.color, s.width || 2, s.dash);
  ctx.restore();
  if (o.dips) {
    ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.font = '600 11px system-ui, sans-serif';
    for (const d of r.summary.dips) {
      const x = fx(d.freq), lx = Math.min(x1 - 22, Math.max(x0 + 22, x));
      const t = mhz(d.freq, 1) + ' MHz', tw = ctx.measureText(t).width;
      ctx.fillStyle = css('--surface'); ctx.fillRect(lx - tw / 2 - 4, y0 + 3, tw + 8, 16);
      ctx.fillStyle = C.ink2; ctx.fillText(t, lx, y0 + 6);
      ctx.beginPath(); ctx.moveTo(x, y0 + 26); ctx.lineTo(x - 4, y0 + 20); ctx.lineTo(x + 4, y0 + 20); ctx.closePath(); ctx.fill();
    }
    ctx.font = '11px system-ui, sans-serif';
  }
  if (o.legend) {
    let lx = x0 + 8; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    for (const s of o.ys) {
      ctx.strokeStyle = s.color; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(lx, y0 + 10); ctx.lineTo(lx + 16, y0 + 10); ctx.stroke();
      ctx.fillStyle = C.ink2; ctx.fillText(s.label, lx + 21, y0 + 10); lx += 30 + ctx.measureText(s.label).width;
    }
  }
  const ci = o.noCursor ? null : S.cursorIdx;
  if (ci != null && ci < r.freq.length) {
    const x = Math.round(fx(r.freq[ci])) + 0.5;
    ctx.strokeStyle = C.ink; ctx.lineWidth = 1; ctx.globalAlpha = 0.55;
    ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y1); ctx.stroke(); ctx.globalAlpha = 1;
    for (const s of o.ys) {
      const v = s.y[ci]; if (v == null || !isFinite(v)) continue;
      ctx.fillStyle = s.color; ctx.strokeStyle = css('--surface'); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, fy(Math.max(o.ymin, Math.min(o.ymax, v))), 4.5, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
    }
  }
  cv._map = { x0, x1, inv: (px) => xmin + (px - x0) / (x1 - x0) * (xmax - xmin) };
}
function nearestIdx(freq, f) {
  let lo = 0, hi = freq.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (freq[m] <= f) lo = m; else hi = m; }
  return Math.abs(freq[lo] - f) <= Math.abs(freq[hi] - f) ? lo : hi;
}
function swrMax() { return S.swrMaxUser || (S.res && S.res.config.identify ? 10 : 5); }
function updateScaleButtons() {
  const m = swrMax();
  for (const b of document.querySelectorAll('#swrScale button')) b.setAttribute('aria-pressed', String(Number(b.dataset.max) === m));
}
for (const b of document.querySelectorAll('#swrScale button')) b.onclick = () => { S.swrMaxUser = Number(b.dataset.max); updateScaleButtons(); drawAll(); };
const swrTicks = (m) => m <= 3 ? [1, 1.5, 2, 2.5, 3] : m <= 5 ? [1, 1.5, 2, 3, 4, 5] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

function drawSWR() {
  const m = swrMax(), r = S.res, l = resLim(r);
  const hl = r && r.hold, holdOK = !!(hl && hl.envMin && hl.envMin.length === r.freq.length);
  const mu = r && r.multi, multiOK = !holdOK && !!(mu && mu.envMin && mu.envMin.length === r.freq.length);
  const hiTrace = hl && S.hold.highlight && S.hold.traces[S.hold.highlight];
  const ys = r ? [{ y: r.derived.swr, color: css('--series1'), label: T('SWR') }] : [];
  if (hiTrace && hiTrace.length === r.freq.length) ys.unshift({ y: hiTrace, color: '#1baf7a', label: '#' + S.hold.highlight, width: 3 });
  drawLine($('swrPlot'), {
    ys,
    ymin: 1, ymax: m, yticks: swrTicks(m), yfmt: (t) => String(t),
    hlines: [{ y: goodLim(l), label: T('SWR {0}', +goodLim(l).toFixed(2)) }, { y: l, label: T('SWR {0}', +l.toFixed(2)) }],
    ref: (rr) => rr.derived.swr, dips: (d) => d.swr, envelope: holdOK ? { min: hl.envMin, max: hl.envMax } : multiOK ? { min: mu.envMin, max: mu.envMax } : null,
  });
  $('legend').innerHTML = `<span><i style="border-color:var(--series1)"></i>${r && r.source ? T('File {0}', esc(r.source.file)) : r && r.multi ? T('Measure ×{0}: vector average', r.multi.n) : T('Live')}${r && r.avgN > 1 && !r.multi ? ' ' + T('(avg {0})', r.avgN) : ''}</span>` +
    (S.ref ? `<span><i class="dash" style="border-color:var(--series2)"></i>${esc(S.refName)}</span>` : '') +
    (holdOK ? `<span class="band"><i style="background:var(--band2)"></i>${hl.positions === 1 ? T('HOLD: {0} steady position', hl.positions) : T('HOLD: {0} steady positions', hl.positions)}</span>` : '') +
    (hiTrace ? `<span><i style="border-color:#1baf7a"></i>${T('position #{0}', S.hold.highlight)}</span>` : '') +
    (multiOK ? `<span class="band"><i style="background:var(--band2)"></i>${T('×{0}: min / max of the sweeps', mu.n)}</span>` : '') +
    `<span class="band"><i></i>${T('Band')}</span>`;
  updateScaleButtons();
}
function drawRL() {
  const r = S.res, l = resLim(r); let lo = -30;
  if (r) for (const v of r.derived.s11dB) if (v < lo) lo = v;
  lo = Math.max(-60, Math.floor(lo / 10) * 10);
  drawLine($('rlPlot'), {
    ys: r ? [{ y: r.derived.s11dB, color: css('--series1'), label: 'S11' }] : [],
    ymin: lo, ymax: 0, yticks: niceTicks(lo, 0, 6), yfmt: (t) => t + ' dB',
    hlines: [{ y: -rlOf(l), label: T('SWR {0} (RL {1} dB)', +l.toFixed(2), rlOf(l).toFixed(1)) }, { y: -rlOf(goodLim(l)), label: T('SWR {0} (RL {1} dB)', +goodLim(l).toFixed(2), rlOf(goodLim(l)).toFixed(1)) }],
    ref: (rr) => rr.derived.s11dB, dips: (d) => -d.rl,
  });
}
function drawZ() {
  const r = S.res; let lo = -100, hi = 150;
  if (r) { for (const a of [r.derived.r, r.derived.x]) for (const v of a) { if (v > hi) hi = v; if (v < lo) lo = v; } hi = Math.min(hi, 600); lo = Math.max(lo, -600); }
  drawLine($('zPlot'), {
    ys: r ? [{ y: r.derived.r, color: css('--series1'), label: 'R (Ω)' }, { y: r.derived.x, color: '#1baf7a', label: 'X (Ω)' }] : [],
    ymin: lo, ymax: hi, yticks: niceTicks(lo, hi, 6), yfmt: (t) => String(t), hlines: [{ y: 50, label: '50 Ω' }, { y: 0, label: '' }], legend: true,
  });
}
function drawS21() {
  const r = S.res;
  if (!r || !r.derived.s21dB) return drawLine($('s21Plot'), { ys: [], ymin: -80, ymax: 0, yticks: [], yfmt: String });
  let lo = -60, hi = 0;
  for (const v of r.derived.s21dB) { if (v < lo) lo = v; if (v > hi) hi = v; }
  lo = Math.max(-120, Math.floor(lo / 10) * 10); hi = Math.ceil(hi / 10) * 10;
  drawLine($('s21Plot'), { ys: [{ y: r.derived.s21dB, color: css('--series1'), label: 'S21' }], ymin: lo, ymax: hi, yticks: niceTicks(lo, hi, 6), yfmt: (t) => t + ' dB' });
}
function drawSmith() {
  const cv = $('smith'), { ctx, w, h } = setup(cv);
  const C = { grid: css('--grid'), axis: css('--axis'), base: css('--baseline'), ink2: css('--ink2'), muted: css('--muted') };
  const R = Math.min(w, h) / 2 - 22, cx = w / 2, cy = h / 2, px = (re, im) => [cx + re * R, cy - im * R];
  if (R < 20) return; // canvas not laid out (hidden behind an overlay or a collapsed tab)
  ctx.font = '10.5px system-ui, sans-serif';
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.clip();
  ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
  for (const r of [0.2, 0.5, 1, 2, 5]) { ctx.beginPath(); ctx.arc(cx + R * r / (1 + r), cy, R / (1 + r), 0, 2 * Math.PI); ctx.stroke(); }
  for (const x of [0.2, 0.5, 1, 2, 5]) for (const s of [1, -1]) { ctx.beginPath(); ctx.arc(cx + R, cy - s * R / x, R / x, 0, 2 * Math.PI); ctx.stroke(); }
  ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.stroke();
  ctx.setLineDash([4, 4]); ctx.strokeStyle = C.axis; ctx.beginPath(); ctx.arc(cx, cy, R / 3, 0, 2 * Math.PI); ctx.stroke(); ctx.setLineDash([]);
  ctx.restore();
  ctx.strokeStyle = C.base; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.stroke();
  ctx.fillStyle = C.axis; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const r of [0, 0.2, 0.5, 1, 2, 5]) { const g = (r - 1) / (r + 1); ctx.fillText(String(r * 50), cx + g * R + (r === 0 ? 6 : 0), cy + 3); }
  for (const x of [0.2, 0.5, 1, 2, 5]) for (const s of [1, -1]) {
    const den = x * x + 1, [lx, ly] = px((x * x - 1) / den * 1.07, s * 2 * x / den * 1.07);
    ctx.textBaseline = 'middle'; ctx.fillText((s > 0 ? '+j' : '−j') + x * 50, lx, ly);
  }
  ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.fillText(T('SWR {0}', 2), cx + R / 3 * 0.72 + 3, cy - R / 3 * 0.72);
  const r = S.res; if (!r) return;
  const trace = (res, color, width, dash) => {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || []); ctx.beginPath();
    res.s11.forEach((g, i) => { const [x, y] = px(g[0], g[1]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.stroke(); ctx.setLineDash([]);
  };
  if (S.ref) trace(S.ref, css('--series2'), 2, [6, 4]);
  trace(r, css('--series1'), 2);
  const bands = r.config.bands || [];
  ctx.strokeStyle = css('--series1'); ctx.lineWidth = 5; ctx.lineCap = 'round';
  for (const b of bands) {
    ctx.beginPath(); let pen = false;
    r.freq.forEach((f, i) => { if (f < b.lo || f > b.hi) { pen = false; return; } const [x, y] = px(r.s11[i][0], r.s11[i][1]); if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); pen = true; } });
    ctx.stroke();
  }
  ctx.lineCap = 'butt';
  const ci = S.cursorIdx;
  if (ci != null && ci < r.freq.length) {
    const [x, y] = px(r.s11[ci][0], r.s11[ci][1]);
    ctx.fillStyle = css('--series1'); ctx.strokeStyle = css('--surface'); ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, 5.5, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
    ctx.fillStyle = C.ink2; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(mhz(r.freq[ci]) + ' MHz', Math.min(x + 9, w - 70), y);
  }
  ctx.fillStyle = C.muted; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(bands.length ? T('Thick segments: inside {0} MHz', bands.map((b) => b.name).join(', ')) : '', 8, 6);
  cv._smith = { cx, cy, R };
}
function renderReadout() {
  const r = S.res, el = $('readout');
  if (!r || S.cursorIdx == null) { el.innerHTML = `<span class="muted">${T('Hover or tap a plot to read values. Arrow keys move the cursor.')}</span>`; return; }
  const i = S.cursorIdx, d = r.derived, f = r.freq[i];
  const parts = [`<span>${T('Cursor')} <b>${mhz(f, 3)} MHz</b></span>`, `<span>${T('SWR')} <b>${swrText(d.swr[i])}</b></span>`,
    `<span>${T('Mismatch loss')} <b>${d.ml[i].toFixed(2)} dB</b></span>`, `<span>${T('Return loss')} <b>${d.rl[i].toFixed(1)} dB</b></span>`,
    `<span>|Γ| <b>${d.gammaMag[i].toFixed(3)}</b></span>`, `<span>Z <b>${fmtZ(d.r[i], d.x[i])}</b> (${d.x[i] >= 0 ? 'L' : 'C'} ${fmtLC(d.x[i], f)})</span>`];
  if (d.s21dB) parts.push(`<span>S21 <b>${d.s21dB[i].toFixed(1)} dB</b></span>`);
  if (r.hold && r.hold.envMin && r.hold.envMin.length === r.freq.length) parts.push(`<span>${T('HOLD')} <b>${swrText(r.hold.envMin[i])}–${swrText(r.hold.envMax[i])}</b></span>`);
  if (S.ref) {
    const j = nearestIdx(S.ref.freq, f);
    if (Math.abs(S.ref.freq[j] - f) < (r.freq[1] - r.freq[0]) * 2) parts.push(`<span style="color:var(--ink2)">${T('REF SWR')} <b>${swrText(S.ref.derived.swr[j])}</b></span>`);
  }
  el.innerHTML = parts.join('');
}

let raf = 0;
function drawAll() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    if (printState) return; // keep the print bitmaps (print layout resizes the page)
    if (!$('tuneView').hidden) { drawTunePlot(); drawSpark(); return; }
    if (!$('cmpView').hidden) { drawCmpPlot(); return; }
    if (bview()) { drawBatch(); return; }
    drawSWR();
    if (S.tab === 'smith') drawSmith(); else if (S.tab === 'rl') drawRL(); else if (S.tab === 'z') drawZ(); else if (S.tab === 's21') drawS21();
    renderReadout();
  });
}
window.addEventListener('resize', drawAll);
// Printing (PRINT tile or Ctrl+P): canvases are bitmaps drawn in the
// current theme at screen size, so before the print snapshot show every
// graph (not only the selected tab), give each a paper-friendly size and
// resolution, and redraw it in light colours; restore everything after.
const PRINT_SIZES = { swrPlot: [700, 300], smith: [430, 430], rlPlot: [700, 200], zPlot: [700, 200], s21Plot: [700, 200] };
function printInfo() {
  const st = S.state, r = S.res, p = currentProfile();
  if (!st) return '';
  const cal = st.cal.status, parts = [];
  parts.push(`<b>${esc(p ? p.label + (p.identify ? '' : ' MHz') : st.config.profile)}</b> ${mhzR(st.config.start)}–${mhzR(st.config.stop)} MHz`);
  if (r && r.source) parts.push(`<b>${T('file {0} (not live)', esc(r.source.file))}</b>, ${T('{0} points', r.freq.length)}, ${mhzR(r.freq[0])}–${mhzR(r.freq[r.freq.length - 1])} MHz`);
  else if (r) parts.push(T('{0} points, swept {1}', r.freq.length, new Date(r.time).toLocaleString()) + (r.avgN > 1 ? T(', average of {0}', r.avgN) : ''));
  parts.push(T('calibration {0}', !st.connected ? T('unknown') : !cal.known ? T('not reported') : cal.applied ? 'ON' : 'OFF') +
    (st.cal.active ? ` (${esc(st.cal.active.source)})` : ''));
  if (st.info) parts.push(`${esc(st.info.model)} fw ${esc(st.info.version)}${st.info.mock ? ' ' + T('(simulated)') : ''}`);
  if (S.ref) parts.push(T('{0} shown dashed', esc(S.refName)));
  if (st.hold.on) parts.push(T('HOLD: {0} position(s)', st.hold.positions));
  parts.push(T('printed {0}', new Date().toLocaleString()));
  return parts.join(' · ');
}
function preparePrint() {
  if (printState) return;
  const root = document.documentElement;
  printState = { theme: root.dataset.theme || '' };
  root.dataset.theme = 'light';
  root.classList.add('printing');
  $('printInfo').innerHTML = printInfo();
  const s21 = !!(S.state && S.state.config.s21);
  for (const c of document.querySelectorAll('.tabbody canvas')) c.hidden = c.dataset.pane === 's21' && !s21;
  for (const h of document.querySelectorAll('.printcap')) h.hidden = h.dataset.cap === 's21' && !s21;
  for (const [id, [w, h]] of Object.entries(PRINT_SIZES)) { const c = $(id); c.style.width = w + 'px'; c.style.height = h + 'px'; }
  printDPR = 2;
  try { drawSWR(); drawSmith(); drawRL(); drawZ(); if (s21) drawS21(); renderReadout(); } catch (e) { console.warn(e); }
}
function endPrint() {
  if (!printState) return;
  const root = document.documentElement;
  if (printState.theme) root.dataset.theme = printState.theme; else delete root.dataset.theme;
  root.classList.remove('printing');
  printState = null; printDPR = 0;
  for (const id of Object.keys(PRINT_SIZES)) { const c = $(id); c.style.width = ''; c.style.height = ''; }
  selectTab(S.tab); // hides the other tabs again and redraws
}
window.addEventListener('beforeprint', preparePrint);
window.addEventListener('afterprint', endPrint);
$('aPrint').onclick = () => run(openSheet);

// ---------- interaction ----------
function attachHover(cv) {
  const move = (e) => {
    if (!S.res || !cv._map) return;
    const x = e.clientX - cv.getBoundingClientRect().left;
    if (x < cv._map.x0 - 10 || x > cv._map.x1 + 10) return;
    S.cursorIdx = nearestIdx(S.res.freq, cv._map.inv(x)); drawAll();
  };
  cv.addEventListener('pointermove', move); cv.addEventListener('pointerdown', move);
}
['swrPlot', 'rlPlot', 'zPlot', 's21Plot'].forEach((id) => attachHover($(id)));
$('smith').addEventListener('pointermove', (e) => {
  const sm = $('smith')._smith; if (!S.res || !sm) return;
  const rect = e.currentTarget.getBoundingClientRect();
  const gx = (e.clientX - rect.left - sm.cx) / sm.R, gy = -(e.clientY - rect.top - sm.cy) / sm.R;
  let best = -1, bd = 0.08 * 0.08;
  S.res.s11.forEach((g, i) => { const dd = (g[0] - gx) ** 2 + (g[1] - gy) ** 2; if (dd < bd) { bd = dd; best = i; } });
  if (best >= 0) { S.cursorIdx = best; drawAll(); }
});
$('swrPlot').addEventListener('keydown', (e) => {
  if (!S.res) return;
  const step = e.shiftKey ? 10 : 1;
  if (e.key === 'ArrowLeft') S.cursorIdx = Math.max(0, (S.cursorIdx || 0) - step);
  else if (e.key === 'ArrowRight') S.cursorIdx = Math.min(S.res.freq.length - 1, (S.cursorIdx || 0) + step);
  else return;
  e.preventDefault(); drawAll();
});
$('btnBest').onclick = () => { if (S.res) { S.cursorIdx = S.res.summary.minSWRIndex; drawAll(); } };
function selectTab(t) {
  S.tab = t;
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === t));
  for (const c of document.querySelectorAll('.tabbody canvas')) c.hidden = c.dataset.pane !== t;
  drawAll();
}
for (const b of document.querySelectorAll('.tabs button')) b.onclick = () => selectTab(b.dataset.tab);
function lockBody() { document.body.classList.toggle('locked', !$('accView').hidden || !$('setupView').hidden || !$('tuneView').hidden || !$('cmpView').hidden || !$('repView').hidden || !$('sheetView').hidden || !$('histView').hidden || !$('fwView').hidden || !$('batchView').hidden); }

// ---------- TUNE ----------
function defaultTarget() {
  const st = S.state; if (!st) return 0;
  if (st.tune.active) return st.tune.target;
  const b = st.config.bands || [];
  if (!st.config.identify && b.length) return b[0].ref || (b[0].lo + b[0].hi) / 2;
  return 0;
}
async function openTune() {
  await run(async () => {
    S.tuneOpenedAt = Date.now();
    if (!S.state.tune.active) S.state = await api('POST', 'api/tune', { on: true });
    S.trimKey = '';
    $('tuneView').hidden = false; lockBody();
    if (S.state.trimActive) await loadTrim(S.state.trimActive); else await loadTrimList();
    renderTune(); drawAll();
  });
}
function closeTuneUI() { $('tuneView').hidden = true; toneOff(); lockBody(); drawAll(); }
$('tuneClose').onclick = () => run(async () => { closeTuneUI(); await api('POST', 'api/tune', { on: false }); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('askView').hidden) return $('askNo').click();
  if (!$('accView').hidden) return closeAccept();
  if (!$('setupView').hidden) return closeSetup();
  if (!$('tuneView').hidden) $('tuneClose').click(); else if (!$('cmpView').hidden) $('cmpClose').click(); else if (!$('repView').hidden) $('repClose').click();
  else if (!$('histView').hidden) $('histClose').click(); else if (!$('sheetView').hidden) $('sheetClose').click();
  else if (!$('batchView').hidden) $('batchClose').click();
});

function renderTune() {
  const st = S.state; if (!st) return;
  const t = st.tune;
  // target chips (only bands inside the profile)
  const tg = $('tuneTargets');
  const prof = currentProfile();
  const pr = prof ? [prof.start, prof.stop] : [st.config.start, st.config.stop];
  const chips = LORA_TARGETS.filter((f) => f >= pr[0] && f <= pr[1]);
  const key = chips.join(',') + '|' + t.target;
  if (tg.dataset.key !== key) {
    tg.dataset.key = key; tg.innerHTML = `<span class="muted small">${T('Target')}</span>`;
    for (const f of chips) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = mhzR(f);
      b.setAttribute('aria-pressed', String(Math.abs(f - t.target) < 1)); b.onclick = () => setTarget(f); tg.appendChild(b);
    }
    const inp = document.createElement('input'); inp.type = 'number'; inp.step = '0.001'; inp.placeholder = T('other MHz'); inp.title = T('Other target (MHz), Enter to apply');
    if (!chips.some((f) => Math.abs(f - t.target) < 1)) inp.value = mhzR(t.target);
    inp.onchange = () => { const v = parseFloat(inp.value); if (v > 0) setTarget(Math.round(v * 1e6)); };
    tg.appendChild(inp);
  }
  const r = S.res, ti = r && r.tune;
  const cell = $('tDirCell');
  cell.className = 'tcell dir';
  if (!ti) { $('tRes').textContent = '…'; $('tOff').textContent = ''; $('tDir').textContent = T('measuring'); return; }
  $('tRes').innerHTML = ti.found ? `${(ti.resFreq / 1e6).toFixed(2)}<small> MHz</small>` : '–';
  $('tOffLbl').textContent = T('Offset to {0} MHz', mhzR(ti.target));
  const arrows = { shorten: T('▼ SHORTEN'), lengthen: T('▲ LENGTHEN'), ok: T('✓ ON TARGET'), unknown: T('no resonance in view') };
  if (ti.found) $('tOff').innerHTML = `${sgn(ti.offset / 1e6, 2)}<small> MHz</small>`;
  else $('tOff').innerHTML = ti.edgeLow ? `<small>${T('below window')}</small>` : ti.edgeHigh ? `<small>${T('above window')}</small>` : '–';
  let dirSub = '';
  if (ti.direction === 'shorten') {
    const lc = liveCut();
    dirSub = `<small> ${T('too long')}</small>` + (lc.cut > 0.15 ? `<small class="tcut">${lc.cautious ? T('first cut {0} mm (of ~{1})', lc.first.toFixed(1), lc.cut.toFixed(1)) : T('cut {0} mm', lc.cut.toFixed(1))}</small>` : '');
  } else if (ti.direction === 'lengthen') dirSub = `<small> ${T('too short')}</small><small class="tcut">${T('do not cut: cutting makes it worse')}</small>`;
  $('tDir').innerHTML = esc(arrows[ti.direction]) + dirSub;
  cell.classList.add(ti.direction);
  $('tSwrCell').className = 'ts ' + grade(ti.swrAtTarget, ti.limit || lim());
  $('tSwr').textContent = swrText(ti.swrAtTarget);
  $('tRl').innerHTML = `${ti.rlAtTarget.toFixed(1)}<small> dB</small>`;
  $('tMl').innerHTML = `${ti.mlAtTarget.toFixed(2)}<small> dB</small>`;
  $('tSwrRes').textContent = ti.found ? swrText(ti.swrAtRes) : '–';
  $('tEffect').innerHTML = r.ref ? effectLine(r.ref) : '';
  $('tAccept').innerHTML = tuneAccept(ti);
  toneUpdate(ti.swrAtTarget);
  renderTrim();
  updateCutBig();
}
// tuneAccept: TUNE's fine aim and the acceptance (band covered at the
// limit, with how much margin).
function tuneAccept(ti) {
  const w = ti.accept, m = ti.margin; if (!w) return '';
  const aim = `<span>${T('aim')} <b>± ${mhz2(ti.aimHz)} MHz</b>${w.mode === 'auto' ? ' ' + T('(fine tuning aim)') : ''}</span>`;
  let acc = `<span>${T('acceptance: {0}', esc(w.text))}</span>`;
  if (m && m.ok) acc += m.covered ? `<span class="good">${T('band covered at SWR &lt; {0} · margin used {1} %', fmtL(w.limit), Math.round(m.usedPct))}</span>` : `<span class="badtxt">${T('band not covered at SWR &lt; {0}', fmtL(w.limit))}</span>`;
  else if (m) acc += `<span class="muted">${T('no SWR region below the limit in view')}</span>`;
  return aim + acc;
}
function setTarget(f) {
  run(async () => {
    await api('POST', 'api/tune', { on: true, target: f });
    if (S.trim && Math.abs(S.trim.target - f) > 1) S.trim = await api('POST', `api/trim/${encodeURIComponent(S.trim.name)}/target`, { target: f });
  });
}
function drawTunePlot() {
  const r = S.res; if (!r || !r.tune) return;
  const m = Math.max(3, Math.min(10, Math.ceil(Math.max(...r.derived.swr.filter((v) => v < 20)) || 3)));
  drawLine($('tunePlot'), {
    ys: [{ y: r.derived.swr, color: css('--series1'), label: T('SWR'), width: 2.5 }],
    ymin: 1, ymax: Math.min(m, 10), yticks: swrTicks(Math.min(m, 10)), yfmt: String,
    hlines: [{ y: 1.5, label: T('SWR {0}', 1.5) }, { y: 2, label: T('SWR {0}', 2) }],
    ref: (rr) => rr.derived.swr, vline: { f: r.tune.target, label: T('target {0}', mhzR(r.tune.target)) }, noCursor: true, noBandLabels: true,
  });
}

// Audio tone: pitch follows SWR at target (high = good). Off by default.
function toneOn() {
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ac.createOscillator(), gain = ac.createGain();
    osc.type = 'sine'; gain.gain.value = 0.0001; osc.connect(gain).connect(ac.destination); osc.start();
    gain.gain.setTargetAtTime(0.06, ac.currentTime, 0.05);
    S.tone = { ac, osc, gain };
    if (S.res && S.res.tune) toneUpdate(S.res.tune.swrAtTarget);
  } catch (e) { toast(T('Audio not available: {0}', e.message), { err: true }); }
  $('tuneTone').setAttribute('aria-pressed', String(!!S.tone));
}
function toneOff() {
  if (S.tone) { try { S.tone.osc.stop(); S.tone.ac.close(); } catch { /* ignore */ } S.tone = null; }
  $('tuneTone').setAttribute('aria-pressed', 'false');
}
function toneUpdate(swr) {
  if (!S.tone) return;
  const x = Math.max(0, Math.min(1, (4 - Math.min(swr, 4)) / 3)); // SWR 1 → 1, SWR ≥ 4 → 0
  const f = 220 * Math.pow(2, x * 2.5); // 220 Hz … ~1245 Hz
  S.tone.osc.frequency.setTargetAtTime(f, S.tone.ac.currentTime, 0.08);
}
$('tuneTone').onclick = () => (S.tone ? toneOff() : toneOn());

// ---------- trim calculator ----------
async function loadTrimList() { try { S.trimList = await api('GET', 'api/trim'); } catch { S.trimList = []; } }
async function loadTrim(name) {
  try { S.trim = await api('GET', 'api/trim/' + encodeURIComponent(name)); } catch { S.trim = null; }
  await loadTrimList();
}
function renderTrim(force) {
  const box = $('trimPanel'), t = S.trim, tgt = S.state.tune.target;
  // Rebuild only when the log changes, never on every sweep (keeps taps and typing intact).
  const key = JSON.stringify([t && t.name, t && t.target, t && t.entries.length, t && t.entries.length && t.entries[t.entries.length - 1].time, S.trimList.length, tgt]);
  if (!force && key === S.trimKey) return;
  S.trimKey = key;
  const others = S.trimList.filter((x) => !t || x.name !== t.name);
  const switcher = others.length ? `<label class="small">${T('Switch antenna')} <select id="trimSwitch"><option value="">–</option>${others.map((x) => `<option>${esc(x.name)}</option>`).join('')}</select></label>` : '';
  if (!t || !t.entries.length) {
    const defName = t ? t.name : T('antenna-{0}', new Date().toISOString().slice(5, 10));
    box.innerHTML = `<h3>${T('Trim calculator')}</h3>
      <div class="cutnote">${T('Measure the radiating element once, enter its length and tap <b>Start</b>. EasyVNA Web predicts the cut and learns this antenna\'s MHz/mm from every cut you log.')}</div>
      <div class="row"><input id="trimName" class="wide" value="${esc(defName)}" maxlength="80" aria-label="${T('Antenna name')}">
      <input id="trimLen" type="number" step="0.1" min="1" placeholder="${T('length mm')}" aria-label="${T('Element length in mm')}">
      <button id="trimStart" class="primary bigbtn" type="button">${T('Start')}</button></div><div class="row" style="margin-top:8px">${switcher}</div>`;
    $('trimStart').onclick = () => run(async () => {
      const name = $('trimName').value.trim(), len = parseFloat($('trimLen').value);
      if (!name) throw new Error(T('give the antenna a name'));
      if (!(len > 0)) throw new Error(T('enter the element length in mm'));
      S.trim = await api('POST', `api/trim/${encodeURIComponent(name)}/log`, { target: tgt, lengthMm: len });
      await loadTrimList(); renderTrim(true);
    });
  } else {
    const p = t.prediction, last = t.entries[t.entries.length - 1];
    const lc = liveCut();
    const note = cutNote(lc);
    const cut = lc.cut;
    const sugg = cut > 0.15 ? (lc.cautious ? lc.first : Math.round(cut * 0.8 * 10) / 10) : 0;
    const rows = t.entries.map((e, i) => `<tr><td>${i + 1}</td><td>${e.lengthMm.toFixed(1)}</td><td>${e.cutMm ? e.cutMm.toFixed(1) : '–'}</td><td>${mhz(e.freqHz)}</td><td>${sgn((e.freqHz - t.target) / 1e6, 2)}</td><td>${swrText(e.swrAtTarget)}</td></tr>`).join('');
    box.innerHTML = `<h3>${T('Trim calculator')} · ${esc(t.name)} <span class="muted small">${T('now {0} mm', last.lengthMm.toFixed(1))}</span></h3>
      <div class="trimgrid"><div>
        <div class="cutbig ${lc.cls}" id="cutBig">${lc.big}</div><div class="cutnote" id="cutNote">${esc(note)}</div>
        <div class="row"><span>${T('I cut')}</span><input id="trimCut" type="number" step="0.1" min="0" value="${sugg}" aria-label="${T('mm cut')}">
        <span>mm</span><button id="trimLog" class="primary bigbtn" type="button">${T('Measure &amp; log')}</button></div>
        <div class="cutnote">${p && p.cautious ? T('First cuts are cautious (60 %): this antenna\'s MHz/mm is not learnt yet, and you cannot lengthen a cut wire.') : T('Tip: cut a bit less than suggested (prefilled at 80 %), log, and repeat.')} ${T('Each log takes a fresh sweep.')}</div>
        <div class="row"><button id="trimUndo" class="ghost small" type="button">${T('Undo last log')}</button>
        <button id="trimNew" class="ghost small" type="button">${T('New antenna')}</button>${switcher}</div>
      </div><div>
        <canvas id="trimSpark" class="spark"></canvas>
        <table class="trimlog"><thead><tr><th>#</th><th>mm</th><th>${T('cut')}</th><th>${T('f res')}</th><th>${T('Δ target')}</th><th>${T('SWR@tgt')}</th></tr></thead><tbody>${rows}</tbody></table>
      </div></div>`;
    $('trimLog').onclick = () => run(async () => {
      const cut = parseFloat($('trimCut').value);
      if (!(cut >= 0)) throw new Error(T('enter how many mm you cut (0 if you only re-measure)'));
      $('trimLog').disabled = true; $('trimLog').textContent = T('Measuring…');
      try { S.trim = await api('POST', `api/trim/${encodeURIComponent(t.name)}/log`, { cutMm: cut }); }
      finally { renderTrim(true); }
      toast(T('Logged {0} mm → {1} MHz', S.trim.entries[S.trim.entries.length - 1].lengthMm.toFixed(1), mhz(S.trim.entries[S.trim.entries.length - 1].freqHz)),
        { undo: async () => { S.trim = await api('POST', `api/trim/${encodeURIComponent(t.name)}/undo`); renderTrim(true); } });
    });
    $('trimUndo').onclick = () => run(async () => {
      const e = t.entries[t.entries.length - 1];
      if (!(await ask(T('Remove the last log entry?'), T('{0} mm → {1} MHz will be removed from {2}.', e.lengthMm.toFixed(1), mhz(e.freqHz), t.name), T('Remove')))) return;
      S.trim = await api('POST', `api/trim/${encodeURIComponent(t.name)}/undo`); renderTrim(true);
    });
    $('trimNew').onclick = () => { S.trim = null; renderTrim(true); };
  }
  const sw = $('trimSwitch');
  if (sw) sw.onchange = () => run(async () => { if (!sw.value) return; await api('POST', `api/trim/${encodeURIComponent(sw.value)}/select`); await loadTrim(sw.value); renderTrim(true); });
  drawSpark();
}
// liveCut turns the live TUNE resonance into a cut using the learnt MHz/mm,
// so the big number always agrees with the TUNE readout above it. Until
// MHz/mm is learnt (prediction.cautious) only the first, cautious part of
// the cut is shown: 60 % rounded down to 0.5 mm, because a cut wire cannot
// be made longer again.
function firstCut(full) { return full > 0 ? Math.floor(full * 0.6 / 0.5 + 1e-9) * 0.5 : 0; }
function liveCut() {
  const t = S.trim, p = t && t.prediction, ti = S.res && S.res.tune;
  if (!p) return { big: '–', cls: '', cut: 0, first: 0, cautious: false };
  let cut = p.cutMm;
  const cautious = !!p.cautious;
  if (ti && ti.found && Math.abs(ti.target - t.target) < 1) {
    if (ti.direction === 'ok') return { big: T('✓ leave it'), cls: 'ok', cut: 0, first: 0, cautious };
    cut = (t.target - ti.resFreq) / 1e6 / p.mhzPerMm;
  }
  if (Math.abs(cut) < 0.15) return { big: T('✓ leave it'), cls: 'ok', cut, first: 0, cautious };
  if (cut < 0) return { big: T('DO NOT CUT · lengthen {0} mm', (-cut).toFixed(1)), cls: 'lengthen', cut, first: 0, cautious };
  if (!cautious) return { big: T('CUT {0} mm', cut.toFixed(1)), cls: '', cut, first: cut, cautious };
  const first = firstCut(cut);
  return { big: first > 0 ? T('FIRST CUT {0} mm', first.toFixed(1)) : T('TRIM < 0.5 mm'), cls: '', cut, first, cautious };
}
function cutNote(lc) {
  const t = S.trim, p = t && t.prediction; if (!p) return '';
  const last = t.entries[t.entries.length - 1];
  let note;
  if (lc.cut < -0.15) note = T('Resonance is above the target: the element is too short. Cutting makes it worse. Add a short extension or solder on wire, or accept the offset.');
  else if (lc.cut > 0.15 && lc.cautious) note = T('First cut {0} mm (full estimate {1} mm): cut only part of it until this antenna\'s MHz/mm is learnt, because you cannot lengthen a cut wire. Log it, then the next estimate uses what this cut did.', lc.first.toFixed(1), lc.cut.toFixed(1));
  else note = T('→ {0} mm for {1} MHz', (last.lengthMm - lc.cut).toFixed(1), mhzR(t.target));
  note += ' · ' + (p.method === 'fit'
    ? T('{0} MHz/mm learnt from {1} logs ({2} % from this antenna, textbook {3})', p.mhzPerMm.toFixed(2), p.points, Math.round(p.confidence * 100), p.priorMHzPerMm.toFixed(2))
    : T('first estimate L × f_res / f_target ({0} MHz/mm)', p.mhzPerMm.toFixed(2)));
  if (p.note) note += ' · ' + p.note;
  return note;
}
function updateCutBig() {
  const el = $('cutBig'); if (!el) return;
  const lc = liveCut();
  el.textContent = lc.big; el.className = 'cutbig ' + lc.cls;
  const n = $('cutNote'); if (n) n.textContent = cutNote(lc);
}
function drawSpark() {
  const cv = $('trimSpark'), t = S.trim; if (!cv || !t || !t.entries.length) return;
  const { ctx, w, h } = setup(cv);
  const fs = t.entries.map((e) => e.freqHz);
  let lo = Math.min(t.target, ...fs), hi = Math.max(t.target, ...fs);
  const pad = Math.max((hi - lo) * 0.15, 1e6); lo -= pad; hi += pad;
  const fx = (i) => fs.length === 1 ? w / 2 : 14 + i / (fs.length - 1) * (w - 28), fy = (f) => h - 14 - (f - lo) / (hi - lo) * (h - 26);
  ctx.strokeStyle = css('--accent'); ctx.setLineDash([5, 3]); ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(0, fy(t.target)); ctx.lineTo(w, fy(t.target)); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = css('--accent'); ctx.font = '11px system-ui, sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
  ctx.fillText(T('target {0}', mhzR(t.target)), w - 2, fy(t.target) - 2);
  ctx.strokeStyle = css('--series1'); ctx.lineWidth = 2; ctx.beginPath();
  fs.forEach((f, i) => (i ? ctx.lineTo(fx(i), fy(f)) : ctx.moveTo(fx(i), fy(f)))); ctx.stroke();
  ctx.fillStyle = css('--series1');
  fs.forEach((f, i) => { ctx.beginPath(); ctx.arc(fx(i), fy(f), 3.5, 0, 2 * Math.PI); ctx.fill(); });
  ctx.fillStyle = css('--ink2'); ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(T('resonance per log'), 4, 2);
}

// ---------- COMPARE wizard ----------
async function openCompare() {
  await run(async () => {
    if (S.state.tune.active) throw new Error(T('close TUNE first'));
    await api('POST', 'api/compare', { on: true });
    S.cmpKey = ''; S.cmpWasCont = S.state.continuous;
    $('cmpView').hidden = false; lockBody();
    if (!S.state.continuous) await api('POST', 'api/continuous', { on: true });
    renderCompare();
  });
}
$('cmpClose').onclick = () => run(async () => { $('cmpView').hidden = true; lockBody(); await api('POST', 'api/compare', { on: false }); if (!S.cmpWasCont) await api('POST', 'api/continuous', { on: false }); drawAll(); });
function renderCompare() {
  const st = S.state, c = st.compare, r = S.res, live = r && r.compare;
  const body = $('cmpBody');
  const key = JSON.stringify([c.hasA, c.aName, c.aTime, c.hasUndo, c.leaderboard.map((e) => e.name + e.time)]);
  if (key === S.cmpKey) { updateCompareLive(); drawAll(); return; }
  S.cmpKey = key;
  $('cmpBand').textContent = live ? `${live.band.name === 'sweep' ? T('whole sweep') : T('{0} MHz band', live.band.name)} ${mhzR(live.band.lo)}–${mhzR(live.band.hi)} MHz` : '';
  const note = `<div class="note">${T('Relative measurement: only the difference between antennas counts, so <b>no THRU calibration is needed</b>. Keep the reference antenna, the cables and the distance exactly the same for every antenna.')}</div>`;
  const undo = c.hasUndo ? `<button id="cmpUndo" class="ghost small" type="button">${T('Undo last change')}</button>` : '';
  if (!c.hasA) {
    body.innerHTML = `<div class="step"><span class="num">1</span>${T('Port 1 → fixed reference antenna.<br>Port 2 → antenna <b>A</b> (your baseline).')}</div>
      <div class="stepsub">${T('When the reading below is steady, name it and tap <b>Store A</b>.')}</div>
      <div><div class="tl">${T('Live S21 in band')}</div><div class="livebig" id="cmpLive">…</div></div>
      <div class="row"><input id="cmpAName" class="wide" value="${esc(S.cmpAName)}" maxlength="40" aria-label="${T('Name of antenna A')}">
      <button id="cmpStoreA" class="primary bigbtn" type="button">${T('Store A')}</button>${undo}</div>${note}`;
    $('cmpStoreA').onclick = () => run(async () => {
      S.cmpAName = $('cmpAName').value.trim() || 'A';
      const res = await api('POST', 'api/compare/a', { name: S.cmpAName });
      toast(res.message, { undo: async () => { await api('POST', 'api/compare/undo'); } });
    });
  } else {
    const rows = c.leaderboard.map((e, i) => {
      const isA = e.name === c.aName && i === c.leaderboard.findIndex((x) => x.name === c.aName) && e.meanDB === 0 && e.worstDB === 0;
      const cl = e.meanDB > 0.05 ? 'pos' : e.meanDB < -0.05 ? 'neg' : '';
      return `<tr><td>${i + 1}</td><td><b>${esc(e.name)}</b>${isA ? ' <span class="muted">(A)</span>' : ''}</td><td class="${cl}">${isA ? T('0.0 (ref)') : sgn(e.meanDB) + ' dB'}</td><td>${isA ? '–' : sgn(e.worstDB) + ' dB'}</td><td>${isA ? '–' : sgn(e.bestDB) + ' dB'}</td></tr>`;
    }).join('');
    body.innerHTML = `<div class="step"><span class="num">2</span>${T('Swap port 2 to the next antenna (keep everything else still).')}</div>
      <div class="stepsub">${T('A = <b>{0}</b>, stored {1} on the {2} profile.', esc(c.aName), hhmm(c.aTime), esc(c.profile))}</div>
      <div class="tunebig"><div class="tcell"><div class="tl">${T('Δ vs A in band (average)')}</div><div class="livebig" id="cmpLive">…</div><div id="cmpWB" class="stepsub"></div></div>
      <div class="tcell"><div class="tl">${T('Name this antenna')}</div><div class="row" style="margin-top:6px"><input id="cmpName" class="wide" value="${esc(S.cmpName)}" maxlength="40" aria-label="${T('Antenna name')}">
      <button id="cmpAdd" class="primary bigbtn" type="button">${T('Add to leaderboard')}</button></div></div></div>
      <canvas id="cmpPlot" class="plot cmpplot"></canvas>
      <table class="board"><thead><tr><th>#</th><th>${T('Antenna')}</th><th>${T('Δ in band (avg)')}</th><th>${T('worst')}</th><th>${T('best')}</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="row">${undo}<button id="cmpReA" class="ghost small" type="button">${T('Replace A with the current antenna')}</button>
      <button id="cmpReset" class="ghost small" type="button">${T('Start over')}</button></div>${note}`;
    $('cmpAdd').onclick = () => run(async () => {
      S.cmpName = $('cmpName').value.trim();
      const res = await api('POST', 'api/compare/add', { name: S.cmpName });
      toast(res.message, { undo: async () => { await api('POST', 'api/compare/undo'); } });
      S.cmpName = nextName(S.cmpName);
    });
    $('cmpReA').onclick = () => run(async () => {
      const n = c.leaderboard.length - 1;
      if (!(await ask(T('Replace antenna A?'), n === 1 ? T('The current antenna becomes the new A. The {0} result measured against {1} will be cleared (Undo restores them).', n, c.aName) : T('The current antenna becomes the new A. The {0} results measured against {1} will be cleared (Undo restores them).', n, c.aName), T('Replace A')))) return;
      const res = await api('POST', 'api/compare/a', { name: $('cmpName').value.trim() || 'A' });
      toast(res.message, { undo: async () => { await api('POST', 'api/compare/undo'); } });
    });
    $('cmpReset').onclick = () => run(async () => {
      if (!(await ask(T('Start over?'), T('Clears A ({0}) and {1} result(s). Undo restores them.', c.aName, c.leaderboard.length - 1), T('Start over')))) return;
      await api('DELETE', 'api/compare');
      toast(T('Compare cleared'), { undo: async () => { await api('POST', 'api/compare/undo'); } });
    });
  }
  const u = $('cmpUndo'); if (u) u.onclick = () => run(async () => { await api('POST', 'api/compare/undo'); toast(T('Restored')); });
  updateCompareLive(); drawAll();
}
function nextName(n) { const m = /^(.*?)(\d+)$/.exec(n); if (m) return m[1] + (Number(m[2]) + 1); if (/^[A-Y]$/.test(n)) return String.fromCharCode(n.charCodeAt(0) + 1); return n + ' 2'; }
function updateCompareLive() {
  const el = $('cmpLive'), live = S.res && S.res.compare; if (!el) return;
  if (!live) { el.textContent = '…'; el.className = 'livebig'; return; }
  if (!S.state.compare.hasA) { el.innerHTML = `${live.bandDB.toFixed(1)}<small style="font-size:.35em"> dB</small>`; el.className = 'livebig'; return; }
  if (!live.ready) { el.innerHTML = `<span style="font-size:.35em">${esc(live.problem)}</span>`; el.className = 'livebig'; return; }
  el.innerHTML = `${sgn(live.meanDB)}<small style="font-size:.35em"> dB</small>`;
  el.className = 'livebig ' + (live.meanDB > 0.5 ? 'up' : live.meanDB < -0.5 ? 'down' : '');
  const wb = $('cmpWB'); if (wb) wb.textContent = T('worst {0} dB @ {1} · best {2} dB @ {3} MHz', sgn(live.worstDB), mhz(live.worstFreq), sgn(live.bestDB), mhz(live.bestFreq));
}
function drawCmpPlot() {
  const cv = $('cmpPlot'), r = S.res, live = r && r.compare; if (!cv || !live || !live.delta) return;
  let lo = -6, hi = 6;
  for (const v of live.delta) { if (v < lo) lo = v; if (v > hi) hi = v; }
  lo = Math.max(-60, Math.floor(lo / 3) * 3); hi = Math.min(30, Math.ceil(hi / 3) * 3);
  const rr = Object.assign({}, r, { config: Object.assign({}, r.config, { bands: [live.band].filter((b) => b.name !== 'sweep') }) });
  drawLine(cv, { r: rr, ys: [{ y: live.delta, color: css('--series1'), label: T('Δ vs A') }], ymin: lo, ymax: hi, yticks: niceTicks(lo, hi, 6),
    yfmt: (t) => (t > 0 ? '+' : '') + t + ' dB', hlines: [{ y: 0, label: 'A' }], noCursor: true, legend: true });
}

// ---------- REPORT ----------
async function openReport() {
  $('repView').hidden = false; lockBody();
  const st = S.state;
  await loadTrimList();
  let reports = [];
  try { reports = await api('GET', 'api/reports'); } catch { /* ignore */ }
  let batches = [];
  try { batches = (await api('GET', 'api/batches')).filter((b) => b.n > 0); } catch { /* ignore */ }
  const ch = st.reportChoices;
  const name = st.trimActive || (S.trim && S.trim.name) || T('antenna-{0}', new Date().toISOString().slice(0, 10));
  $('repBody').innerHTML = `<div class="step">${T('Make a printable report')}</div>
    <div class="stepsub">${T('It opens in a new tab (Print → Save as PDF) and is saved in {0}.', HOST ? T('this browser') : T('the data directory'))}</div>
    <label class="stepsub">${T('Antenna name')}<br><input id="repName" class="wide" style="font-size:18px;padding:8px 10px;width:100%;max-width:420px" value="${esc(name)}" maxlength="80"></label>
    <div class="stepsub">${T('<b>Include these sweeps</b> (latest of each profile):')}</div>
    <div class="choices">${ch.length ? ch.map((c) => `<label><input type="checkbox" checked value="${esc(c.profile)}"> <b>${esc(c.label)}</b> <span class="muted">${c.file ? T('opened {0}', hhmm(c.time)) + ' · ' + T('not live') : T('swept {0}', hhmm(c.time))}</span> ${c.verdict ? badge(c.verdict) : ''}</label>`).join('')
      : `<span class="muted">${T('No profile sweeps yet: tap a profile first.')}</span>`}</div>
    <label class="stepsub">${T('Trim log')} <select id="repTrim"><option value="">${T('none')}</option>${S.trimList.map((t) => `<option ${t.name === st.trimActive ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
    ${batches.length ? `<label class="stepsub">${T('Batch statistics')} <select id="repBatch"><option value="">${T('none')}</option>${batches.map((b) => `<option value="${esc(b.id)}" ${b.id === st.batch.active ? 'selected' : ''}>${esc(b.name)} (${b.n})</option>`).join('')}</select></label>` : ''}
    <div class="stepsub">${st.compare.leaderboard.length > 1 ? T('S21 compare results ({0} vs {1}) are included.', st.compare.leaderboard.length - 1, esc(st.compare.aName)) : T('No S21 compare results yet.')}</div>
    <label class="stepsub">${T('Notes (optional)')}<textarea id="repNotes" placeholder="${T('e.g. 3D-printed enclosure, 10 cm RG316 pigtail')}"></textarea></label>
    <div class="sheetform">${linkField('repLink')}<div class="wide">${photoBox('repPhoto', T('Antenna photo (optional, remembered with the antenna)'))}</div>${smallPrintFields('rep_')}</div>
    ${S.res && !S.res.tune && !S.res.source ? `<div class="stepsub measline" id="repMeas">${S.res.multi ? T('<b>Measurement:</b> {0}', esc(S.res.multi.text)) : T('Measurement: the latest single sweep of each profile.')} ${measureCtl('rep')}</div>` : ''}
    <div class="row"><button id="repGo" class="primary bigbtn" type="button">${T('Create report')}</button></div>
    ${reports.length ? `<div class="stepsub">${T('<b>Earlier reports</b>')}</div><div class="choices">${reports.slice(0, 8).map((r) => `<label><a href="api/reports/${encodeURIComponent(r.file)}" target="_blank" rel="noopener">${esc(r.file)}</a> <span class="muted">${new Date(r.time).toLocaleString()}</span> <a class="btn ghost small" href="api/reports/${encodeURIComponent(r.file)}?download=1">${T('download')}</a></label>`).join('')}</div>` : ''}`;
  bindLink('repLink');
  const repAnt = async () => { // photo and link of the antenna with this name
    let a = null;
    try { a = await api('GET', 'api/antennas/' + encodeURIComponent($('repName').value.trim())); } catch { /* new antenna */ }
    S.repPhoto = (a && a.photo) || ''; $('repLink').value = (a && a.link) || ''; $('repLink').oninput();
    $('rep_Cap').value = (a && a.photoCaption) || ''; if (a) $('rep_Note').value = a.linkNote || '';
    bindPhoto('repPhoto', 'repView', () => S.repPhoto, (v) => { S.repPhoto = v; });
  };
  $('repName').onchange = () => run(repAnt);
  bindMeasureCtl('rep', () => ({ for: 'measure' }), () => { const e = $('repMeas'); if (e && S.res && S.res.multi) e.innerHTML = T('<b>Measurement:</b> {0}', esc(S.res.multi.text)); });
  await repAnt();
  $('repGo').onclick = () => run(async () => {
    const link = linkValue('repLink');
    const profiles = [...document.querySelectorAll('#repBody .choices input[type=checkbox]:checked')].map((x) => x.value);
    const w = window.open('', '_blank');
    try {
      const r = await api('POST', 'api/report', { name: $('repName').value.trim(), notes: $('repNotes').value, profiles, trim: $('repTrim').value, batch: $('repBatch') ? $('repBatch').value : '',
        photo: S.repPhoto || '', link, ...(await smallPrintValues('rep_')) });
      if (HOST) await HOST.openReport(w, r.url, r.file);
      else if (w) w.location = r.url; else location.href = r.url;
      toast(T('Report saved: {0}', r.file));
    } catch (e) { if (w) w.close(); throw e; }
  });
}
$('repClose').onclick = () => { $('repView').hidden = true; lockBody(); };

// ---------- PRINT: one-page antenna sheet ----------
const ANT_TYPES = ['¼λ whip', '½λ dipole', 'helical / spring', 'PCB / chip', 'ground plane', 'Yagi', 'other'];
const CONNECTORS = ['SMA male', 'SMA female', 'RP-SMA male', 'RP-SMA female', 'u.FL / IPEX', 'N male', 'BNC male'];
const BAND_PURPOSE = { 433: '433 MHz LoRa (EU433)', 869: '869 MHz LoRa EU (EU868)', 915: '915 MHz LoRa US / AU (US915)' };
const SHEET_TEXT = [['type', T('Type'), 'antTypes'], ['band', T('Band / purpose')], ['connector', T('Connector'), 'antConns'], ['lengthMm', T('Physical length (mm)')],
  ['ground', T('Ground plane / mounting')], ['cable', T('Feed cable (type, length)')], ['maker', T('Maker / source')], ['owner', T('Owner / location')]];
function sheetBand() {
  const st = S.state, p = currentProfile();
  if (BAND_PURPOSE[st.config.profile]) return BAND_PURPOSE[st.config.profile];
  return p && !p.identify ? p.label + ' MHz' : '';
}
// ---------- photos and links (antenna sheet, report, batch) ----------
// A photo can be chosen, dropped or pasted (Ctrl+V, or "Paste image" where
// the browser lets pages read the clipboard). It is stored as a data: URL:
// small PNG / JPEG / WebP files as they are, anything else re-encoded as a
// JPEG (quality 0.85) at most 1600 px on its long side, so phone photos do
// not bloat the stored data and its exports.
const PHOTO_MAX = 1600;
function readDataURL(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
}
async function preparePhoto(blob) {
  if (!blob || !/^image\//.test(blob.type || '')) throw new Error(T('that is not an image: use a JPEG, PNG or WebP photo'));
  if (blob.size > 60e6) throw new Error(T('the image is too large (over 60 MB)'));
  let bmp;
  try { bmp = await createImageBitmap(blob); } catch { throw new Error(T('this image cannot be read: use a JPEG, PNG or WebP photo')); }
  const big = Math.max(bmp.width, bmp.height);
  if (/^image\/(png|jpeg|webp)$/.test(blob.type) && blob.size <= 400e3 && big <= PHOTO_MAX) { if (bmp.close) bmp.close(); return readDataURL(blob); }
  let out = '';
  for (const [max, q] of [[PHOTO_MAX, 0.85], [1200, 0.75], [900, 0.7]]) {
    const k = Math.min(1, max / big), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    out = c.toDataURL('image/jpeg', q);
    if (out.length < 2.5e6) break;
  }
  if (bmp.close) bmp.close();
  return out;
}
// photoBox is the photo field: preview, choose / paste / remove, drop zone.
function photoBox(id, label) {
  return `<div class="photorow" id="${id}Box"><div class="phead">${label || T('Photo (optional)')} <span class="small muted">${T('· paste it (Ctrl+V), drop a file here, or')}</span></div>
    <div class="row"><img id="${id}Prev" alt="${T('Photo')}" hidden>
      <button type="button" class="ghost small" id="${id}Pick">${T('Choose file…')}</button>
      <button type="button" class="ghost small" id="${id}Paste" title="${T('Paste an image copied from another program or a web page')}">${T('Paste image')}</button>
      <button type="button" class="ghost small" id="${id}Del" hidden>${T('Remove')}</button>
      <input id="${id}File" type="file" accept="image/*" hidden></div>
    <div class="small muted" id="${id}Msg"></div></div>`;
}
// bindPhoto wires a photoBox in the overlay ov; get / set read and store
// the data: URL. Ctrl+V anywhere in that overlay pastes into it.
function bindPhoto(id, ov, get, set) {
  const show = () => {
    const v = get(), img = $(id + 'Prev');
    img.hidden = !v; img.src = v || ''; $(id + 'Del').hidden = !v;
    $(id + 'Pick').textContent = v ? T('Replace…') : T('Choose file…');
  };
  const take = async (blob, how) => {
    const msg = $(id + 'Msg');
    try { set(await preparePhoto(blob)); msg.textContent = how ? (how === 'added' ? T('Photo added.') : T('Photo pasted.')) : ''; } catch (e) { msg.textContent = e.message; toast(e.message, { err: true }); }
    show();
  };
  $(id + 'Pick').onclick = () => { $(id + 'File').value = ''; $(id + 'File').click(); };
  $(id + 'File').onchange = (e) => { const f = e.target.files[0]; if (f) take(f, 'added'); };
  $(id + 'Del').onclick = () => { set(''); $(id + 'Msg').textContent = ''; show(); };
  $(id + 'Paste').onclick = async () => {
    const msg = $(id + 'Msg');
    try {
      if (!navigator.clipboard || !navigator.clipboard.read) throw new Error('no clipboard');
      for (const item of await navigator.clipboard.read()) {
        const t = item.types.find((x) => x.startsWith('image/'));
        if (t) { await take(await item.getType(t), 'pasted'); return; }
      }
      msg.textContent = T('The clipboard has no image: copy a photo first (or drop / choose a file).');
    } catch {
      msg.textContent = T('This browser does not let the page read the clipboard here: press Ctrl+V (⌘V on a Mac) instead, drop the file here, or choose it.');
    }
  };
  const box = $(id + 'Box');
  box.ondragover = (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); box.classList.add('over'); } };
  box.ondragleave = () => box.classList.remove('over');
  box.ondrop = (e) => {
    e.preventDefault(); box.classList.remove('over');
    const f = e.dataTransfer && [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
    if (f) take(f, 'added'); else { $(id + 'Msg').textContent = T('Drop an image file (JPEG, PNG or WebP).'); }
  };
  S.photoTargets = S.photoTargets || {};
  S.photoTargets[ov] = (blob) => take(blob, 'pasted');
  show();
}
// Ctrl+V with an image on the clipboard goes to the photo of the open
// dialog (unless the text cursor is in a field and there is text to paste).
document.addEventListener('paste', (e) => {
  const ov = ['sheetView', 'repView', 'batchView'].find((v) => !$(v).hidden);
  const target = ov && S.photoTargets && S.photoTargets[ov];
  if (!target || !$(ov).querySelector('.photorow') || !e.clipboardData) return;
  const items = [...e.clipboardData.items];
  const img = items.find((i) => i.kind === 'file' && i.type.startsWith('image/'));
  if (!img) return;
  const typing = /INPUT|TEXTAREA/.test((document.activeElement || {}).tagName || '') && items.some((i) => i.type === 'text/plain');
  if (typing) return;
  e.preventDefault();
  target(img.getAsFile());
});
// linkField is the "Product / source link" input: http(s) only, checked
// as it is typed (the server checks it again and removes tracking
// parameters).
function linkField(id, value) {
  return `<label class="wide linkfield">${T('Product / source link (optional)')}<input id="${id}" type="url" inputmode="url" maxlength="2000" placeholder="${T('https://… (shop or datasheet page)')}" value="${esc(value || '')}">
    <span class="small muted" id="${id}Msg">${T('Printed as a short address and a QR code; never opened by EasyVNA Web.')}</span></label>`;
}
function linkOK(v) { v = (v || '').trim(); return !v || /^https?:\/\/[^\s/?#]+/i.test(v); }
function bindLink(id) {
  const inp = $(id), msg = $(id + 'Msg'), def = msg.textContent;
  inp.oninput = () => { const ok = linkOK(inp.value); inp.classList.toggle('bad', !ok); msg.textContent = ok ? def : T('Only web addresses starting with http:// or https:// are accepted.'); msg.classList.toggle('badtxt', !ok); };
}
function linkValue(id) {
  const v = $(id).value.trim();
  if (!linkOK(v)) throw new Error(T('the link must be a web address starting with http:// or https://'));
  return v;
}
function linkHTML(link, text) {
  return link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(text || link)}</a>` : '';
}
function sheetFill(a) {
  for (const [k] of SHEET_TEXT) $('sh_' + k).value = a[k] ? String(a[k]) : '';
  if (!a.band) $('sh_band').value = sheetBand();
  $('sh_notes').value = a.notes || '';
  $('sh_link').value = a.link || ''; $('sh_link').oninput && $('sh_link').oninput();
  S.sheetPhoto = a.photo || '';
  if ($('sh_Cap')) { $('sh_Cap').value = a.photoCaption || ''; if (a.name) $('sh_Note').value = a.linkNote || ''; }
  if ($('shPhotoBox')) bindPhoto('shPhoto', 'sheetView', () => S.sheetPhoto, (v) => { S.sheetPhoto = v; });
}
function sheetCollect() {
  const a = { name: $('sh_name').value.trim(), notes: $('sh_notes').value, photo: S.sheetPhoto || '', link: linkValue('sh_link') };
  for (const [k] of SHEET_TEXT) a[k] = $('sh_' + k).value.trim();
  a.lengthMm = Number(a.lengthMm) || 0;
  if (!a.name) throw new Error(T('give the antenna a name (the only required field)'));
  return a;
}
async function sheetLoad(name, keepIfNone) {
  let a = null;
  try { a = await api('GET', 'api/antennas/' + encodeURIComponent(name)); } catch { /* new antenna */ }
  if (a) { sheetFill(a); $('shKnown').textContent = T('Known antenna: fields filled from {0}.', new Date(a.updated).toLocaleString()); }
  else { if (!keepIfNone) sheetFill({}); $('shKnown').textContent = name ? T('New antenna: its details are remembered for next time.') : ''; }
}
async function openSheet() {
  if (!S.res) throw new Error(T('sweep the antenna first: the sheet shows the latest sweep'));
  if (S.state.tune.active) throw new Error(T('close TUNE first'));
  let list = [];
  try { list = await api('GET', 'api/antennas'); } catch { /* none yet */ }
  const name = S.sheetName || S.state.trimActive || (S.trim && S.trim.name) || (list[0] && list[0].name) || '';
  const opts = (xs) => xs.map((x) => `<option value="${esc(x)}">`).join('');
  $('sheetBody').innerHTML = `<div class="step">${T('Antenna sheet')}</div>
    <div class="stepsub">${T('One page with the key figures and all graphs of the latest sweep ({0}–{1} MHz, {2}). Only the name is needed. The details are remembered per antenna name; the sheet is also saved in {3}.', esc(mhzR(S.res.config.start)), esc(mhzR(S.res.config.stop)), hhmm(S.res.time), HOST ? T('this browser') : T('the data directory'))}</div>
    <datalist id="antNames">${opts(list.map((x) => x.name))}</datalist><datalist id="antTypes">${opts(ANT_TYPES)}</datalist><datalist id="antConns">${opts(CONNECTORS)}</datalist>
    <div class="sheetform">
      <label class="wide">${T('Antenna name / ID *')}<input id="sh_name" list="antNames" maxlength="80" required value="${esc(name)}" placeholder="${T('e.g. whip-A or SN 0042')}"></label>
      ${SHEET_TEXT.map(([k, l, dl]) => `<label>${l}<input id="sh_${k}" ${dl ? `list="${dl}"` : ''} ${k === 'lengthMm' ? 'type="number" min="0" step="0.1"' : 'maxlength="120"'}></label>`).join('')}
      <label class="wide">${T('Notes')}<textarea id="sh_notes" maxlength="2000" placeholder="${T('e.g. 3D-printed enclosure, measured in free air 1 m above the bench')}"></textarea></label>
      ${linkField('sh_link')}
      <div class="wide">${photoBox('shPhoto')}</div>
      ${smallPrintFields('sh_')}
    </div>
    <div class="stepsub measline" id="shMeas">${S.res.multi ? T('<b>Measurement:</b> {0}', esc(S.res.multi.text)) : T('Measurement: the latest single sweep.')} ${S.res.source ? '' : measureCtl('sh')}</div>
    <div class="stepsub muted" id="shKnown"></div>
    <div class="row"><button id="shPrint" class="primary bigbtn" type="button">${T('Print sheet')}</button>
      <button id="shSave" class="bigbtn" type="button">${T('Save sheet (HTML)')}</button>
      <button id="shCancel" class="ghost" type="button">${T('Cancel')}</button></div>`;
  $('sheetView').hidden = false; lockBody();
  sheetFill({});
  if (name) await sheetLoad(name, false);
  $('sh_name').onchange = () => run(() => sheetLoad($('sh_name').value.trim(), true));
  bindLink('sh_link');
  const make = async () => { const a = Object.assign(sheetCollect(), await smallPrintValues('sh_')); S.sheetName = a.name; return api('POST', 'api/sheet', { antenna: a }); };
  bindMeasureCtl('sh', () => ({ for: 'measure' }), () => { const e = $('shMeas'); if (e && S.res && S.res.multi) e.innerHTML = T('<b>Measurement:</b> {0}', esc(S.res.multi.text)); });
  $('shPrint').onclick = () => run(async () => {
    const w = window.open('', '_blank');
    try {
      const r = await make();
      if (HOST) await HOST.openReport(w, r.url, r.file, '#print');
      else if (w) w.location = r.url + '#print'; else location.href = r.url + '#print';
      closeSheet(); toast(T('Sheet saved: {0}', r.file));
    } catch (e) { if (w) w.close(); throw e; }
  });
  $('shSave').onclick = () => run(async () => {
    const r = await make();
    const a = document.createElement('a');
    a.href = r.url + '?download=1'; a.download = r.file; a.hidden = true;
    document.body.appendChild(a); a.click(); a.remove();
    toast(T('Sheet saved: {0}', r.file));
  });
  $('shCancel').onclick = closeSheet;
}
function closeSheet() { $('sheetView').hidden = true; lockBody(); }
$('sheetClose').onclick = closeSheet;

// ---------- HISTORY: one antenna over time ----------
async function openHistory() {
  let list = [];
  try { list = await api('GET', 'api/antennas'); } catch { /* none yet */ }
  const name = (S.hist && S.hist.name) || S.sheetName || S.state.trimActive || (S.trim && S.trim.name) || (list[0] && list[0].name) || '';
  const canLog = S.res && !S.res.tune;
  $('histBody').innerHTML = `<div class="step">${T('Antenna history')}</div>
    <div class="stepsub">${T('Each sheet, each report and each <b>Log this measurement</b> keeps a short summary of the antenna (resonance, SWR, return loss, R + jX, Q, calibration). Comparing the latest with the earlier ones of the same band shows drift: a moved resonance, a worse SWR, or signs of loss such as water in the coax.')}</div>
    <datalist id="histNames">${list.map((x) => `<option value="${esc(x.name)}">`).join('')}</datalist>
    <div class="row"><label class="stepsub">${T('Antenna name')}<br><input id="histName" class="wide" list="histNames" maxlength="80" value="${esc(name)}" placeholder="${T('e.g. whip-A or SN 0042')}" style="font-size:18px;padding:8px 10px;width:100%;max-width:420px"></label></div>
    <div class="row"><button id="histLog" class="primary bigbtn" type="button" ${canLog ? '' : 'disabled'}>${T('Log this measurement')}</button>
      <span class="muted small" id="histWhat">${canLog ? T('{0} of {1}, {2}–{3} MHz', S.res.source ? T('file {0}', esc(S.res.source.file)) : S.res.multi ? esc(S.res.multi.text) : T('sweep'), hhmm(S.res.time), mhzR(S.res.freq[0]), mhzR(S.res.freq[S.res.freq.length - 1])) : T('sweep a profile first')}</span>
      ${canLog && !S.res.source ? `<span class="small">${T('or first {0}', measureCtl('hi'))}</span>` : ''}</div>
    <div id="histInfo"></div>`;
  $('histView').hidden = false; lockBody();
  $('histName').onchange = () => run(() => loadHistory($('histName').value.trim()));
  bindMeasureCtl('hi', () => ({ for: 'measure' }), () => { const e = $('histWhat'); if (e && S.res && S.res.multi) e.textContent = T('{0} of {1}: tap Log this measurement', S.res.multi.text, hhmm(S.res.time)); });
  $('histLog').onclick = () => run(async () => {
    const n = $('histName').value.trim();
    if (!n) throw new Error(T('give the antenna a name'));
    S.hist = await api('POST', `api/antennas/${encodeURIComponent(n)}/history`);
    renderHistory(); renderTiles();
    toast(T('Logged for {0}', n) + (S.hist.drift && S.hist.drift.warnings.length ? T(': see the drift warnings') : ''),
      { undo: async () => { S.hist = await api('POST', `api/antennas/${encodeURIComponent(n)}/history/undo`); renderHistory(); renderTiles(); } });
  });
  if (name) await loadHistory(name); else renderHistory();
}
async function loadHistory(name) {
  if (!name) { S.hist = null; renderHistory(); return; }
  S.hist = await api('GET', `api/antennas/${encodeURIComponent(name)}/history`);
  renderHistory(); renderTiles();
}
const HIST_LEVEL = { warn: 'warn', bad: 'bad', info: 'warn' };
function renderHistory() {
  const box = $('histInfo'); if (!box) return;
  const hv = S.hist;
  if (!hv || !hv.history.length) { box.innerHTML = `<div class="empty">${hv ? T('No measurements logged for {0} yet.', esc(hv.name)) : T('No measurements logged yet.')}</div>`; return; }
  const d = hv.drift, h = hv.history, last = h[h.length - 1];
  const group = h.filter((e) => e.profile === last.profile && e.band === last.band).slice(-40);
  const warns = d ? d.warnings.map((w) => `<div class="wbanner ${HIST_LEVEL[w.level]}"><span class="wi">${w.level === 'info' ? 'i' : '!'}</span><div><b>${esc(w.title)}</b>${esc(w.text)}</div></div>`).join('') : '';
  const z = (e) => fmtZ(e.r, e.x);
  const rows = h.slice(-15).reverse().map((e) => `<tr><td>${new Date(e.measured).toLocaleString()}</td><td>${esc(e.band ? e.band + ' MHz' : e.range)}</td>
    <td>${e.source === 'file' ? T('file {0}', esc(e.file || '')) : T('live')}</td><td>${esc(e.kind)}</td><td><b>${e.resFreq ? mhz(e.resFreq) : '–'}</b></td>
    <td>${e.swrAtTarget ? swrText(e.swrAtTarget) : '–'}</td><td>${e.worstSWR ? swrText(e.worstSWR) : '–'}</td><td>${e.rl ? e.rl.toFixed(1) : '–'}</td>
    <td>${z(e)}</td><td>${e.q ? e.q.toFixed(0) : '–'}</td><td>${esc(e.cal)}</td></tr>`).join('');
  box.innerHTML = `${warns}<div class="histline">${esc(d ? d.line : '')}</div>
    <div class="histspark"><canvas id="histRes" aria-label="${T('Resonance per logged measurement')}"></canvas><canvas id="histSWR" aria-label="${T('Worst SWR per logged measurement')}"></canvas></div>
    <div class="small muted">${group.length === 1 ? T('Graphs: the {0} logged measurement of the {1} ({2}), oldest left.', group.length, esc(last.band ? T('{0} MHz band', last.band) : last.range), esc(last.profile)) : T('Graphs: the {0} logged measurements of the {1} ({2}), oldest left.', group.length, esc(last.band ? T('{0} MHz band', last.band) : last.range), esc(last.profile))}</div>
    <div class="histwrap"><table class="hist"><thead><tr><th>${T('Measured')}</th><th>${T('Band')}</th><th>${T('Source')}</th><th>${T('Logged by')}</th><th>${T('Resonance MHz')}</th><th>${T('SWR @ target')}</th><th>${T('Worst SWR')}</th><th>RL dB</th><th>R + jX</th><th>Q</th><th>${T('Calibration')}</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="row"><a class="btn ghost small" href="api/antennas/${encodeURIComponent(hv.name)}/history.csv" download>${T('Export history (CSV)')}</a>
      <button id="histUndo" class="ghost small" type="button">${T('Remove the last entry')}</button></div>`;
  $('histUndo').onclick = () => run(async () => {
    if (!(await ask(T('Remove the last entry?'), T('The measurement of {0} is removed from the history of {1}.', new Date(last.measured).toLocaleString(), hv.name), T('Remove')))) return;
    S.hist = await api('POST', `api/antennas/${encodeURIComponent(hv.name)}/history/undo`); renderHistory(); renderTiles();
  });
  drawHistSpark($('histRes'), group.map((e) => e.resFreq / 1e6), T('resonance (MHz)'), last.target ? [{ y: last.target / 1e6, label: T('target {0}', mhzR(last.target)) }] : [], 2);
  const hasWorst = group.some((e) => e.worstSWR);
  drawHistSpark($('histSWR'), group.map((e) => (hasWorst ? e.worstSWR : e.swrAtTarget)), hasWorst ? T('worst SWR in band') : T('SWR at target'),
    [{ y: goodLim(lim()), label: String(+goodLim(lim()).toFixed(2)) }, { y: lim(), label: String(+lim().toFixed(2)) }], 2);
}
// drawHistSpark draws one small series (one point per logged measurement).
function drawHistSpark(cv, ys, title, lines, dec) {
  if (!cv) return;
  const { ctx, w, h } = setup(cv);
  const vals = ys.filter((v) => v > 0);
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillStyle = css('--ink2'); ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(title, 6, 4);
  if (!vals.length) { ctx.fillStyle = css('--muted'); ctx.textAlign = 'center'; ctx.fillText(T('no data'), w / 2, h / 2); return; }
  let lo = Math.min(...vals), hi = Math.max(...vals);
  for (const l of lines) if (Math.abs(l.y - (lo + hi) / 2) < Math.max(hi - lo, Math.abs(hi) * 0.01) * 2) { lo = Math.min(lo, l.y); hi = Math.max(hi, l.y); }
  const pad = Math.max((hi - lo) * 0.15, Math.abs(hi) * 0.002, 0.05); lo -= pad; hi += pad;
  const fx = (i) => ys.length === 1 ? w / 2 : 14 + i / (ys.length - 1) * (w - 60), fy = (v) => h - 10 - (v - lo) / (hi - lo) * (h - 30);
  ctx.setLineDash([4, 3]); ctx.lineWidth = 1; ctx.strokeStyle = css('--axis'); ctx.fillStyle = css('--axis'); ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
  for (const l of lines) { if (l.y < lo || l.y > hi) continue; ctx.beginPath(); ctx.moveTo(0, fy(l.y)); ctx.lineTo(w, fy(l.y)); ctx.stroke(); ctx.fillText(l.label, w - 2, fy(l.y) - 1); }
  ctx.setLineDash([]);
  ctx.strokeStyle = css('--series1'); ctx.fillStyle = css('--series1'); ctx.lineWidth = 2; ctx.beginPath();
  let pen = false;
  ys.forEach((v, i) => { if (!(v > 0)) { pen = false; return; } if (pen) ctx.lineTo(fx(i), fy(v)); else { ctx.moveTo(fx(i), fy(v)); pen = true; } });
  ctx.stroke();
  ys.forEach((v, i) => { if (v > 0) { ctx.beginPath(); ctx.arc(fx(i), fy(v), 3.5, 0, 2 * Math.PI); ctx.fill(); } });
  const lastV = vals[vals.length - 1];
  ctx.fillStyle = css('--ink'); ctx.font = '600 12px system-ui, sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  ctx.fillText(lastV.toFixed(dec), w - 4, Math.max(18, Math.min(h - 10, fy(lastV))));
}
$('aHist').onclick = () => run(openHistory);
$('histClose').onclick = () => { $('histView').hidden = true; lockBody(); };

// ---------- BATCH: a lot of antennas, one after the other ----------
// The server keeps the batches (batches/<id>.json), computes every figure
// (tuning of each antenna against TUNE's target, lot statistics, outliers)
// and runs auto-capture on the live sweeps; this view shows it.
const BSTATUS = { tuned: 'good', ok: 'good', shorten: 'ok', lengthen: 'ok', bad: 'bad', none: 'bad' };
const BGRADE = { fine: T('FINE'), worth: T('WORTH CORRECTING'), must: T('MUST CORRECT') };
function bview() { return !$('batchView').hidden; }
function hexA(c, a) { // '#2a78d6' → rgba with alpha
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c.trim());
  return m ? `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})` : c;
}
async function openBatch() {
  if (S.state.tune.active) throw new Error(T('close TUNE first'));
  $('batchView').hidden = false; lockBody();
  S.batchKey = '';
  await loadTrimList();
  if (S.state.batch.active) await loadBatch(S.state.batch.active); else { S.batch = null; await renderBatchHome(); }
}
function closeBatch() { $('batchView').hidden = true; lockBody(); drawAll(); }
$('batchClose').onclick = closeBatch;
$('aBatch').onclick = () => run(openBatch);
async function loadBatch(id) {
  try { S.batch = await api('GET', 'api/batches/' + encodeURIComponent(id)); } catch (e) { S.batch = null; toast(e.message, { err: true }); }
  S.batchKey = '';
  if (S.batch) renderBatch(); else await renderBatchHome();
}
async function selectBatch(id) {
  await api('POST', 'api/batch', { active: id });
  if (id) await loadBatch(id); else { S.batch = null; await renderBatchHome(); }
}

// The list of batches and the "new batch" form.
async function renderBatchHome() {
  let list = [];
  try { list = await api('GET', 'api/batches'); } catch { /* none */ }
  const st = S.state, p = currentProfile();
  const okProf = p && !p.identify && (st.config.bands || []).length;
  const def = (p && !p.identify ? p.label + ' ' : '') + T('lot {0}', new Date().toISOString().slice(0, 10));
  const rows = list.map((b) => `<tr><td><b>${esc(b.name)}</b></td><td>${esc(b.label)}</td><td class="num">${b.n}</td>
      <td class="num">${b.n ? `${b.ok}/${b.n}` : '–'}</td><td>${b.grade ? `<span class="bgrade ${b.grade}">${BGRADE[b.grade]}</span>` : '–'}</td><td>${new Date(b.updated).toLocaleString()}</td>
      <td><span class="bact"><button type="button" class="primary" data-open="${esc(b.id)}">${T('Open')}</button>
      <button type="button" class="ghost" data-del="${esc(b.id)}" data-name="${esc(b.name)}">${T('Delete')}</button></span></td></tr>`).join('');
  $('batchBody').innerHTML = `<div class="step">${T('Test a lot of antennas')}</div>
    <div class="stepsub">${T('Measure each antenna of a lot (made or bought together) one after the other on one band profile. You see whether each one covers the band at the SWR limit of the acceptance setting and with how much margin (with the trim that would centre it), and how consistent the lot is: mean offset, spread, outliers.')}</div>
    ${list.length ? `<div class="bwrap"><table class="bants blist"><thead><tr><th>${T('Batch')}</th><th>${T('Profile')}</th><th class="num">${T('Antennas')}</th><th class="num">${T('OK')}</th><th>${T('Lot')}</th><th>${T('Updated')}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
    <h3 style="margin:10px 0 0">${okProf ? T('New batch on the {0} MHz profile', esc(p.label)) : T('New batch on the current profile')}</h3>
    ${okProf ? '' : `<div class="wbanner warn"><span class="wi">!</span><div><b>${T('Pick a band profile first')}</b>${T('Tap 433, 869 or 915: a batch is measured on one band profile (Find only identifies antennas).')}</div></div>`}
    <div class="bnew">
      <label class="wide">${T('Batch name *')}<input id="bnName" maxlength="80" value="${esc(def)}" placeholder="${T('e.g. 869 whip lot A')}"></label>
      <label>${T('Element length (mm, optional)')}<input id="bnLen" type="number" min="0" step="0.1" placeholder="${T('for trim advice in mm')}"></label>
      <label>${T('Learnt MHz/mm from trim log (optional)')}<select id="bnTrim"><option value="">${T('none')}</option>${S.trimList.map((t) => `<option>${esc(t.name)}</option>`).join('')}</select></label>
      <label class="wide">${T('Notes')}<textarea id="bnNotes" maxlength="2000" placeholder="${T('e.g. 25 pcs bought 2026-10, measured in free air on a 10 cm RG316 pigtail')}"></textarea></label>
      ${linkField('bnLink')}
      <div class="wide">${photoBox('bnPhoto', T('Photo of the lot (optional)'))}</div>
      ${smallPrintFields('bn_')}
    </div>
    <div class="row"><button id="bnGo" class="primary bigbtn" type="button" ${okProf ? '' : 'disabled'}>${T('Start batch')}</button>
      <button id="bnImport" class="ghost" type="button">${T('Import a batch (JSON)')}</button></div>`;
  S.bnPhoto = '';
  bindLink('bnLink');
  bindPhoto('bnPhoto', 'batchView', () => S.bnPhoto, (v) => { S.bnPhoto = v; });
  $('bnGo').onclick = () => run(async () => {
    const len = parseFloat($('bnLen').value);
    S.batch = await api('POST', 'api/batches', { name: $('bnName').value.trim(), notes: $('bnNotes').value, lengthMm: len > 0 ? len : 0, trim: $('bnTrim').value,
      link: linkValue('bnLink'), photo: S.bnPhoto || '', ...(await smallPrintValues('bn_')) });
    S.batchKey = ''; renderBatch();
    toast(T('Batch started: connect the first antenna and tap Capture'));
  });
  $('bnImport').onclick = () => { $('batchImportFile').value = ''; $('batchImportFile').click(); };
  for (const b of document.querySelectorAll('#batchBody [data-open]')) b.onclick = () => run(() => selectBatch(b.dataset.open));
  for (const b of document.querySelectorAll('#batchBody [data-del]')) b.onclick = () => run(async () => {
    if (!(await ask(T('Delete batch "{0}"?', b.dataset.name), T('Its captures are removed from {0} (Undo brings it back).', HOST ? T('this browser') : T('the data directory')), T('Delete')))) return;
    const id = b.dataset.del;
    const r = await api('DELETE', 'api/batches/' + encodeURIComponent(id));
    await renderBatchHome();
    toast(r.message, { undo: async () => { S.batch = await api('POST', `api/batches/${encodeURIComponent(id)}/restore`); S.batchKey = ''; renderBatch(); } });
  });
}
$('batchImportFile').onchange = (e) => run(async () => {
  const f = e.target.files[0]; if (!f) return;
  const resp = await fetch('api/batches/import', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-EasyVNA-Lang': LANG }, body: await f.text() });
  const r = await resp.json();
  if (!resp.ok) throw new Error(r.error || resp.statusText);
  S.batch = r.batch; S.batchKey = ''; renderBatch();
  toast(r.message);
});

// The open batch.
let bpKind = ''; // why batchProblem() is not empty: 'none' (no sweep), 'wrong' (file or other profile), '' (other)
function batchProblem() {
  const b = S.batch, r = S.res;
  bpKind = '';
  if (!b) return '';
  if (S.state.tune.active) return T('TUNE is open: close it to capture.');
  if (!r) { bpKind = 'none'; return T('No sweep yet: tap {0}.', b.profile); }
  if (r.batch && r.batch.id === b.id && r.batch.problem) { bpKind = r.batch.problemKind || ''; return r.batch.problem; }
  if (r.source) { bpKind = 'wrong'; return T('A measurement opened from a file is not captured: sweep the antenna.'); }
  if (r.config.profile !== b.profile || r.freq.length !== b.points || r.config.start !== b.start || r.config.stop !== b.stop) {
    bpKind = 'wrong';
    return T('This batch uses the {0} ({1}–{2} MHz, {3} points); the current sweep is {4} ({5}–{6} MHz): tap {7} first.', b.label, mhzR(b.start), mhzR(b.stop), b.points, r.config.profile, mhzR(r.config.start), mhzR(r.config.stop), b.profile);
  }
  return '';
}
function renderBatch() {
  const b = S.batch; if (!b) return;
  const key = JSON.stringify([b.id, b.version, b.updated, b.antennas.length, b.hasUndo]);
  if (key === S.batchKey && $('bvCapture')) { updateBatchLive(); return; }
  S.batchKey = key;
  // n: physical antennas (the lot figures use each one's current version);
  // the table lists every capture, versions grouped under their antenna.
  const sm = b.summary, n = sm.n, nCap = b.antennas.length, tol = sm.toleranceHz / 1e6, auto = sm.window.mode === 'auto';
  const st = S.state;
  const lot = st.mockScenarios && st.mockScenarios.includes('lot' + b.profile);
  const outl = (m, k) => (m.outliers.includes(k) ? ' bout' : '');
  const lastID = nCap ? b.antennas.reduce((a, x) => (new Date(x.time) > new Date(a.time) ? x : a)).id : 0;
  const firsts = b.antennas.filter((a) => a.ver === 0);
  const linkMenu = (a) => {
    const others = firsts.filter((f) => f.pos !== a.pos);
    if (!others.length && a.versions < 2) return '';
    return `<select class="blink" data-link="${a.id}" aria-label="${T('Same antenna as')}" title="${T('This capture is the same physical antenna as another one, adjusted (trimmed, bent…), or not')}"><option value="">${T('Same as…')}</option>
      ${others.map((f) => `<option value="${f.id}">${T('same antenna as {0} ({1})', esc(f.label), f.pos)}</option>`).join('')}${a.versions > 1 ? `<option value="unlink">${T('not the same antenna (unlink)')}</option>` : ''}</select>`;
  };
  const rows = b.antennas.map((a) => {
    const m = a.metrics, t = m.tuning;
    const cls = [a.id === lastID ? 'blast' : '', a.current ? '' : 'bsup', a.ver > 0 ? 'bver' : '', a.step ? 'bvgrp' : ''].filter(Boolean).join(' ');
    const sup = a.current ? '' : ` <span class="btag" title="${T('An adjusted version of this antenna was captured later: this capture is not in the lot figures')}">${T('superseded')}</span>`;
    const row = `<tr class="${cls}" data-id="${a.id}"><td class="bno" title="${T('Antenna {0} of the lot{1} (capture {2})', a.pos, a.versions > 1 ? T(', version {0} of {1}', a.ver + 1, a.versions) : '', a.id)}">${esc(a.no)}</td>
      <td><input class="blabel" data-label="${a.id}" value="${esc(a.label)}" maxlength="40" aria-label="${T('Label of antenna {0}', esc(a.no))}" title="${T('Label or serial number: click to edit')}"></td>
      <td title="${esc(t.detail)}"><span class="bst ${BSTATUS[t.status]}">${esc(t.text)}</span>${sup}</td>
      <td class="num${outl(m, 'res')}">${m.found ? mhz(m.resFreq) : '–'}</td>
      <td class="num${outl(m, 'res')}">${m.found ? sgn(m.offset / 1e6, 2) + ` <span class="muted">(${sgn(m.offsetPct, 2)} %)</span>` : '–'}</td>
      <td class="num${outl(m, 'swrTarget')}">${swrText(m.swrTarget)}</td><td class="num${outl(m, 'worstSWR')}">${m.worstSWR ? swrText(m.worstSWR) : '–'}</td>
      <td class="num${outl(m, 'bw2')}">${m.bw2 ? (m.bw2Open ? '≥ ' : '') + (m.bw2 / 1e6).toFixed(1) : '–'}</td><td class="num${outl(m, 'rlTarget')}">${m.rlTarget.toFixed(1)}</td>
      <td>${badge(m.verdict).replace(T('? CHECK'), VLABEL[m.verdict] || m.verdict)} <span class="muted">${(m.pctBelowLimit != null ? m.pctBelowLimit : m.pctBelow2).toFixed(0)} %</span></td>
      <td class="num">${m.margin && m.margin.ok ? Math.min(999, Math.round(m.margin.usedPct)) + ' %' : '–'}</td>
      <td class="${a.calOK ? '' : 'bad'}" style="${a.calOK ? '' : 'color:var(--bad-ink)'}">${esc(a.cal)}${a.auto ? ` <span class="muted">· ${T('auto')}</span>` : ''}${a.redone ? ` <span class="muted">${T('· redone {0}×', a.redone)}</span>` : ''}${a.rep ? ` <span class="muted brep">${T('· ×{0}{1}, σ {2} MHz', a.rep.n, a.rep.mode === 'reseat' ? ' ' + T('re-seated') : '', (a.rep.resSD / 1e6).toFixed(2))}</span>` : ''}</td>
      <td><span class="bact"><button type="button" class="ghost" data-redo="${a.id}" title="${T('Measure this capture again and replace it (connect the antenna first)')}">${T('Redo')}</button>
      <button type="button" class="ghost" data-adj="${a.id}" title="${T('Capture the antenna again after trimming or bending it: a new version, the earlier capture is kept')}">${T('Adjusted…')}</button>
      ${linkMenu(a)}
      <button type="button" class="ghost" data-rm="${a.id}" aria-label="${T('Delete {0}', esc(a.label))}">×</button></span></td></tr>`;
    if (!a.step) return row;
    const s2 = a.step, i = s2.text.indexOf(': ');
    return row + `<tr class="bdelta" data-step="${a.id}"><td></td><td colspan="12">↳ <b>${esc(s2.antenna)}</b>: ${esc(i > 0 ? s2.text.slice(i + 2) : s2.text)}${s2.mhzPerMm ? ` <span class="muted">· ${s2.mhzPerMm.toFixed(2)} MHz/mm</span>` : ''}
      <button type="button" class="ghost small" data-adjedit="${a.id}" title="${T('What was changed on the antenna, and the trim in mm (used to learn MHz/mm)')}">${T('Edit')}</button></td></tr>`;
  }).join('');
  const stats = sm.stats.map((s) => `<tr><td>${esc(s.label)}${s.unit ? ` <span class="muted">(${esc(s.unit)})</span>` : ''}</td><td class="num">${s.n}</td>
      ${s.n ? `<td class="num">${s.mean.toFixed(s.dec)}</td><td class="num">${s.n > 1 ? s.sd.toFixed(s.dec + 1) : '–'}</td><td class="num">${s.min.toFixed(s.dec)}</td><td class="num">${s.max.toFixed(s.dec)}</td><td class="num">${s.spread.toFixed(s.dec)}</td>` : '<td class="num">–</td>'.repeat(5)}
      <td>${s.outliers.length ? s.outliers.map((id) => '<b>' + esc((b.antennas.find((a) => a.id === id) || { label: '#' + id }).label) + '</b>').join(', ') : '–'}</td></tr>`).join('');
  const tcls = !n ? '' : sm.grade === 'fine' ? 'good' : sm.grade === 'must' ? 'bad' : 'ok';
  $('batchBody').innerHTML = `<div class="bhead"><div style="flex:1;min-width:260px">
      <input id="bvName" class="bname" value="${esc(b.name)}" maxlength="80" aria-label="${T('Batch name')}" title="${T('Click to rename')}">
      <div class="stepsub">${esc(b.label)} · ${mhzR(b.start)}–${mhzR(b.stop)} MHz · ${T('target <b>{0} MHz</b> (TUNE\'s fine aim ± {1})', mhz(b.target), (sm.aimHz / 1e6).toFixed(2))}${b.lengthMm ? ` · ${T('element {0} mm', b.lengthMm)}` : ''}${b.trim ? ` · ${T('MHz/mm from {0}', esc(b.trim))}` : ''}${b.link ? ' · ' + linkHTML(b.link, b.linkText) : ''}</div>
      <div class="bcrit" id="bvCrit">${esc(sm.criteria)} <button type="button" class="ghost small" id="bvAcc">${T('Acceptance…')}</button></div></div>
    ${b.photo ? `<img class="bphoto" src="${esc(b.photo)}" alt="${T('Photo of the lot')}">` : ''}
    <div class="row"><button id="bvSheet" class="primary" type="button" ${n ? '' : 'disabled'} title="${T('One printable page: Ctrl+P here does the same')}">${T('Batch sheet')}</button>
      <a class="btn ghost small" href="api/batches/${encodeURIComponent(b.id)}/csv" download>CSV</a>
      <a class="btn ghost small" href="api/batches/${encodeURIComponent(b.id)}/json" download>JSON</a>
      <button id="bvAll" class="ghost small" type="button">${T('All batches')}</button></div></div>
    <div id="bvProblem" class="wbanner warn" hidden></div>
    <div class="bcap"><button id="bvCapture" class="primary bigbtn" type="button">${T('Capture {0}', esc(b.next || '#' + (n + 1)))}</button>
      <input id="bvLabel" maxlength="40" placeholder="${T('label / serial (optional)')}" aria-label="${T('Label of the next antenna')}">
      <span class="mctl" title="${T('Measure each antenna several times and keep the average (the repeatability is shown)')}"><select id="bvN" aria-label="${T('Sweeps per antenna')}">${[1, 3, 5, 10].map((v) => `<option value="${v}" ${v === batchN() ? 'selected' : ''}>×${v}</option>`).join('')}</select>
        <label class="small check"><input type="checkbox" id="bvReseat" ${store('measureReseat') === '1' ? 'checked' : ''}> ${T('re-seat')}</label></span>
      <button id="bvAuto" class="toggle" type="button" aria-pressed="${st.batch.auto}" title="${T('Capture each new antenna by itself once it is steady (uses LIVE and HOLD\'s motion detector)')}"><i class="led"></i>${T('Auto-capture')}</button>
      ${lot ? `<button id="bvNext" class="ghost" type="button" title="${T('Simulator: unscrew this antenna and connect the next one of the lot')}">${T('Next simulated antenna')}</button>
      <button id="bvTrim" class="ghost" type="button" title="${T('Simulator: cut {0} mm off the connected antenna (its resonance rises by the simulated element\'s MHz/mm); then capture it with Adjusted… on its row', SIM_TRIM_MM)}">${T('Trim simulated antenna {0} mm', SIM_TRIM_MM)}</button>` : ''}
      ${b.hasUndo ? `<button id="bvUndo" class="ghost small" type="button">${T('Undo last change')}</button>` : ''}
      <span id="bvAutoStatus" class="hstatus"></span><span class="muted small">${T('Key <b>C</b>: capture')}</span></div>
    <div class="bsum"><div class="btally ${tcls}"><div class="tl">${auto ? T('Cover the band') : T('Tuned')}</div><div class="hv" id="bvTally">${auto ? sm.ok : sm.tuned}<small> / ${n}</small></div>
        <div class="small muted">${T('PASS {0} · OK {1} · FAIL {2}', sm.yield.good, sm.yield.ok, sm.yield.bad)}${auto ? ` · ${T('{0} on the aim', sm.tuned)}` : ''}</div></div>
      <div class="bconcl">${sm.grade ? `<span class="bgrade ${sm.grade}" id="bvGrade">${BGRADE[sm.grade]}</span>` : ''}${sm.conclusion.map((l) => `<p${l === sm.adjustLine ? ' class="badj"' : ''}>${esc(l)}</p>`).join('')}<p class="tl">${esc(sm.tuningLine)}.</p>
        ${sm.learnt ? `<p class="blearnt" id="bvLearnt">${esc(sm.learnt.text.charAt(0).toUpperCase() + sm.learnt.text.slice(1))}${sm.learnt.mhzPerMm ? T(': the trim advice uses it') : ''}.</p>` : ''}</div></div>
    <canvas id="bvPlot" class="plot batchplot" aria-label="${T('SWR of every captured antenna with the live trace')}"></canvas>
    <canvas id="bvStrip" class="plot batchstrip" aria-label="${T('Resonance of each antenna, target and tolerance window')}"></canvas>
    <div class="blegend"><span>${T('thin: captured antennas · band: min / max of the lot · thick: live')}</span><span style="color:var(--series2)">${T('dashed: statistical outlier')}</span>${sm.adjusted ? `<span class="muted">${T('light dotted: as received, before adjustment')}</span>` : ''}</div>
    <h3 style="margin:4px 0 0">${T('Antennas')}</h3>
    ${nCap ? `<div class="bwrap"><table class="bants"><thead><tr><th title="${T('Position in the lot; 2a, 2b: versions of antenna 2 (as received, adjusted)')}">#</th><th>${T('Label')}</th><th>${T('Tuning')}</th><th class="num">${T('Resonance')}</th><th class="num">${T('Offset MHz')}</th><th class="num">${T('SWR@tgt')}</th><th class="num">${T('Worst')}</th><th class="num">${T('BW&lt;2')}</th><th class="num">RL dB</th><th>${T('Band')}</th><th class="num">${T('Margin used')}</th><th>${T('Calibration')}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="small muted">${sm.adjusted ? T('{0} antennas, {1} captures: the lot figures use the current version of each antenna (2a, 2b: versions; superseded ones are greyed).', n, nCap) + ' ' : ''}${esc(sm.slope)}. ${T('◆ = statistical outlier for that figure (|x − median| &gt; 3.5 × 1.4826 × MAD, from 3 antennas on): unlike the rest of the lot, which is not the same as off target.')}</div>` : `<div class="empty">${T('No antenna yet: connect the first one and tap <b>Capture #1</b>.')}</div>`}
    <h3 style="margin:4px 0 0">${T('Lot statistics')}${sm.adjusted ? ` <span class="muted small">· ${T('current version of each antenna')}</span>` : ''}</h3>
    <div class="bwrap"><table class="bstats"><thead><tr><th>${T('Statistic')}</th><th class="num">n</th><th class="num">${T('mean')}</th><th class="num">${T('SD')}</th><th class="num">min</th><th class="num">max</th><th class="num">${T('spread')}</th><th>${T('outliers')}</th></tr></thead><tbody>${stats}</tbody></table></div>
    <label class="stepsub">${T('Notes')}<textarea id="bvNotes" maxlength="2000">${esc(b.notes || '')}</textarea></label>
    <details class="panel" id="bvMore"><summary>${T('Photo &amp; link of the lot')}</summary><div class="sheetform">${linkField('bvLink', b.link)}<div class="wide">${photoBox('bvPhoto', T('Photo of the lot (optional)'))}</div>${smallPrintFields('bv_', b.photoCaption, b.linkNote || '')}</div>
      <div class="row"><button id="bvMoreSave" class="primary" type="button">${T('Save photo &amp; link')}</button></div></details>`;
  const bid = encodeURIComponent(b.id);
  $('bvName').onchange = () => run(async () => { S.batch = await api('PUT', 'api/batches/' + bid, { name: $('bvName').value }); toast(T('Batch renamed')); renderTiles(); });
  S.bvPhoto = b.photo || '';
  bindLink('bvLink');
  bindPhoto('bvPhoto', 'batchView', () => S.bvPhoto, (v) => { S.bvPhoto = v; });
  $('bvMoreSave').onclick = () => run(async () => {
    S.batch = await api('PUT', 'api/batches/' + bid, { link: linkValue('bvLink'), photo: S.bvPhoto || '', ...(await smallPrintValues('bv_')) });
    S.batchKey = ''; renderBatch(); toast(T('Photo and link saved'));
  });
  $('bvNotes').onchange = () => run(async () => { S.batch = await api('PUT', 'api/batches/' + bid, { notes: $('bvNotes').value }); toast(T('Notes saved')); });
  $('bvCapture').onclick = () => run(() => batchCapture());
  $('bvN').onchange = () => store('batchN', $('bvN').value);
  $('bvReseat').onchange = () => store('measureReseat', $('bvReseat').checked ? '1' : '0');
  $('bvAcc').onclick = openAccept;
  $('bvAuto').onclick = () => run(async () => {
    const on = !S.state.batch.auto;
    const r = await api('POST', 'api/batch', { auto: on });
    toast(r.message);
    if (on && !r.state.continuous) await api('POST', 'api/continuous', { on: true });
  });
  const nx = $('bvNext'); if (nx) nx.onclick = () => run(nextSimulated);
  const u = $('bvUndo'); if (u) u.onclick = () => run(async () => { const r = await api('POST', `api/batches/${bid}/undo`); S.batch = r.batch; S.batchKey = ''; renderBatch(); toast(T('Restored')); });
  $('bvAll').onclick = () => run(async () => { S.batch = null; await renderBatchHome(); });
  $('bvSheet').onclick = () => run(printBatchSheet);
  for (const i of document.querySelectorAll('#batchBody [data-label]')) i.onchange = () => run(async () => {
    const r = await api('PUT', `api/batches/${bid}/antennas/${i.dataset.label}`, { label: i.value });
    S.batch = r.batch; S.batchKey = ''; renderBatch(); toast(r.message);
  });
  for (const x of document.querySelectorAll('#batchBody [data-rm]')) x.onclick = () => run(async () => {
    const r = await api('DELETE', `api/batches/${bid}/antennas/${x.dataset.rm}`);
    S.batch = r.batch; S.batchKey = ''; renderBatch();
    toast(r.message, { undo: async () => { const u2 = await api('POST', `api/batches/${bid}/undo`); S.batch = u2.batch; S.batchKey = ''; renderBatch(); toast(T('Restored')); } });
  });
  for (const x of document.querySelectorAll('#batchBody [data-redo]')) x.onclick = () => run(async () => {
    const a = b.antennas.find((y) => y.id === Number(x.dataset.redo));
    if (!(await ask(T('Measure {0} again?', a.label), T('Connect {0} now. Its capture is replaced by a new measurement (Undo restores the old one).', a.label), T('Measure again')))) return;
    await batchCapture({ replace: a.id });
  });
  // Adjusted…: a new version of this antenna (the earlier captures stay).
  for (const x of document.querySelectorAll('#batchBody [data-adj]')) x.onclick = () => run(async () => {
    const a = b.antennas.find((y) => y.id === Number(x.dataset.adj));
    const root = firsts.find((f) => f.pos === a.pos) || a;
    const v = await askAdjust(T('Capture {0} adjusted?', root.label), a.versions > 1 ? T('Connect {0} after trimming or bending it. A new version is captured; the earlier captures stay as received, and the lot figures use the new one.', root.label) : T('Connect {0} after trimming or bending it. A new version is captured; the earlier capture stays as received, and the lot figures use the new one.', root.label), T('Capture adjusted'), {});
    if (v) await batchCapture({ adjust: a.id, change: v.change, trimMm: v.trimMm });
  });
  for (const x of document.querySelectorAll('#batchBody [data-adjedit]')) x.onclick = () => run(async () => {
    const a = b.antennas.find((y) => y.id === Number(x.dataset.adjedit));
    const v = await askAdjust(T('What was adjusted on {0}?', a.label), T('Change and trim since the version before it. The trim (mm, + shortened) teaches the batch its MHz/mm.'), T('Save'), a);
    if (!v) return;
    const r = await api('PUT', `api/batches/${bid}/antennas/${a.id}`, { change: v.change, trimMm: v.trimMm });
    S.batch = r.batch; S.batchKey = ''; renderBatch(); toast(r.message, { undo: () => batchUndo(bid) });
  });
  for (const x of document.querySelectorAll('#batchBody [data-link]')) x.onchange = () => run(async () => {
    const v = x.value; x.value = '';
    if (!v) return;
    const r = await api('PUT', `api/batches/${bid}/antennas/${x.dataset.link}`, { adjustedFrom: v === 'unlink' ? 0 : Number(v) });
    S.batch = r.batch; S.batchKey = ''; renderBatch(); toast(r.message, { undo: () => batchUndo(bid) });
  });
  const tr = $('bvTrim'); if (tr) tr.onclick = () => run(async () => {
    await api('POST', 'api/mock/action', { action: 'trim', mm: SIM_TRIM_MM });
    if (!S.state.continuous) await api('POST', 'api/sweep');
    toast(T('Simulated antenna trimmed {0} mm: capture it with Adjusted… on its row', SIM_TRIM_MM));
  });
  updateBatchLive();
}
function batchN() { const v = Number(store('batchN')); return [1, 3, 5, 10].includes(v) ? v : 1; }
const SIM_TRIM_MM = 0.5; // "Trim simulated antenna": about +5 MHz at 869 MHz
async function batchUndo(bid) { const u = await api('POST', `api/batches/${bid}/undo`); S.batch = u.batch; S.batchKey = ''; renderBatch(); toast(T('Restored')); }
// askAdjust asks what was changed on an antenna (free text) and the trim in
// mm (+ shortened, − lengthened, empty: not a length change).
async function askAdjust(title, text, ok, a) {
  const f = `<label class="stepsub">${T('What was changed')} <input id="adjChange" maxlength="80" placeholder="${T('e.g. cut 1 mm, bent 10°')}" value="${esc(a.change || '')}"></label>
    <label class="stepsub">${T('Trim, mm')} <span class="muted">${T('(+ shortened, − lengthened; empty: no length change)')}</span><input id="adjTrim" type="number" step="0.05" inputmode="decimal" placeholder="${T('e.g. 1')}" value="${a.trimMm || ''}"></label>`;
  if (!(await ask(title, text, ok, f))) return null;
  const t = Number(($('adjTrim').value || '').replace(',', '.'));
  return { change: $('adjChange').value.trim(), trimMm: Number.isFinite(t) ? t : 0 };
}
// batchCapture captures the antenna on the cable: a new antenna, or opt =
// { replace: id } (redo), or { adjust: id, change, trimMm } (an adjusted
// version of that antenna).
async function batchCapture(opt = {}) {
  const b = S.batch; if (!b) return;
  const n = $('bvN') ? Number($('bvN').value) : 1;
  const what = opt.replace ? { replace: opt.replace } : opt.adjust ? { adjust: opt.adjust, change: opt.change || '', trimMm: opt.trimMm || 0 } : { label: ($('bvLabel') && $('bvLabel').value.trim()) || '' };
  if (n > 1) { // Measure ×N: the server captures the average with its repeatability (progress in the measure bar)
    const body = { n, reseat: !!($('bvReseat') && $('bvReseat').checked), for: 'batch', ...what };
    S.state = await api('POST', 'api/measure', body);
    renderMeasureBar(); updateBatchLive();
    return;
  }
  const btn = $('bvCapture');
  if (btn) { btn.disabled = true; btn.textContent = T('Measuring…'); }
  try {
    const r = await api('POST', `api/batches/${encodeURIComponent(b.id)}/capture`, what);
    S.batch = r.batch; S.batchKey = ''; renderBatch();
    const a = r.batch.antennas.find((x) => x.id === r.id);
    toast(`${r.message}: ${a ? a.metrics.tuning.text : ''}`, { undo: async () => { const u = await api('POST', `api/batches/${encodeURIComponent(b.id)}/undo`); S.batch = u.batch; S.batchKey = ''; renderBatch(); toast(T('Restored')); } });
  } finally { if ($('bvCapture') && !S.batchKey) renderBatch(); else updateBatchLive(); }
}
// nextSimulated: unscrew the antenna (open cable for a moment), then the
// next unit of the simulated lot, as on a real bench.
async function nextSimulated() {
  const b = S.batch;
  await api('POST', 'api/mock/antenna', { name: 'open' });
  if (!S.state.continuous) await api('POST', 'api/sweep');
  await new Promise((res) => setTimeout(res, S.state.continuous ? 900 : 50));
  await api('POST', 'api/mock/antenna', { name: 'lot' + b.profile });
  if (!S.state.continuous) await api('POST', 'api/sweep');
}
async function printBatchSheet() {
  const b = S.batch; if (!b) return;
  const w = window.open('', '_blank');
  try {
    const r = await api('POST', `api/batches/${encodeURIComponent(b.id)}/sheet`);
    if (HOST) await HOST.openReport(w, r.url, r.file, '#print');
    else if (w) w.location = r.url + '#print'; else location.href = r.url + '#print';
    toast(T('Batch sheet saved: {0}', r.file));
  } catch (e) { if (w) w.close(); throw e; }
}
const ARR = { waiting: T('waiting for a steady reading'), noantenna: T('no antenna: connect the next one'), moving: T('<b class="mv">moving…</b>'),
  settling: T('steady %r/%n: keep still'), ready: T('<b class="ok">new antenna: capturing</b>'), same: T('same antenna as the last capture: connect the next one'),
  still: T('captured: unscrew it and connect the next one') };
function updateBatchLive() {
  const b = S.batch; if (!b || !$('bvCapture')) return;
  const prob = batchProblem(), pb = $('bvProblem');
  const wrong = bpKind === 'wrong', none = bpKind === 'none';
  pb.hidden = !prob;
  if (prob) {
    const title = none ? T('Sweep first') : wrong ? T('Not this profile') : T('Cannot capture');
    const btn = (wrong || none) && !S.state.tune.active ? ` <button type="button" class="small" id="bvSwitch">${none ? T('Sweep {0}', esc(b.profile)) : T('Switch to {0}', esc(b.profile))}</button>` : '';
    pb.innerHTML = `<span class="wi">!</span><div><b>${title}</b>${esc(prob)}${btn}</div>`;
    const sw = $('bvSwitch'); if (sw) sw.onclick = () => selectProfile(b.profile);
  }
  $('bvCapture').disabled = !!prob || !!S.state.busy || !!(S.state.measure && S.state.measure.running);
  const auto = S.state.batch.auto, a = $('bvAuto');
  a.setAttribute('aria-pressed', String(auto));
  const live = S.res && S.res.batch;
  let txt = '';
  if (auto) {
    if (!S.state.continuous) txt = T('turn LIVE on');
    else if (live && live.status) txt = (ARR[live.status] || live.status).replace('%r', live.run).replace('%n', live.need);
    else txt = T('waiting for a sweep');
  }
  $('bvAutoStatus').innerHTML = txt;
  drawBatch();
}
function onBatchResult(r) {
  const bl = r.batch;
  if (!bl) return;
  if (bl.captured && bl.captured !== S.batchLastAuto) {
    S.batchLastAuto = bl.captured;
    toast(T('Antenna {0} captured automatically', bl.n)); // n: its position in the lot (the capture id is internal)
  }
  if (bview() && S.batch && S.batch.id === bl.id && bl.version !== S.batch.version && !S.batchLoading) {
    S.batchLoading = true;
    api('GET', 'api/batches/' + encodeURIComponent(bl.id)).then((v) => { S.batch = v; renderBatch(); }).catch(() => {}).finally(() => { S.batchLoading = false; });
  } else if (bview()) updateBatchLive();
}
function drawBatch() {
  const b = S.batch, cv = $('bvPlot'); if (!b || !cv || !bview()) return;
  const freq = b.freq.length ? b.freq : null;
  const r = S.res, liveOK = r && !r.tune && !r.source && r.config.profile === b.profile && r.freq.length === b.points;
  const base = { freq: freq || (liveOK ? r.freq : []), config: { bands: b.bands }, summary: { dips: [] } };
  const c1 = css('--series1'), c2 = css('--series2');
  const ys = [];
  for (const a of b.antennas) if (!a.current) ys.push({ y: a.swr, color: hexA(c1, 0.35), width: 1, dash: [2, 3] }); // as received, before adjustment
  for (const a of b.antennas) if (a.current && !a.metrics.outliers.length) ys.push({ y: a.swr, color: hexA(c1, 0.55), width: 1.2 });
  for (const a of b.antennas) if (a.current && a.metrics.outliers.length) ys.push({ y: a.swr, color: c2, width: 1.6, dash: [6, 3] });
  if (liveOK && base.freq.length === r.freq.length) ys.push({ y: r.derived.swr, color: css('--ink'), width: 2.6 });
  if (!base.freq.length) { const { ctx, w, h } = setup(cv); ctx.fillStyle = css('--muted'); ctx.textAlign = 'center'; ctx.font = '13px system-ui, sans-serif'; ctx.fillText(T('Sweep the {0} profile to see the live trace', b.profile), w / 2, h / 2); }
  else drawLine(cv, { r: base, ys, ymin: 1, ymax: 5, yticks: swrTicks(5), yfmt: String, hlines: [{ y: goodLim(b.summary.window.limit), label: T('SWR {0}', +goodLim(b.summary.window.limit).toFixed(2)) }, { y: b.summary.window.limit, label: T('SWR {0}', +b.summary.window.limit.toFixed(2)) }],
    envelope: b.summary.n > 1 ? { min: b.envMin, max: b.envMax } : null, vline: { f: b.target, label: T('target {0}', mhzR(b.target)) }, noCursor: true, noBandLabels: true });
  drawBatchStrip(liveOK ? r : null);
}
// drawBatchStrip: the resonance of each antenna on a frequency axis, in
// lanes so nothing overlaps: (a) the band bracket, (b) the acceptance
// window (Auto: the lot's own margin, asymmetric) with TUNE's fine aim and
// the target, (c) one labelled mark per antenna (colour and shape by
// status, stacked when close, outliers ringed), (d) the lot summary: the
// mean, with its 95 % confidence interval for 3–4 antennas or ± σ from 5
// on (just the mean below 3). The axis covers all of it; the live
// resonance is a vertical line, with an arrow when it is off the axis. One
// mark per antenna (its current version); an adjusted antenna is labelled
// #2′ and has a dotted line from where it resonated as received.
const PRIMES = ['′', '″', '‴'];
function stripLabel(a) { return a.ver > 0 && a.step ? a.step.antenna + (PRIMES[a.ver - 1] || ` v${a.ver + 1}`) : a.label; }
const STRIP_SHAPE = { tuned: '●', ok: '◆', shorten: '▼', lengthen: '▲', bad: '✕', none: '✕' };
function drawBatchStrip(live) {
  const b = S.batch, cv = $('bvStrip'); if (!cv) return;
  const sm = b.summary, band = b.bands[0] || { lo: b.target, hi: b.target, name: '' };
  const win = sm.window || { hz: sm.toleranceHz, mode: 'tight' };
  const wlo = sm.offMin < 0 ? b.target + sm.offMin : b.target - sm.toleranceHz, whi = sm.offMax > 0 ? b.target + sm.offMax : b.target + sm.toleranceHz;
  const hasWin = whi > wlo;
  const found = b.antennas.filter((a) => a.current && a.metrics.found);
  let liveRes = 0;
  if (live && live.summary && live.summary.dips.length) liveRes = live.summary.dips.reduce((x, d) => (Math.abs(d.freq - b.target) < Math.abs(x.freq - b.target) ? d : x)).freq;
  const nRes = sm.nRes || 0, mean = b.target + sm.biasHz;
  const half = nRes >= 5 ? sm.sigmaHz : nRes >= 3 ? sm.biasCIHz : 0;
  // Range: everything but an extreme summary bar (that one gets arrow caps).
  const core = [band.lo, band.hi, b.target, ...found.map((a) => a.metrics.resFreq), ...found.filter((a) => a.step && a.step.found).map((a) => a.step.resFrom)];
  if (hasWin) core.push(wlo, whi);
  if (nRes) core.push(mean);
  let lo = Math.min(...core), hi = Math.max(...core);
  if (half > 0) { const sp = hi - lo; lo = Math.min(lo, Math.max(mean - half, lo - sp)); hi = Math.max(hi, Math.min(mean + half, hi + sp)); }
  const pad = Math.max((hi - lo) * 0.05, b.target * 0.001); lo -= pad; hi += pad;
  // Stack the antenna marks: label to the right, the lowest free level.
  cv.style.height = '';
  let { ctx, w } = setup(cv);
  const F = '12px system-ui, sans-serif', FB = '600 12px system-ui, sans-serif';
  ctx.font = F;
  const x0 = 18, x1 = w - 18;
  const fx = (f) => x0 + (f - lo) / (hi - lo) * (x1 - x0);
  const marks = found.map((a) => ({ x: fx(a.metrics.resFreq), a, lbl: stripLabel(a), lw: ctx.measureText(stripLabel(a)).width, lv: 0,
    x0: a.step && a.step.found ? fx(a.step.resFrom) : null })).sort((p, q) => p.x - q.x);
  const levels = [];
  for (const m of marks) {
    let lv = 0;
    const span = [Math.min(m.x, m.x0 == null ? m.x : m.x0) - 8, Math.max(m.x + 10 + m.lw + 4, m.x0 == null ? 0 : m.x0 + 5)];
    while (levels[lv] && levels[lv].some(([a, z]) => span[0] < z && span[1] > a)) lv++;
    (levels[lv] = levels[lv] || []).push(span); m.lv = lv;
    if (m.x + 10 + m.lw > x1) m.left = true; // label on the left at the right edge
  }
  const nLv = Math.max(1, levels.length), LH = 17;
  const yTitle = 4, yBand = 30, yWin = 52, yAnt0 = 76, yAnt1 = yAnt0 + nLv * LH, ySum = yAnt1 + 12, axis = ySum + 16;
  const H = axis + 34;
  cv.style.height = H + 'px';
  ({ ctx, w } = setup(cv));
  ctx.font = F; ctx.textBaseline = 'middle';
  const ink = css('--ink'), ink2 = css('--ink2'), muted = css('--muted');
  // title row
  ctx.fillStyle = ink2; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(T('Resonance of each antenna ({0})', found.length), x0, yTitle);
  ctx.textBaseline = 'middle';
  // (a) band bracket
  if (band.name) {
    const a = fx(band.lo), z = fx(band.hi);
    ctx.strokeStyle = ink2; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(a, yBand - 5); ctx.lineTo(a, yBand + 3); ctx.lineTo(z, yBand + 3); ctx.lineTo(z, yBand - 5); ctx.stroke();
    const lbl = T('{0} band {1}–{2} MHz', band.name, mhz(band.lo), mhz(band.hi)), lw = ctx.measureText(lbl).width;
    ctx.fillStyle = ink2; ctx.textAlign = 'left';
    let lx = (a + z) / 2 - lw / 2; lx = Math.max(x0, Math.min(x1 - lw, lx));
    if (z - a < lw) lx = z + 6 + lw < x1 ? z + 6 : Math.max(x0, a - 6 - lw);
    ctx.fillText(lbl, lx, z - a < lw ? yBand : yBand - 12);
  }
  // (b) acceptance window, the aim and the target
  const good = css('--good');
  if (hasWin) {
    const a = fx(wlo), z = fx(whi);
    ctx.fillStyle = hexA(good, 0.28); ctx.fillRect(a, yWin - 7, z - a, 14);
    ctx.strokeStyle = css('--good-ink'); ctx.lineWidth = 1; ctx.strokeRect(a + 0.5, yWin - 6.5, z - a - 1, 13);
    const aa = fx(b.target - sm.aimHz), az = fx(b.target + sm.aimHz);
    ctx.fillStyle = css('--good-ink'); ctx.fillRect(aa, yWin - 3, Math.max(2, az - aa), 6);
    const lbl = win.mode === 'auto' ? T('acceptance Auto {0} MHz · aim ± {1}', sm.offMin < 0 ? `${(sm.offMin / 1e6).toFixed(1)} / +${(sm.offMax / 1e6).toFixed(1)}` : '± ' + (win.hz / 1e6).toFixed(2), (sm.aimHz / 1e6).toFixed(2))
      : T('acceptance ± {0} MHz', (win.hz / 1e6).toFixed(2));
    const lw = ctx.measureText(lbl).width;
    ctx.fillStyle = ink2;
    if (z + 8 + lw < x1) { ctx.textAlign = 'left'; ctx.fillText(lbl, z + 8, yWin); } else if (a - 8 - lw > x0) { ctx.textAlign = 'right'; ctx.fillText(lbl, a - 8, yWin); }
    else { ctx.textAlign = 'left'; ctx.fillText(lbl, x0, yWin - 14); }
  } else {
    ctx.fillStyle = muted; ctx.textAlign = 'left'; ctx.fillText(T('acceptance: {0}', win.note || T('no window yet')), x0, yWin);
  }
  // The target and the live resonance cross the window and antenna lanes
  // only (behind the marks), never the summary lane and its label.
  const xt = fx(b.target);
  ctx.strokeStyle = ink; ctx.lineWidth = 1.5; ctx.setLineDash([5, 3]); ctx.beginPath(); ctx.moveTo(xt, yWin - 9); ctx.lineTo(xt, yAnt1); ctx.stroke(); ctx.setLineDash([]);
  ctx.beginPath(); ctx.moveTo(xt, axis - 5); ctx.lineTo(xt, axis); ctx.stroke();
  if (liveRes) {
    const x = Math.max(x0, Math.min(x1, fx(liveRes)));
    ctx.strokeStyle = ink; ctx.globalAlpha = 0.45; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x, yBand + 8); ctx.lineTo(x, yAnt1); ctx.stroke(); ctx.globalAlpha = 1;
  }
  // (c) antennas
  const col = { tuned: css('--good-ink'), ok: '#1b8a6b', shorten: css('--warn-ink'), lengthen: css('--warn-ink') };
  for (const m of marks) {
    const x = m.x, y = yAnt1 - LH / 2 - m.lv * LH, st = m.a.metrics.tuning.status;
    if (m.x0 != null) { // as received → now
      ctx.strokeStyle = muted; ctx.lineWidth = 1.2; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(m.x0, y); ctx.lineTo(x, y); ctx.stroke(); ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(m.x0, y, 3.5, 0, 2 * Math.PI); ctx.stroke();
    }
    ctx.fillStyle = col[st] || css('--bad-ink'); ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 2.6;
    ctx.beginPath();
    if (st === 'tuned') { ctx.arc(x, y, 5.5, 0, 2 * Math.PI); ctx.fill(); }
    else if (st === 'ok') { ctx.moveTo(x, y - 6.5); ctx.lineTo(x + 6.5, y); ctx.lineTo(x, y + 6.5); ctx.lineTo(x - 6.5, y); ctx.fill(); }
    else if (st === 'shorten') { ctx.moveTo(x - 6, y - 5); ctx.lineTo(x + 6, y - 5); ctx.lineTo(x, y + 6); ctx.fill(); }
    else if (st === 'lengthen') { ctx.moveTo(x - 6, y + 5); ctx.lineTo(x + 6, y + 5); ctx.lineTo(x, y - 6); ctx.fill(); }
    else { ctx.moveTo(x - 5, y - 5); ctx.lineTo(x + 5, y + 5); ctx.moveTo(x + 5, y - 5); ctx.lineTo(x - 5, y + 5); ctx.stroke(); }
    if (m.a.metrics.outliers.length) { ctx.strokeStyle = ink; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(x, y, 9, 0, 2 * Math.PI); ctx.stroke(); }
    ctx.fillStyle = ink; ctx.font = m.a.metrics.outliers.length ? FB : F;
    if (m.left) { ctx.textAlign = 'right'; ctx.fillText(m.lbl, x - 11, y); } else { ctx.textAlign = 'left'; ctx.fillText(m.lbl, x + 11, y); }
    ctx.font = F;
  }
  // (d) lot summary
  if (nRes) {
    ctx.strokeStyle = ink; ctx.fillStyle = ink; ctx.lineWidth = 2;
    let a = mean, z = mean;
    if (half > 0) {
      a = mean - half; z = mean + half;
      const xa = Math.max(x0, fx(a)), xz = Math.min(x1, fx(z));
      ctx.beginPath(); ctx.moveTo(xa, ySum); ctx.lineTo(xz, ySum); ctx.stroke();
      for (const [xe, cut, dir] of [[xa, fx(a) < x0, -1], [xz, fx(z) > x1, 1]]) {
        ctx.beginPath();
        if (cut) { ctx.moveTo(xe - dir * 6, ySum - 5); ctx.lineTo(xe, ySum); ctx.lineTo(xe - dir * 6, ySum + 5); } else { ctx.moveTo(xe, ySum - 5); ctx.lineTo(xe, ySum + 5); }
        ctx.stroke();
      }
    }
    const xm = fx(mean);
    ctx.beginPath(); ctx.moveTo(xm, ySum - 6); ctx.lineTo(xm + 6, ySum); ctx.lineTo(xm, ySum + 6); ctx.lineTo(xm - 6, ySum); ctx.fill();
    const what = nRes >= 5 ? ` ± σ ${(sm.sigmaHz / 1e6).toFixed(2)}` : nRes >= 3 ? ` ± ${(sm.biasCIHz / 1e6).toFixed(2)} ${T('(95 % CI)')}` : '';
    const lbl = T('mean {0}{1} MHz', mhz(mean), what) + (nRes < 5 ? ` · n = ${nRes}` : ''), lw = ctx.measureText(lbl).width;
    const xr = Math.min(x1, fx(z)) + 10, xl = Math.max(x0, fx(a)) - 10;
    ctx.textAlign = 'left';
    if (xr + lw < x1) ctx.fillText(lbl, xr, ySum); else if (xl - lw > x0) { ctx.textAlign = 'right'; ctx.fillText(lbl, xl, ySum); } else ctx.fillText(lbl, x0, ySum + 13);
  }
  // axis, with the target value
  ctx.strokeStyle = css('--baseline'); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x0, axis + 0.5); ctx.lineTo(x1, axis + 0.5); ctx.stroke();
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  const tl = mhz(b.target); ctx.font = FB; const tw = ctx.measureText(tl).width; ctx.font = F;
  for (const t of niceTicks(lo / 1e6, hi / 1e6, Math.max(2, Math.floor((x1 - x0) / 80)))) {
    const x = fx(t * 1e6), txt = String(+t.toFixed(2)), hw = ctx.measureText(txt).width / 2;
    if (x - hw < x0 - 4 || x + hw > x1 + 4) continue;
    ctx.strokeStyle = css('--axis'); ctx.beginPath(); ctx.moveTo(x, axis); ctx.lineTo(x, axis + 4); ctx.stroke();
    if (Math.abs(x - xt) > tw / 2 + hw + 6) { ctx.fillStyle = css('--axis'); ctx.fillText(txt, x, axis + 6); }
  }
  ctx.fillStyle = ink; ctx.font = FB; ctx.fillText(tl, Math.max(x0 + tw / 2, Math.min(x1 - tw / 2, xt)), axis + 6); ctx.font = F;
  ctx.fillStyle = muted; ctx.textAlign = 'right'; ctx.fillText('MHz', x1, axis + 20);
  // legend (shapes)
  ctx.textAlign = 'left';
  const leg = [['●', css('--good-ink'), T('tuned (aim)')], ['◆', '#1b8a6b', T('OK, in margin')], ['▼▲', css('--warn-ink'), T('shorten / lengthen')], ['✕', css('--bad-ink'), T('fails the SWR limit')], ['◯', ink, T('outlier')]];
  let lx = x0;
  for (const [sym, c, t] of leg) {
    ctx.fillStyle = c; ctx.fillText(sym, lx, axis + 20); lx += ctx.measureText(sym).width + 4;
    ctx.fillStyle = muted; ctx.fillText(t, lx, axis + 20); lx += ctx.measureText(t).width + 12;
    if (lx > x1 - 80) break;
  }
  if (liveRes) { // the antenna on the cable now: its value in the title row
    const x = fx(liveRes);
    ctx.fillStyle = ink; ctx.textAlign = 'right'; ctx.textBaseline = 'top'; ctx.font = FB;
    ctx.fillText(T('live: {0} MHz{1}', mhz(liveRes), x < x0 ? ' ◀' : x > x1 ? ' ▶' : ''), x1, yTitle); ctx.font = F;
  }
  cv._strip = { marks: marks.length, levels: nLv, h: H };
}
document.addEventListener('keydown', (e) => {
  if (!bview() || !$('askView').hidden) return;
  if ((e.ctrlKey || e.metaKey) && (e.key === 'p' || e.key === 'P') && S.batch && S.batch.antennas.length) { e.preventDefault(); run(printBatchSheet); return; }
  const tag = (e.target && e.target.tagName) || '';
  if (e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(tag)) return;
  if ((e.key === 'c' || e.key === 'C') && $('bvCapture') && !$('bvCapture').disabled) { e.preventDefault(); run(() => batchCapture()); }
});

// ---------- small print under the photo and the link ----------
// Plain text (escaped everywhere), at most 200 characters, remembered with
// the antenna or the batch. The link note can be kept as the default for
// new antennas and batches.
const SMALL_MAX = 200;
function smallPrintFields(p, caption, note) {
  const def = (S.state && S.state.cal.settings.linkNoteDefault) || '';
  return `<label class="wide">${T('Photo caption (optional, small print under the photo)')}<input id="${p}Cap" maxlength="${SMALL_MAX}" value="${esc(caption || '')}"></label>
    <label class="wide">${T('Link note (optional, small print under the link)')}<input id="${p}Note" maxlength="${SMALL_MAX}" value="${esc(note == null ? def : note)}">
      <span class="small"><label class="check"><input type="checkbox" id="${p}NoteDef" ${def && def === (note == null ? def : note) ? 'checked' : ''}> ${T('use as default for new antennas and batches')}</label></span></label>`;
}
async function smallPrintValues(p) {
  const cap = ($(p + 'Cap').value || '').trim(), note = ($(p + 'Note').value || '').trim();
  const def = (S.state && S.state.cal.settings.linkNoteDefault) || '', want = $(p + 'NoteDef').checked;
  if (want && note !== def) await api('POST', 'api/settings', { linkNoteDefault: note });
  else if (!want && def && note === def) await api('POST', 'api/settings', { linkNoteDefault: '' });
  return { photoCaption: cap, linkNote: note };
}

// ---------- acceptance setting ----------
// Datasheets give VSWR over the band (2:1 typical), not a resonance
// tolerance: the band SWR limit drives GOOD / OK / BAD everywhere; the
// resonance tolerance is a tuning goal (Auto: as far as the band stays
// below the limit, from the antenna's own curve).
const ACC_LIMITS = [[1.5, T('strict')], [2, T('typical datasheet')], [2.5, T('loose')]];
const ACC_TOLS = [['auto', T('Auto: as far as the band stays within the SWR limit')], ['tight', T('Tight ± 0.15 % (TUNE\'s fine aim)'), 0.15], ['normal', T('Normal ± 0.5 %'), 0.5], ['loose', T('Loose ± 1 %'), 1], ['custom', T('Custom')]];
function accTarget() {
  const st = S.state, p = st.profiles.find((x) => x.id === st.acceptance.profile);
  const b = (p && p.bands && p.bands[0]) || (st.config.bands || [])[0];
  return b ? (b.ref || (b.lo + b.hi) / 2) : 869e6;
}
// The Auto window measured on the latest sweep of this profile.
function accAutoMargin() {
  const r = S.res, prof = S.state.acceptance.profile;
  if (r && !r.tune && r.accept && r.accept.margin && (r.config.profile === prof || (r.source && r.source.profile === prof))) return r.accept.margin;
  return null;
}
function openAccept() {
  const st = S.state, a = st.acceptance, s = a.setting, tgt = accTarget(), m = accAutoMargin();
  const lim0 = a.limit, tol0 = s.tol || 'auto';
  const isPreset = ACC_LIMITS.some(([v]) => v === lim0);
  const autoTxt = m && m.ok && m.window > 0 ? T('± {0} MHz{1} at {2} (from the latest sweep)', (m.window / 1e6).toFixed(2), m.open ? ' ' + T('or more') : '', mhzR(tgt))
    : m && m.ok ? T('none: the band is not covered at this limit') : T('measure this profile first');
  $('accBody').innerHTML = `<div class="step">${T('Acceptance')}</div>
    <div class="stepsub">${T('For the <b>{0}</b> profile{1}.', esc(a.profile), a.own ? ' ' + T('(its own setting)') : ' ' + T('(the default for every profile)'))}</div>
    <fieldset class="accset"><legend>${T('Band SWR limit: drives GOOD / OK / BAD and "band covered"')}</legend>
      ${ACC_LIMITS.map(([v, l]) => `<label class="check"><input type="radio" name="accL" value="${v}" ${isPreset && v === lim0 ? 'checked' : ''}> ${T('SWR &lt; {0}', v.toFixed(1))} <span class="muted">${l}${v === 2 ? ', ' + T('default') : ''}</span></label>`).join('')}
      <label class="check"><input type="radio" name="accL" value="custom" ${isPreset ? '' : 'checked'}> ${T('custom')} <input id="accLc" type="number" min="1.1" max="10" step="0.05" value="${isPreset ? '' : lim0}" style="width:6em"></label>
      <div class="small muted" id="accMap"></div></fieldset>
    <fieldset class="accset"><legend>${T('Resonance tolerance: the tuning goal')}</legend>
      ${ACC_TOLS.map(([v, l, pct]) => `<label class="check"><input type="radio" name="accT" value="${v}" ${tol0 === v ? 'checked' : ''}> ${l}
        <span class="muted small" id="accW_${v}">${v === 'auto' ? autoTxt : pct ? T('± {0} MHz at {1}', mhz2(tgt * pct / 100), mhzR(tgt)) : ''}</span>
        ${v === 'custom' ? `<input id="accTv" type="number" min="0.001" step="0.01" style="width:6em" value="${s.tolPct || s.tolMHz || ''}"> <select id="accTu"><option value="pct" ${s.tolMHz ? '' : 'selected'}>%</option><option value="mhz" ${s.tolMHz ? 'selected' : ''}>MHz</option></select>` : ''}</label>`).join('')}
    </fieldset>
    <fieldset class="accset"><legend>${T('Use it for')}</legend>
      <label class="check"><input type="radio" name="accScope" value="profile" ${a.own ? 'checked' : ''}> ${T('the {0} profile only', esc(a.profile))}</label>
      <label class="check"><input type="radio" name="accScope" value="default" ${a.own ? '' : 'checked'}> ${T('every profile (the default)')}</label></fieldset>
    <div class="row"><button id="accSave" class="primary bigbtn" type="button">${T('Save')}</button>
      ${a.own ? `<button id="accReset" class="ghost" type="button">${T('Use the default for this profile')}</button>` : ''}
      <button id="accCancel" class="ghost" type="button">${T('Cancel')}</button></div>
    <div class="acchelp">${T('<b>Why these settings?</b> Antenna datasheets do not give a resonance tolerance: they give the VSWR over the whole band, usually 2:1 (return loss ≥ 9.5 dB), 1.5:1 for good antennas, 2.2–2.5:1 for cheap ones. So the band SWR limit is what decides PASS / OK / FAIL.')}
      ${T('A narrower resonance window still matters as a margin: the case, a hand, temperature or the spread of a batch move the resonance (an 868 MHz antenna 1 mm from a plastic case can shift about 5 MHz, and much more in a hand), while a whip\'s SWR &lt; 2 bandwidth is about 50 MHz wide.')}
      ${T('<b>Auto</b> measures that margin on the antenna\'s own curve: how far the resonance may move before the band edges reach the limit. GOOD is half the limit\'s excess over 1:1 (1.5 for a limit of 2).')}</div>`;
  $('accView').hidden = false; lockBody();
  const upd = () => {
    const l = accLimit();
    $('accMap').textContent = l ? T('GOOD: worst in-band SWR below {0} · OK: below {1} · BAD: {1} or more', (1 + (l - 1) / 2).toFixed(2), l.toFixed(2)) : T('give a limit between 1.1 and 10');
    const v = parseFloat($('accTv').value), u = $('accTu').value;
    $('accW_custom').textContent = v > 0 ? (u === 'pct' ? T('± {0} MHz at {1}', mhz2(tgt * v / 100), mhzR(tgt)) : T('± {0} % at {1}', (v / (tgt / 1e6) * 100).toFixed(3), mhzR(tgt))) : '';
  };
  for (const i of document.querySelectorAll('#accBody input, #accBody select')) i.oninput = upd;
  $('accLc').onfocus = () => { document.querySelector('input[name=accL][value=custom]').checked = true; };
  $('accTv').onfocus = () => { document.querySelector('input[name=accT][value=custom]').checked = true; };
  upd();
  $('accSave').onclick = () => run(async () => {
    const l = accLimit(); if (!l) throw new Error(T('give an SWR limit between 1.1 and 10'));
    const t = document.querySelector('input[name=accT]:checked').value, acc = { swrLimit: l, tol: t };
    if (t === 'custom') { const v = parseFloat($('accTv').value); if (!(v > 0)) throw new Error(T('give the custom tolerance')); if ($('accTu').value === 'pct') acc.tolPct = v; else acc.tolMHz = v; }
    const scope = document.querySelector('input[name=accScope]:checked').value;
    S.state = await api('POST', 'api/acceptance', { profile: a.profile, scope, accept: acc });
    closeAccept(); renderState(); toast(T('Acceptance saved: verdicts and batch statuses use it now'));
  });
  if ($('accReset')) $('accReset').onclick = () => run(async () => { S.state = await api('POST', 'api/acceptance', { profile: a.profile, reset: true }); closeAccept(); renderState(); toast(T('This profile uses the default acceptance again')); });
  $('accCancel').onclick = closeAccept;
}
function accLimit() {
  const r = document.querySelector('input[name=accL]:checked');
  const v = r && r.value === 'custom' ? parseFloat($('accLc').value) : Number(r && r.value);
  return v >= 1.1 && v <= 10 ? v : 0;
}
function closeAccept() { $('accView').hidden = true; lockBody(); }
$('accClose').onclick = closeAccept;

// accBar is the line under the verdict: the criteria, the margin, and the
// Acceptance / Setup check / Measure ×N controls.
function accBar(r) {
  const b0 = r.summary.bands[0], l = (b0 && b0.limit) || lim();
  let txt = T('band SWR &lt; {0}', fmtL(l));
  const a = r.accept;
  if (a) {
    txt = esc(a.window.text);
    const m = a.margin;
    if (m && m.ok && !suspect()) txt += m.covered ? ' · ' + T('margin used <b>{0} %</b>', Math.round(m.usedPct)) : ' · ' + T('<b class="badtxt">band not covered at the limit</b>');
  }
  const live = !r.source;
  return `<div class="accbar" id="accBar"><span class="acctext">${T('<b>Acceptance:</b>')} ${txt}</span><span class="sp"></span>
    <button type="button" class="ghost small" id="accOpen" title="${T('Band SWR limit and resonance tolerance')}">${T('Acceptance…')}</button>
    ${live ? `<button type="button" class="ghost small" id="setupOpen" title="${T('Is the cable part of the antenna? Compare hands off with a hand on the cable')}">${T('Setup check')}</button>${measureCtl('mm')}` : ''}</div>
    ${r.multi ? `<div class="multiline" id="multiLine">${T('<b>Measurement:</b> {0}', esc(r.multi.text))}</div>` : ''}`;
}
function bindAccBar() {
  if ($('accOpen')) $('accOpen').onclick = openAccept;
  if ($('setupOpen')) $('setupOpen').onclick = () => run(openSetup);
  bindMeasureCtl('mm', () => ({ for: 'measure' }));
}

// ---------- Measure ×N ----------
// N fresh sweeps of one antenna, vector-averaged by the server, with their
// repeatability; optionally re-seated between sweeps. One control per
// place (main view, sheet, report, history), one progress bar for all.
function measureN() { const v = Number(store('measureN')); return [3, 5, 10].includes(v) ? v : 5; }
function measureCtl(p) {
  const n = measureN(), rs = store('measureReseat') === '1';
  return `<span class="mctl"><select id="${p}MN" aria-label="${T('Number of sweeps')}">${[3, 5, 10].map((v) => `<option value="${v}" ${v === n ? 'selected' : ''}>×${v}</option>`).join('')}</select>
    <label class="small check" title="${T('Unscrew and reconnect (or move) the antenna between sweeps: the spread then includes the connector and the placement')}"><input type="checkbox" id="${p}MR" ${rs ? 'checked' : ''}> ${T('re-seat')}</label>
    <button type="button" class="small" id="${p}MGo">${T('Measure ×{0}', n)}</button></span>`;
}
function bindMeasureCtl(p, opts, done) {
  const sel = $(p + 'MN'), cb = $(p + 'MR'), go = $(p + 'MGo'); if (!go) return;
  sel.onchange = () => { store('measureN', sel.value); go.textContent = T('Measure ×{0}', sel.value); };
  cb.onchange = () => store('measureReseat', cb.checked ? '1' : '0');
  go.onclick = () => run(async () => {
    const o = opts();
    S.measureDone = done || null;
    S.state = await api('POST', 'api/measure', Object.assign({ n: Number(sel.value), reseat: cb.checked }, o));
    renderMeasureBar();
  });
}
const RESEAT = { waiting: T('waiting: unscrew and reconnect it, or move it'), noantenna: T('open cable: reconnect the antenna'), moving: T('<b class="mv">moving…</b>'), settling: T('steady %r/%n: keep still'), ready: T('steady: measuring') };
function renderMeasureBar() {
  const m = S.state && S.state.measure, box = $('measureBar');
  if (m && !m.running && S.measureSeen !== m.id && S.measureStarted === m.id) {
    S.measureSeen = m.id;
    toast(m.message || m.status, { err: m.status === 'error' });
    const cb = S.measureDone; S.measureDone = null;
    if (m.status === 'done' && cb) run(() => cb(m));
    if (m.for === 'batch' && bview() && S.batch) run(() => loadBatch(S.batch.id));
    if (m.for === 'setup') renderSetup();
  }
  if (m && m.running) S.measureStarted = m.id;
  box.hidden = !(m && m.running);
  if (box.hidden) { box.innerHTML = ''; return; }
  const re = m.reseat && m.phase && m.phase !== 'sweeping';
  const what = m.for === 'batch' ? T('Batch capture') : m.for === 'setup' ? T('Setup check {0}', m.step) : T('Measure');
  const mock = S.state.mockScenarios && S.state.mockScenarios.length;
  box.innerHTML = `<div class="mrow"><b>${what} ×${m.n}${m.reseat ? ' · ' + T('re-seat') : ''}</b> <span class="mcount" id="measureCount">${m.done}/${m.n}</span>
      <progress max="${m.n}" value="${m.done}"></progress>
      ${re ? `<button type="button" class="small" id="measureCont" title="${T('Take the next sweep now')}">${T('Continue')}</button>${mock ? `<button type="button" class="ghost small" id="measureSim" title="${T('Simulator: unscrew the antenna and screw it on again')}">${T('Simulate re-seat')}</button>` : ''}` : ''}
      <button type="button" class="ghost small" id="measureCancel">${T('Cancel')}</button></div>
    ${re ? `<div class="mmsg">${esc(m.message)} <span class="hstatus">${(RESEAT[m.phase] || esc(m.phase)).replace('%r', m.run).replace('%n', m.need)}</span></div>` : `<div class="mmsg muted">${T('fresh sweeps, vector-averaged')}</div>`}`;
  $('measureCancel').onclick = () => run(() => api('POST', 'api/measure/cancel'));
  if ($('measureCont')) $('measureCont').onclick = () => run(() => api('POST', 'api/measure/continue'));
  if ($('measureSim')) $('measureSim').onclick = () => run(() => api('POST', 'api/mock/action', { action: 'reseat' }));
}

// ---------- setup check: is the cable part of the antenna? ----------
const SETUP_STEPS = [['A', T('Hands off, cable as installed'), T('Leave the antenna and its cable exactly as they will be used. Nobody touches them.')],
  ['B', T('Hold the cable 10–20 cm below the antenna'), T('Hold the coax in your hand, 10–20 cm below the antenna, and keep still.')],
  ['C', T('Touch the cable near the VNA (optional)'), T('Hold the cable near the NanoVNA instead.')]];
const SETUP_CLASS = { quiet: 'good', slight: 'ok', coupled: 'bad' };
async function openSetup() {
  if (S.state.tune.active) throw new Error(T('close TUNE first'));
  $('setupView').hidden = false; lockBody();
  renderSetup();
}
function renderSetup() {
  const box = $('setupBody'); if (!box || $('setupView').hidden) return;
  const st = S.state, sv = st.setup, m = st.measure, busy = m && m.running;
  const steps = (sv && sv.steps) || [];
  const got = (k) => steps.find((x) => x.step === k);
  const mock = st.mockScenarios && st.mockScenarios.length;
  const res = sv && sv.result;
  const rows = SETUP_STEPS.map(([k, t, help]) => {
    const c = got(k), can = !busy && (k === 'A' || got('A'));
    return `<div class="sstep ${c ? 'done' : ''}"><div class="sk">${k}</div><div class="sb"><b>${t}</b><div class="small muted">${help}</div>
      ${c ? `<div class="small">${T('resonance <b>{0}</b> · SWR at target {1}{2} · average of {3} ({4})', c.found ? mhz(c.resFreq) + ' MHz' : '–', swrText(c.swrTarget), c.bandWorst ? ' · ' + T('worst in band {0}', swrText(c.bandWorst)) : '', c.n, c.time)}</div>` : ''}</div>
      <button type="button" class="${k === 'A' || got('A') ? 'primary' : 'ghost'} small" data-setup="${k}" ${can ? '' : 'disabled'}>${c ? T('Again') : T('Capture {0}', k)}</button></div>`;
  }).join('');
  const diff = res ? res.steps.map((d) => `<li>${esc(d.text)}</li>`).join('') : '';
  box.innerHTML = `<div class="step">${T('Setup check: is the cable part of the antenna?')}</div>
    <div class="stepsub">${T('A whip or monopole without a proper ground plane uses the coax shield as its other half: the cable radiates, and touching it changes the reading. Capture the antenna hands off (A), then with a hand on the cable (B); each step averages a few fresh sweeps.')}</div>
    ${mock ? `<label class="check mockhand"><input type="checkbox" id="setupHand" ${st.mockHand ? 'checked' : ''}> ${T('Simulated hand on the cable')} <span class="muted small">${T('(simulator; try the <b>cm869</b> antenna, a whip whose cable radiates)')}</span></label>` : ''}
    <div class="ssteps">${rows}</div>
    ${res ? `<div class="vcard ${SETUP_CLASS[res.verdict]} wide setupres" id="setupResult"><div class="vtitle"><h3>${esc(res.title)}</h3></div>
      <div class="vline">${esc(res.advice)}</div><ul class="small">${diff}</ul>
      <div class="small muted">${T('Thresholds: a change counts only above 3 σ of the measurement noise (from the sweeps of each step). Quiet: the resonance moved less than 10 % of the tolerance window (± {0} MHz) and the curve less than 0.01 RMS |ΔΓ|. The cable is part of the antenna from half the window, 0.03 RMS |ΔΓ|, or a quarter of the SWR limit\'s excess in the band\'s worst SWR.', (sv.window / 1e6).toFixed(2))}
      ${st.batch.active ? T('The result is kept with the antenna on its next sheet and noted in the active batch.') : T('The result is kept with the antenna on its next sheet.')}</div></div>` : ''}
    <div class="row"><button type="button" class="ghost small" id="setupReset" ${sv ? '' : 'disabled'}>${T('Start over')}</button></div>
    <div class="acchelp">${T('<b>My antenna looks better when I hold the cable.</b> A hand on the coax is a lossy load and changes the counterpoise: the resonance shifts and the SWR can look better because loss hides the mismatch, while less is radiated.')}
      ${T('A PETG or other plastic mast is nearly transparent to RF unless the element touches it. Fix: a choke at the feed point (clip-on ferrites or a sleeve balun), and measure in the final installation.')}</div>`;
  for (const b of box.querySelectorAll('[data-setup]')) b.onclick = () => run(async () => {
    S.state = await api('POST', 'api/measure', { n: 4, for: 'setup', step: b.dataset.setup });
    renderMeasureBar(); renderSetup();
  });
  if ($('setupHand')) $('setupHand').onchange = (e) => run(async () => { S.state = await api('POST', 'api/mock/action', { action: e.target.checked ? 'hand-on' : 'hand-off' }); });
  $('setupReset').onclick = () => run(async () => { S.state = await api('POST', 'api/setup', { reset: true }); renderSetup(); });
}
function closeSetup() { $('setupView').hidden = true; lockBody(); }
$('setupClose').onclick = closeSetup;

// ---------- start ----------
selectTab('smith');
renderVerdict();
connectEvents();
run(loadSnaps);
