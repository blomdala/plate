'use strict';
/* Plate: a calorie and macro tracker. Everything is stored on this device. */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const MEALS = ['Breakfast', 'Lunch', 'Dinner', 'Snacks'];
const KEY = 'plate.v1';
const OFF = 'https://world.openfoodfacts.org';
const OFF_SEARCH = 'https://search.openfoodfacts.org/search'; // their newer search; the old one on world. is often overloaded
const OFF_FIELDS = 'code,product_name,brands,nutriments,nutrition_data_per,serving_size,serving_quantity,serving_quantity_unit,product_quantity_unit';
const DEFAULT_MODEL = 'gemini-flash-lite-latest'; // Google's alias for the newest fast model
const RETIRED_MODELS = ['gemini-2.5-flash'];
const ZXING_BASE = 'https://cdn.jsdelivr.net/npm/zxing-wasm@3.1.8/dist/'; // same address in sw.js

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r0 = n => Math.round(n || 0);
const r1 = n => Math.round((n || 0) * 10) / 10;
const r2 = n => Math.round((n || 0) * 100) / 100;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const num = v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isFinite(n) ? n : 0; };

/* ---------- dates ---------- */
const dkey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return dkey(d); };
const todayKey = () => dkey(new Date());
function dayLabel(k) {
  const t = todayKey();
  if (k === t) return 'Today';
  if (k === addDays(t, -1)) return 'Yesterday';
  return parseKey(k).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
function guessMeal() {
  const h = new Date().getHours() + new Date().getMinutes() / 60;
  return h < 4 ? 'Snacks' : h < 10.75 ? 'Breakfast' : h < 15 ? 'Lunch' : h < 17 ? 'Snacks' : h < 21.5 ? 'Dinner' : 'Snacks';
}

/* ---------- state ---------- */
const VERSION = 8; // shown in Settings; keep in step with CACHE in sw.js
function defaultState() {
  return { goals: { kcal: 2200, p: 165, c: 220, f: 73 }, days: {}, foods: {}, settings: { geminiKey: '', model: DEFAULT_MODEL, hideInstall: false } };
}
function load() {
  const d = defaultState();
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && typeof s === 'object') return { ...d, ...s, goals: { ...d.goals, ...s.goals }, settings: { ...d.settings, ...s.settings } };
  } catch { /* fall through */ }
  return d;
}
let S = load();
if (!S.settings.model || RETIRED_MODELS.includes(S.settings.model)) S.settings.model = DEFAULT_MODEL;
function save() {
  for (const k of Object.keys(S.days)) if (!S.days[k].length) delete S.days[k];
  try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { toast('Could not save. Is the phone storage full?'); }
}
let day = todayKey();
let tab = 'today';

/* ---------- nutrition ---------- */
const ZERO = { kcal: 0, p: 0, c: 0, f: 0 };
const scale = (n, k) => ({ kcal: (n.kcal || 0) * k, p: (n.p || 0) * k, c: (n.c || 0) * k, f: (n.f || 0) * k });
const sum = list => list.reduce((a, e) => ({ kcal: a.kcal + (e.kcal || 0), p: a.p + (e.p || 0), c: a.c + (e.c || 0), f: a.f + (e.f || 0) }), { ...ZERO });
const roundN = n => ({ kcal: r0(n.kcal), p: r1(n.p), c: r1(n.c), f: r1(n.f) });

/* Units. A food's n100 is per 100 of its base unit, f.per: 'g' or 'ml'. serving.g is the serving size in that base unit.
   Spoon and cup sizes are the rounded ones US nutrition labels use. */
const UNITS = {
  serving: { tab: 'Servings', step: 0.5, round: 0.25, chips: [0.5, 1, 1.5, 2] },
  g: { tab: 'Grams', name: 'grams', short: 'g', g: 1, step: 10, round: 1, chips: [50, 100, 150, 200] },
  oz: { tab: 'Ounces', name: 'ounces (weight)', short: 'oz', g: 28.35, step: 0.5, round: 0.25, chips: [1, 2, 4, 8] },
  tbsp: { tab: 'Tbsp', name: 'tablespoons', short: 'tbsp', ml: 15, step: 0.5, round: 0.25, chips: [1, 2, 3, 4] },
  tsp: { tab: 'Tsp', name: 'teaspoons', short: 'tsp', ml: 5, step: 0.5, round: 0.25, chips: [0.5, 1, 2, 3] },
  cup: { tab: 'Cups', name: 'cups', short: 'cup', ml: 240, step: 0.25, round: 0.05, chips: [0.25, 0.5, 1, 2] },
  floz: { tab: 'Fl oz', name: 'fluid ounces', short: 'fl oz', ml: 30, step: 1, round: 0.25, chips: [4, 8, 12, 16] },
  ml: { tab: 'ml', name: 'milliliters', short: 'ml', ml: 1, step: 10, round: 1, chips: [100, 200, 250, 330] },
};
const GLYPH = { '¼': 0.25, '½': 0.5, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125 };
const NUM = '(\\d+\\s+\\d+/\\d+|\\d+/\\d+|\\d*\\s?[¼½¾⅓⅔⅛]|\\d+(?:[.,]\\d+)?)\\s*';
const LABEL_RE = Object.entries({ g: 'g|gr|grams?', ml: 'ml|milliliters?|millilitres?', floz: 'fl\\.?\\s*oz|fluid ounces?', tbsp: 'tbsps?|tbs|tablespoons?', tsp: 'tsps?|teaspoons?', cup: 'cups?', oz: 'oz|ounces?' })
  .map(([u, re]) => [u, new RegExp(NUM + '(?:' + re + ')(?![a-z])', 'i')]);
function parseQty(t) {
  t = t.trim();
  const gl = t.match(/^(\d*)\s?([¼½¾⅓⅔⅛])$/); if (gl) return num(gl[1]) + GLYPH[gl[2]];
  const fr = t.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/); if (fr) return num(fr[1]) + (+fr[3] ? fr[2] / fr[3] : 0);
  return num(t);
}
// "2 Tbsp (30 ml)" -> { ml: 30 }, "1/4 cup (30 g)" -> { g: 30, ml: 60 }
function labelAmount(label) {
  const out = {};
  for (const [u, re] of LABEL_RE) {
    const m = String(label || '').match(re), q = m ? parseQty(m[1]) : 0;
    if (!(q > 0)) continue;
    if (UNITS[u].g) out.g ??= q * UNITS[u].g; else { out.ml ??= q * UNITS[u].ml; if (u === 'cup') out.cup = true; }
  }
  return out;
}
function cupRow(f) {
  // "Zero sugar" is not sugar, and "in olive oil" or "with honey" is not the food itself.
  const n = String(f.name || '').toLowerCase().replace(/\b(zero|no|less|low|reduced) (added )?sugars?( added)?\b|\bsugar[- ]free\b/g, '').trim();
  const main = n.replace(/\s(in|with|w\/)\s.*$/, '').trim() || n;
  return CUP_GRAMS.find(r => r[0].test(main));
}
function cupInfo(f) {
  const hit = cupRow(f);
  return hit && hit[1] ? { d: hit[1] / 240, spoon: !!hit[2], kcal: hit[3] } : null;
}
// Grams per ml, and whether that is only a guess.
function density(f) {
  const s = f.serving, t = cupInfo(f);
  if (s?.g > 0 && f.per !== 'ml') {
    const a = labelAmount(s.label), d = a.ml ? s.g / a.ml : 0;
    // "1 cup" of yogurt or soup usually means the container, so use the table for those.
    const tub = a.cup && /yog|skyr|pudding|applesauce|fruit|soup|noodle/i.test(f.name);
    if (d > 0.04 && d < 2 && !tub) return { d };
  }
  return t ? { d: t.d } : { d: f.per === 'ml' ? 1 : 0.6, rough: true };
}
function normalizeFood(f) {
  const s = f.serving, a = s ? labelAmount(s.label) : {}, t = cupInfo(f);
  if (s && !(s.g > 0)) {
    // No serving weight: read it from the label text if possible.
    if (!f.n100) { if (a.g) { s.g = a.g; f.per = 'g'; } else if (a.ml) { s.g = a.ml; f.per = 'ml'; } }
    else if (f.per === 'ml') s.g = a.ml;
    else s.g = a.g || (a.ml && t ? a.ml * t.d : undefined);
  }
  f.per ||= s?.g > 0 && !a.g && a.ml && Math.abs(s.g - a.ml) < 1 ? 'ml' : 'g';
  if (s && s.g > 0 && !f.n100 && s.kcal != null) f.n100 = scale(s, 100 / s.g);
  if (t?.kcal && f.n100 && f.src === 'off' && !f.fixed) {
    // Syrup and honey from the database: the calories show whether the listing is really per 100 g or per 100 ml.
    const k = f.n100.kcal, byMl = t.kcal * t.d;
    const real = k > t.kcal * 0.85 && k < byMl * 1.2 ? (Math.abs(k - t.kcal) < Math.abs(k - byMl) ? 'g' : 'ml') : f.per;
    if (real !== f.per) {
      if (s?.g > 0) { s.g = real === 'g' ? s.g * t.d : s.g / t.d; Object.assign(s, scale(f.n100, s.g / 100)); }
      f.per = real;
    }
  }
  if (s && s.g > 0 && f.n100 && s.kcal == null) Object.assign(s, scale(f.n100, s.g / 100));
  if (s && s.kcal == null && !(s.g > 0)) f.serving = null;
  if (!f.serving && !f.n100) f.n100 = { ...ZERO };
  return f;
}
/* Database listings often leave a macro blank. f.miss lists the blank ones; foods saved before version 8 don't have it,
   so there a 0 counts as blank. Either way it only matters if the calories say something is missing.
   Returns null, or { keys, left: calories per serving (or per 100) that the known macros don't explain }. */
