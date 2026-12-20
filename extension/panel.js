import {
  api, call, h, fill, short, icon, badge, notice, lineChart, intro, kv, mono, coin, brandMark, intentCard, simulationCard, checks, blockedNotice, accountLabel,
  errorBox, skeleton, toast, copy, copySecret, keepAlive, t, lang, loadLang, loadLogos, netLogo, nativeLogo, tokenLogo,
} from './ui.js';

const POPUP = new URLSearchParams(location.search).has('popup');
if (POPUP) document.body.classList.add('popup');
const root = document.getElementById('app');
let st = null;
let current = { name: 'assets', arg: null };
let lastBalances = null;
let lastTotal = null; // the last dollar total shown, and whose
const holder = () => `${st.chainId}:${st.account?.address}`;
// Everything with a value belongs to one network: its name goes next to the title.
const onNetwork = (title) => `${title} · ${st.network.name}`;
let windowId = null;
let LANGS = [];
api.windows?.getCurrent?.().then((w) => { windowId = w.id; }).catch(() => {});
keepAlive();

const TABS = [['assets', 'wallet', 'tab.assets'], ['send', 'send', 'tab.send'], ['permissions', 'shield', 'tab.permissions'], ['activity', 'activity', 'tab.activity']];

// ---------- shell ----------
async function render() {
  const was = st && holder();
  st = await call('state');
  if (st.account && was !== holder()) lastBalances = null; // another network or account: its numbers are not these
  if (!st.hasVault) return onboarding(welcome, true);
  if (st.locked) return onboarding(lockedView, true);
  show(current.name, current.arg);
}
api.storage.onChanged.addListener((c, area) => {
  if (area === 'session' && c.keyring && !c.keyring.oldValue !== !c.keyring.newValue) render(); // locked/unlocked elsewhere
});

/** Opens a view inside the wallet shell: header + scrolling body + optional footer + tabs. */
function show(name, arg = null) {
  current = { name, arg };
  const v = VIEWS[name];
  const body = h('div', { class: 'wallet-body', 'data-view': name });
  const footer = h('footer', { class: 'wallet-footer', hidden: true });
  const tabs = v.tabs === false ? null : h('nav', { class: 'tabs', 'aria-label': t('tab.label') }, TABS.map(([k, ic, label]) =>
    h('button', { class: `tab${(v.tab ?? name) === k ? ' is-selected' : ''}`, 'aria-current': (v.tab ?? name) === k ? 'page' : null, onclick: () => show(k) }, icon(ic), t(label))));
  fill(root, h('article', { class: `wallet${POPUP ? ' popup' : ''}` }, header(), body, footer, tabs));
  const setFooter = (...btns) => { fill(footer, h('div', { class: 'row' }, ...btns)); footer.hidden = !btns.length; };
  Promise.resolve(v.run(body, setFooter, arg)).catch((e) => body.append(errorBox(e)));
}

function header() {
  const n = st.network;
  const a = st.account;
  return h('header', { class: 'wallet-header' },
    h('div', { class: 'row between top' }, brandMark(),
      // Secondary screens trade the tools for a way back (design: receive, requests, notifications, settings, chart).
      VIEWS[current.name]?.back ? h('button', { class: 'btn ghost icon', title: t('header.back'), 'aria-label': t('header.back'), onclick: () => show('assets') }, icon('back')) :
      h('div', { class: 'row tools' },
        h('button', { class: 'btn ghost icon bell-btn', title: t('header.notifications'), 'aria-label': t('header.notifications'), onclick: () => show('notifications') },
          icon('bell'), st.unreadNotifications > 0 ? h('span', { class: 'bell-indicator' }, st.unreadNotifications > 9 ? '9+' : String(st.unreadNotifications)) : null),
        h('button', { class: 'btn ghost icon', title: t('settings.title'), 'aria-label': t('settings.title'), onclick: () => show('settings') }, icon('gear')),
        h('button', { class: 'btn ghost icon', title: t('header.lock'), 'aria-label': t('header.lock'), onclick: async () => { await call('lock'); render(); } }, icon('lock')))),
    h('div', { class: 'account-bar' },
      h('button', { class: 'selector network-selector', title: n.name, 'aria-label': t('header.network', { name: n.name }), onclick: () => show('networks') },
        netLogo(n) ? h('img', { class: 'network-logo-image', src: `logos/${netLogo(n)}`, alt: '' }) : coin(n.symbol, 'sm'),
        h('span', { class: 'grow' }, h('strong', {}, n.name), h('small', {}, n.local ? t('net.localNode') : n.testnet ? t('net.testnet') : t('net.chain', { id: n.id }))), icon('chevron')),
      h('button', { class: 'selector', onclick: () => show('accounts') }, h('span', { class: 'avatar' }, a.watch ? icon('eye') : a.index + 1),
        h('span', { class: 'grow' }, h('strong', {}, accountLabel(a)), h('small', { title: a.address }, short(a.address))), icon('chevron')),
      h('button', { class: 'btn ghost icon', title: t('header.copyAddress'), 'aria-label': t('header.copyAddress'), onclick: () => copy(a.address) }, icon('copy'))));
}

// Side panel <-> popup. Opening the other surface must happen inside the click (user gesture).
async function switchMode() {
  if (POPUP) {
    const opened = api.sidePanel?.open && windowId != null ? api.sidePanel.open({ windowId }) : api.sidebarAction?.open?.();
    await call('setUiMode', { mode: 'panel' });
    await opened?.catch?.(() => {});
    return window.close();
  }
  await call('setUiMode', { mode: 'popup' });
  try {
    await api.action.openPopup();
    window.close();
  } catch {
    toast(t('header.popupNext'));
  }
}

// ---------- onboarding (no wallet header tools, no tabs) ----------
function onboarding(view, centered = false, arg) {
  const body = h('div', { class: 'wallet-body' });
  const footer = h('footer', { class: 'wallet-footer', hidden: true });
  fill(root, h('article', { class: `wallet${centered ? ' onboard' : ''}${POPUP ? ' popup' : ''}` },
    h('header', { class: 'wallet-header' }, h('div', { class: 'row between' }, brandMark(), h('span', { class: 'badge' }, t('onboard.badge')))),
    body, footer));
  const setFooter = (...btns) => { fill(footer, h('div', { class: 'row' }, ...btns)); footer.hidden = !btns.length; };
  view(body, setFooter, arg);
}

function welcome(body) {
  fill(body, 
    h('span', { class: 'mark' }, icon('logo')),
    h('div', { class: 'intro' }, h('span', { class: 'overline' }, t('welcome.overline')), h('h2', {}, t('welcome.title')),
      h('p', {}, t('welcome.text'))),
    h('div', { class: 'features' },
      feature('shield', t('welcome.f1.title'), t('welcome.f1.text')),
      feature('check', t('welcome.f2.title'), t('welcome.f2.text')),
      feature('activity', t('welcome.f3.title'), t('welcome.f3.text'))),
    h('div', { class: 'stack tight' },
      h('button', { class: 'btn primary full', onclick: () => onboarding(newPhrase) }, t('welcome.create')),
      h('button', { class: 'btn full', onclick: () => onboarding(importView) }, t('import.title'))),
    langPicker());
}
/** Language select; saving it reloads every open Lucid page in the new language. */
const langSelect = () => h('select', { onchange: (e) => call('setLanguage', { code: e.target.value }) },
  LANGS.map((l) => h('option', { value: l.code, selected: l.code === lang }, l.name)));
const langPicker = () => h('label', { class: 'field' }, t('settings.language'), langSelect());

const feature = (ic, title, text) => h('div', { class: 'row' }, icon(ic), h('div', {}, h('strong', {}, title), h('small', {}, text)));

/** `add`: a further phrase for an existing vault (ends at the password confirmation, not a new password). */
async function newPhrase(body, _setFooter, add = false) {
  try { onboarding(phraseView, false, { m: await call('generate'), add }); } catch (e) { fill(body, errorBox(e)); }
}

/** Optional: a longer phrase, or one mixed with the user's own input. Going back keeps the phrase `m` already shown. */
function createEntropy(body, setFooter, { m: shown, add: more }) {
  const TARGET = 256;
  const bytes = [];
  let count = 0, done = false;
  const words = h('select', {}, [12, 24].map((n) => h('option', { value: n }, t('entropy.words', { n }))));
  const bar = h('i');
  const counter = h('strong', {}, `0 / ${TARGET}`);
  const pad = h('div', { class: 'entropy', tabindex: '0', 'aria-label': t('entropy.padLabel') }, h('span', {}, t('entropy.pad')));
  const out = h('div');
  const finish = async () => {
    if (done) return;
    done = true;
    let hex = '';
    if (bytes.length) {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));
      bytes.fill(0);
      hex = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    try {
      const m = await call('generate', { entropyHex: hex, words: Number(words.value) });
      onboarding(phraseView, false, { m, add: more });
    } catch (e) {
      done = false;
      fill(out, errorBox(e));
    }
  };
  const add = (...nums) => {
    if (done || count >= TARGET) return;
    for (const n of nums) {
      const v = Math.floor(n) >>> 0;
      bytes.push(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255);
    }
    count++;
    counter.textContent = `${count} / ${TARGET}`;
    bar.style.width = `${(count / TARGET) * 100}%`;
    if (count >= TARGET) { next.textContent = t('common.continue'); pad.firstChild.textContent = t('entropy.done'); }
  };
  pad.addEventListener('pointermove', (e) => {
    add(e.clientX, e.clientY, performance.now() * 1000, e.timeStamp * 1000);
    if (count % 4 === 0 && count < TARGET) {
      const r = pad.getBoundingClientRect();
      const dot = h('i');
      Object.assign(dot.style, { left: `${e.clientX - r.left}px`, top: `${e.clientY - r.top}px` }); // the CSP refuses style attributes
      pad.append(dot);
      if (pad.children.length > 60) pad.children[1].remove();
    }
  });
  pad.addEventListener('keydown', (e) => add(e.keyCode, e.timeStamp * 1000, performance.now() * 1000));
  const next = h('button', { class: 'btn primary', onclick: finish }, t('entropy.skip'));
  fill(body, 
    intro(t('entropy.title'), t('entropy.text')),
    pad,
    h('div', { class: 'stack tight' }, h('div', { class: 'row between' }, h('small', {}, t('entropy.progress')), counter), h('div', { class: 'progress' }, bar)),
    h('label', { class: 'field' }, t('entropy.length'), words),
    notice('', 'info', t('entropy.optional'), t('entropy.optionalText')),
    out);
  setFooter(h('button', { class: 'btn', onclick: () => onboarding(phraseView, false, { m: shown, add: more }) }, t('common.back')), next);
}

const phraseGrid = (m) => h('div', { class: 'phrase' }, m.split(' ').map((w, i) => h('span', {}, h('b', {}, String(i + 1).padStart(2, '0')), w)));

function phraseView(body, setFooter, { m, add }) {
  const next = h('button', { class: 'btn primary', disabled: true, onclick: () => onboarding(backupCheck, false, { m, add }) }, t('common.continue'));
  const ok = h('input', { type: 'checkbox', onchange: () => { next.disabled = !ok.checked; } });
  fill(body, 
    intro(t('phrase.title'), t('phrase.text')),
    notice('warn', 'alert', t('phrase.offline'), t('phrase.offlineText')),
    phraseGrid(m),
    notice('', 'shield', t('phish.neverTitle'), t('phish.neverText')),
    h('label', { class: 'checkbox' }, ok, t('phrase.confirm')),
    h('button', { class: 'link', onclick: () => onboarding(createEntropy, false, { m, add }) }, t('phrase.advanced')));
  setFooter(h('button', { class: 'btn', onclick: () => (add ? render() : onboarding(welcome, true)) }, t('common.back')), next);
}

