// Shared UI helpers for the panel and the confirmation window.
// All text goes through textContent: dApp-provided strings are never parsed as HTML.
export const api = globalThis.browser ?? globalThis.chrome;

export async function call(type, data = {}) {
  const r = await api.runtime.sendMessage({ type, ...data });
  if (r?.error) throw Object.assign(new Error(r.error.message), r.error);
  return r?.result;
}

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

/** replaceChildren that skips null/false and flattens arrays, like h(); the DOM method would print them as text. */
export const fill = (el, ...children) => el.replaceChildren(...h('div', {}, children).childNodes);

// ---------- translations (catalogs in i18n/<code>.json, shared with the Rust core) ----------
let CAT = {};
let EN = {};
export let lang = 'en';

/** Loads the language chosen in the background (saved choice or browser language). */
export async function loadLang() {
  const { current, list } = await call('language');
  const get = (c) => fetch(api.runtime.getURL(`i18n/${c}.json`)).then((r) => r.json());
  [EN, CAT] = await Promise.all([get('en'), current === 'en' ? null : get(current)]);
  CAT ??= EN;
  lang = current;
  document.documentElement.lang = current;
  return list;
}

/** Translated text; `{name}` placeholders are filled from `args`. Falls back to English, then the key. */
export const t = (key, args = {}) => (CAT[key] ?? EN[key] ?? key).replace(/\{(\w+)\}/g, (m, n) => (n in args ? String(args[n]) : m));

// A language change anywhere re-renders every open page.
api.storage.onChanged.addListener((c, area) => { if (area === 'local' && 'lang' in c) location.reload(); });

export const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');

// Icon set from the design (docs/Lucid-Fire-preview.html). Constant markup, never user data.
const ICONS = {
  logo: '<path d="M12 2 21 7v10l-9 5-9-5V7z"/><path d="m7 13 3 3 7-8"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  command: '<rect height="7" rx="2" width="7" x="3" y="3"/><rect height="7" rx="2" width="7" x="14" y="3"/><rect height="7" rx="2" width="7" x="3" y="14"/><rect height="7" rx="2" width="7" x="14" y="14"/><path d="M10 6h4M6 10v4m12-4v4m-8 4h4"/>',
  panel: '<rect height="16" rx="2" width="18" x="3" y="4"/><path d="M15 4v16"/>',
  lock: '<rect height="11" rx="2" width="14" x="5" y="10"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>',
  eth: '<path d="m12 2 6 10-6 4-6-4zM6 14l6 8 6-8-6 4z" fill="currentColor" stroke="none"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  next: '<path d="m10 7 5 5-5 5"/>',
  copy: '<rect height="12" rx="2" width="12" x="8" y="8"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  shield: '<path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m9 12 2 2 4-4"/>',
  send: '<path d="m7 17 10-10M7 7h10v10"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 6M4 12l2 6a7 7 0 0 0 12-1"/>',
  alert: '<path d="M12 3 22 20H2Z"/><path d="M12 9v4m0 3h.01"/>',
  hide: '<path d="m3 3 18 18M10 5a12 12 0 0 1 12 7s-1 2-4 4M6 6c-3 2-4 6-4 6s4 7 10 7a9 9 0 0 0 3-.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  wallet: '<rect height="14" rx="3" width="18" x="3" y="5"/><path d="M17 10h4v5h-4a2.5 2.5 0 0 1 0-5Z"/>',
  activity: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  fail: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6l4 2"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  external: '<path d="M13 5h6v6m0-6-9 9M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4"/>',
  receive: '<path d="M12 3v13m-5-5 5 5 5-5M4 20h16"/>',
  qr: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2"/>',
  gear: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/><path d="M12 2.5V5m0 14v2.5M2.5 12H5m14 0h2.5M5.28 5.28l1.77 1.77m9.9 9.9 1.77 1.77M5.28 18.72l1.77-1.77m9.9-9.9 1.77-1.77"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13M10 11v6m4-6v6"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
  request: '<rect height="18" rx="2" width="18" x="3" y="3"/><path d="M7 8h10M7 12h10M7 16h6"/>',
  back: '<path d="m15 18-6-6 6-6M20 12H9"/>',
  chart: '<path d="M3 3v18h18"/><path d="m7 14 4-4 3 3 6-6"/>',
  book: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11M9 8h6"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  zap: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9m-3 3 3 3m-6 0 2 2"/>',
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.65',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  svg.innerHTML = ICONS[name]; // constant markup from ICONS only
  return svg;
}