const MACRO = { p: 'protein', c: 'carbs', f: 'fat' }, PER_G = { p: 4, c: 4, f: 9 };
const ALCOHOL = /\b(beer|ale|lager|ipa|stout|pilsner|porter|cider|seltzer|wine|prosecco|champagne|vodka|gin|rum|tequila|mezcal|whiske?y|bourbon|brandy|liqueur|sake|margarita|cocktail)\b/i;
function gaps(f) {
  if (f?.src !== 'off' || f.fixed) return null;
  const n = f.serving?.kcal != null ? f.serving : f.n100;
  if (!n || !(n.kcal > 0)) return null;
  const keys = (f.miss || ['p', 'c', 'f']).filter(k => !n[k]);
  const left = n.kcal - 4 * (n.p || 0) - 4 * (n.c || 0) - 9 * (n.f || 0);
  if (!keys.length || left < 10 || left < n.kcal * (f.miss ? 0.1 : 0.25)) return null;
  const drink = ALCOHOL.test(f.name); // alcohol has calories of its own, so they say nothing about the macros
  return drink && !f.miss ? null : { keys, left, drink };
}
const listOf = keys => keys.map(k => MACRO[k]).join(' and ').replace(/ and (?=.* and )/, ', ');
const cap = s => s[0].toUpperCase() + s.slice(1);
const gapTag = f => { const g = gaps(f); return g ? `<span class="warn">${cap(listOf(g.keys))} missing</span>` : ''; };
function unitsOf(f) {
  const u = f.serving ? ['serving'] : [];
  if (!f.n100) return u;
  u.push('g', 'oz');
  if (f.src === 'restaurant') return u;
  // Things you count or slice (a bagel, a steak) get no spoons or cups, unless their own label uses them.
  const { d, rough } = density(f);
  if (f.per !== 'ml' && rough && (cupRow(f)?.[1] === 0 || String(f.id).startsWith('c:'))) return u;
  u.push('tbsp', 'tsp', 'cup');
  if (f.per === 'ml' || d > 0.85) u.push('floz', 'ml');
  return u;
}
// Amount in the food's base unit (g or ml); null if the serving has no known size.
function toBase(f, qty, unit) {
  const u = UNITS[unit];
  if (unit === 'serving' || !u) return f.serving?.g > 0 ? qty * f.serving.g : null;
  if (f.per === 'ml') return u.ml ? qty * u.ml : qty * u.g / density(f).d;
  return u.g ? qty * u.g : qty * u.ml * density(f).d;
}
function convert(f, qty, from, to) {
  const base = toBase(f, qty, from), one = toBase(f, 1, to), { round, chips } = UNITS[to];
  if (!(base > 0) || !(one > 0)) return to === 'g' || to === 'ml' ? 100 : 1;
  const q = base / one;
  return r2(Math.max(round, Math.round(q / round) * round)) || chips[0];
}
function nutr(f, qty, unit) {
  if (f.n100 && unit !== 'serving') return scale(f.n100, toBase(f, qty, unit) / 100);
  if (f.serving) return scale(f.serving, qty);
  return scale(f.n100, qty / 100);
}
function defaultPortion(f) {
  const u = unitsOf(f);
  if (f.lastUnit && u.includes(f.lastUnit) && f.lastQty > 0) return { qty: f.lastQty, unit: f.lastUnit };
  if (u[0] === 'serving') return { qty: 1, unit: 'serving' };
  if (cupInfo(f)?.spoon) return { qty: 1, unit: 'tbsp' };
  return f.per === 'ml' ? { qty: 1, unit: 'cup' } : { qty: 100, unit: 'g' };
}
const FRAC = { 0.25: '¼', 0.5: '½', 0.75: '¾', 1.25: '1¼', 1.5: '1½', 1.75: '1¾', 2.5: '2½' };
const fmtQty = q => FRAC[q] || String(r2(q));
function portionText(qty, unit, label) {
  if (unit === 'g' || unit === 'ml') return `${r0(qty)} ${unit}`;
  if (unit !== 'serving' && UNITS[unit]) return `${fmtQty(qty)} ${UNITS[unit].short}${unit === 'cup' && qty > 1 ? 's' : ''}`;
  label = label || 'serving';
  return qty === 1 ? label : `${fmtQty(qty)} × ${label}`;
}
function servingLabel(f) {
  const s = f.serving; if (!s) return '';
  const u = f.per === 'ml' ? 'ml' : 'g';
  return s.g && !/\d\s*(g|ml)\b/i.test(s.label) ? `${s.label} (${r0(s.g)} ${u})` : s.label;
}
// "tablespoons (about 40 g)"
function unitHint(f, qty, unit) {
  if (unit === 'serving') return f.serving ? servingLabel(f) : 'servings';
  const u = UNITS[unit], { d, rough } = density(f);
  if (!u.ml) return u.name;
  const g = r0(qty * u.ml * d);
  return rough ? u.name : `${u.name} (about ${g} g)`;
}
const isRough = (f, unit) => unit !== 'serving' && !!density(f).rough && (f.per === 'ml' ? !!UNITS[unit].g : !!UNITS[unit].ml);

/* ---------- library and logging ---------- */
function remember(f, qty, unit) {
  const lib = S.foods[f.id] || (S.foods[f.id] = { ...f });
  Object.assign(lib, { name: f.name, brand: f.brand, barcode: f.barcode, serving: f.serving, n100: f.n100, per: f.per, src: f.src, miss: f.miss, fixed: f.fixed });
  lib.lastQty = qty; lib.lastUnit = unit; lib.lastUsed = Date.now(); lib.uses = (lib.uses || 0) + 1;
  return lib;
}
function makeEntry(f, qty, unit, meal) {
  return {
    id: uid(), foodId: f.id, name: f.name, brand: f.brand || '', qty, unit,
    label: unit === 'serving' ? (f.serving?.label || 'serving') : UNITS[unit].short, ...roundN(nutr(f, qty, unit)), meal, t: Date.now(),
  };
}
function logFood(f, qty, unit, meal, { silent = false, keep = true } = {}) {
  const k = day;
  const e = makeEntry(f, qty, unit, meal);
  (S.days[k] ||= []).push(e);
  if (keep) remember(f, qty, unit);
  save(); render(); askPersist();
  if (!silent) toast(`Added ${f.name} to ${meal}`, () => removeEntry(k, e.id, true));
  return e;
}
function removeEntry(k, id, quiet) {
  const list = S.days[k] || [];
  const i = list.findIndex(e => e.id === id);
  if (i < 0) return;
  const [e] = list.splice(i, 1);
  save(); render();
  if (!quiet) toast(`Removed ${e.name}`, () => { (S.days[k] ||= []).splice(i, 0, e); save(); render(); });
}
function foodForEntry(e) {
  const lib = S.foods[e.foodId];
  if (lib) return lib;
  const per = e.unit === 'g' ? 100 / (e.qty || 1) : 1 / (e.qty || 1);
  const n = scale(e, per);
  return e.unit === 'g'
    ? { id: e.foodId || 'u:' + uid(), name: e.name, brand: e.brand, n100: n, serving: null }
    : { id: e.foodId || 'u:' + uid(), name: e.name, brand: e.brand, n100: null, serving: { label: e.unit === 'serving' ? e.label : '1 ' + e.label, ...n } };
}
let persistAsked = false;
function askPersist() { if (!persistAsked && navigator.storage?.persist) { persistAsked = true; navigator.storage.persist().catch(() => {}); } }

/* ---------- icons ---------- */
const I = {
  scan: '<svg viewBox="0 0 24 24"><path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2"/><path d="M7 8v8M10 8v8M13 8v8M16 8v8"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><path d="M4 8a2 2 0 0 1 2-2h1.5l1.2-1.8A1 1 0 0 1 9.5 4h5a1 1 0 0 1 .8.4L16.5 6H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.5" r="3.5"/></svg>',
  chat: '<svg viewBox="0 0 24 24"><path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3v-3H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"/><path d="M8 9.5h8M8 12.5h5"/></svg>',
  bolt: '<svg viewBox="0 0 24 24"><path d="M13 3 5 14h6l-1 7 8-11h-6z"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>',
  left: '<svg viewBox="0 0 24 24"><path d="m15 5-7 7 7 7"/></svg>',
  right: '<svg viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>',
};

/* ---------- toast ---------- */
let toastTimer;
function toast(msg, undo, ms = 3500) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button">Undo</button>' : ''}`;
  if (undo) t.querySelector('button').onclick = () => { undo(); hideToast(); };
  t.classList.add('show');
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(hideToast, ms);
}
function hideToast() { $('#toast').classList.remove('show'); }

/* ---------- sheets (full-screen panels) ---------- */
const stack = [];
function sheet(html, { cls = '', onClose } = {}) {
  const el = document.createElement('div');
  el.className = 'sheet ' + cls;
  el.innerHTML = html;
  el.style.zIndex = 100 + stack.length;
  el._onClose = onClose;
  document.body.appendChild(el);
  stack.push(el);
  void el.offsetHeight;
  el.classList.add('open');
  el.addEventListener('click', e => { if (e.target.closest('[data-x]')) closeSheet(el); });
  return el;
}
function closeSheet(el) {
  if (!el || el._closed) return;
  el._closed = true;
  el._onClose?.();
  el.classList.remove('open');
  const i = stack.indexOf(el); if (i >= 0) stack.splice(i, 1);
  setTimeout(() => el.remove(), 260);
}
const refreshSheets = () => stack.forEach(el => el._refresh?.());
const mealChips = m => `<div class="chips meal-chips">${MEALS.map(x => `<button type="button" class="chip ${x === m ? 'on' : ''}" data-meal="${x}">${x}</button>`).join('')}</div>`;
function bindMealChips(root, get, set) {
  root.addEventListener('click', e => {
    const b = e.target.closest('.meal-chips [data-meal]'); if (!b) return;
    set(b.dataset.meal);
    $$('.meal-chips [data-meal]', root).forEach(x => x.classList.toggle('on', x.dataset.meal === get()));
  });
}