// Before any money depends on the phrase: pick the right word at 3 random positions, among 4 words of the phrase.
const pickRandom = (n, max) => { const r = new Uint32Array(64); crypto.getRandomValues(r); return [...new Set([...r].map((x) => x % max))].slice(0, n); };
function backupCheck(body, setFooter, { m, add }) {
  const words = m.split(' ');
  const positions = pickRandom(3, words.length).sort((a, b) => a - b);
  const right = new Set();
  const next = h('button', { class: 'btn primary', disabled: true, onclick: () => onboarding(add ? addWalletView : passwordView, false, m) }, t('common.continue'));
  const back = () => onboarding(phraseView, false, { m, add });
  const question = (pos) => {
    const decoys = pickRandom(12, words.length).filter((i) => i !== pos && words[i] !== words[pos]).map((i) => words[i]);
    const options = [...new Set([words[pos], ...decoys])].slice(0, 4).sort();
    const out = h('div');
    const group = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': t('backup.word', { n: pos + 1 }) });
    fill(group, options.map((w) => h('button', { class: 'chip', role: 'radio', 'aria-checked': 'false', onclick: (e) => {
      group.querySelectorAll('.chip').forEach((c) => { c.classList.remove('is-selected'); c.setAttribute('aria-checked', 'false'); });
      e.currentTarget.classList.add('is-selected');
      e.currentTarget.setAttribute('aria-checked', 'true');
      if (w === words[pos]) { right.add(pos); fill(out); } else { right.delete(pos); fill(out, notice('danger', 'fail', t('backup.wrong', { n: pos + 1 }))); }
      next.disabled = right.size !== positions.length;
    } }, w)));
    return h('div', { class: 'stack tight' }, h('strong', {}, t('backup.word', { n: pos + 1 })), group, out);
  };
  fill(body, intro(t('backup.title'), t('backup.text')), positions.map(question));
  setFooter(h('button', { class: 'btn', onclick: back }, t('backup.again')), next);
}

function passwordView(body, setFooter, mnemonic) {
  const p1 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: t('password.placeholder') });
  const p2 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: t('password.repeat') });
  const out = h('div');
  const save = async () => {
    if (p1.value !== p2.value) return fill(out, notice('danger', 'fail', t('password.mismatch')));
    fill(out, h('small', {}, t('password.encrypting')));
    try { await call('save', { mnemonic, password: p1.value }); current = { name: 'assets' }; render(); } catch (e) { fill(out, errorBox(e)); }
  };
  p2.addEventListener('keydown', (e) => e.key === 'Enter' && save());
  fill(body, 
    intro(t('password.title'), t('password.text')),
    h('label', { class: 'field' }, t('common.password'), p1),
    h('label', { class: 'field' }, t('password.repeat'), p2),
    out,
    notice('', 'lock', t('password.local'), t('password.localText')));
  setFooter(h('button', { class: 'btn', onclick: () => render() }, t('common.back')), h('button', { class: 'btn primary', onclick: save }, t('password.create')));
  p1.focus();
}

/** Restore (replaces the vault) or, with `add`, a further wallet next to the existing ones. */
function importView(body, setFooter, add = false) {
  const phrase = h('textarea', { placeholder: t('import.placeholder'), autocomplete: 'off', spellcheck: 'false' });
  const out = h('div');
  // Validate here, not at the password step, so a typo is reported next to the phrase.
  const next = async () => {
    try { onboarding(add ? addWalletView : passwordView, false, await call('checkPhrase', { mnemonic: phrase.value })); } catch (e) { fill(out, errorBox(e)); }
  };
  fill(body, 
    intro(t('import.title'), t('import.text')),
    st?.hasVault && !add ? notice('warn', 'alert', t('import.replace'), t('import.replaceText')) : null,
    h('label', { class: 'field' }, t('import.secret'), phrase),
    out);
  setFooter(h('button', { class: 'btn', onclick: () => render() }, t('common.back')),
    h('button', { class: 'btn primary', onclick: next }, t('common.continue')));
  phrase.focus();
}

function addWalletView(body, setFooter, mnemonic) {
  const pw = h('input', { type: 'password', autocomplete: 'current-password', placeholder: t('common.password') });
  const out = h('div');
  const go = async () => {
    fill(out, h('small', {}, t('password.encrypting')));
    try {
      const a = await call('addWallet', { mnemonic, password: pw.value });
      toast(t('addWallet.done', { n: a.index + 1 }));
      current = { name: 'assets' };
      render();
    } catch (e) { fill(out, errorBox(e)); }
  };
  pw.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  fill(body, intro(t('addWallet.title'), t('addWallet.text')), h('label', { class: 'field' }, t('common.password'), pw), out);
  setFooter(h('button', { class: 'btn', onclick: () => render() }, t('common.back')), h('button', { class: 'btn primary', onclick: go }, t('addWallet.confirm')));
  pw.focus();
}

function lockedView(body) {
  const pw = h('input', { type: 'password', autocomplete: 'current-password', placeholder: t('common.password') });
  const out = h('div');
  const go = async () => {
    fill(out, h('small', {}, t('locked.unlocking')));
    try { await call('unlock', { password: pw.value }); render(); } catch (e) { fill(out, errorBox(e)); }
  };
  pw.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  fill(body, 
    h('span', { class: 'mark' }, icon('logo')),
    intro(t('locked.title'), t('locked.text', { n: st.lockMinutes })),
    h('label', { class: 'field' }, t('common.password'), pw),
    out,
    h('button', { class: 'btn primary full', onclick: go }, t('common.unlock')),
    h('button', { class: 'link', onclick: () => onboarding(importView) }, t('locked.forgot')));
  pw.focus();
}

// ---------- assets ----------
const STATUS = {
  consistent: ['good', 'check', 'status.consistent'],
  single: ['warn', 'alert', 'status.single'],
  partial: ['warn', 'alert', 'status.partial'],
  stale: ['warn', 'alert', 'status.stale'],
  divergent: ['danger', 'alert', 'status.divergent'],
  unavailable: ['danger', 'alert', 'status.unavailable'],
};
const statusBadge = (v, pill) => { const [k, ic, label] = STATUS[v.status]; return badge(k, ic, t(label), pill); };

// The card's headline is the account's total in dollars; where nothing has a price, the native coin.
function balanceCard(v, headline, title, refresh) {
  const [kind, , label] = STATUS[v.status];
  const agree = v.sources.filter((s) => s.agrees).length;
  const verdict = v.status === 'consistent'
    ? h('div', { class: 'verdict is-ok' },
      badge('good', 'check', t('bal.agree', { symbol: v.symbol, agree, total: v.sources.length })),
      h('div', { class: 'source-track' }, v.sources.map((s) => h('i', { class: s.agrees ? '' : s.display == null ? 'off' : 'warn' }))),
      sourceDetails(v))
    : h('div', { class: 'stack tight' }, notice(kind, 'alert', t(label), v.diagnosis), sourceDetails(v));
  return h('div', { class: 'balance-card' },
    h('div', { class: 'row between' }, title,
      h('div', { class: 'row' },
        refresh ? h('button', { class: 'btn ghost icon balance-refresh', title: t('assets.checkAgain'), 'aria-label': t('assets.checkAgain'), onclick: refresh }, icon('refresh')) : null,
        v.status === 'consistent' ? badge('good', 'shield', t('status.consistent'), true) : statusBadge(v, true))),
    headline,
    verdict);
}