/** A line chart of `[[time, value], ...]` (at least 2 points), scaled to fit. kind: '' | good | danger */
export function lineChart(points, kind = '', H = 100) {
  const W = 320, NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const x = (v) => (x1 === x0 ? W / 2 : ((v - x0) / (x1 - x0)) * W);
  const y = (v) => (y1 === y0 ? H / 2 : H - 4 - ((v - y0) / (y1 - y0)) * (H - 8));
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join('');
  const svg = el('svg', { class: `chart-line ${kind}`, viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  svg.append(el('path', { d: line }));
  return svg;
}

/** kind: '' | good | warn | danger */
export const badge =(kind, iconName, text, pill = false) =>
  h('span', { class: `badge ${kind}${pill ? ' pill' : ''}` }, iconName ? icon(iconName) : null, text);

export const notice = (kind, iconName, head, ...body) =>
  h('div', { class: `notice ${kind}` }, h('div', { class: 'head' }, icon(iconName), head), body.map((b) => (typeof b === 'string' ? h('p', {}, b) : b)));

/** The account's own name, else "Account N". */
export const accountLabel = (a) => a.name || t('account.name', { n: a.index + 1 });

export const intro = (title, text) => h('div', { class: 'intro' }, h('h2', {}, title), text ? h('p', {}, text) : null);

const isAddr = (v) => typeof v === 'string' && /^0x[0-9a-fA-F]{40,64}$/.test(v);
export const mono = (v) => h('span', { class: 'mono', title: v }, v);
export const kv = (pairs) => h('dl', { class: 'kv' }, pairs.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, isAddr(v) ? mono(v) : v))));

// Logos ship in the extension (scripts/fetch-tokens.mjs): showing one never tells a server what you hold.
let LOGOS = { tokens: {}, chains: {}, natives: {} };
export const loadLogos = () => fetch('tokenlist.json').then((r) => r.json()).then((j) => { LOGOS = j; }, () => {});
export const netLogo = (n) => n && (LOGOS.chains[n.id] ?? LOGOS.natives[String(n.symbol).toUpperCase()]);
export const nativeLogo = (symbol) => LOGOS.natives[String(symbol).toUpperCase()];
/** By address when known; by symbol only within the curated list of that network. */
export const tokenLogo = (chainId, address, symbol) => {
  const list = LOGOS.tokens[chainId] ?? [];
  const a = address?.toLowerCase();
  return (list.find((x) => x[0].toLowerCase() === a) ?? (a ? null : list.find((x) => x[1] === symbol)))?.[3] ?? null;
};

export const coin = (symbol, cls = '', logo = null) => {
  const s = String(symbol ?? '?');
  if (logo) return h('span', { class: `coin img ${cls}` }, h('img', { src: `logos/${logo}`, alt: '' }));
  return s.toUpperCase() === 'ETH' ? h('span', { class: `coin eth ${cls}` }, icon('eth'))
    : h('span', { class: `coin ${s.toLowerCase()} ${cls}` }, s.slice(0, 2).toUpperCase());
};

export const brandMark = () => h('div', { class: 'row' }, h('span', { class: 'mark' }, icon('logo')), h('span', { class: 'brand' }, 'lucid'));

const RISK = {
  low: ['good', 'check', 'risk.low'],
  medium: ['warn', 'alert', 'risk.medium'],
  high: ['danger', 'alert', 'risk.high'],
};

export function intentCard(intent, note) {
  const [kind, ic, label] = RISK[intent.risk] ?? RISK.medium;
  return h('div', { class: `intent-card${intent.risk === 'high' ? ' risk-high' : ''}` },
    h('div', {}, badge(kind, ic, t(label), true)),
    h('h2', {}, intent.title),
    h('p', {}, note ?? intent.summary),
    intent.warnings.length ? notice(intent.risk === 'high' ? 'danger' : 'warn', 'alert', t('ui.payAttention'), ...intent.warnings) : null,
    intent.details.length ? kv(intent.details) : null,
    intent.text ? h('div', { class: 'message' }, intent.text) : null);
}