/* ---------- views ---------- */
function render() {
  const app = $('#app');
  app.innerHTML = tab === 'today' ? viewToday() : tab === 'week' ? viewWeek() : viewSettings();
  $$('.tabbar [data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  $('#fab').hidden = tab === 'settings';
  if (tab === 'settings') bindSettings();
}

function viewToday() {
  const list = S.days[day] || [];
  const tot = sum(list), g = S.goals;
  const left = g.kcal - tot.kcal, over = left < 0;
  const C = 2 * Math.PI * 54, pct = Math.min(tot.kcal / (g.kcal || 1), 1);
  const macro = (k, name) => {
    const v = tot[k], goal = g[k] || 1, w = Math.min(v / goal, 1) * 100;
    return `<div class="macro m-${k}"><div class="mrow"><span>${name}</span><span><b>${r0(v)}</b> / ${r0(goal)} g</span></div>
      <div class="bar"><i style="width:${w}%"></i></div><div class="mleft">${v > goal ? `${r0(v - goal)} g over` : `${r0(goal - v)} g left`}</div></div>`;
  };
  const yest = S.days[addDays(day, -1)] || [];
  const meals = MEALS.map(m => {
    const items = list.filter(e => e.meal === m);
    const mt = sum(items);
    const yItems = yest.filter(e => e.meal === m);
    return `<section class="meal card">
      <div class="meal-head"><h3>${m}</h3><span class="mk">${items.length ? r0(mt.kcal) + ' kcal' : ''}</span>
        <button class="icon-btn" data-act="add" data-meal="${m}" aria-label="Add to ${m}">${I.plus}</button></div>
      ${items.map(e => `<button class="entry" data-act="edit" data-id="${e.id}">
          <span class="grow"><span class="name">${esc(e.name)}</span><span class="sub">${esc(portionText(e.qty, e.unit, e.label))} · P ${r0(e.p)} C ${r0(e.c)} F ${r0(e.f)}</span>${gapTag(S.foods[e.foodId])}</span>
          <span class="kc">${r0(e.kcal)}</span></button>`).join('')}
      ${!items.length && yItems.length ? `<button class="copy" data-act="copy" data-meal="${m}">${I.copy} Same as yesterday (${yItems.length} item${yItems.length > 1 ? 's' : ''}, ${r0(sum(yItems).kcal)} kcal)</button>` : ''}
      ${!items.length && !yItems.length ? `<button class="empty" data-act="add" data-meal="${m}">Tap to add</button>` : ''}
    </section>`;
  }).join('');
  const isToday = day === todayKey();
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const install = !standalone && !S.settings.hideInstall && /iPhone|iPad/.test(navigator.userAgent)
    ? `<div class="card hint"><b>Install on your iPhone:</b> tap the Share button <span class="kbd">⬆︎</span> in Safari, then <b>Add to Home Screen</b>.<button class="link" data-act="hideinstall">Hide</button></div>` : '';
  return `
  <header class="dayhead">
    <button class="icon-btn" data-act="prev" aria-label="Previous day">${I.left}</button>
    <button class="daylabel" data-act="today">${dayLabel(day)}</button>
    <button class="icon-btn" data-act="next" aria-label="Next day" ${isToday ? 'disabled' : ''}>${I.right}</button>
  </header>
  ${install}
  <section class="card summary">
    <div class="ring">
      <svg viewBox="0 0 120 120"><circle class="ring-bg" cx="60" cy="60" r="54"/>
        <circle class="ring-fg ${over ? 'over' : ''}" cx="60" cy="60" r="54" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - pct)}" transform="rotate(-90 60 60)"/></svg>
      <div class="ring-txt"><b>${r0(Math.abs(left))}</b><span>${over ? 'kcal over' : 'kcal left'}</span></div>
    </div>
    <div class="sumside">
      <div class="eaten"><b>${r0(tot.kcal)}</b> eaten<br><span>goal ${r0(g.kcal)}</span></div>
      ${macro('p', 'Protein')}${macro('c', 'Carbs')}${macro('f', 'Fat')}
    </div>
  </section>
  ${meals}`;
}

function viewWeek() {
  const t = todayKey();
  const days = [];
  for (let i = 6; i >= 0; i--) { const k = addDays(t, -i); const l = S.days[k] || []; days.push({ k, tot: sum(l), n: l.length }); }
  const logged = days.filter(d => d.n);
  const avg = logged.length ? scale(sum(logged.map(d => d.tot)), 1 / logged.length) : ZERO;
  const g = S.goals;
  const max = Math.max(g.kcal * 1.3, ...days.map(d => d.tot.kcal), 1);
  const bars = days.map(d => {
    const h = d.tot.kcal / max * 100;
    const cls = !d.n ? 'none' : d.tot.kcal > g.kcal * 1.05 ? 'over' : d.tot.kcal >= g.kcal * 0.9 ? 'hit' : 'under';
    return `<button class="col" data-act="day" data-k="${d.k}"><span class="val">${d.n ? r0(d.tot.kcal) : ''}</span>
      <span class="track"><i class="${cls}" style="height:${h}%"></i></span>
      <span class="dl">${parseKey(d.k).toLocaleDateString(undefined, { weekday: 'narrow' })}</span></button>`;
  }).join('');
  const goalPos = g.kcal / max * 100;
  const stat = (label, v, goal, unit) => `<div class="stat"><span>${label}</span><b>${r0(v)}${unit}</b><small>goal ${r0(goal)}${unit}</small></div>`;
  return `
  <header class="pagehead"><h1>Last 7 days</h1></header>
  <section class="card">
    <div class="chart"><div class="goal-line" style="bottom:${24 + 160 * goalPos / 100}px"><span>goal</span></div>${bars}</div>
    <p class="muted center">Tap a day to open it.</p>
  </section>
  <section class="card">
    <h3>Daily average <span class="muted">(${logged.length} day${logged.length === 1 ? '' : 's'} logged)</span></h3>
    <div class="stats">${stat('Calories', avg.kcal, g.kcal, '')}${stat('Protein', avg.p, g.p, ' g')}${stat('Carbs', avg.c, g.c, ' g')}${stat('Fat', avg.f, g.f, ' g')}</div>
  </section>`;
}

function viewSettings() {
  const g = S.goals, st = S.settings;
  const macroKcal = g.p * 4 + g.c * 4 + g.f * 9;
  return `
  <header class="pagehead"><h1>Settings</h1></header>
  <section class="card">
    <h3>Daily goals</h3>
    <div class="grid2">
      <label>Calories<input type="number" inputmode="numeric" data-goal="kcal" value="${r0(g.kcal)}"></label>
      <label>Protein (g)<input type="number" inputmode="numeric" data-goal="p" value="${r0(g.p)}"></label>
      <label>Carbs (g)<input type="number" inputmode="numeric" data-goal="c" value="${r0(g.c)}"></label>
      <label>Fat (g)<input type="number" inputmode="numeric" data-goal="f" value="${r0(g.f)}"></label>
    </div>
    <p class="muted">Your macros add up to ${r0(macroKcal)} kcal.</p>
    <p class="muted">Or set the macros from your calorie goal:</p>
    <div class="chips">
      <button class="chip" data-preset="30,40,30">Balanced</button>
      <button class="chip" data-preset="40,30,30">High protein</button>
      <button class="chip" data-preset="35,20,45">Low carb</button>
    </div>
  </section>
  <section class="card">
    <h3>AI photo and describe (optional, free)</h3>
    <p class="muted">Photo and Describe use Google's Gemini AI. The free tier covers normal personal use.
      Get a key at <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a> (sign in with Google, then tap <i>Create API key</i>) and paste it here.
      The key stays on this phone.</p>
    <label>Gemini API key<input type="password" autocomplete="off" data-set="geminiKey" value="${esc(st.geminiKey)}" placeholder="Paste key"></label>
    <label>Model<input type="text" autocapitalize="off" autocomplete="off" data-set="model" value="${esc(st.model)}"></label>
  </section>
  <section class="card">
    <h3>Your data</h3>
    <p class="muted">Your log is stored only on this phone. Make a backup now and then.</p>
    <div class="btnrow">
      <button class="btn" data-act="export">Back up</button>
      <button class="btn ghost" data-act="import">Restore</button>
    </div>
    <button class="link danger" data-act="erase">Erase all data</button>
  </section>
  <p class="muted center small">Food data: Open Food Facts (openfoodfacts.org). Calorie values are estimates.<br>Version ${VERSION}</p>`;
}

function bindSettings() {
  $$('[data-goal]').forEach(inp => inp.addEventListener('change', () => {
    S.goals[inp.dataset.goal] = Math.max(0, num(inp.value)); save(); render();
  }));
  $$('[data-set]').forEach(inp => {
    // Save on every input: iOS may not send "change" if you tap another tab straight after pasting.
    inp.addEventListener('input', () => { S.settings[inp.dataset.set] = inp.value.trim(); save(); });
    inp.addEventListener('change', () => toast('Saved'));
  });
  $$('[data-preset]').forEach(b => b.addEventListener('click', () => {
    const [p, c, f] = b.dataset.preset.split(',').map(Number), k = S.goals.kcal;
    Object.assign(S.goals, { p: r0(k * p / 100 / 4), c: r0(k * c / 100 / 4), f: r0(k * f / 100 / 9) });
    save(); render(); toast(`Macros set: ${p}% protein, ${c}% carbs, ${f}% fat`);
  }));
}

/* ---------- main click handling ---------- */
document.addEventListener('click', e => {
  const tb = e.target.closest('.tabbar [data-tab]');
  if (tb) { tab = tb.dataset.tab; render(); scrollTo(0, 0); return; }
  const b = e.target.closest('#app [data-act]');
  if (!b) return;
  const a = b.dataset.act;
  if (a === 'prev') { day = addDays(day, -1); render(); }
  else if (a === 'next') { if (day < todayKey()) { day = addDays(day, 1); render(); } }
  else if (a === 'today') { day = todayKey(); render(); }
  else if (a === 'add') openAdd(b.dataset.meal);
  else if (a === 'edit') {
    const en = (S.days[day] || []).find(x => x.id === b.dataset.id);
    if (en) openPortion(foodForEntry(en), { entry: en });
  }
  else if (a === 'copy') copyYesterday(b.dataset.meal);
  else if (a === 'day') { day = b.dataset.k; tab = 'today'; render(); scrollTo(0, 0); }
  else if (a === 'hideinstall') { S.settings.hideInstall = true; save(); render(); }
  else if (a === 'export') exportData();
  else if (a === 'import') importData();
  else if (a === 'erase') {
    if (confirm('Erase your whole log, saved foods and settings from this phone? This cannot be undone.')) {
      S = defaultState(); save(); render(); toast('All data erased');
    }
  }
});
$('#fab').addEventListener('click', () => openAdd());

function copyYesterday(meal) {
  const k = day;
  const src = (S.days[addDays(k, -1)] || []).filter(e => e.meal === meal);
  const copies = src.map(e => ({ ...e, id: uid(), t: Date.now() }));
  (S.days[k] ||= []).push(...copies);
  save(); render();
  const ids = new Set(copies.map(c => c.id));
  toast(`Copied ${copies.length} item${copies.length > 1 ? 's' : ''} to ${meal}`, () => {
    S.days[k] = (S.days[k] || []).filter(e => !ids.has(e.id)); save(); render();
  });
}

/* ---------- add food ---------- */
const plain = s => String(s || '').toLowerCase().replace(/['’®™]/g, '').replace(/[^a-z0-9%&.]+/g, ' ').trim();
// What was typed, tidied for searching: "chic fil a", "chickfila" and "cfa" all mean Chick-fil-A.
const searchText = q => plain(q).replace(/\bchi(?:ck|c|k)[ ]?fil+[ ]?(?:a|et|ay)\b|\bcfa\b/g, 'chick fil a').replace(/\bmc ?donald?s?\b/g, 'mcdonalds');
function openAdd(meal = guessMeal()) {
  let m = meal;
  const sh = sheet(`
    <header class="sh-head"><span></span><h2>Add food</h2><button class="link" data-x>Done</button></header>
    <div class="sh-body">
      ${mealChips(m)}
      <div class="actions">
        <button class="act" data-a="scan">${I.scan}<span>Scan</span></button>
        <label class="act act-photo">${I.camera}<span>Photo</span><input type="file" accept="image/*" data-photo aria-label="Photo of your food"></label>
        <button class="act" data-a="describe">${I.chat}<span>Describe</span></button>
        <button class="act" data-a="quick">${I.bolt}<span>Quick add</span></button>
      </div>
      <form class="search"><input type="search" placeholder="Search foods (eggs, Chobani, Chick-fil-A…)" enterkeyhint="search" autocomplete="off" autocorrect="off"></form>
      <div class="results"></div>
    </div>`);
  bindMealChips(sh, () => m, v => { m = v; });
  const input = $('.search input', sh), results = $('.results', sh);
  let shown = [], timer, ctrl, onlineFor = '', online = null, onlineErr = '', allFor = '';
  const cache = new Map();

  function row(f, i) {
    const p = defaultPortion(f), n = nutr(f, p.qty, p.unit);
    const lbl = portionText(p.qty, p.unit, servingLabel(f));
    return `<div class="food-row" data-i="${i}">
      <div class="grow"><div class="name">${f.fav ? `<span class="fav">${I.star}</span>` : ''}${esc(f.name)}</div>
      <div class="sub">${f.brand ? esc(f.brand) + ' · ' : ''}${esc(lbl)} · <b>${r0(n.kcal)} kcal</b></div>${gapTag(f)}</div>
      <button class="plus" data-plus="${i}" aria-label="Add ${esc(f.name)}">${I.plus}</button></div>`;
  }
  function draw() {
    const q = input.value.trim().toLowerCase();
    const lib = Object.values(S.foods);
    let html = '';
    shown = [];
    const push = (title, list) => {
      if (!list.length) return;
      html += `<h4>${title}</h4>` + list.map(f => row(f, shown.push(f) - 1)).join('');
    };
    if (!q) {
      const favs = lib.filter(f => f.fav).sort((a, b) => a.name.localeCompare(b.name));
      const recent = lib.filter(f => !f.fav).sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0)).slice(0, 25);
      push('Favorites', favs);
      push('Recent', recent);
      if (!lib.length) push('Basics', COMMON.slice(0, 15).map(normalizeFood));
    } else {
      const toks = searchText(q).split(' ');
      const hit = f => { const s = plain(f.name + ' ' + (f.brand || '')); return toks.every(t => (t.length > 1 ? s.includes(t) : (' ' + s).includes(' ' + t))); };
      const mine = lib.filter(hit).sort((a, b) => (b.uses || 0) - (a.uses || 0));
      const ids = new Set(mine.map(f => f.id));
      const basics = COMMON.filter(f => !ids.has(f.id) && hit(f)).map(normalizeFood);
      push('Your foods', mine);
      push('Basics', basics);
      const eatOut = RESTAURANTS.filter(f => !ids.has(f.id) && hit(f)), few = eatOut.length > 25 && allFor !== q;
      push('Restaurants', (few ? eatOut.slice(0, 20) : eatOut).map(f => normalizeFood(JSON.parse(JSON.stringify(f)))));
      if (few) html += `<button class="link pad" data-all>Show all ${eatOut.length} menu items</button>`;
      if (onlineFor === q && online) push('Open Food Facts', online.map(f => (S.foods[f.id]?.fixed ? S.foods[f.id] : f)).filter(f => !ids.has(f.id) && !(f.serving?.label === '1 order' && RESTAURANTS.some(r => plain(r.brand) === plain(f.brand))))); // the built-in menu is newer
      else if (q.length >= 3 && onlineFor !== q) html += `<p class="muted pad">Searching Open Food Facts…</p>`;
      if (onlineFor === q && onlineErr) html += `<p class="muted pad">${esc(onlineErr)} <button class="link" data-retry>Try again</button></p>`;
      if (onlineFor === q && online && !online.length && !onlineErr && !mine.length && !basics.length && !eatOut.length) html += `<p class="muted pad">No matches.</p>`;
      if (q.length >= 3) html += `<button class="link pad" data-ai>Estimate "${esc(input.value.trim())}" with AI</button>`;
    }
    html += `<button class="link pad" data-new>+ Create a custom food</button>`;
    results.innerHTML = html;
  }
  async function searchOnline(q) {
    if (cache.has(q)) { onlineFor = q; online = cache.get(q); onlineErr = ''; draw(); return; }
    ctrl?.abort(); ctrl = new AbortController();
    try {
      const list = await offSearch(q, ctrl.signal);
      cache.set(q, list);
      if (input.value.trim().toLowerCase() === q) { onlineFor = q; online = list; onlineErr = ''; draw(); }
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (input.value.trim().toLowerCase() === q) { onlineFor = q; online = []; onlineErr = navigator.onLine === false ? 'You are offline, so only built-in and saved foods show.' : 'The online database is not answering.'; draw(); }
    }
  }
  input.addEventListener('input', () => {
    draw();
    clearTimeout(timer);
    const q = input.value.trim().toLowerCase();
    if (q.length >= 3) timer = setTimeout(() => searchOnline(q), 800);
  });
  $('.search', sh).addEventListener('submit', e => {
    e.preventDefault(); input.blur();
    const q = input.value.trim().toLowerCase();
    if (q.length >= 2) { clearTimeout(timer); searchOnline(q); }
  });
  results.addEventListener('click', e => {
    const plus = e.target.closest('[data-plus]');
    if (plus) {
      const f = shown[+plus.dataset.plus], p = defaultPortion(f);
      if (gaps(f)) { openPortion(f, { meal: m }); return; } // show what's missing before it goes in the log
      logFood(f, p.qty, p.unit, m);
      plus.classList.add('done'); setTimeout(() => plus.classList.remove('done'), 700);
      return;
    }
    if (e.target.closest('[data-all]')) { allFor = input.value.trim().toLowerCase(); draw(); return; }
    if (e.target.closest('[data-retry]')) { onlineFor = ''; onlineErr = ''; draw(); searchOnline(input.value.trim().toLowerCase()); return; }
    if (e.target.closest('[data-ai]')) { if (needKey()) openAiReview(m, { text: input.value.trim() }); return; }
    if (e.target.closest('[data-new]')) { openCustomFood({ meal: m, name: input.value.trim() }); return; }
    const r = e.target.closest('.food-row');
    if (r) openPortion(shown[+r.dataset.i], { meal: m, onDone: () => { input.value = ''; draw(); } });
  });
  sh.addEventListener('click', e => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'scan') openScanner(m);
    else if (a === 'quick') openQuick(m);
    else if (a === 'describe') { if (needKey()) openDescribe(m); }
  });
  // A real file input that stays on the page. iOS can drop a detached one while the camera is open, and the photo is lost.
  const photo = $('[data-photo]', sh);
  photo.addEventListener('click', e => { if (!S.settings.geminiKey) { e.preventDefault(); needKey(); } });
  photo.addEventListener('change', () => {
    const file = photo.files?.[0]; if (!file) return;
    openAiReview(m, { file });
    photo.value = ''; // so picking the same photo again still counts as a change
  });
  sh._refresh = draw;
  draw();
  return sh;
}