const sourceDetails = (v) => h('details', {}, h('summary', {}, t('bal.details')),
  h('p', {}, v.diagnosis),
  kv(v.sources.map((s) => [s.source, s.display == null ? t('bal.noAnswer') : `${s.display} ${v.symbol}${s.block ? ` · #${s.block}` : ''}`])));

// Show at most 6 decimals in lists; the exact value stays in the verification details.
const usd = (v) => new Intl.NumberFormat(lang, { style: 'currency', currency: 'USD', maximumFractionDigits: v !== 0 && Math.abs(v) < 1 ? 4 : 2 }).format(v);

/** Fills the "≈ $" slots: the last prices at once, then today's. Prices never delay the balances. */
async function showPrices(b, slots) {
  const draw = (p) => {
    if (!p) return;
    const val = (display, price) => (display == null || price == null ? null : Number(display) * price);
    const native = val(b.native.display, p.native);
    if (native != null) slots.native.textContent = t('price.approx', { value: usd(native) });
    let total = native ?? 0, any = native != null;
    // A balance that could not be read would make the total look smaller than it is: no total then.
    const unread = (p.native != null && b.native.display == null) || b.tokens.some((tk) => tk.display == null && p.tokens[tk.address] != null);
    for (const tk of b.tokens) {
      const v = val(tk.display, p.tokens[tk.address]);
      if (v == null) continue;
      slots[tk.address].textContent = t('price.approx', { value: usd(v) });
      total += v;
      any = true;
    }
    if (any && !unread) slots.total(usd(total));
  };
  const asked = holder();
  const old = await call('cached', { view: 'prices' }).catch(() => null);
  if (asked === holder()) draw(old?.value);
  const now = await call('prices').catch(() => null);
  if (asked === holder()) draw(now);
}

const fmtAmount = (d) => { const [i, f = ''] = String(d).split('.'); if (i === '0' && /^0{6}0*[1-9]/.test(f)) return '<0.000001'; return f ? `${i}.${f.slice(0, 6).replace(/0+$/, '') || '0'}` : i; };

// Optimistic reads: a view first shows the last answer saved for this account and network, marked as
// updating, then swaps in the fresh one. `body.isConnected` is false once the user moved to another view.
const staleNote = (at) => h('small', { class: 'stale', role: 'status' }, icon('refresh'),
  t('common.updating', { time: new Date(at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) }));

async function assetsView(body) {
  const old = await call('cached', { view: 'balances' });
  if (old) renderAssets(body, old.value, old.at);
  else fill(body, intro(t('tab.assets'), t('assets.text')), h('div', { class: 'balance-card' }, skeleton(t('assets.loading'))));
  const b = await call('balances');
  if (!body.isConnected) return;
  renderAssets(body, b);
  followAssets(body);
}

/** While the assets screen is open: shows deposits, spends and newly found tokens on its own. */
async function followAssets(body) {
  while (body.isConnected) {
    if (!document.hidden) {
      try {
        const urls = await call('historySource');
        // The indexer knows every token of this account; the background lists the new ones.
        if (historyDue(urls)) await call('activity', { history: await fetchHistory(urls), from: urls[0] });
        const p = await call('pulse');
        if (!body.isConnected) return;
        if (p.chainId !== st.chainId || p.address !== st.account.address) return render(); // changed by a site or another window
        const moved = (raw, v) => raw != null && raw !== '0x' && v?.value != null && BigInt(raw) !== BigInt(v.value);
        const shown = new Map(lastBalances.tokens.map((tk) => [tk.address, tk]));
        const changed = moved(p.native, lastBalances.native) || p.tokens.length !== shown.size
          || p.tokens.some((tk) => !shown.has(tk.address) || moved(tk.raw, shown.get(tk.address)));
        const b = changed ? await call('balances') : null;
        // Never redraw over a contract address being typed: the next round shows the change.
        if (b && body.isConnected && !body.querySelector('input')?.value) renderAssets(body, b);
      } catch { /* a node failed: next round */ }
    }
    await new Promise((r) => setTimeout(r, 12_000));
  }
}

const switchTo = async (n) => { await call('switchChain', { id: n.id }); toast(t('net.switched', { name: n.name })); current = { name: 'assets' }; render(); };

function renderAssets(body, b, staleAt = null) {
  lastBalances = b;
  const addr = h('input', { placeholder: '0x…', spellcheck: 'false' });
  const addOut = h('div');
  const addToken = h('details', { class: 'notice' }, h('summary', {}, icon('plus'), t('assets.addTitle')),
    h('label', { class: 'field' }, t('assets.tokenAddress'), addr), addOut,
    h('button', {
      class: 'btn full',
      onclick: async () => {
        addOut.replaceChildren();
        try { await call('addToken', { address: addr.value.trim() }); toast(t('assets.added')); show('assets'); } catch (e) { fill(addOut, errorBox(e)); }
      },
    }, t('assets.add')));
  const flagged = b.tokens.filter((tk) => tk.status !== 'consistent' && !tk.unverified);
  const nameCell = (token, symbol, name, note) => (st.showPrices
    ? h('button', { class: 'grow link-row', title: t('chart.price', { symbol }), onclick: () => show('chart', { token, symbol }) }, h('strong', {}, name), h('small', {}, note))
    : h('div', { class: 'grow' }, h('strong', {}, name), h('small', {}, note)));
  const label = h('div', { class: 'overline' }, t('bal.native', { symbol: b.native.symbol }));
  const headline = h('div', { class: 'balance-number' }, b.native.display == null ? '—' : fmtAmount(b.native.display), ' ', h('span', {}, b.native.symbol));
  const total = (value) => {
    lastTotal = { holder: holder(), value };
    label.textContent = t('assets.totalNetwork', { network: st.network.name });
    headline.textContent = t('price.approx', { value });
    headline.title = t('price.source');
  };
  const everywhere = h('div', { class: 'total-all', hidden: true });
  if (st.showPrices) showTotalAll(everywhere, !staleAt);
  const slots = { total, native: h('small', { class: 'price' }) };
  if (st.showPrices && lastTotal?.holder === holder()) total(lastTotal.value); // no jump from coin to dollars on each redraw
  for (const tk of b.tokens) slots[tk.address] = h('small', { class: 'price' });
  fill(body, 
    intro(t('tab.assets'), t('assets.text')),
    everywhere,
    staleAt ? staleNote(staleAt) : null,
    balanceCard(b.native, headline, label, () => show('assets')),
    h('div', { class: 'row quick-actions' },
      st.account.watch ? null : h('button', { class: 'btn primary grow', onclick: () => show('send') }, icon('send'), t('tab.send')),
      h('button', { class: 'btn grow', onclick: () => show('receive') }, icon('receive'), t('receive.title')),
      h('button', { class: 'btn grow', onclick: () => show('requests') }, icon('request'), t('request.action'))),
    st.showPrices ? miniChart() : null,
    h('div', { class: 'stack tight' },
        h('div', { class: 'row between' }, h('h3', {}, t('assets.tokens')), h('small', {}, t('assets.count', { count: b.tokens.length + 1 }))),
        h('div', { class: 'asset-list' },
          h('div', { class: 'asset-row' }, coin(b.native.symbol, '', nativeLogo(b.native.symbol)), nameCell('native', b.native.symbol, b.native.symbol, st.network.name),
            h('div', { class: 'balance' }, b.native.display == null ? '—' : fmtAmount(b.native.display), h('br'), slots.native, h('br'), statusBadge(b.native))),
          [...b.tokens].sort((x, y) => Number(!!x.unverified) - Number(!!y.unverified)).map((tk) => h('div', { class: 'asset-row' }, coin(tk.symbol, '', tokenLogo(st.chainId, tk.address)), nameCell(tk.address, tk.symbol, tk.name ?? tk.symbol, tk.unverified ? short(tk.address) : tk.symbol),
          h('div', { class: 'balance' }, tk.display == null ? '—' : fmtAmount(tk.display), h('br'), slots[tk.address], h('br'),
            tk.unverified ? badge('warn', 'alert', t('assets.unverified')) : statusBadge(tk)),
          h('button', {
            class: 'btn ghost icon', title: t('assets.hide'), 'aria-label': t('assets.hideNamed', { symbol: tk.symbol }),
            onclick: async () => { await call('removeToken', { address: tk.address }); toast(t('assets.hidden')); show('assets'); },
          }, icon('hide'))))),
        flagged.map((tk) => notice(STATUS[tk.status][0], 'alert', `${tk.symbol} · ${t(STATUS[tk.status][2])}`, tk.diagnosis)),
        b.tokens.some((tk) => tk.unverified) ? notice('warn', 'alert', t('assets.unverified'), t('assets.unverifiedText')) : null),
    b.tokens.length ? null : h('small', { class: 'center' }, t('assets.emptyText')),
    addToken);
  if (st.showPrices) showPrices(b, slots);
}

/** The one number that crosses networks: what the account holds on all of them, in dollars. */
async function showTotalAll(slot, fresh) {
  const draw = (r) => {
    if (!r) return;
    fill(slot, h('div', { class: 'row between' }, h('span', {}, t('assets.totalAll')), h('strong', { title: t('price.source') }, t('price.approx', { value: usd(r.usd) }))),
      r.missing.length ? h('small', {}, t('assets.totalMissing', { names: r.missing.join(', ') })) : null);
    slot.hidden = false;
  };
  const old = await call('cached', { view: 'total' }).catch(() => null);
  if (old) draw(old.value);
  else { // the first time takes a few seconds: hold the place
    fill(slot, h('div', { class: 'row between' }, h('span', {}, t('assets.totalAll')), h('strong', {}, '…')));
    slot.hidden = false;
  }
  if (fresh) draw(await call('totalAll').catch(() => null));
}

// ---------- send + review ----------
async function sendView(body, setFooter, pre) {
  pre ??= {};
  if (st.account.watch) return fill(body, intro(t('tab.send'), t('send.text')), notice('warn', 'eye', t('watch.cannotSend'), t('watch.cannotSendText')));
  const [tokens, contacts] = await Promise.all([call('tokens'), call('contacts')]);
  const known = [...contacts, ...st.accounts.filter((a) => a.index !== st.account.index).map((a) => ({ name: accountLabel(a), address: a.address }))];
  const listId = 'send-known';
  const avail = (addr) => {
    const v = addr === 'native' ? lastBalances?.native : lastBalances?.tokens.find((tk) => tk.address === addr);
    return v?.display ?? null;
  };
  // "send 5 USDC" never picks an unverified token that calls itself USDC.
  const opt = (value, symbol, unverified) => h('option', { value, selected: (!unverified && pre.symbol?.toLowerCase() === symbol.toLowerCase()) || pre.asset === value },
    avail(value) == null ? symbol : t('send.optionAvailable', { symbol, amount: fmtAmount(avail(value)) }), unverified ? ` · ${t('assets.unverified')}` : null);
  const asset = h('select', {}, opt('native', st.network.symbol), tokens.map((tk) => opt(tk.address, tk.symbol, tk.unverified)));
  const to = h('input', { placeholder: '0x…', spellcheck: 'false', value: pre.to ?? '', list: listId });
  const who = h('small');
  // Known names reassure; an unknown address gets a hint to compare it in full (address poisoning).
  const syncWho = async () => {
    const v = to.value.trim();
    const k = known.find((x) => x.address.toLowerCase() === v.toLowerCase());
    fill(who, k ? `✓ ${k.name}` : /^0x[0-9a-fA-F]{40}$/.test(v) ? t('send.newAddress') : '');
    if (k || !/^0x[0-9a-fA-F]{40}$/.test(v)) return;
    const like = await call('checkRecipient', { address: v }).catch(() => null);
    if (like && to.value.trim() === v) {
      fill(who, notice('danger', 'alert', t('send.poisonTitle'), t('send.poisonText', { known: like, typed: v })));
    }
  };
  to.addEventListener('input', syncWho);
  syncWho();
  // A payment link pasted (or scanned) into the recipient fills the whole form, reference included.
  const linkOut = h('div');
  to.addEventListener('input', async () => {
    const v = to.value.trim();
    if (!/^ethereum:/i.test(v)) return;
    try {
      const link = await call('readPaymentLink', { uri: v });
      if (link && to.value.trim() === v) show('send', link);
    } catch (e) { fill(linkOut, errorBox(e)); }
  });
  const amount = h('input', { placeholder: '0.00', inputmode: 'decimal', value: pre.amount ?? '' });
  const availLine = h('small');
  const max = h('button', { class: 'link', onclick: () => { amount.value = avail(asset.value) ?? ''; } }, t('send.max'));
  const syncAvail = () => {
    const a = avail(asset.value);
    availLine.textContent = a == null ? t('send.loadBalances') : t('send.available', { amount: fmtAmount(a), symbol: asset.selectedOptions[0].textContent.split(' ')[0] });
    max.hidden = a == null || asset.value === 'native'; // native max must leave room for the fee
  };
  asset.addEventListener('change', syncAvail);
  syncAvail();
  const out = h('div');
  fill(body, 
    intro(onNetwork(t('tab.send')), t('send.text')),
    h('div', { class: 'stack' },
      h('label', { class: 'field' }, t('send.asset'), asset),
      h('label', { class: 'field' }, t('send.recipient'), to, who,
        h('datalist', { id: listId }, known.map((k) => h('option', { value: k.address, label: k.name })))),
      linkOut,
      pre.reference ? notice('good', 'check', t('send.linkTitle', { ref: pre.reference }), t('send.linkText')) : null,
      h('label', { class: 'field' }, t('send.amount'), amount),
      h('div', { class: 'row between' }, availLine, max)),
    out,
    notice('', 'info', t('send.fee'), t('send.feeNote', { symbol: st.network.symbol })));
  const review = h('button', {
    class: 'btn primary',
    onclick: async () => {
      review.disabled = true;
      review.textContent = t('send.checking');
      out.replaceChildren();
      const form = { asset: asset.value, to: to.value.trim(), amount: amount.value.trim(), reference: pre.reference };
      try {
        const prep = await call('prepareSend', form);
        show('review', { prep, title: t('send.review'), back: () => show('send', form) });
      } catch (e) {
        fill(out, errorBox(e));
        review.disabled = false;
        review.textContent = t('send.review');
      }
    },
  }, t('send.review'));
  setFooter(review);
}

function reviewView(body, setFooter, { prep, title, back, note }) {
  const ok = prep.preflight.ok;
  const out = h('div');
  fill(body, 
    intro(title, ok ? t('review.okText') : t('review.blockedText')),
    out,
    ok ? null : blockedNotice(prep.preflight),
    note,
    intentCard(prep.intent),
    simulationCard(prep.simulation, prep.chainId, st.network.symbol),
    checks(prep.preflight, prep.maxFee));
  const send = h('button', {
    class: 'btn primary', disabled: !ok,
    onclick: async () => {
      send.disabled = true;
      send.textContent = t('review.sending');
      out.replaceChildren();
      try {
        let hw = null;
        if (st.account.ledger) {
          send.textContent = t('hw.confirmOnDevice');
          hw = await (await import('./ledger.js')).sign(await call('hwPayload', { prep: prep.id }));
        }
        await call('confirmSend', { id: prep.id, hw });
        toast(t('review.sent'));
        show('activity');
      } catch (e) {
        body.firstChild.replaceWith(intro(t('review.notSent'), t('review.notSentText')));
        fill(out, errorBox(e));
        body.scrollTop = 0;
        send.disabled = false;
        send.textContent = t('common.tryAgain');
      }
    },
  }, ok ? t('review.confirm') : t('review.blocked'));
  setFooter(h('button', { class: 'btn', onclick: back }, ok ? t('common.cancel') : t('common.edit')), send);
}

// ---------- permissions ----------
async function permissionsView(body) {
  const sites = st.connected.length
    ? h('div', { class: 'stack tight' }, h('h3', {}, t('perm.sites')),
      h('div', { class: 'list-card' }, st.connected.map((o) => h('div', { class: 'list-row' }, icon('globe'),
        h('div', { class: 'grow truncate' }, h('strong', {}, new URL(o).host), h('br'), h('small', {}, o)),
        h('button', { class: 'btn small', onclick: async () => { await call('disconnect', { origin: o }); toast(t('perm.disconnected')); render(); } }, t('perm.disconnect'))))),
      h('small', {}, t('perm.disconnectNote')))
    : h('div', { class: 'empty' }, h('span', { class: 'coin' }, icon('globe')), h('strong', {}, t('perm.noSites')), h('p', {}, t('perm.noSitesText')));
  const old = await call('cached', { view: 'permissions' });
  if (old) renderPermissions(body, old.value, sites, old.at);
  else fill(body, intro(t('tab.permissions'), t('perm.text')), skeleton(t('perm.scanning')), sites);
  let scan;
  try {
    const src = await call('approvalSource');
    scan = await call('permissions', { sent: src ? await fetchPages(src) : null, from: src });
  } catch (e) {
    if (!body.isConnected) return;
    return old ? body.append(errorBox(e)) : fill(body, intro(t('tab.permissions'), t('perm.text')), errorBox(e), sites);
  }
  if (body.isConnected) renderPermissions(body, scan, sites);
}

function renderPermissions(body, scan, sites, staleAt = null) {
  const coverage = scan.history
    ? notice('', 'info', t('perm.historyScanTitle'), t('perm.historyScan', { from: scan.from.toLocaleString(lang), to: scan.to.toLocaleString(lang) }))
    : scan.from === 0
    ? notice('', 'info', t('perm.fullScanTitle'), t('perm.fullScan', { block: scan.to.toLocaleString(lang) }))
    : notice('', 'info', t('perm.partialScanTitle'), t('perm.partialScan', { from: scan.from.toLocaleString(lang), to: scan.to.toLocaleString(lang) }));
  fill(body, 
    intro(t('tab.permissions'), t('perm.text')),
    staleAt ? staleNote(staleAt) : null,
    scan.items.length
      ? h('div', { class: 'stack tight' },
        h('div', { class: 'row between' }, h('h3', {}, onNetwork(t('perm.approvals'))), h('small', {}, t('perm.activeCount', { count: scan.items.length }))),
        h('div', { class: 'asset-list' }, scan.items.map((it) => h('div', { class: 'approval' },
          h('div', { class: 'row' }, coin(it.symbol ?? '?', '', tokenLogo(st.chainId, it.token)),
            h('div', { class: 'grow' }, h('strong', {}, it.symbol ?? t(it.kind === 'nft' ? 'perm.collection' : 'perm.unknownToken')), h('small', { class: 'truncate block' }, mono(it.spender))),
            it.unlimited ? badge('warn', 'alert', it.kind === 'nft' ? t('perm.allItems') : t('perm.unlimited'), true) : badge('good', 'check', `${it.amount} ${it.symbol ?? ''}`, true)),
          it.unlimited ? notice('warn', 'alert', t('perm.unlimitedTitle'), t('perm.unlimitedText')) : null,
          h('div', { class: 'row between' }, h('small', {}, it.kind === 'nft' ? t('perm.collectionApproval') : t('perm.tokenApproval')),
            h('button', { class: 'btn danger small', onclick: () => revoke(body, it) }, t('perm.revoke')))))),
        coverage)
      : h('div', { class: 'stack tight' },
        h('div', { class: 'empty' }, h('span', { class: 'coin' }, icon('shield')), h('strong', {}, onNetwork(t('perm.emptyTitle'))),
          h('p', {}, scan.from === 0 || scan.history ? t('perm.emptyFull') : t('perm.emptyPartial'))),
        scan.from === 0 ? null : coverage),
    sites);
}

async function revoke(body, it) {
  fill(body, intro(t('revoke.title')), skeleton(t('revoke.preparing')));
  try {
    const prep = await call('prepareRevoke', it);
    show('review', { prep, title: t('revoke.title'), back: () => show('permissions') });
  } catch (e) {
    fill(body, intro(t('revoke.title')), errorBox(e), h('button', { class: 'btn full', onclick: () => show('permissions') }, t('common.back')));
  }
}

// ---------- activity ----------
let poll;
const TX = {
  pending: ['warn', 'clock', 'tx.pending'], success: ['good', 'check', 'tx.confirmed'], failed: ['danger', 'fail', 'tx.failed'],
  replaced: ['', 'refresh', 'tx.replaced'], dropped: ['', 'info', 'tx.dropped'],
};

const txTitle = (a) => (a.incoming ? (a.amount ? t('activity.received', { amount: a.amount }) : t('activity.receivedTransfer'))
  : a.mode === 'cancel' ? t('tx.cancelTitle') : a.title);
// An own account or contact shows by name; anything else as a short address.
const nameOf = (addr) => { const a = st.accounts.find((x) => x.address.toLowerCase() === addr?.toLowerCase()); return a ? accountLabel(a) : short(addr); };
const categoryOf = (a) => (a.kind === 'sign' ? 'sign' : a.incoming ? 'in' : 'out');
const CATEGORIES = [['all', 'activity.all'], ['in', 'activity.in'], ['out', 'activity.out'], ['sign', 'activity.signatures']];
// Value that moved, signed from the account's side: +100 USDT in, −100 USDT out.
const signedAmount = (a) => (a.amount && !/^0 /.test(a.amount) && !['failed', 'dropped', 'replaced'].includes(a.status) ? `${a.incoming ? '+' : '−'}${a.amount}` : null);
// The logo of what moved (its symbol is the amount's last word), with the direction as a small badge.
const moved = (a) => {
  const sym = a.amount?.split(' ').pop();
  const logo = !sym || a.kind === 'sign' || a.unverified ? null : sym.toUpperCase() === st.network.symbol.toUpperCase() ? nativeLogo(sym) : tokenLogo(st.chainId, null, sym);
  return logo ? h('span', { class: 'coin img' }, h('img', { src: `logos/${logo}`, alt: '' }), h('span', { class: `dir${a.incoming ? ' in' : ''}` }, icon(rowIcon(a))))
    : h('span', { class: `coin${a.incoming ? ' in' : ''}` }, icon(rowIcon(a)));
};
const rowIcon = (a) => (a.kind === 'sign' ? 'edit' : a.incoming ? 'receive' : a.status === 'failed' ? 'fail' : a.mode === 'cancel' ? 'close' : a.mode === 'speedUp' ? 'zap' : 'send');
let activityFilter = 'all';

// Blockscout history is fetched here, not in the background: Cloudflare in front of some instances refuses
// the extension's service worker. The background builds the list from the raw answers.
const fetchHistory = async (urls) => (await Promise.allSettled(urls.map((u) => fetch(u, { signal: AbortSignal.timeout(15000) })
  .then((r) => (r.ok ? r.json() : null))))).map((r) => r.value ?? null);

const historyAt = new Map();
// At most once a minute per account and network; in between the background reuses the last answer.
const historyDue = (urls) => !!urls && Date.now() - (historyAt.get(urls[0]) ?? 0) > 60_000 && !!historyAt.set(urls[0], Date.now());

// Every page of a Blockscout list, following next_page_params. shortcut: at most 20 pages (1000 items).
async function fetchPages(url, max = 20) {
  const pages = [];
  let next = null;
  for (let i = 0; i < max; i++) {
    const u = next ? `${url}${url.includes('?') ? '&' : '?'}${new URLSearchParams(next)}` : url;
    const page = await fetch(u, { signal: AbortSignal.timeout(15000) }).then((r) => (r.ok ? r.json() : null), () => null);
    if (!page) break;
    pages.push(page);
    if (!(next = page.next_page_params)) break;
  }
  return pages;
}

async function activityView(body, _footer, _arg, again = false) {
  clearTimeout(poll);
  const old = again ? null : await call('cached', { view: 'activity' });
  if (old) renderActivity(body, old.value, old.at);
  else if (!again) fill(body, intro(onNetwork(t('tab.activity')), t('activity.text')), skeleton(t('confirm.loading')));
  let list = await call('activity');
  if (!body.isConnected) return;
  const urls = await call('historySource');
  if (historyDue(urls)) {
    if (old) renderActivity(body, list, old.at);
    list = await call('activity', { history: await fetchHistory(urls), from: urls[0] });
    if (!body.isConnected) return;
  }
  renderActivity(body, list);
  // Keeps following while open, so a transfer received now shows without a reload.
  const follow = () => body.isConnected && activityView(body, null, null, true).catch(() => { poll = setTimeout(follow, 20_000); });
  poll = setTimeout(follow, list.some((a) => a.status === 'pending') ? 4000 : 20_000);
}

function renderActivity(body, list, staleAt = null) {
  const shown = list.filter((a) => activityFilter === 'all' || categoryOf(a) === activityFilter);
  const chips = h('div', { class: 'chips', role: 'tablist', 'aria-label': t('activity.filter') }, CATEGORIES.map(([k, label]) => h('button', {
    class: `chip${k === activityFilter ? ' is-selected' : ''}`, role: 'tab', 'aria-selected': String(k === activityFilter),
    onclick: () => { activityFilter = k; renderActivity(body, list, staleAt); },
  }, t(label), k === 'all' ? null : h('span', { class: 'count' }, String(list.filter((a) => categoryOf(a) === k).length)))));
  const row = (a) => {
    const [k, ic, label] = a.kind === 'sign' ? (a.risk === 'high' ? ['warn', 'alert', 'activity.signedRisky'] : ['', 'edit', 'activity.signed']) : TX[a.status];
    const amount = signedAmount(a);
    const who = a.kind === 'sign' ? a.origin : a.incoming ? t('activity.fromWho', { who: nameOf(a.from) })
      : a.indexed && a.to ? t('activity.toWho', { who: nameOf(a.to) }) : a.origin;
    return h('div', { class: 'tx-row', role: 'button', tabindex: '0', onclick: () => show('tx', a.hash ?? a.id),
      onkeydown: (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), show('tx', a.hash ?? a.id)) },
    moved(a),
    h('div', { class: 'grow' },
      h('div', { class: 'row between wrap' }, h('strong', {}, txTitle(a)),
        amount && a.status === 'success' ? h('span', { class: `amount${a.incoming ? ' in' : ''}` }, amount) : badge(k, ic, t(label), true)),
      h('small', {}, `${new Date(a.time).toLocaleString(lang)} · ${who ?? 'Lucid'}${a.unverified ? ` · ${t('assets.unverified')}` : ''}`),
      a.status === 'pending' && !a.incoming ? h('p', {}, t('activity.waiting')) : null,
      a.status === 'replaced' ? h('p', {}, t('activity.replacedNote')) : null,
      a.status === 'dropped' ? h('p', {}, t('activity.droppedNote')) : null,
      a.status === 'failed' ? h('p', {}, t('activity.failedNote')) : null));
  };
  fill(body, intro(onNetwork(t('tab.activity')), t('activity.text')),
    staleAt ? staleNote(staleAt) : null,
    list.length ? chips : null,
    shown.length
      ? h('div', { class: 'list-card' }, shown.map(row))
      : list.length
        ? h('div', { class: 'empty' }, h('span', { class: 'coin' }, icon('activity')), h('strong', {}, t('activity.noneHere')))
        : h('div', { class: 'empty' }, h('span', { class: 'coin' }, icon('activity')), h('strong', {}, t('activity.emptyTitle')), h('p', {}, t('activity.emptyText')),
          h('button', { class: 'btn primary', onclick: () => show('send') }, t('activity.send'))),
    list.length ? h('small', { class: 'center' }, t(list.some((a) => a.indexed) ? 'activity.indexedNote' : 'activity.scanNote')) : null);
}

// ---------- overlays (shown in the body, keeping header and tabs) ----------
const overlayTitle = (title) => h('div', { class: 'overlay-title' }, h('h2', {}, title),
  h('button', { class: 'btn ghost icon', title: t('common.close'), 'aria-label': t('common.close'), onclick: () => show('assets') }, icon('close')));

async function networksView(body) {
  const q = h('input', { class: 'search', placeholder: t('net.search'), 'aria-label': t('net.searchLabel') });
  const hint = h('small');
  const list = h('div', { class: 'list-card' });
  let kind = 'all';
  const chips = h('div', { class: 'chips', role: 'tablist', 'aria-label': t('net.title') },
    [['all', 'activity.all'], ['main', 'net.tabMain'], ['testnet', 'net.groupTestnets'], ['local', 'net.groupLocal'], ['mine', 'net.groupMine']].map(([k, label]) => h('button', {
      class: `chip${k === kind ? ' is-selected' : ''}`, role: 'tab', 'aria-selected': String(k === kind),
      onclick: (e) => {
        kind = k;
        for (const c of chips.children) { c.classList.toggle('is-selected', c === e.currentTarget); c.setAttribute('aria-selected', String(c === e.currentTarget)); }
        draw();
      },
    }, t(label))));
  fill(body, overlayTitle(t('net.title')),
    h('div', { class: 'row' },
      h('button', { class: 'btn grow', onclick: () => show('network', st.chainId) }, icon('edit'), t('net.manageCurrent')),
      h('button', { class: 'btn grow', onclick: () => show('network', null) }, icon('plus'), t('net.add'))),
    q, chips, hint, list);
  q.focus();
  const local = await call('probeLocal').catch(() => ({}));
  const row = (n) => h('button', {
    class: `list-row network-row${n.id === st.chainId ? ' is-selected' : ''}`,
    onclick: () => switchTo(n),
  }, coin(n.symbol, '', netLogo(n)), h('span', { class: 'grow' }, h('strong', {}, n.name), h('small', {}, `#${n.id} · ${n.symbol}`)),
  n.id === st.chainId ? badge('good', 'check', t('net.selected'), true)
    : n.local ? (local[n.id] ? badge('good', 'check', t('net.online'), true) : badge('warn', 'info', t('net.offline'), true))
      : n.testnet ? badge('', 'info', t('net.testnet'), true) : null);
  const draw = async () => {
    const asked = `${kind}|${q.value}`;
    const r = await call('networks', { q: q.value, kind });
    if (asked !== `${kind}|${q.value}`) return; // a later tab or search is on its way
    if (q.value.trim()) {
      hint.textContent = t('net.shown', { count: r.list.length, total: r.total });
      return fill(list, ...(r.list.length ? r.list.map(row) : [h('div', { class: 'list-row' }, h('small', {}, t('net.none')))]));
    }
    hint.textContent = t('net.featuredHint', { total: r.total });
    const group = (label, items) => (items.length ? [h('div', { class: 'group-label' }, label), ...items.map(row)] : []);
    if (!r.list.length) return fill(list, h('div', { class: 'list-row' }, h('small', {}, t('net.none'))));
    fill(list, 
      ...group(t('net.groupMine'), r.list.filter((n) => n.custom && !n.local)),
      ...group(t('net.groupFeatured'), r.list.filter((n) => !n.local && !n.custom && !n.testnet)),
      ...group(t('net.groupTestnets'), r.list.filter((n) => n.testnet && !n.local && !n.custom)),
      ...group(t('net.groupLocal'), r.list.filter((n) => n.local)));
  };
  q.addEventListener('input', draw);
  await draw();
}

const field = (label, input, ...rest) => h('label', { class: 'field' }, label, input, ...rest);
const pwInput = () => h('input', { type: 'password', autocomplete: 'current-password', placeholder: t('common.password') });
const section = (label) => h('h3', { class: 'section-label' }, label);
// A list row that opens in place, for actions that need a form (rename, reveal, remove).
const disclosure = (ic, label, ...content) => h('details', { class: 'disclosure' },
  h('summary', { class: 'list-row' }, icon(ic), h('span', { class: 'grow' }, label), icon('next')),
  h('div', { class: 'disclosure-body' }, content));
const settingRow = (label, note, control) => h('label', { class: 'list-row setting' },
  h('span', { class: 'grow' }, h('strong', {}, label), note ? h('small', {}, note) : null), control);
// A revealed secret: boxed, copyable, and hidden again on demand.
const secretBox = (secret, out) => h('div', { class: 'secret' },
  secret.startsWith('0x') ? h('code', {}, secret) : phraseGrid(secret),
  h('div', { class: 'row' },
    h('button', { class: 'btn grow', onclick: () => copySecret(secret) }, icon('copy'), t('common.copy')),
    h('button', { class: 'btn grow', onclick: () => fill(out) }, icon('eye'), t('common.hide'))));

/** The current account's private key, or the recovery phrase behind it, shown after the password. */
function revealRow(key) {
  const pw = pwInput();
  const out = h('div');
  return disclosure('key', t(key ? 'common.privateKey' : 'common.recoveryPhrase'),
    key ? notice('warn', 'alert', t('account.neverShareKey'), t('account.neverShareKeyText')) : notice('warn', 'alert', t('account.neverShare'), t('account.neverShareText')),
    field(t('common.password'), pw),
    h('button', {
      class: 'btn full',
      onclick: async () => {
        try { fill(out, secretBox(await call('reveal', { password: pw.value, key }), out)); pw.value = ''; } catch (e) { fill(out, errorBox(e)); }
      },
    }, icon('eye'), t(key ? 'account.revealKey' : 'account.reveal')),
    out);
}

// Watch-only and Ledger accounts have no secret here; an imported key has no phrase.
const revealRows = (a) => (a.watch || a.ledger ? [] : [a.imported ? null : revealRow(false), revealRow(true)]);

function accountsView(body) {
  const a = st.account;
  const name = h('input', { value: a.name ?? '', placeholder: t('account.name', { n: a.index + 1 }), maxlength: '32' });
  const rmPw = pwInput();
  const rmOut = h('div');
  const kind = a.watch ? 'watch' : a.ledger ? 'ledger' : a.imported ? 'key' : 'phrase';
  // One group per wallet (phrase, private key), Ledger accounts together, watch-only addresses at the end.
  const groups = new Map();
  for (const x of st.accounts) {
    const key = x.watch ? 'watch' : x.ledger ? 'ledger' : x.wallet ?? 'w1';
    if (!groups.has(key)) groups.set(key, { x, list: [] });
    groups.get(key).list.push(x);
  }
  let phraseN = 0;
  const groupLabel = ({ x }) => (x.watch ? t('watch.badge') : x.ledger ? 'Ledger' : x.imported ? t('common.privateKey') : t('account.walletPhrase', { n: ++phraseN }));
  const entry = (ic, title, text, onclick) => h('button', { class: 'list-row network-row', onclick }, icon(ic),
    h('span', { class: 'grow' }, h('strong', {}, title), h('small', {}, text)), icon('next'));
  const values = new Map(st.accounts.map((x) => [x.index, h('span', { class: 'row-value' })]));
  const total = h('div', { class: 'portfolio', hidden: true });
  fill(body,
    overlayTitle(t('account.title')),
    total,
    h('div', { class: 'list-card' }, [...groups.values()].sort((g1, g2) => Number(g1.x.watch ?? 0) - Number(g2.x.watch ?? 0)).map((g) => [
      h('div', { class: 'group-label' }, groupLabel(g)),
      g.list.map((x) => h('button', {
        class: `list-row network-row${x.index === a.index ? ' is-selected' : ''}`,
        onclick: async () => { await call('selectAccount', { index: x.index }); current = { name: 'assets' }; render(); },
      }, h('span', { class: 'avatar' }, x.watch ? icon('eye') : x.index + 1),
      h('span', { class: 'grow' }, h('strong', {}, accountLabel(x)), h('small', {}, mono(short(x.address)))),
      values.get(x.index), x.index === a.index ? icon('check') : null)),
    ])),
    h('div', { class: 'row' },
      h('button', { class: 'btn grow', onclick: () => copy(a.address) }, icon('copy'), t('account.copy')),
      st.canDerive ? h('button', {
        class: 'btn grow',
        onclick: async () => { const r = await call('addAccount'); toast(t('account.added', { n: (r?.index ?? st.accounts.length) + 1 })); current = { name: 'accounts' }; render(); },
      }, icon('plus'), t('account.add')) : null),
    section(t('account.addWallet')),
    h('div', { class: 'list-card' },
      entry('plus', t('account.newPhrase'), t('account.newPhraseText'), () => onboarding(newPhrase, false, true)),
      entry('key', t('import.title'), t('account.importText'), () => onboarding(importView, false, true)),
      entry('eye', t('watch.title'), t('watch.text'), () => show('watch')),
      entry('lock', t('hw.addTitle'), t('hw.addText'), () => show('ledger'))),
    section(t('account.manage', { name: accountLabel(a) })),
    h('div', { class: 'list-card' },
      disclosure('edit', t('account.rename'),
        field(t('account.nameLabel'), name),
        h('button', { class: 'btn full', onclick: async () => { await call('renameAccount', { index: a.index, name: name.value }); toast(t('account.renamed')); render(); } }, t('common.save'))),
      revealRows(a),
      st.accounts.length > 1 ? h('div', { class: 'danger-zone' }, disclosure('trash', t('account.remove'),
        notice('danger', 'alert', t('account.removeWarn'), t(kind === 'watch' ? 'account.removeWatchText' : 'account.removeText')),
        field(t('common.password'), rmPw), rmOut,
        h('button', {
          class: 'btn danger full',
          onclick: async () => {
            try { await call('removeAccount', { index: a.index, password: rmPw.value }); toast(t('account.removed')); current = { name: 'accounts' }; render(); } catch (e) { fill(rmOut, errorBox(e)); }
          },
        }, t('account.removeConfirm', { name: accountLabel(a) })))) : null));
  call('portfolio').then((p) => {
    if (current.name !== 'accounts') return;
    const money = (v) => (v == null ? null : usd(v));
    for (const x of p.accounts) {
      const el = values.get(x.index);
      if (el) el.textContent = x.failed ? '—' : money(x.usd) ?? `${fmtAmount(x.native)} ${p.symbol}`;
    }
    const parts = [`${fmtAmount(p.total.native)} ${p.symbol}`, ...p.total.tokens.map((tk) => `${fmtAmount(tk.amount)} ${tk.symbol}`)];
    fill(total, h('small', { class: 'overline' }, t('account.allAccounts', { network: st.network.name })),
      h('div', { class: 'portfolio-total' }, p.total.usd != null ? `≈ ${money(p.total.usd)}` : parts[0]),
      h('small', {}, p.total.usd != null ? parts.join(' · ') : parts.slice(1).join(' · ')),
      h('small', { class: 'note' }, t('account.allAccountsNote')));
    total.hidden = false;
  }).catch(() => {});
}

// Ledger accounts (experimental): read 5 addresses from the device, add the one(s) the user picks.
function ledgerView(body, setFooter) {
  const scheme = h('select', {}, h('option', { value: 'live' }, 'Ledger Live'), h('option', { value: 'legacy' }, t('hw.legacyPath')));
  const list = h('div');
  const out = h('div');
  const read = async () => {
    fill(out, h('small', {}, t('hw.openEthApp')));
    fill(list);
    try {
      const hw = await import('./ledger.js');
      const rows = [];
      for (let i = 0; i < 5; i++) {
        const path = hw.PATHS[scheme.value](i);
        const address = await hw.getAddress(path);
        rows.push(h('div', { class: 'list-row' }, h('span', { class: 'avatar' }, icon('lock')),
          h('span', { class: 'grow' }, h('strong', {}, `Ledger ${i + 1}`), h('small', { class: 'mono' }, short(address))),
          h('button', { class: 'btn small', onclick: async (e) => {
            e.currentTarget.disabled = true;
            try { await call('addLedger', { address, path, name: `Ledger ${i + 1}` }); toast(t('hw.added')); current = { name: 'assets' }; render(); } catch (err) { fill(out, errorBox(err)); }
          } }, t('hw.add'))));
        fill(list, h('div', { class: 'list-card' }, rows));
      }
      fill(out);
    } catch (e) { fill(out, errorBox(e)); }
  };
  fill(body, overlayTitle(t('hw.addTitle')),
    notice('warn', 'alert', t('hw.experimentalTitle'), t('hw.experimentalText')),
    h('p', {}, t('hw.steps')),
    field(t('hw.derivation'), scheme), out, list);
  setFooter(h('button', { class: 'btn primary', onclick: read }, icon('lock'), t('hw.connect')));
}

function watchView(body, setFooter) {
  const addr = h('input', { placeholder: '0x…', spellcheck: 'false' });
  const name = h('input', { maxlength: '32' });
  const out = h('div');
  fill(body, overlayTitle(t('watch.title')), h('p', {}, t('watch.text')),
    field(t('watch.address'), addr), field(t('account.nameLabel'), name), out,
    notice('', 'eye', t('watch.noKeys'), t('watch.noKeysText')));
  setFooter(h('button', {
    class: 'btn primary',
    onclick: async () => {
      try { await call('addWatch', { address: addr.value, name: name.value }); toast(t('watch.added')); current = { name: 'assets' }; render(); } catch (e) { fill(out, errorBox(e)); }
    },
  }, t('watch.add')));
  addr.focus();
}

async function receiveView(body) {
  const a = st.account;
  const canvas = h('canvas', { class: 'qr', role: 'img', 'aria-label': t('receive.qrLabel') });
  fill(body, overlayTitle(t('receive.title')),
    h('div', { class: 'receive' }, canvas,
      h('strong', {}, accountLabel(a)),
      h('div', { class: 'message mono' }, a.address),
      h('button', { class: 'btn primary full', onclick: () => copy(a.address) }, icon('copy'), t('account.copy')),
      h('button', { class: 'btn full', onclick: () => show('requestNew') }, icon('plus'), t('receive.request'))),
    notice('warn', 'alert', t('receive.networkTitle', { network: st.network.name }), t('receive.networkText', { network: st.network.name, symbol: st.network.symbol })),
    h('p', { class: 'center' }, h('small', {}, t('receive.exchangeHint', { network: st.network.name }))),
    a.watch ? notice('', 'eye', t('watch.badge'), t('receive.watchText')) : null);
  await drawQr(canvas, a.address);
}

async function drawQr(canvas, text) {
  const { size, bits } = await call('qr', { text });
  const scale = 6, quiet = 4, px = (size + quiet * 2) * scale;
  canvas.width = canvas.height = px;
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, px, px);
  g.fillStyle = '#000';
  for (let i = 0; i < bits.length; i++) if (bits[i] === '1') g.fillRect(((i % size) + quiet) * scale, (Math.floor(i / size) + quiet) * scale, scale, scale);
}

// ---------- payment requests, Pix style: one address, each request found by its reference, exact amount or code ----------
const REQUEST_STATUS = {
  open: ['', 'clock', 'request.status.open'], expired: ['warn', 'clock', 'request.status.expired'], paid: ['good', 'check', 'request.status.paid'],
  late: ['warn', 'check', 'request.status.late'], manual: ['good', 'check', 'request.status.manual'], cancelled: ['', 'close', 'request.status.cancelled'],
};
const requestBadge = (r) => { const [k, ic, key] = REQUEST_STATUS[r.status]; return badge(k, ic, t(key), true); };
const isSettled = (r) => ['paid', 'late', 'manual'].includes(r.status);
const when = (ms) => new Date(ms).toLocaleString(lang);

async function requestsView(body) {
  const { list, unmatched } = await call('requests');
  if (!body.isConnected) return;
  const waiting = list.filter((r) => r.status === 'open' || r.status === 'expired');
  const row = (r) => h('button', { class: 'list-row network-row', onclick: () => show('request', r.id) },
    coin(r.symbol, '', tokenLogo(r.chainId, r.token, r.symbol)),
    h('span', { class: 'grow' }, h('strong', {}, r.note || `#${r.id}`), h('small', {}, `${r.display} · ${when(r.created)}`)),
    requestBadge(r));
  const linkRow = (p) => {
    const pick = h('select', { 'aria-label': t('request.pick') }, h('option', { value: '' }, t('request.pick')),
      waiting.map((r) => h('option', { value: r.id }, `${r.note || `#${r.id}`} · ${r.display}`)));
    const out = h('div');
    const link = async () => {
      if (!pick.value) return pick.focus();
      try { await call('linkPayment', { id: pick.value, hash: p.hash }); toast(t('request.linked')); show('requests'); } catch (e) { fill(out, errorBox(e)); }
    };
    return h('div', { class: 'list-row stack tight' },
      h('div', { class: 'row between wrap' }, h('strong', {}, p.amount), h('small', {}, t('request.fromWhen', { from: short(p.from), time: when(p.time) }))),
      pick,
      h('div', { class: 'row' },
        h('button', { class: 'btn small', onclick: link }, t('request.link')),
        h('button', { class: 'btn ghost small', onclick: async () => { await call('dismissPayment', { hash: p.hash }); show('requests'); } }, t('request.dismiss'))),
      out);
  };
  fill(body, overlayTitle(t('request.title')), h('p', {}, t('request.intro')),
    h('button', { class: 'btn primary full', onclick: () => show('requestNew') }, icon('plus'), t('request.new')),
    unmatched.length ? [notice('warn', 'alert', t('request.unmatchedTitle'), t('request.unmatchedText')), h('div', { class: 'list-card' }, unmatched.map(linkRow))] : null,
    list.length
      ? h('div', { class: 'list-card' }, list.slice(0, 200).map(row))
      : h('div', { class: 'empty' }, h('span', { class: 'coin' }, icon('receive')), h('strong', {}, t('request.empty')), h('p', {}, t('request.emptyText'))));
  // Payments that arrived since the last minute's check show up now, not at the next alarm.
  const before = JSON.stringify([list.map((r) => r.status), unmatched.length]);
  await call('checkRequests').catch(() => {});
  const now = await call('requests');
  if (body.isConnected && JSON.stringify([now.list.map((r) => r.status), now.unmatched.length]) !== before) show('requests');
}

async function requestNewView(body, setFooter) {
  const assets = await call('requestAssets');
  if (!body.isConnected) return;
  if (!assets.length) {
    setFooter(h('button', { class: 'btn', onclick: () => show('requests') }, t('request.all')));
    return fill(body, overlayTitle(t('request.new')), notice('warn', 'info', t('request.noAssetsTitle'), t('request.noAssets', { network: st.network.name })));
  }
  const asset = h('select', {}, assets.map((a) => h('option', { value: a.address }, a.symbol)));
  const amount = h('input', { inputmode: 'decimal', placeholder: '0.00', autocomplete: 'off' });
  const note = h('input', { maxlength: '80', placeholder: t('request.notePlaceholder') });
  const hours = h('select', {}, [[1, 'request.h1'], [24, 'request.h24'], [168, 'request.d7']].map(([v, k]) => h('option', { value: v, selected: v === 24 }, t(k))));
  const out = h('div');
  const create = async () => {
    try {
      const r = await call('createRequest', { token: asset.value, amount: amount.value, note: note.value, hours: Number(hours.value) });
      show('request', r.id);
    } catch (e) { fill(out, errorBox(e)); }
  };
  fill(body, overlayTitle(t('request.new')),
    h('small', {}, t('request.where', { network: st.network.name, account: accountLabel(st.account) })),
    field(t('request.amount'), amount), field(t('request.asset'), asset),
    field(t('request.note'), note, h('small', {}, t('request.noteHint'))),
    field(t('request.validity'), hours), out);
  setFooter(h('button', { class: 'btn', onclick: () => show('requests') }, t('request.all')), h('button', { class: 'btn primary', onclick: create }, t('request.create')));
  amount.focus();
}

async function requestView(body, setFooter, id) {
  const r = await call('request', { id });
  if (!body.isConnected) return;
  if (!r) return fill(body, overlayTitle(t('request.title')), notice('warn', 'info', t('request.linkGone')));
  const live = r.status === 'open' || r.status === 'expired';
  const canvas = h('canvas', { class: 'qr', role: 'img', 'aria-label': t('request.scan') });
  const cancel = async () => { await call('cancelRequest', { id }); toast(t('request.status.cancelled')); show('request', id); };
  fill(body, overlayTitle(r.note || `#${r.id}`),
    h('div', { class: 'row between wrap' }, h('small', {}, t('request.idLabel', { id: r.id })), requestBadge(r)),
    isSettled(r) ? [
      notice('good', 'check', t('request.paidTitle', { amount: r.payment.amount ?? r.display }),
        r.status === 'late' ? t('request.lateText') : r.status === 'manual' ? t('request.manualText')
          : r.payment.by === 'code' && r.payment.fee ? t('request.feeText', { fee: r.payment.fee }) : null),
      kv([[t('request.paidBy'), mono(r.payment.from)], [t('request.paidAt'), when(r.payment.time)],
        r.payment.by ? [t('request.matched'), t(`request.by.${r.payment.by}`)] : null,
        r.payment.fee ? [t('request.fee'), r.payment.fee] : null,
        [t('request.tx'), mono(r.payment.hash)]].filter(Boolean)),
    ] : null,
    live ? [
      h('div', { class: 'receive' }, canvas, h('small', {}, t('request.scan')),
        h('strong', { class: 'request-amount' }, r.display),
        h('button', { class: 'btn primary full', onclick: () => copy(r.uri) }, icon('copy'), t('request.copyCode')),
        h('div', { class: 'row full' },
          h('button', { class: 'btn grow', onclick: () => copy(r.display.split(' ')[0]) }, icon('copy'), t('request.copyAmount')),
          h('button', { class: 'btn grow', onclick: () => copy(r.to) }, icon('copy'), t('request.copyAddress')))),
      notice('warn', 'alert', t('request.exact'), t('request.exactText')),
      notice('', 'info', t('request.networkTitle', { network: st.network.name }), t('request.exchangeHint')),
    ] : null,
    kv([[t('request.requested'), r.requested], [t('request.created'), when(r.created)],
      [t(r.status === 'expired' ? 'request.expired' : 'request.expires'), when(r.expires)]]));
  setFooter(h('button', { class: 'btn', onclick: () => show('requests') }, t('request.all')),
    live ? h('button', { class: 'btn danger', onclick: cancel }, t('request.cancel')) : null);
  if (!live) return;
  await drawQr(canvas, r.uri);
  // Like Pix: while this screen is open it turns to "paid" on its own.
  const poll = async () => {
    if (!body.isConnected) return;
    await call('checkRequests').catch(() => {});
    const now = await call('request', { id }).catch(() => null);
    if (!body.isConnected) return;
    if (now && now.status !== r.status) return show('request', id);
    setTimeout(poll, 8000);
  };
  setTimeout(poll, 8000);
}

function settingsView(body) {
  const lock = h('select', { onchange: async (e) => { await call('setLockMinutes', { minutes: Number(e.target.value) }); toast(t('settings.saved')); } },
    st.lockChoices.map((m) => h('option', { value: m, selected: m === st.lockMinutes }, t('settings.minutes', { n: m }))));
  const oldPw = pwInput(), p1 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: t('password.placeholder') });
  const p2 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: t('password.repeat') });
  const out = h('div');
  const change = async () => {
    if (p1.value !== p2.value) return fill(out, notice('danger', 'fail', t('password.mismatch')));
    fill(out, h('small', {}, t('password.encrypting')));
    try {
      await call('changePassword', { password: oldPw.value, newPassword: p1.value });
      oldPw.value = p1.value = p2.value = '';
      fill(out, notice('good', 'check', t('settings.passwordChanged')));
    } catch (e) { fill(out, errorBox(e)); }
  };
  const link = (ic, label, view, arg) => h('button', { class: 'list-row network-row', onclick: () => show(view, arg) }, icon(ic), h('span', { class: 'grow' }, label), icon('next'));
  const mode = h('select', { onchange: async (e) => { await call('setUiMode', { mode: e.target.value }); toast(t('settings.saved')); } },
    h('option', { value: 'panel', selected: st.uiMode === 'panel' }, t('settings.panel')),
    h('option', { value: 'popup', selected: st.uiMode === 'popup' }, t('settings.popup')));
  const prices = h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: st.showPrices,
    onchange: async (e) => { await call('setShowPrices', { on: e.target.checked }); toast(t('settings.saved')); } });
  const history = h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: st.useIndexer,
    onchange: async (e) => { await call('setUseIndexer', { on: e.target.checked }); st.useIndexer = e.target.checked; toast(t('settings.saved')); } });
  const notify = h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: st.notify,
    onchange: async (e) => { await call('setNotify', { on: e.target.checked }); st.notify = e.target.checked; toast(t('settings.saved')); } });
  fill(body, overlayTitle(t('settings.title')),
    h('div', { class: 'list-card' },
      link('wallet', t('account.title'), 'accounts'),
      link('book', t('contacts.title'), 'contacts'),
      link('globe', t('net.manageCurrent'), 'network', st.chainId),
      link('shield', t('perm.sites'), 'permissions'),
      link('command', t('header.palette'), 'palette'),
      h('button', { class: 'list-row network-row', onclick: switchMode }, icon('panel'), h('span', { class: 'grow' }, t(POPUP ? 'header.toPanel' : 'header.toPopup')), icon('next'))),
    section(t('settings.preferences')),
    h('div', { class: 'list-card' },
      settingRow(t('settings.language'), null, langSelect()),
      settingRow(t('settings.openAs'), null, mode),
      settingRow(t('settings.prices'), t('settings.pricesNote'), prices),
      settingRow(t('settings.history'), t('settings.historyNote'), history),
      settingRow(t('settings.notify'), t('settings.notifyNote'), notify)),
    section(t('settings.security')),
    h('div', { class: 'list-card' },
      settingRow(t('settings.autoLock'), null, lock),
      revealRows(st.account),
      disclosure('lock', t('settings.changePassword'),
        field(t('settings.currentPassword'), oldPw), field(t('settings.newPassword'), p1), field(t('password.repeat'), p2), out,
        h('button', { class: 'btn full', onclick: change }, t('settings.changePassword')))),
    h('small', { class: 'center' }, t('settings.version', { v: api.runtime.getManifest().version })));
}