/** Simulated balance changes (prep.simulation): undefined = not simulated, null = no RPC could simulate. */
export function simulationCard(sim, chainId, nativeSymbol) {
  if (sim === undefined) return null;
  const head = h('div', { class: 'row between' }, h('h3', {}, t('sim.title')), badge('', 'zap', t('sim.badge'), true));
  if (sim === null) return h('div', { class: 'stack tight' }, head, h('small', {}, t('sim.unavailable')));
  if (sim.disagree) return h('div', { class: 'stack tight' }, head, notice('danger', 'alert', t('sim.disagreeTitle'), t('sim.disagreeText')));
  if (!sim.success) return h('div', { class: 'stack tight' }, head,
    notice('danger', 'fail', t('sim.revertTitle'), sim.error ? t('sim.revertText', { reason: sim.error }) : t('sim.revertNoReason')));
  return h('div', { class: 'stack tight' }, head,
    sim.changes.length
      ? h('div', { class: 'list-card' }, sim.changes.map((c) => h('div', { class: 'list-row sim-row' },
        coin(c.symbol ?? '?', 'sm', c.native ? nativeLogo(nativeSymbol) : tokenLogo(chainId, c.token)),
        h('span', { class: 'grow' }, c.symbol ?? short(c.token)),
        h('strong', { class: `amount${c.in ? ' in' : ''}` }, c.nft ? `${c.in ? '+' : '−'}NFT ${c.amount}` : c.amount))))
      : h('small', {}, t('sim.noChange')),
    sim.grants.map((g) => {
      const args = { spender: short(g.spender), symbol: g.symbol ?? short(g.token), amount: g.amount };
      return g.all ? notice('warn', 'alert', t('sim.grantAll', args))
        : g.unlimited ? notice('warn', 'alert', t('sim.grantUnlimited', args)) : notice('', 'info', t('sim.grant', args));
    }),
    h('small', {}, `${t('sim.note')} ${sim.sources > 1 ? t('sim.twoSources') : t('sim.oneSource')}`));
}

const STEP = { ok: ['is-ok', 'check', 'step.passed'], warn: ['is-warn', 'alert', 'step.review'], fail: ['is-fail', 'fail', 'step.failed'] };

/** Pre-send checks with the maximum fee, as in the review and confirm screens. */
export function checks(pre, maxFee) {
  const failed = pre.steps.filter((s) => s.status === 'fail').length;
  const warned = pre.steps.filter((s) => s.status === 'warn').length;
  const summary = failed ? badge('danger', 'fail', t('checks.failed', { count: failed }))
    : warned ? badge('warn', 'alert', t('checks.review', { count: warned })) : badge('good', 'check', t('checks.passed'));
  return h('div', { class: 'stack tight' },
    h('div', { class: 'row between' }, h('h3', {}, t('checks.title')), summary),
    h('ol', { class: 'checklist' }, pre.steps.map((s) => {
      const [cls, ic, word] = STEP[s.status];
      return h('li', { class: `check-row ${cls}` }, icon(ic),
        h('div', {}, h('strong', {}, s.label, ' ', h('span', { class: 'muted' }, `· ${t(word)}`)), h('p', {}, s.detail)));
    })),
    maxFee ? h('div', { class: 'fee' }, h('span', {}, t('fee.max')), h('strong', {}, maxFee)) : null);
}

/** The first blocking check, shown above the review. */
export function blockedNotice(pre) {
  const f = pre.steps.find((s) => s.status === 'fail');
  return f ? notice('danger', 'fail', t('blocked.cannotSend', { label: f.label }), f.detail) : null;
}

export function errorBox(e) {
  const x = e.explained;
  const known = x?.title && x.code !== 'unknown';
  return h('div', { class: 'notice danger', role: 'alert' },
    h('div', { class: 'head' }, icon('fail'), known ? x.title : e.message),
    known && x.explanation ? h('p', {}, x.explanation) : null,
    known && x.action ? h('div', {}, h('strong', {}, t('err.whatToDo')), h('p', {}, x.action)) : null,
    // The raw message only adds something when the title above is a translation of it.
    known ? h('details', {}, h('summary', {}, t('err.technical')), h('div', { class: 'message mono' }, e.message)) : null);
}

export const skeleton = (text) => h('div', { class: 'stack' },
  h('div', { class: 'skeleton big' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton short' }), h('small', {}, text));

let toastTimer;
export function toast(message) {
  let t = document.querySelector('.toast');
  if (!t) document.body.append(t = h('div', { class: 'toast', role: 'status' }));
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

export async function copy(text) {
  await navigator.clipboard.writeText(text);
  toast(t('toast.copied'));
}

/** Copies a phrase or key; the background clears the clipboard a minute later. */
export async function copySecret(text) {
  await call('wipeClipboardLater');
  await navigator.clipboard.writeText(text);
  toast(t('toast.copiedSecret'));
}

// MV3 service workers sleep after ~30 s idle; open pages keep them awake while in use.
export function keepAlive() {
  setInterval(() => api.runtime.sendMessage({ type: 'ping' }).catch(() => {}), 20_000);
}