/* ---------- portion picker ---------- */
function openPortion(food, { meal = guessMeal(), entry = null, onDone } = {}) {
  const f = normalizeFood(JSON.parse(JSON.stringify(food)));
  let { qty, unit } = entry ? { qty: entry.qty, unit: entry.unit } : defaultPortion(f);
  const us = unitsOf(f);
  if (!us.includes(unit)) { unit = us[0]; if (!entry) qty = unit === 'g' ? 100 : 1; }
  let m = entry ? entry.meal : meal;
  const lib = () => S.foods[f.id];
  const sh = sheet(`
    <header class="sh-head"><button class="link" data-x>Cancel</button><h2>${entry ? 'Edit' : 'Amount'}</h2>
      <button class="icon-btn star ${lib()?.fav ? 'on' : ''}" data-star aria-label="Favorite">${I.star}</button></header>
    <div class="sh-body">
      <div class="pname">${esc(f.name)}</div>
      ${f.brand ? `<div class="muted">${esc(f.brand)}</div>` : ''}
      ${canEdit(lib()) ? '<button type="button" class="link edit-food" data-editfood>Edit food</button>' : ''}
      ${f.src === 'off' ? '<button type="button" class="link edit-food" data-fix>Fix numbers</button><p class="note gap" hidden></p>' : ''}
      ${us.length > 1 ? `<div class="seg units">${us.map(u => `<button type="button" data-unit="${u}">${UNITS[u].tab}</button>`).join('')}</div>` : ''}
      <div class="qty">
        <button type="button" class="step" data-step="-1">−</button>
        <input type="number" inputmode="decimal" step="any" class="qty-in">
        <button type="button" class="step" data-step="1">+</button>
      </div>
      <div class="unit-lbl muted center"></div>
      <p class="note rough" hidden></p>
      <div class="chips qchips center"></div>
      <div class="totals"></div>
      ${mealChips(m)}
      <button class="btn big" data-save>${entry ? 'Save' : 'Add'}</button>
      ${entry ? '<button class="link danger center-block" data-del>Delete entry</button>' : ''}
    </div>`);
  bindMealChips(sh, () => m, v => { m = v; updBtn(); });
  const qin = $('.qty-in', sh);
  function updBtn() { if (!entry) $('[data-save]', sh).textContent = `Add to ${m}`; }
  function draw(setInput = true) {
    if (setInput) qin.value = unit === 'g' || unit === 'ml' ? r0(qty) : r2(qty);
    $$('[data-unit]', sh).forEach(b => b.classList.toggle('on', b.dataset.unit === unit));
    $('.unit-lbl', sh).textContent = unitHint(f, qty, unit);
    const rough = $('.rough', sh);
    rough.hidden = !isRough(f, unit);
    if (!rough.hidden) rough.textContent = f.per === 'ml'
      ? "Rough guess: this food's label is by volume, so its weight is assumed to be like water. Cups or ml are exact."
      : `Rough guess: I don't know how much a ${unit === 'ml' ? 'milliliter' : UNITS[unit].name.replace(/s$/, '')} of this weighs, so I'm using about ${r1(toBase(f, 1, unit))} g. Grams or ounces are exact.`;
    const chips = UNITS[unit].chips;
    $('.qchips', sh).innerHTML = chips.map(c => `<button type="button" class="chip ${c === qty ? 'on' : ''}" data-q="${c}">${unit === 'g' || unit === 'ml' ? `${c} ${unit}` : fmtQty(c)}</button>`).join('');
    const gapEl = $('.gap', sh), gap = gaps(f);
    if (gapEl) {
      gapEl.hidden = !gap;
      if (gap) gapEl.innerHTML = `<b>${cap(listOf(gap.keys))} missing.</b> The database has no number, so Plate is counting 0 g. <button type="button" class="link" data-fix>Fill in</button>`;
    }
    const n = nutr(f, qty, unit);
    $('.totals', sh).innerHTML = `<div class="tk"><b>${r0(n.kcal)}</b> kcal</div>
      <div class="tm"><span class="m-p">Protein <b>${r1(n.p)} g</b></span><span class="m-c">Carbs <b>${r1(n.c)} g</b></span><span class="m-f">Fat <b>${r1(n.f)} g</b></span></div>`;
  }
  sh.addEventListener('click', e => {
    const t = e.target;
    const u = t.closest('[data-unit]');
    if (u && u.dataset.unit !== unit) {
      // convert the amount so the portion stays the same size
      qty = convert(f, qty, unit, u.dataset.unit);
      unit = u.dataset.unit; draw(); return;
    }
    const st = t.closest('[data-step]');
    if (st) { qty = Math.max(0, r2(qty + UNITS[unit].step * +st.dataset.step)); draw(); return; }
    const q = t.closest('[data-q]');
    if (q) { qty = +q.dataset.q; draw(); return; }
    if (t.closest('[data-editfood]')) {
      openCustomFood({ food: lib(), onSaved: saved => { closeSheet(sh); if (saved) openPortion(saved, { meal: m, entry, onDone }); } });
      return;
    }
    if (t.closest('[data-fix]')) { openFix(f, () => draw(false)); return; }
    if (t.closest('[data-star]')) {
      const l = S.foods[f.id] || remember(f, qty, unit);
      l.fav = !l.fav; save();
      t.closest('[data-star]').classList.toggle('on', l.fav);
      toast(l.fav ? 'Added to favorites' : 'Removed from favorites');
      return;
    }
    if (t.closest('[data-save]')) {
      if (!(qty > 0)) { toast('Enter an amount'); return; }
      if (entry) {
        const fresh = makeEntry(f, qty, unit, m);
        Object.assign(entry, { qty, unit, label: fresh.label, kcal: fresh.kcal, p: fresh.p, c: fresh.c, f: fresh.f, meal: m });
        remember(f, qty, unit); save(); render(); toast('Saved');
      } else {
        logFood(f, qty, unit, m);
      }
      closeSheet(sh); onDone?.();
      return;
    }
    if (t.closest('[data-del]')) { closeSheet(sh); removeEntry(day, entry.id); }
  });
  qin.addEventListener('input', () => { qty = Math.max(0, num(qin.value)); draw(false); });
  updBtn(); draw();
}