async function contactsView(body) {
  const list = await call('contacts');
  const name = h('input', { maxlength: '40' });
  const addr = h('input', { placeholder: '0x…', spellcheck: 'false' });
  const out = h('div');
  fill(body, overlayTitle(t('contacts.title')), h('p', {}, t('contacts.text')),
    list.length
      ? h('div', { class: 'list-card' }, list.map((c) => h('div', { class: 'list-row' }, icon('book'),
        h('span', { class: 'grow' }, h('strong', {}, c.name), h('small', {}, mono(short(c.address)))),
        h('button', { class: 'btn ghost icon', title: t('tab.send'), 'aria-label': t('contacts.sendTo', { name: c.name }), onclick: () => show('send', { to: c.address }) }, icon('send')),
        h('button', { class: 'btn ghost icon', title: t('contacts.remove'), 'aria-label': t('contacts.removeNamed', { name: c.name }),
          onclick: async () => { await call('removeContact', { address: c.address }); toast(t('contacts.removed')); show('contacts'); } }, icon('trash')))))
      : h('div', { class: 'empty' }, h('span', { class: 'coin' }, icon('book')), h('strong', {}, t('contacts.emptyTitle')), h('p', {}, t('contacts.emptyText'))),
    section(t('contacts.add')),
    h('div', { class: 'form-card' }, field(t('contacts.name'), name), field(t('send.recipient'), addr), out,
    h('button', {
      class: 'btn full',
      onclick: async () => {
        try { await call('saveContact', { name: name.value, address: addr.value }); toast(t('contacts.saved')); show('contacts'); } catch (e) { fill(out, errorBox(e)); }
      },
    }, icon('plus'), t('contacts.save'))));
}