/* ---------- quick add and custom food ---------- */
function openQuick(meal) {
  let m = meal;
  const sh = sheet(`
    <header class="sh-head"><button class="link" data-x>Cancel</button><h2>Quick add</h2><span></span></header>
    <form class="sh-body form">
      <label>Name (optional, saves it for next time)<input name="name" autocomplete="off" placeholder="e.g. Mom's lasagna"></label>
      <div class="grid2">
        <label>Calories<input name="kcal" type="number" inputmode="decimal" step="any" placeholder="0"></label>
        <label>Protein (g)<input name="p" type="number" inputmode="decimal" step="any" placeholder="0"></label>
        <label>Carbs (g)<input name="c" type="number" inputmode="decimal" step="any" placeholder="0"></label>
        <label>Fat (g)<input name="f" type="number" inputmode="decimal" step="any" placeholder="0"></label>
      </div>
      <p class="muted small">If you leave calories blank, they're worked out from the macros.</p>
      ${mealChips(m)}
      <button class="btn big">Add</button>
    </form>`);
  bindMealChips(sh, () => m, v => { m = v; });
  $('form', sh).addEventListener('submit', e => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    const p = num(d.p), c = num(d.c), fat = num(d.f);
    const kcal = d.kcal ? num(d.kcal) : p * 4 + c * 4 + fat * 9;
    if (!(kcal > 0)) { toast('Enter calories or macros'); return; }
    const name = d.name.trim();
    const food = { id: 'u:' + uid(), src: 'quick', name: name || 'Quick add', brand: '', n100: null, serving: { label: 'serving', kcal, p, c, f: fat } };
    logFood(food, 1, 'serving', m, { keep: !!name });
    closeSheet(sh);
  });
}

// Correct a database food's numbers on this phone. Changes f itself, its saved copy and, if wanted, past entries.
function openFix(f, onSaved) {
  const s = f.serving?.kcal != null ? f.serving : null, n = s || f.n100, gap = gaps(f);
  const logged = entriesOf(f.id).length;
  const one = gap?.keys.length === 1 && !gap.drink ? gap.keys[0] : '', guess = one ? r0(gap.left / PER_G[one]) : 0;
  const hint = one ? `The ${guess} g of ${MACRO[one]} is worked out from the calories. If you have the label, use its number.`
    : gap && !gap.drink ? `${cap(listOf(gap.keys))} ${gap.keys.includes('f') ? `make up the other ${r0(gap.left)} calories.` : `should add up to about ${r0(gap.left / 4)} g together, going by the calories.`}` : '';
  const box = (k, name) => `<label>${name}<input name="${k}" type="number" inputmode="decimal" step="any" min="0" required value="${k === one ? guess : gap?.keys.includes(k) ? '' : r1(n[k])}"></label>`;
  const sh = sheet(`
    <header class="sh-head"><button class="link" data-x>Cancel</button><h2>Fix numbers</h2><span></span></header>
    <form class="sh-body form">
      <div class="pname">${esc(f.name)}</div>
      <p class="muted">For ${esc(s ? servingLabel(f) : `100 ${f.per || 'g'}`)}</p>
      ${hint ? `<p class="note">${esc(hint)}</p>` : ''}
      <div class="grid2">${box('kcal', 'Calories')}${box('p', 'Protein (g)')}${box('c', 'Carbs (g)')}${box('f', 'Fat (g)')}</div>
      ${logged ? `<label class="check"><input type="checkbox" name="past" checked><span>Also fix the ${logged === 1 ? 'entry' : logged + ' entries'} already in your log</span></label>` : ''}
      <button class="btn big">Save</button>
    </form>`);
  $('form', sh).addEventListener('submit', e => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    const v = { kcal: num(d.kcal), p: num(d.p), c: num(d.c), f: num(d.f) };
    if (s && f.n100) f.n100 = s.g > 0 ? scale(v, 100 / s.g) : s.kcal > 0 ? scale(v, f.n100.kcal / s.kcal) : f.n100;
    Object.assign(n, v);
    f.fixed = true; delete f.miss;
    const lib = S.foods[f.id];
    if (lib) Object.assign(lib, JSON.parse(JSON.stringify({ serving: f.serving, n100: f.n100, per: f.per, fixed: true })), { miss: undefined });
    if (d.past) for (const x of entriesOf(f.id)) if (unitsOf(f).includes(x.unit)) Object.assign(x, roundN(nutr(f, x.qty, x.unit)));
    save(); render(); closeSheet(sh); onSaved?.(); refreshSheets(); toast('Numbers saved');
  });
}

// Foods you made yourself: custom, named quick adds and AI estimates. Database foods get openFix instead; basics are not editable.
const canEdit = f => !!f && ['custom', 'quick', 'ai'].includes(f.src);
const entriesOf = id => Object.values(S.days).flat().filter(e => e.foodId === id);

// Pass food to edit a saved one; onSaved then gets the updated food, or null if it was deleted.
function openCustomFood({ meal = guessMeal(), barcode = '', name = '', note = '', food: old = null, onSaved } = {}) {
  const sv = old?.serving || {}, val = v => (old && v != null ? r2(v) : '');
  const logged = old ? entriesOf(old.id).length : 0;
  if (old) { name = old.name; barcode = old.barcode || ''; }
  const sh = sheet(`
    <header class="sh-head"><button class="link" data-x>Cancel</button><h2>${old ? 'Edit food' : 'New food'}</h2><span></span></header>
    <form class="sh-body form">
      ${note ? `<p class="note">${esc(note)}</p>` : ''}
      ${barcode ? `<p class="muted">Barcode ${esc(barcode)}</p>` : ''}
      <label>Name<input name="name" required autocomplete="off" value="${esc(name)}" placeholder="e.g. Protein bar"></label>
      <label>Brand (optional)<input name="brand" autocomplete="off" value="${esc(old?.brand || '')}"></label>
      <div class="grid2">
        <label>Serving<input name="label" autocomplete="off" value="${esc(sv.label || '1 serving')}" placeholder="1 bar"></label>
        <label>Serving weight (g, optional)<input name="g" type="number" inputmode="decimal" step="any" value="${old?.per !== 'ml' && sv.g > 0 ? val(sv.g) : ''}"></label>
      </div>
      <p class="muted small">Copy these per serving from the nutrition label:</p>
      <div class="grid2">
        <label>Calories<input name="kcal" type="number" inputmode="decimal" step="any" required value="${val(sv.kcal)}"></label>
        <label>Protein (g)<input name="p" type="number" inputmode="decimal" step="any" value="${val(sv.p)}"></label>
        <label>Carbs (g)<input name="c" type="number" inputmode="decimal" step="any" value="${val(sv.c)}"></label>
        <label>Fat (g)<input name="f" type="number" inputmode="decimal" step="any" value="${val(sv.f)}"></label>
      </div>
      ${logged ? `<label class="check"><input type="checkbox" name="past" checked><span>Also fix the ${logged === 1 ? 'entry' : logged + ' entries'} already in your log</span></label>` : ''}
      <button class="btn big">Save food</button>
      ${old ? '<button type="button" class="link danger center-block" data-delfood>Delete food</button>' : ''}
    </form>`);
  $('[data-delfood]', sh)?.addEventListener('click', () => {
    delete S.foods[old.id]; save();
    closeSheet(sh); onSaved?.(null); refreshSheets();
    toast(`Deleted ${old.name}. Your log is unchanged.`, () => { S.foods[old.id] = old; save(); refreshSheets(); });
  });
  $('form', sh).addEventListener('submit', e => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    const g = num(d.g);
    const food = normalizeFood({
      id: old?.id || 'u:' + uid(), src: old?.src || 'custom', barcode: barcode || undefined, name: d.name.trim(), brand: d.brand.trim(), n100: null,
      serving: { label: d.label.trim() || '1 serving', g: g > 0 ? g : undefined, kcal: num(d.kcal), p: num(d.p), c: num(d.c), f: num(d.f) },
    });
    if (old) {
      Object.assign(old, food); // keeps favorite, last amount and use count
      // Entries in a unit the food no longer has (its weight was removed) keep their numbers.
      if (d.past) for (const e of entriesOf(old.id)) {
        Object.assign(e, { name: old.name, brand: old.brand });
        if (unitsOf(old).includes(e.unit)) { const { label, kcal, p, c, f } = makeEntry(old, e.qty, e.unit, e.meal); Object.assign(e, { label, kcal, p, c, f }); }
      }
      save(); render(); closeSheet(sh); onSaved?.(old); refreshSheets(); toast('Food saved');
      return;
    }
    S.foods[food.id] = { ...food, lastUsed: Date.now(), uses: 0 };
    save();
    closeSheet(sh);
    openPortion(food, { meal });
  });
}

/* ---------- Open Food Facts ---------- */
function offToFood(p) {
  const n = p.nutriments || {};
  const name = (p.product_name || '').trim();
  if (!name || !p.code) return null;
  // The newer search gives brands as ["xx:Chobani"].
  const brand = (Array.isArray(p.brands) ? p.brands : String(p.brands || '').split(',')).map(b => b.replace(/^[a-z]{2}:/, '').trim())[0] || '';
  const kj = v => (v == null || v === '' ? null : num(v) / 4.184);
  const kcal100 = n['energy-kcal_100g'] != null && n['energy-kcal_100g'] !== '' ? num(n['energy-kcal_100g']) : kj(n.energy_100g);
  const kcalS = n['energy-kcal_serving'] != null && n['energy-kcal_serving'] !== '' ? num(n['energy-kcal_serving']) : kj(n.energy_serving);
  if (kcal100 == null && kcalS == null) return null;
  const sg = num(p.serving_quantity) || null;
  // A macro per 100 or per serving: some listings use a second carb field, and some fill in only one of the two bases.
  const miss = [];
  const macro = (k, ...names) => {
    const get = b => { for (const x of names) { const v = n[x + b]; if (v != null && v !== '') return num(v); } return null; };
    let h = get('_100g'), s = get('_serving');
    if (h == null && s != null && sg) h = s * 100 / sg;
    if (s == null && h != null && sg) s = h * sg / 100;
    if (h == null && s == null) miss.push(k);
    return [h || 0, s || 0];
  };
  const P = macro('p', 'proteins'), C = macro('c', 'carbohydrates', 'carbohydrates-total'), F = macro('f', 'fat');
  const f = {
    id: 'off:' + p.code, src: 'off', barcode: String(p.code), name, brand,
    n100: kcal100 != null ? { kcal: kcal100, p: P[0], c: C[0], f: F[0] } : null,
    serving: null, miss,
  };
  // Per-serving values follow the serving's own unit, so that wins; then the listing's basis, then how the pack is sold.
  const su = String(p.serving_quantity_unit || '').toLowerCase();
  f.per = sg && (su === 'ml' || su === 'g') ? su
    : sg && p.serving_size ? (a => (!a.g && a.ml ? 'ml' : 'g'))(labelAmount(p.serving_size))
    : p.nutrition_data_per === '100ml' || p.product_quantity_unit === 'ml' ? 'ml' : 'g';
  if (p.serving_size || sg) {
    f.serving = { label: String(p.serving_size || `${sg} ${f.per}`).trim(), g: sg || undefined };
    if (kcalS != null) Object.assign(f.serving, { kcal: kcalS, p: P[1], c: C[1], f: F[1] });
  }
  // Restaurant items named "McDonald's, French Fries, Large" are entered as "100 g", but the numbers are for the whole item.
  if (brand && sg === 100 && f.n100 && plain(name).startsWith(plain(brand) + ' ') && name[brand.length] === ',') {
    f.serving = { label: '1 order', ...f.n100 };
    f.n100 = null;
    f.name = name.slice(brand.length + 1).trim() || name;
  }
  return normalizeFood(f);
}
// fetch that gives up after a few seconds instead of hanging
async function fetchSoon(url, ms, signal) {
  const c = new AbortController(), stop = () => c.abort(), t = setTimeout(stop, ms);
  if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop);
  try { return await fetch(url, { signal: c.signal }); }
  catch (e) { if (e.name === 'AbortError' && !signal?.aborted) throw new Error('Too slow'); throw e; }
  finally { clearTimeout(t); signal?.removeEventListener('abort', stop); }
}
async function offSearch(text, signal) {
  const q = encodeURIComponent(searchText(text));
  if (!q) return [];
  const now = `${OFF_SEARCH}?q=${q}&langs=en&page_size=40&fields=${OFF_FIELDS}`;
  const old = `${OFF}/cgi/search.pl?search_terms=${q}&search_simple=1&action=process&json=1&page_size=25&fields=${OFF_FIELDS}`;
  let err;
  for (const url of [now, now, old]) {
    try {
      const r = await fetchSoon(url, 8000, signal);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json(), seen = new Set();
      return (j.hits || j.products || []).map(offToFood).filter(Boolean).sort((a, b) => !!gaps(a) - !!gaps(b)).filter(f => { // complete listings first
        const p = defaultPortion(f), k = plain(f.name + ' ' + f.brand) + r0(nutr(f, p.qty, p.unit).kcal); // the database has many doubles
        return !seen.has(k) && seen.add(k);
      }).slice(0, 25);
    } catch (e) {
      if (signal?.aborted) throw e;
      err = e;
    }
  }
  throw err;
}
async function offBarcode(code) {
  const url = `${OFF}/api/v2/product/${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`;
  const go = () => fetchSoon(url, 10000).then(r => { if (r.status >= 500 || r.status === 429) throw new Error('HTTP ' + r.status); return r; });
  const r = await go().catch(() => sleep(700).then(go)); // one more try before giving up
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  if (j.status !== 1 || !j.product) return null;
  return offToFood({ ...j.product, code: j.product.code || code });
}
async function lookupBarcode(code, meal) {
  const same = b => b && (b === code || b === '0' + code || '0' + b === code);
  const local = Object.values(S.foods).find(f => same(f.barcode));
  if (local) { openPortion(local, { meal }); return; }
  toast(`Looking up ${code}…`, null, 0);
  try {
    let f = await offBarcode(code);
    if (!f && code.length === 12) f = await offBarcode('0' + code);
    hideToast();
    if (f) openPortion(f, { meal });
    else openCustomFood({ meal, barcode: code, note: "This product isn't in the database yet. Enter it once from the label and it will scan instantly next time." });
  } catch {
    hideToast();
    toast('Lookup failed. Check your internet connection.');
  }
}