/** id = null: add a network; else edit it (RPCs, explorer) and see RPC health. */
async function networkView(body, setFooter, id) {
  const info = id == null ? { net: null, builtin: null, edited: false } : await call('networkInfo', { id });
  const n = info.net ?? {};
  const inp = (v, attrs = {}) => h('input', { value: v ?? '', spellcheck: 'false', ...attrs });
  const name = inp(n.name), chain = inp(n.id, { inputmode: 'numeric', disabled: id != null }), symbol = inp(n.symbol, { maxlength: '12' });
  const explorer = inp(n.explorer, { placeholder: 'https://…' });
  const rpcs = h('textarea', { spellcheck: 'false', placeholder: 'https://…' });
  rpcs.value = (n.rpcs ?? []).join('\n');
  if (id == null) { // fill the chain id from the first RPC the user types
    rpcs.addEventListener('change', async () => {
      const first = rpcs.value.split('\n').map((u) => u.trim()).find(Boolean);
      if (!first || chain.value) return;
      const [r] = await call('rpcHealth', { rpcs: [first] }).catch(() => []);
      if (r?.ok && !chain.value) chain.value = r.chainId;
    });
  }
  const health = h('div', { class: 'list-card' });
  const out = h('div');
  const check = async () => {
    const urls = rpcs.value.split('\n').map((u) => u.trim()).filter(Boolean);
    if (!urls.length) return fill(health);
    fill(health, h('div', { class: 'list-row' }, h('small', {}, t('net.checking'))));
    const r = await call('rpcHealth', { rpcs: urls });
    const want = Number(chain.value);
    fill(health, ...r.map((x) => h('div', { class: 'list-row' },
      h('span', { class: 'grow truncate' }, h('small', { class: 'mono', title: x.url }, x.url)),
      !x.ok ? badge('danger', 'fail', t('net.rpcDown'), true)
        : want && x.chainId !== want ? badge('danger', 'alert', t('net.rpcOtherChain', { id: x.chainId }), true)
          : badge('good', 'check', `${x.ms} ms · #${x.block.toLocaleString(lang)}`, true))));
  };
  fill(body, overlayTitle(id == null ? t('net.add') : n.name),
    id == null ? h('p', {}, t('net.addText')) : null,
    field(t('confirm.name'), name), field(t('confirm.chainId'), chain), field(t('confirm.currency'), symbol),
    field(t('net.rpcList'), rpcs, h('small', {}, t('net.rpcListHint'))),
    h('div', { class: 'row between' }, h('h3', {}, t('net.health')), h('button', { class: 'btn small', onclick: check }, icon('refresh'), t('net.check'))),
    health,
    field(t('net.explorer'), explorer),
    out,
    info.edited ? h('button', {
      class: 'btn danger full',
      onclick: async () => { await call('resetNetwork', { id }); toast(t(info.builtin ? 'net.restored' : 'net.removed')); current = { name: 'networks' }; render(); },
    }, icon(info.builtin ? 'refresh' : 'trash'), t(info.builtin ? 'net.restore' : 'net.remove')) : null);
  const save = h('button', {
    class: 'btn primary',
    onclick: async () => {
      save.disabled = true;
      fill(out, h('small', {}, t('net.checking')));
      try {
        const r = await call('saveNetwork', { id: chain.value, name: name.value, symbol: symbol.value, rpcs: rpcs.value.split('\n'), explorer: explorer.value });
        toast(t('net.saved'));
        if (id == null) await call('switchChain', { id: r.id });
        current = { name: 'assets' };
        render();
      } catch (e) { fill(out, errorBox(e)); save.disabled = false; }
    },
  }, t('net.save'));
  setFooter(h('button', { class: 'btn', onclick: () => show('networks') }, t('common.back')), save);
  if (id != null) check();
}

async function txView(body, setFooter, hash) {
  fill(body, overlayTitle(t('tx.details')), skeleton(t('confirm.loading')));
  const d = await call('txDetails', { hash });
  const sign = d.kind === 'sign';
  const [k, ic, label] = sign ? (d.risk === 'high' ? ['warn', 'alert', 'activity.signedRisky'] : ['', 'edit', 'activity.signed']) : TX[d.status];
  const tx = d.tx ?? {};
  const fee = tx.maxFeePerGas ?? tx.gasPrice;
  const gwei = (v) => `${(Number(BigInt(v)) / 1e9).toLocaleString(lang, { maximumFractionDigits: 3 })} gwei`;
  const amount = signedAmount(d);
  // The plain sentence first: what happened, in the same words the confirmation used.
  const sentence = sign ? d.summary
    : d.mode === 'cancel' ? t('activity.cancelSummary')
    : d.incoming ? t('activity.receivedSummary', { amount: d.amount ?? t('word.tokens'), who: nameOf(d.from) })
      : d.recipient && d.amount ? t('activity.sentSummary', { amount: d.amount, who: nameOf(d.recipient) }) : d.summary ?? txTitle(d);
  const paid = !d.incoming && d.receipt?.fee ? `−${fmtAmount(d.receipt.fee.split(' ')[0])} ${d.symbol ?? ''}` : null;
  const changes = sign ? null : [
    amount && d.status === 'success' ? [d.incoming ? t('activity.youReceived') : t('activity.youSent'), h('span', { class: `amount${d.incoming ? ' in' : ''}` }, amount)] : null,
    paid ? [t('tx.feePaid'), paid] : null,
  ].filter(Boolean);
  fill(body, overlayTitle(sign ? t('activity.signatureTitle') : t('tx.details')),
    h('div', { class: 'tx-hero' },
      moved(d),
      h('div', { class: 'grow' },
        h('div', { class: 'row between wrap' }, h('h3', {}, txTitle(d)), badge(k, ic, t(label), true)),
        h('p', {}, sentence))),
    changes?.length ? h('div', {}, h('h3', { class: 'section-label' }, t('activity.balanceChange')), kv(changes)) : null,
    !sign && !changes?.length && d.status === 'success' ? h('small', {}, t('activity.noBalanceChange')) : null,
    sign && d.risk === 'high' ? notice('warn', 'alert', t('activity.permitTitle'), t('activity.permitText')) : null,
    sign && d.text ? h('div', { class: 'message' }, d.text) : null,
    d.status === 'pending' && d.tx && !d.incoming ? notice('', 'clock', t('tx.stuckTitle'), t('tx.stuckText')) : null,
    d.status === 'failed' ? notice('danger', 'fail', t('tx.failed'), t('activity.failedNote')) : null,
    d.status === 'dropped' ? notice('', 'info', t('tx.dropped'), t('activity.droppedNote')) : null,
    h('details', { class: 'more' }, h('summary', {}, t('activity.moreDetails')),
      kv([
        [t('confirm.name'), d.network],
        [d.incoming ? t('tx.from') : t('activity.account'), d.from],
        d.recipient ? [t('detail.recipient'), d.recipient] : null,
        ...(sign ? (d.details ?? []) : []),
        d.nonce != null ? [t('tx.nonce'), String(d.nonce)] : null,
        fee ? [t('tx.feeCap'), gwei(fee)] : null,
        d.receipt ? [t('tx.block'), d.receipt.block.toLocaleString(lang)] : null,
        [t('tx.when'), new Date(d.time).toLocaleString(lang)],
        d.origin ? [t('tx.origin'), d.origin] : null,
        d.hash ? [t('tx.hash'), d.hash] : null,
      ].filter(Boolean)),
      d.hash ? h('div', { class: 'row' },
        h('button', { class: 'btn grow', onclick: () => copy(d.hash) }, icon('copy'), t('activity.copyHash')),
        d.explorer ? h('a', { class: 'btn grow', href: `${d.explorer}/tx/${d.hash}`, target: '_blank', rel: 'noopener' }, icon('external'), t('activity.explorer')) : null) : null));
  if (d.status !== 'pending' || !d.tx || d.incoming) return setFooter(h('button', { class: 'btn', onclick: () => show('activity') }, t('common.back')));
  const replace = (mode) => async () => {
    try {
      const prep = await call('prepareReplace', { hash, mode });
      show('review', {
        prep, title: t(mode === 'cancel' ? 'tx.cancelTitle' : 'tx.speedUpTitle'), back: () => show('tx', hash),
        note: notice('warn', mode === 'cancel' ? 'close' : 'zap', t(mode === 'cancel' ? 'tx.cancelTitle' : 'tx.speedUpTitle'),
          t(mode === 'cancel' ? 'tx.cancelText' : 'tx.speedUpText', { nonce: d.nonce })),
      });
    } catch (e) { body.append(errorBox(e)); }
  };
  setFooter(h('button', { class: 'btn', onclick: replace('cancel') }, icon('close'), t('tx.cancel')),
    h('button', { class: 'btn primary', onclick: replace('speedUp') }, icon('zap'), t('tx.speedUp')));
}