/* ---------- barcode scanner ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
let readerPromise;
function loadReader() {
  return readerPromise ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = ZXING_BASE + 'iife/reader/index.js';
    s.crossOrigin = 'anonymous'; // lets the service worker keep a copy
    s.onload = res;
    s.onerror = () => rej(new Error('no scanner script'));
    document.head.appendChild(s);
  }).then(async () => {
    await ZXingWASM.prepareZXingModule({ overrides: { locateFile: f => ZXING_BASE + 'reader/' + f }, fireImmediately: true });
    return ZXingWASM;
  }).catch(e => { readerPromise = null; throw e; });
}
// Crisper edges for a slightly out-of-focus barcode. Done by hand because iOS Safari lacks canvas filters.
function sharpen(im) {
  const { width: w, height: h, data } = im, n = w * h, R = 2, K = 3;
  const g = new Float32Array(n), out = new ImageData(w, h);
  for (let i = 0; i < n; i++) g[i] = data[i * 4 + 1];
  const box = (src, step, len, lines, lineStep) => {
    const o = new Float32Array(n);
    for (let q = 0; q < lines; q++) {
      const at = k => src[q * lineStep + Math.min(len - 1, Math.max(0, k)) * step];
      let t = 0;
      for (let k = -R; k <= R; k++) t += at(k);
      for (let k = 0; k < len; k++) { o[q * lineStep + k * step] = t / (2 * R + 1); t += at(k + R + 1) - at(k - R); }
    }
    return o;
  };
  let b = g;
  for (let pass = 0; pass < 2; pass++) b = box(box(b, 1, w, h, w), w, h, w, 1);
  for (let i = 0; i < n; i++) { out.data[i * 4] = out.data[i * 4 + 1] = out.data[i * 4 + 2] = g[i] + K * (g[i] - b[i]); out.data[i * 4 + 3] = 255; }
  return out;
}
async function readCode(im) {
  const Z = await loadReader();
  for (const pic of [() => im, () => sharpen(im)]) {
    const r = (await Z.readBarcodes(pic(), { formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE'], tryHarder: true, maxNumberOfSymbols: 1 }))[0];
    if (r?.isValid && r.text) return r.text; // 13 digits for UPC too, including the short codes on small cans
  }
  return '';
}
function openScanner(meal) {
  let stopped = false, stream = null, run = 0, last = '', tries = 0, problem = '';
  const halt = () => { run++; stream?.getTracks().forEach(t => t.stop()); stream = null; };
  const onShow = () => { if (!document.hidden && !stopped && !busy && !live()) start(); };
  const stop = () => { stopped = true; halt(); document.removeEventListener('visibilitychange', onShow); };
  const sh = sheet(`
    <div class="scan">
      <video playsinline muted autoplay></video>
      <div class="scan-frame"><i></i></div>
      <div class="scan-top"><button class="link light" data-x>Cancel</button></div>
      <div class="scan-bottom">
        <p class="scan-msg">Starting camera…</p>
        <label class="btn scan-photo act-photo">Take a photo of the barcode<input type="file" accept="image/*" capture="environment"></label>
        <form class="manual"><input inputmode="numeric" autocomplete="off" placeholder="or type the barcode number"><button class="btn">Look up</button></form>
        <p class="scan-info"></p>
      </div>
    </div>`, { cls: 'dark', onClose: stop });
  const video = $('video', sh), msg = $('.scan-msg', sh), info = $('.scan-info', sh), box = $('.scan-frame', sh), photo = $('.scan-photo input', sh);
  const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
  let busy = false; // reading a still photo
  const live = () => { const t = stream?.getVideoTracks()[0]; return !!t && t.readyState === 'live' && !t.muted && !video.paused; };
  const found = code => {
    if (stopped) return;
    stop();
    navigator.vibrate?.(60);
    closeSheet(sh);
    lookupBarcode(String(code).trim(), meal);
  };
  $('.manual', sh).addEventListener('submit', e => {
    e.preventDefault();
    const v = $('.manual input', sh).value.replace(/\D/g, '');
    if (v.length >= 6) found(v); else toast('Enter the full number under the barcode');
  });
  photo.addEventListener('change', async () => {
    const file = photo.files[0]; photo.value = '';
    if (!file) return;
    busy = true; halt();
    msg.textContent = 'Reading the photo…';
    let why = "Couldn't find a barcode in that photo. Get all the bars in, sharp and flat, or type the number.";
    try {
      for (const size of [1600, 2800, 800]) {
        const c = await photoCanvas(file, size);
        const code = await readCode(c.getContext('2d').getImageData(0, 0, c.width, c.height));
        if (code) { found(code); return; }
      }
    } catch (e) { why = /scanner|fetch|wasm/i.test(e.message) ? 'The scanner could not load. Check your internet, or type the number.' : e.message; }
    busy = false;
    if (stopped) return;
    await start();
    if (!stopped) msg.textContent = why;
  });
  // The part of the video behind the box on screen, plus a margin; every third look covers all that is visible.
  const grab = () => {
    const vw = video.videoWidth, vh = video.videoHeight, v = video.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (!vw || !vh || !v.width || video.readyState < 2) return null;
    const k = Math.max(v.width / vw, v.height / vh), ox = (vw - v.width / k) / 2, oy = (vh - v.height / k) / 2;
    const whole = tries % 3 === 2, m = b.height * 0.3;
    const x = ox, w = v.width / k;
    const y = whole ? oy : Math.max(0, oy + (b.top - v.top - m) / k), h = whole ? v.height / k : Math.min(vh - y, (b.height + 2 * m) / k);
    const z = Math.min(1, 1200 / Math.max(w, h));
    cv.width = Math.round(w * z); cv.height = Math.round(h * z);
    cx.drawImage(video, x, y, w, h, 0, 0, cv.width, cv.height);
    return cx.getImageData(0, 0, cv.width, cv.height);
  };
  async function start() {
    halt();
    const me = run, mine = () => !stopped && me === run;
    try {
      loadReader().catch(() => { /* reported by the loop */ });
      const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      if (!mine()) { st.getTracks().forEach(t => t.stop()); return; }
      stream = st; video.srcObject = st;
      await video.play();
      // iPhone lenses can't focus up close, so zoom in and let the phone stay further back.
      const track = st.getVideoTracks()[0], caps = track.getCapabilities?.() || {};
      if (caps.zoom?.max >= 2) await track.applyConstraints({ advanced: [{ zoom: 2 }] }).catch(() => { /* not supported */ });
    } catch (err) {
      if (mine()) msg.textContent = err && err.name === 'NotAllowedError'
        ? 'Camera access is blocked. Allow it in Settings › Safari › Camera, or use one of these.'
        : 'Camera unavailable. Use one of these instead.';
      return;
    }
    if (mine()) { msg.textContent = 'Hold the phone 6 to 8 inches away, bars inside the box'; loop(mine); }
  }
  async function loop(mine) {
    const t0 = Date.now();
    let hinted = false;
    while (mine()) {
      try {
        const im = grab();
        if (im) {
          tries++;
          const code = await readCode(im);
          if (!mine()) return;
          if (code && code === last) { found(code); return; } // the same number twice, so a misread can't slip through
          if (code) last = code;
          problem = '';
        } else problem = 'no picture';
      } catch (e) { problem = e.message || String(e); } // never stop looking because of one bad frame
      if (Date.now() - t0 > 8000 && mine()) {
        if (!hinted) { hinted = true; msg.textContent = 'Not reading? Move back until the bars look sharp, or take a photo.'; }
        info.textContent = `v${VERSION} · ${video.videoWidth}×${video.videoHeight} · ${tries} looks${problem ? ' · ' + problem : ''}`;
      }
      await sleep(last ? 20 : 80);
    }
  }
  document.addEventListener('visibilitychange', onShow);
  start();
}