// ---------- command palette ----------
// Typed commands accept the English keyword and the one in the UI language.
const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (key, en) => `${en}|${esc(t(key))}`;
const commands = () => {
  const send = t('palette.kwSend'), net = t('palette.kwNetwork'), acct = t('palette.kwAccount');
  const plain = (icon, label, en, run) => ({ icon, label, re: new RegExp(`^(?:${en}|${esc(label)})$`, 'i'), run });
  return [
    { icon: 'send', label: `${send} 0.1 ETH 0x…`, fill: `${send} `,
      re: new RegExp(`^(?:${word('palette.kwSend', 'send')})\\s+([\\d.,]+)\\s+(\\S+)\\s+(?:to\\s+)?(0x[0-9a-f]{40})$`, 'i'),
      run: (m) => show('send', { amount: m[1], symbol: m[2], to: m[3] }) },
    { icon: 'globe', label: `${net} sepolia`, fill: `${net} `, re: new RegExp(`^(?:${word('palette.kwNetwork', 'network')}|net|chain)\\s+(.+)$`, 'i'),
      run: async (m) => {
        const r = await call('networks', { q: m[1] });
        if (!r.list.length) throw new Error(t('palette.noNetwork', { query: m[1] }));
        await call('switchChain', { id: r.list[0].id });
        current = { name: 'assets' };
        render();
      } },
    { icon: 'wallet', label: `${acct} 2`, fill: `${acct} `, re: new RegExp(`^(?:${word('palette.kwAccount', 'account')})\\s+(\\d+)$`, 'i'),
      run: async (m) => { await call('selectAccount', { index: Number(m[1]) - 1 }); current = { name: 'assets' }; render(); } },
    plain('plus', t('account.add'), 'new account', async () => { await call('addAccount'); current = { name: 'accounts' }; render(); }),
    plain('wallet', t('tab.assets'), 'assets', () => show('assets')),
    plain('qr', t('request.title'), 'requests|payment requests', () => show('requests')),
    plain('plus', t('request.new'), 'request|charge|new request', () => show('requestNew')),
    plain('shield', t('tab.permissions'), 'permissions', () => show('permissions')),
    plain('activity', t('tab.activity'), 'activity', () => show('activity')),
    plain('lock', t('header.lock'), 'lock', async () => { await call('lock'); render(); }),
  ];
};