/* ---------- AI (Gemini, optional) ---------- */
function needKey() {
  if (S.settings.geminiKey) return true;
  const sh = sheet(`
    <header class="sh-head"><button class="link" data-x>Close</button><h2>Set up AI</h2><span></span></header>
    <div class="sh-body">
      <p>Photo and Describe use Google's <b>Gemini</b> AI to estimate what's on your plate. It's free for personal use:</p>
      <ol class="steps"><li>Open <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a> and sign in with a Google account.</li>
      <li>Tap <b>Create API key</b> and copy it.</li><li>Paste it in <b>Settings</b> here.</li></ol>
      <button class="btn big" data-go>Open Settings</button>
      <p class="muted small">Barcode scanning, search and quick add work without a key.</p>
    </div>`);
  $('[data-go]', sh).addEventListener('click', () => { while (stack.length) closeSheet(stack[stack.length - 1]); tab = 'settings'; render(); });
  return false;
}
function photoCanvas(file, max) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), im = new Image();
    const bad = () => { URL.revokeObjectURL(url); rej(new Error('Could not read that photo. Try another one.')); };
    const timer = setTimeout(bad, 20000);
    im.onload = () => {
      clearTimeout(timer);
      const k = Math.min(1, max / Math.max(im.width, im.height));
      const c = document.createElement('canvas');
      c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      res(c);
    };
    im.onerror = () => { clearTimeout(timer); bad(); };
    im.src = url;
  });
}
const shrinkImage = async (file, max = 1024) => (await photoCanvas(file, max)).toDataURL('image/jpeg', 0.82);
function openDescribe(meal) {
  const sh = sheet(`
    <header class="sh-head"><button class="link" data-x>Cancel</button><h2>Describe it</h2><span></span></header>
    <form class="sh-body form">
      <label>What did you eat?<textarea name="t" rows="4" placeholder="2 scrambled eggs, 2 slices of toast with butter, black coffee"></textarea></label>
      <p class="muted small">Tip: tap the microphone on the keyboard and just say it. Sizes help ("a big bowl", "8 oz").</p>
      <button class="btn big">Estimate</button>
    </form>`);
  $('textarea', sh).focus();
  $('form', sh).addEventListener('submit', e => {
    e.preventDefault();
    const t = $('textarea', sh).value.trim();
    if (!t) return;
    closeSheet(sh);
    openAiReview(meal, { text: t });
  });
}
async function geminiEstimate({ image, text }, signal) {
  const prompt = `You are a nutrition estimator for a calorie-tracking app. ${image ? 'Look at the photo of food' : 'Read the description of food'} and list each distinct food or drink item.
For each item estimate a realistic portion as eaten (use visual cues such as plate size and utensils, or the sizes in the description), the weight in grams, and the calories, protein, carbs and fat for that portion. Include cooking oils, butter and sauces that are visible or implied.
If a restaurant or brand is named, use its published nutrition for that exact item and size (the standard size if none is given), as one item, and put the restaurant in the name.
Use short, plain names (e.g. "Grilled chicken breast"). Portion is a human description such as "1 cup" or "2 slices".${text ? `\nUser's description: ${text}` : ''}`;
  const parts = [];
  if (image) parts.push({ inline_data: { mime_type: 'image/jpeg', data: image.split(',')[1] } });
  parts.push({ text: prompt });
  const item = { type: 'OBJECT', properties: { name: { type: 'STRING' }, portion: { type: 'STRING' }, grams: { type: 'NUMBER' }, kcal: { type: 'NUMBER' }, protein: { type: 'NUMBER' }, carbs: { type: 'NUMBER' }, fat: { type: 'NUMBER' } }, required: ['name', 'portion', 'grams', 'kcal', 'protein', 'carbs', 'fat'] };
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: { temperature: 0.2, responseMimeType: 'application/json', responseSchema: { type: 'OBJECT', properties: { items: { type: 'ARRAY', items: item } }, required: ['items'] } },
  };
  let model = (S.settings.model || DEFAULT_MODEL).trim();
  const call = m => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': S.settings.geminiKey.trim() }, body: JSON.stringify(body), signal,
  });
  let r = await call(model);
  if (r.status === 404 && model !== DEFAULT_MODEL) {
    // The chosen model was retired: fall back to the default and remember it.
    model = DEFAULT_MODEL; r = await call(model);
    if (r.ok) { S.settings.model = model; save(); }
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = j.error?.message || 'HTTP ' + r.status;
    if ((r.status === 400 || r.status === 401 || r.status === 403) && /api key|credential|permission|unauthenticated/i.test(m)) throw new Error('The Gemini key was rejected. Check it in Settings.');
    if (r.status === 429) throw new Error('The free Gemini limit was reached. Wait a minute and try again.');
    if (r.status === 404) throw new Error(`The model "${model}" was not found. Check the model name in Settings.`);
    throw new Error(m);
  }
  const txt = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  const out = JSON.parse(txt);
  return (out.items || []).filter(i => i && i.name && i.kcal >= 0);
}
function openAiReview(meal, input) {
  let m = meal, items = [], ctrl, image;
  const sh = sheet(`
    <header class="sh-head"><button class="link" data-x>Cancel</button><h2>Check the estimate</h2><span></span></header>
    <div class="sh-body">
      ${input.file ? '<img class="ai-photo" alt="" hidden>' : `<p class="muted">"${esc(input.text)}"</p>`}
      <div class="ai-list"></div>
      <div class="ai-foot" hidden>
        ${mealChips(m)}
        <button class="btn big" data-addall>Add</button>
        <p class="muted small center">AI estimates can be off by 20% or more. Adjust the portions if needed.</p>
      </div>
    </div>`, { onClose: () => ctrl?.abort() });
  bindMealChips(sh, () => m, v => { m = v; drawFoot(); });
  const listEl = $('.ai-list', sh), foot = $('.ai-foot', sh);
  const MULTS = [0.5, 0.75, 1, 1.5, 2];
  function drawFoot() {
    const on = items.filter(i => i.on);
    const t = sum(on.map(i => scale({ kcal: i.kcal, p: i.protein, c: i.carbs, f: i.fat }, i.mult)));
    $('[data-addall]', sh).textContent = on.length ? `Add ${on.length} item${on.length > 1 ? 's' : ''} · ${r0(t.kcal)} kcal to ${m}` : 'Nothing selected';
  }
  function draw() {
    listEl.innerHTML = items.map((it, i) => {
      const n = scale({ kcal: it.kcal, p: it.protein, c: it.carbs, f: it.fat }, it.mult);
      return `<div class="ai-item ${it.on ? '' : 'off'}" data-i="${i}">
        <label class="ai-top"><input type="checkbox" ${it.on ? 'checked' : ''} data-on>
          <span class="grow"><span class="name">${esc(it.name)}</span><span class="sub">${esc(it.portion)} (~${r0(it.grams)} g)</span></span>
          <span class="kc">${r0(n.kcal)}</span></label>
        <div class="sub mac">P ${r0(n.p)} g · C ${r0(n.c)} g · F ${r0(n.f)} g</div>
        <div class="chips small">${MULTS.map(k => `<button type="button" class="chip ${k === it.mult ? 'on' : ''}" data-mult="${k}">${fmtQty(k)}×</button>`).join('')}</div>
      </div>`;
    }).join('') || '<p class="muted center">No food found. Try another photo or describe it instead.</p>';
    foot.hidden = !items.length;
    if (items.length) drawFoot();
  }
  sh.addEventListener('click', e => {
    const row = e.target.closest('.ai-item'); if (!row) return;
    const it = items[+row.dataset.i];
    const mb = e.target.closest('[data-mult]');
    if (mb) { it.mult = +mb.dataset.mult; draw(); }
  });
  sh.addEventListener('change', e => {
    if (!e.target.matches('[data-on]')) return;
    items[+e.target.closest('.ai-item').dataset.i].on = e.target.checked; draw();
  });
  $('[data-addall]', sh).addEventListener('click', () => {
    const on = items.filter(i => i.on); if (!on.length) return;
    const k = day, ids = [];
    for (const it of on) {
      const existing = Object.values(S.foods).find(f => f.src === 'ai' && f.name.toLowerCase() === it.name.toLowerCase());
      const food = normalizeFood({
        id: existing?.id || 'ai:' + uid(), src: 'ai', name: it.name, brand: '', n100: null,
        serving: { label: it.portion, g: it.grams > 0 ? it.grams : undefined, kcal: it.kcal, p: it.protein, c: it.carbs, f: it.fat },
      });
      ids.push(logFood(food, it.mult, 'serving', m, { silent: true }).id);
    }
    closeSheet(sh);
    toast(`Added ${on.length} item${on.length > 1 ? 's' : ''} to ${m}`, () => {
      const s = new Set(ids); S.days[k] = (S.days[k] || []).filter(e => !s.has(e.id)); save(); render();
    });
  });
  const busy = msg => { listEl.innerHTML = `<div class="spinner"></div><p class="muted center">${msg}</p>`; };
  async function run() {
    let timedOut = false, timer;
    try {
      if (input.file && !image) {
        busy('Preparing photo…');
        image = await shrinkImage(input.file);
        const im = $('.ai-photo', sh); im.src = image; im.hidden = false;
      }
      if (sh._closed) return;
      busy('Estimating… this can take up to 30 seconds.');
      ctrl = new AbortController();
      timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, 60000);
      const list = await geminiEstimate({ image, text: input.text }, ctrl.signal);
      items = list.map(i => ({ ...i, on: true, mult: 1 }));
      draw();
    } catch (err) {
      if (sh._closed) return;
      const msg = timedOut ? 'The AI took too long to answer.'
        : err instanceof TypeError ? 'Could not reach the AI. Check your internet connection.'
        : err instanceof SyntaxError ? 'The AI gave an unreadable answer.'
        : err.message || 'Estimate failed.';
      listEl.innerHTML = `<p class="note">${esc(msg)}</p><button type="button" class="btn big" data-retry>Try again</button>`;
      $('[data-retry]', listEl).addEventListener('click', run);
    } finally { clearTimeout(timer); }
  }
  run();
}

/* ---------- backup ---------- */
async function exportData() {
  const name = `plate-backup-${todayKey()}.json`;
  const blob = new Blob([JSON.stringify({ app: 'plate', v: 1, exported: new Date().toISOString(), data: { ...S, settings: { ...S.settings, geminiKey: '' } } }, null, 1)], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Plate backup' }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function importData() {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'application/json,.json'; inp.className = 'offscreen';
  document.body.appendChild(inp); // iOS can drop a detached file input
  inp.onchange = async () => {
    try {
      const j = JSON.parse(await inp.files[0].text());
      const d = j.data || j;
      if (!d || typeof d.days !== 'object') throw new Error();
      const n = Object.keys(d.days).length;
      if (!confirm(`Replace the data on this phone with this backup (${n} days logged)?`)) return;
      const key = S.settings.geminiKey;
      S = { ...defaultState(), ...d, goals: { ...defaultState().goals, ...d.goals }, settings: { ...defaultState().settings, ...d.settings, geminiKey: d.settings?.geminiKey || key } };
      Object.values(S.foods).forEach(normalizeFood);
      save(); render(); toast('Backup restored');
    } catch { toast("That file isn't a Plate backup"); }
  };
  inp.click();
}

/* ---------- start ---------- */
// Roll over to the new day if the app is left open past midnight.
let lastToday = todayKey();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  const t = todayKey();
  if (t !== lastToday) { if (day === lastToday) day = t; lastToday = t; render(); }
});
Object.values(S.foods).forEach(normalizeFood); // foods saved by older versions have no base unit yet
render();
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