// ---------- chart: the account's value over time, or a token's price ----------
/** `[kind, "+US$ 0.12 (+3.4%)"]` from the first to the last point. */
function valueChange(points) {
  const first = points[0][1], diff = points.at(-1)[1] - first;
  const pct = first ? ` (${new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 2, signDisplay: 'always' }).format(diff / first)})` : '';
  return [diff > 0 ? 'good' : diff < 0 ? 'danger' : '', `${diff < 0 ? '−' : '+'}${usd(Math.abs(diff))}${pct}`];
}

/** The week's line on the assets screen; opens the chart. Stays hidden without at least two points. */
function miniChart() {
  const card = h('button', { class: 'mini-chart', hidden: true, title: t('chart.open'), onclick: () => show('chart') });
  const draw = (r) => {
    if (!card.isConnected || !(r?.points?.length >= 2)) return;
    const [kind, change] = valueChange(r.points);
    fill(card, h('div', { class: 'row between' }, h('small', {}, onNetwork(t('chart.title'))), h('small', { class: `badge ${kind}` }, `${change} · ${t('chart.range.1w')}`)),
      lineChart(r.points, kind, 56));
    card.hidden = false;
  };
  call('cached', { view: 'week' }).then((old) => { draw(old?.value); return call('valueHistory', { range: '1w' }); }).then(draw).catch(() => {});
  return card;
}
const RANGES = ['1d', '1w', '1m', '1y'];

async function chartView(body, setFooter, arg) {
  const { token = null, symbol = '', range = '1w' } = arg ?? {};
  const open = (a) => show('chart', { token, symbol, range, ...a });
  const chip = (on, label, onclick) => h('button', { class: `chip${on ? ' is-selected' : ''}`, role: 'tab', 'aria-selected': String(on), onclick }, label);
  const ranges = h('div', { class: 'row wrap', role: 'group', 'aria-label': t('chart.range') },
    RANGES.map((r) => h('button', { class: `btn small${r === range ? ' primary' : ''}`, 'aria-pressed': String(r === range), onclick: () => open({ range: r }) }, t(`chart.range.${r}`))));
  const assets = [{ address: 'native', symbol: st.network.symbol }, ...(lastBalances?.tokens ?? [])];
  const pick = h('div', { class: 'chips', role: 'tablist', 'aria-label': t('chart.subject') },
    chip(!token, onNetwork(t('chart.title')), () => open({ token: null, symbol: '' })),
    assets.map((tk) => chip(token === tk.address, tk.symbol, () => open({ token: tk.address, symbol: tk.symbol }))));
  const out = h('div', { class: 'chart-card' }, skeleton(t('assets.loading')));
  fill(body, intro(token ? t('chart.price', { symbol }) : t('chart.title'), token ? t('chart.priceText') : t('chart.text')), pick, out, ranges,
    notice('', 'info', t('chart.dataTitle'), t('chart.dataText')));
  const r = await call(token ? 'priceChart' : 'valueHistory', { token, range }).catch(() => null);
  const points = r?.points;
  if (!body.isConnected) return;
  if (!points) return fill(out, notice('', 'info', t('chart.unavailable')));
  if (points.length < 2) return fill(out, notice('', 'clock', t('chart.building'), t('chart.buildingText')));
  const [kind, change] = valueChange(points);
  const values = points.map((p) => p[1]);
  fill(out,
    h('small', { class: 'overline' }, token ? t('chart.price', { symbol }) : t('chart.value')),
    h('strong', { class: 'chart-value' }, usd(points.at(-1)[1])),
    h('span', { class: `badge ${kind}` }, `${change} · ${t(`chart.range.${range}`)}`),
    lineChart(points, kind),
    h('div', { class: 'row between' }, h('small', {}, t('chart.low', { value: usd(Math.min(...values)) })), h('small', {}, t('chart.high', { value: usd(Math.max(...values)) }))),
    r.estimatedUntil ? h('small', { class: 'chart-note' }, icon('info'), t('chart.estimated', { date: new Date(r.estimatedUntil).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' }) })) : null);
}

// Tone and icon of a stored notification, from the prefix of its id (see notifyUser in background.js).
function notificationBadge(id) {
  const [kind, ic] = { received: ['good', 'receive'], token: ['good', 'receive'], paid: ['good', 'check'], unexpected: ['danger', 'alert'], tx: ['', 'send'] }[id.split(':')[0]] ?? ['', 'bell'];
  return h('span', { class: `badge ${kind}` }, icon(ic));
}

function timeAgo(ms) {
  const s = Math.floor((Date.now() - ms) / 1000);
  if (s < 60) return t('notifications.now');
  const m = Math.floor(s / 60);
  if (m < 60) return t('notifications.minutesAgo', { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('notifications.hoursAgo', { n: h });
  return t('notifications.daysAgo', { n: Math.floor(h / 24) });
}

async function notificationsView(body) {
  const items = await call('getNotifications');
  const head = intro(t('notifications.title'), t('notifications.text'));
  if (!items.length) return fill(body, head, notice('', 'bell', t('notifications.empty')));
  const unread = items.some((n) => !n.read);
  fill(body, head,
    h('div', { class: 'list-card' }, items.slice().reverse().map((n) => h('div', { class: 'notification-row' }, notificationBadge(n.id),
      h('div', { class: 'grow' }, h('strong', {}, n.title), h('small', {}, `${n.message} · ${timeAgo(n.time)}`))))),
    unread ? h('button', { class: 'btn full', onclick: async () => {
      await call('markNotificationsRead');
      st.unreadNotifications = 0;
      show('notifications');
    } }, t('notifications.markRead')) : null);
}

function paletteView(body) {
  const COMMANDS = commands();
  const input = h('input', { class: 'search', placeholder: t('palette.placeholder'), 'aria-label': t('palette.label') });
  const list = h('div', { class: 'list-card' });
  const out = h('div');
  let items = [], sel = 0;
  const exec = async (c, m) => {
    try { await c.run(m); } catch (e) { fill(out, errorBox(e)); }
  };
  const pick = (c) => {
    if (c.fill) { input.value = c.fill; input.focus(); draw(); } else exec(c, input.value.match(c.re));
  };
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    items = COMMANDS.filter((c) => !q || c.label.toLowerCase().startsWith(q.split(' ')[0]) || c.re.test(input.value.trim()));
    sel = Math.min(sel, Math.max(0, items.length - 1));
    list.hidden = !items.length;
    fill(list, ...items.map((c, i) => h('button', { class: `list-row network-row${i === sel ? ' is-selected' : ''}`, onclick: () => pick(c) },
      icon(c.icon), h('span', { class: 'grow' }, c.label), h('span', { class: 'kbd' }, '↵'))));
    fill(out, items.length ? '' : h('small', {}, t('palette.unknown')));
  };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length);
      draw();
    } else if (e.key === 'Enter') {
      const text = input.value.trim();
      const exact = COMMANDS.find((c) => c.re.test(text));
      if (exact) exec(exact, text.match(exact.re));
      else if (items[sel]) pick(items[sel]);
    }
  });
  fill(body, overlayTitle(t('palette.title')), input, h('small', {}, t('palette.help')), list, out);
  draw();
  input.focus();
}

const VIEWS = {
  assets: { run: assetsView },
  send: { run: sendView },
  review: { run: reviewView, tabs: false },
  permissions: { run: permissionsView },
  activity: { run: activityView },
  networks: { run: networksView, tab: null },
  network: { run: networkView, tab: null },
  accounts: { run: accountsView, tab: null },
  watch: { run: watchView, tab: null },
  ledger: { run: ledgerView, tab: null },
  receive: { run: receiveView, tab: null, back: true },
  requests: { run: requestsView, tab: null, back: true },
  requestNew: { run: requestNewView, tab: null },
  request: { run: requestView, tab: null },
  settings: { run: settingsView, tab: null, back: true },
  contacts: { run: contactsView, tab: null },
  tx: { run: txView, tab: 'activity' },
  notifications: { run: notificationsView, tab: null, back: true },
  chart: { run: chartView, tab: 'assets', back: true },
  palette: { run: paletteView, tab: null },
};
const OVERLAYS = Object.keys(VIEWS).filter((k) => VIEWS[k].tab === null);

document.addEventListener('keydown', (e) => {
  const open = st?.hasVault && !st.locked;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && open) {
    e.preventDefault();
    show('palette');
  } else if (e.key === 'Escape' && open && OVERLAYS.includes(current.name)) {
    show('assets');
  }
});

Promise.all([loadLang(), loadLogos()]).then(([list]) => { LANGS = list; return render(); })
  .catch((e) => fill(root, h('div', { class: 'wallet-body' }, errorBox(e))));
