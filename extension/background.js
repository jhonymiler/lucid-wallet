// Lucid background: the only place that touches the network and storage.
// Rule: I/O here, decisions and signing in the Rust core (WASM).
import init, * as core from './pkg/wallet_core.js';

const api = globalThis.browser ?? globalThis.chrome;
const LOCK_MINUTES = 15;
const EXT_ORIGIN = api.runtime.getURL('');

// ---------- helpers ----------
const hex = (n) => '0x' + BigInt(n).toString(16);
const pad = (a) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const isAddress = (a) => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a);
const rpcError = (code, message) => Object.assign(new Error(message), { code });
const store = {
  get: async (k, d) => (await api.storage.local.get(k))[k] ?? d,
  set: (k, v) => api.storage.local.set({ [k]: v }),
};
const sess = {
  get: async (k) => (await api.storage.session.get(k))[k],
  set: (k, v) => api.storage.session.set({ [k]: v }),
};

// ---------- language ----------
// The saved choice, else the browser language (exact, then by base language), else English.
function resolveLang(pref) {
  const codes = JSON.parse(core.languages()).map((l) => l.code);
  for (const c of [pref, navigator.language].filter(Boolean)) {
    const hit = codes.find((x) => x.toLowerCase() === c.toLowerCase()) ?? codes.find((x) => x.split('-')[0] === c.split('-')[0].toLowerCase());
    if (hit) return hit;
  }
  return 'en';
}
const ready = init({ module_or_path: api.runtime.getURL('pkg/wallet_core_bg.wasm') })
  .then(async () => { core.set_locale(resolveLang(await store.get('lang'))); });
/** Translated message from the shared catalog (only after `ready`). */
const tr = (key, args = {}) => {
  try { return core.t(key, JSON.stringify(args)); } catch { return key; } // core not loaded yet
};

// Read, change, write as one step: several networks add tokens at the same time, and the last write would win.
let editing = Promise.resolve();
const edit = (key, change) => {
  const done = editing.then(async () => { const v = await store.get(key, {}); change(v); await store.set(key, v); });
  editing = done.catch(() => {});
  return done;
};

// ---------- networks ----------
let builtin;
async function networks() {
  builtin ??= await fetch(api.runtime.getURL('networks.json')).then((r) => r.json());
  const custom = await store.get('customNetworks', []);
  // A dApp chose these explorer URLs (wallet_addEthereumChain): they become links, so only https ones are kept.
  for (const n of custom) n.explorer = typeof n.explorer === 'string' && /^https:\/\//i.test(n.explorer) ? n.explorer.replace(/\/$/, '') : null;
  return [...custom, ...builtin.filter((n) => !custom.some((c) => c.id === n.id))];
}
const network = async (id) => (await networks()).find((n) => n.id === Number(id));

// ---------- RPC with failover ----------
async function rpcAt(url, method, params = [], timeout = 8000) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(timeout),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
  const j = await r.json();
  if (j.error) {
    const d = j.error.data;
    const extra = d == null ? '' : ' ' + (typeof d === 'string' ? d : JSON.stringify(d));
    throw Object.assign(new Error(j.error.message + extra), { code: j.error.code, fromNode: true });
  }
  return j.result;
}

// JSON-RPC batch in chunks of 20, failing over between RPCs like rpc(). A call the node refuses reads as null.
async function rpcBatch(chainId, calls) {
  const net = await network(chainId);
  const out = [];
  for (let i = 0; i < calls.length; i += 20) {
    const body = calls.slice(i, i + 20).map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params }));
    let res, last;
    for (const url of net.rpcs.slice(0, 4)) {
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
        if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
        const j = await r.json();
        // Some public RPCs take no batches, or cap their size: try the next one.
        if (!Array.isArray(j) || j.some((x) => /batch|limit|too many/i.test(x.error?.message ?? ''))) throw new Error(`no batch from ${new URL(url).host}`);
        res = j;
        break;
      } catch (e) { last = e; }
    }
    if (!res) throw last;
    const byId = new Map(res.map((x) => [x.id, x.result ?? null]));
    for (const b of body) out.push(byId.get(b.id) ?? null);
  }
  return out;
}

/** `anyNode`: a refusal by one node is that node's policy (log range or filter limits), so try the next. */
async function rpc(chainId, method, params = [], { anyNode = false } = {}) {
  const net = await network(chainId);
  if (!net) throw rpcError(4902, `Unknown network ${chainId}.`);
  let last;
  for (const url of net.rpcs.slice(0, anyNode ? 8 : 4)) {
    try {
      return await rpcAt(url, method, params);
    } catch (e) {
      if (e.fromNode && !anyNode) throw e; // the node answered: another RPC would answer the same
      last = e;
    }
  }
  throw new Error(`${tr('bg.noRpc', { network: net.name, count: net.rpcs.length })} ${last?.message ?? ''}`);
}

// ---------- wallet state ----------
async function current() {
  const [chainId, accounts, idx] = await Promise.all([store.get('chainId', 1), store.get('accounts', []), store.get('account', 0)]);
  const net = (await network(chainId)) ?? (await network(1));
  const account = accounts.find((a) => a.index === idx) ?? accounts[0];
  return { chainId: net.id, net, account, address: account?.address, accounts };
}

// ---------- keyring ----------
// The vault encrypts { v: 2, wallets: [{ id, secret }] }; a secret is a normalized phrase or a 0x private
// key. A v1 vault held one bare secret, read as wallet 'w1'. Accounts are stored in the clear as
// { index (identity and label), wallet, path (derivation index), address }; v1 accounts lack wallet/path.
const isKey = (secret) => secret.startsWith('0x');
const parseKeyring = (plain) => (plain.startsWith('{') ? JSON.parse(plain) : { v: 2, wallets: [{ id: 'w1', secret: plain }] });
// Watch-only accounts ({ watch: true }) have no wallet and can never sign.
const walletIdOf = (account) => (account.watch || account.ledger ? null : account.wallet ?? 'w1');
const walletOf = (k, account) => k.wallets.find((w) => w.id === walletIdOf(account)) ?? null;
const LOCK_CHOICES = [5, 15, 30, 60, 240];

// While unlocked, the keyring sits in session storage sealed with a non-extractable AES key kept apart, in IndexedDB, so
// a dump of the storage shows no phrase. Code running inside the extension can still open it.
const sealKey = (mode, run) => new Promise((resolve, reject) => {
  const open = indexedDB.open('seal', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('keys');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const tx = open.result.transaction('keys', mode);
    const r = run(tx.objectStore('keys'));
    tx.oncomplete = () => { open.result.close(); resolve(r.result); };
    tx.onabort = () => { open.result.close(); reject(tx.error); };
  };
});
const readSealKey = () => sealKey('readonly', (s) => s.get('k'));

async function setKeyring(k) {
  let key = (await sess.get('keyring')) && (await readSealKey()); // a new key for every unlock
  if (!key) {
    key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await sealKey('readwrite', (s) => s.put(key, 'k'));
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(k)));
  await sess.set('keyring', { iv: [...iv], data: [...new Uint8Array(data)] });
}

/** The unlocked keyring, or null while locked. */
async function openKeyring() {
  const box = await sess.get('keyring');
  const key = box && (await readSealKey());
  if (!key) return null;
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(box.iv) }, key, new Uint8Array(box.data));
  return JSON.parse(new TextDecoder().decode(plain));
}

async function keyring() {
  const k = await openKeyring();
  if (!k) throw rpcError(4100, 'The wallet is locked.');
  api.alarms.create('autolock', { delayInMinutes: await store.get('lockMinutes', LOCK_MINUTES) });
  return k;
}

/** [secret, derivation index] for signing as `account`. */
async function signerOf(account) {
  // Hardware accounts sign on the device, through the page (hwPayload): never here.
  if (account.ledger) throw Object.assign(new Error(tr('hw.useDevice')), { code: 'hw' });
  const w = walletOf(await keyring(), account);
  if (!w) throw new Error(tr('bg.watchOnly'));
  return [w.secret, account.path ?? account.index];
}

/** Re-encrypts the keyring after checking the password; `change` edits it in place. */
async function rewriteVault(password, change, newPassword = password) {
  await ready;
  const k = parseKeyring(core.vault_decrypt(await store.get('vault'), password));
  change?.(k);
  await store.set('vault', core.vault_encrypt(JSON.stringify(k), newPassword));
  if (await sess.get('keyring')) await setKeyring(k);
  return k;
}

const nextIndex = (accounts) => Math.max(-1, ...accounts.map((a) => a.index)) + 1;

async function lock() {
  await api.storage.session.remove('keyring');
  api.alarms.clear('autolock');
  await sealKey('readwrite', (s) => s.clear());
}
api.alarms.onAlarm.addListener((a) => a.name === 'autolock' && lock());
api.idle.onStateChanged.addListener((s) => s === 'locked' && lock()); // the computer's screen was locked

// A copied secret leaves the clipboard after a minute, even with the panel closed. Chromium's service worker has no
// clipboard, so an offscreen page writes it; Firefox's background page can.
async function wipeClipboard() {
  if (!api.offscreen) return navigator.clipboard.writeText('');
  await api.offscreen.createDocument({ url: 'offscreen.html', reasons: ['CLIPBOARD'], justification: 'Remove a copied secret from the clipboard.' });
  await api.offscreen.closeDocument();
}
api.alarms.onAlarm.addListener((a) => a.name === 'clipboard' && wipeClipboard().catch((e) => console.warn('clipboard', e)));

/** First wallet, or a restore that replaces everything. */
async function saveVault(mnemonic, password) {
  await ready;
  const secret = core.normalize_secret(mnemonic);
  const k = { v: 2, wallets: [{ id: 'w1', secret }] };
  await store.set('vault', core.vault_encrypt(JSON.stringify(k), password));
  await store.set('accounts', [{ index: 0, wallet: 'w1', path: 0, address: core.derive_address(secret, 0) }]);
  await store.set('account', 0);
  await setKeyring(k);
}

/** Adds a phrase or private key next to the existing wallets; the current password re-encrypts the vault. */
async function addWallet(mnemonic, password) {
  await ready;
  const secret = core.normalize_secret(mnemonic);
  const k = parseKeyring(core.vault_decrypt(await store.get('vault'), password)); // also checks the password
  const address = core.derive_address(secret, 0);
  const accounts = await store.get('accounts', []);
  const same = accounts.find((a) => a.address.toLowerCase() === address.toLowerCase());
  if (same && !same.watch) throw new Error(tr('bg.walletExists'));
  // A secret stays in the vault while any of its accounts is listed: importing it again brings its first account back.
  const known = k.wallets.find((w) => w.secret === secret);
  const id = known?.id ?? `w${Date.now().toString(36)}`;
  if (!known) {
    k.wallets.push({ id, secret });
    await store.set('vault', core.vault_encrypt(JSON.stringify(k), password));
  }
  const index = same ? same.index : nextIndex(accounts); // a watched address gets its key: same account, now signing
  if (same) Object.assign(same, { watch: undefined, wallet: id, path: 0, address });
  else accounts.push({ index, wallet: id, path: 0, address });
  await store.set('accounts', accounts);
  await setKeyring(k);
  await store.set('account', index);
  broadcast('accountsChanged', [address]);
  return { index };
}

async function unlock(password) {
  await ready;
  const plain = core.vault_decrypt(await store.get('vault'), password);
  const k = parseKeyring(plain);
  // v1 -> v2 keyring, and vaults made with weaker Argon2 params than today's default: re-encrypt once.
  const kdf = JSON.parse(await store.get('vault')).kdf ?? {};
  if (!plain.startsWith('{') || kdf.m < 64 * 1024 || kdf.t < 3) await store.set('vault', core.vault_encrypt(JSON.stringify(k), password));
  await setKeyring(k);
  await keyring(); // arms the auto-lock
}

async function switchChain(id) {
  await store.set('chainId', Number(id));
  broadcast('chainChanged', hex(id));
}

// ---------- token helpers ----------
const SEL = { symbol: '0x95d89b41', decimals: '0x313ce567', balanceOf: '0x70a08231', allowance: '0xdd62ed3e', isApprovedForAll: '0xe985e9c5' };
const tokenCache = new Map();
/** `{ symbol, decimals }`, null when the address is no token, undefined when no node could be asked. */
async function tokenInfo(chainId, address) {
  const key = `${chainId}:${address.toLowerCase()}`;
  if (!tokenCache.has(key)) {
    let down = false;
    const call = (data) => rpc(chainId, 'eth_call', [{ to: address, data }, 'latest']).catch((e) => { down ||= !e.fromNode; return '0x'; });
    const [s, d] = await Promise.all([call(SEL.symbol), call(SEL.decimals)]);
    if (down) return undefined;
    const symbol = core.decode_string(s);
    tokenCache.set(key, symbol && d.length > 2 ? { symbol, decimals: Number(BigInt(d)) } : null);
  }
  return tokenCache.get(key);
}

// Multicall3 has the same address on almost every network: hundreds of balances in one call. Public nodes refuse or rate-limit
// the equivalent batch. Networks without it (zkSync, local nodes) fall back to the batch.
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
/** The account's balance of each token, as hex; null for a token that gives none. Throws when no node answers. */
async function tokenBalances(chainId, owner, tokens) {
  await ready;
  const out = [];
  for (let i = 0; i < tokens.length; i += 250) {
    const part = tokens.slice(i, i + 250);
    const read = await rpc(chainId, 'eth_call', [{ to: MULTICALL3, data: core.encode_balances(owner, JSON.stringify(part)) }, 'latest'], { anyNode: true })
      .then((r) => JSON.parse(core.decode_balances(r)))
      .catch(() => rpcBatch(chainId, part.map((to) => ['eth_call', [{ to, data: SEL.balanceOf + pad(owner) }, 'latest']])));
    out.push(...read.map((v) => (/^0x[0-9a-f]{1,64}$/i.test(v ?? '') ? v : null)));
  }
  return out;
}

// ---------- token discovery: known tokens with a balance, found over RPC (no API) ----------
// The curated list (tokenlist.json) is asked for balances; tokens outside it are found by their transfers (discoverTokens).
let tokenList;
const knownTokens = async (chainId) => {
  tokenList ??= await fetch(api.runtime.getURL('tokenlist.json')).then((r) => r.json(), () => ({}));
  return tokenList.tokens?.[chainId] ?? [];
};
const DETECT_EVERY = 6 * 3600_000;

async function detectTokens(s) {
  const key = `${s.chainId}:${s.address.toLowerCase()}`;
  const seen = await store.get('detected', {});
  const known = await knownTokens(s.chainId);
  if (!known.length || Date.now() - (seen[key] ?? 0) < DETECT_EVERY) return;
  const hidden = new Set((await store.get('hiddenTokens', {}))[s.chainId] ?? []);
  const has = new Set(((await store.get('tokens', {}))[s.chainId] ?? []).map((t) => t.address.toLowerCase()));
  const todo = known.filter(([a]) => !hidden.has(a.toLowerCase()) && !has.has(a.toLowerCase()));
  const raw = await tokenBalances(s.chainId, s.address, todo.map(([a]) => a));
  const found = todo.filter((_, i) => raw[i] && BigInt(raw[i]) > 0n);
  if (found.length) await edit('tokens', (tokens) => {
    const list = (tokens[s.chainId] ??= []);
    for (const [address, symbol, decimals] of found) {
      if (!list.some((t) => t.address.toLowerCase() === address.toLowerCase())) list.push({ address: core.checksum_address(address), symbol, decimals, auto: true });
    }
  });
  await edit('detected', (all) => { all[key] = Date.now(); });
}

// ---------- token discovery: any token that moved to or from this wallet's accounts ----------
// Low system addresses (Polygon's 0x…1010 MATIC) mirror the native coin: listing them counts it twice.
const SYSTEM_TOKEN = /^0x0{30}/;

/** Lists `[{ address, symbol?, decimals? }]`. Anyone can send a token with any name: outside the curated list it is `unverified`. */
async function addFoundTokens(chainId, candidates) {
  const known = new Map((await knownTokens(chainId)).map(([a, symbol, decimals]) => [a.toLowerCase(), { symbol, decimals }]));
  const skip = new Set([...((await store.get('hiddenTokens', {}))[chainId] ?? []),
    ...((await store.get('tokens', {}))[chainId] ?? []).map((tk) => tk.address.toLowerCase())]);
  const found = [];
  let unread = false;
  for (const c of candidates) {
    const a = String(c.address).toLowerCase();
    if (!isAddress(a) || SYSTEM_TOKEN.test(a) || skip.has(a)) continue;
    skip.add(a);
    const info = known.get(a) ?? (c.symbol && c.decimals != null ? { symbol: c.symbol, decimals: Number(c.decimals) } : await tokenInfo(chainId, a));
    if (info === undefined) unread = true;
    // The name is the sender's text: no control or direction characters, and short.
    const symbol = info?.symbol.replace(/\p{C}/gu, '').trim().slice(0, 24);
    if (!symbol || !(info.decimals >= 0 && info.decimals <= 36)) continue;
    found.push({ address: core.checksum_address(a), symbol, decimals: info.decimals, auto: true, ...(known.has(a) ? {} : { unverified: true }) });
  }
  if (found.length) {
    await edit('tokens', (tokens) => {
      const list = (tokens[chainId] ??= []);
      for (const tk of found) if (!list.some((x) => x.address.toLowerCase() === tk.address.toLowerCase())) list.push(tk);
    });
  }
  if (unread) throw new Error('a token could not be read'); // the caller scans the same blocks again
}

const discovering = new Map(); // chain id -> the scan under way: the open panel and the alarm ask for the same one
function discoverTokens(s) {
  if (!discovering.has(s.chainId)) discovering.set(s.chainId, scanForTokens(s).finally(() => discovering.delete(s.chainId)));
  return discovering.get(s.chainId);
}

// Transfer logs to any account of the wallet, from any contract, since the last scan (RPC only).
async function scanForTokens({ chainId, net, accounts }) {
  if (!accounts.length) return;
  await ready;
  const who = accounts.map((a) => a.address.toLowerCase()).sort();
  const last = (await store.get('discovered', {}))[chainId];
  const head = Number(await rpc(chainId, 'eth_blockNumber'));
  // New accounts, or a local chain that started over: from the beginning. Else overlap a little, nodes lag each other.
  const first = last?.accounts !== who.join(',') || (net.local && last.block > head);
  const from = first ? 0 : Math.max(0, Math.min(last.block, head) - 10);
  // shortcut: where public nodes refuse the first long scan, RPC discovery starts now; older tokens come from Blockscout or by hand
  const { logs } = await getLogs(chainId, { topics: [TOPIC_TRANSFER, null, who.map((a) => '0x' + pad(a))] }, head, from)
    .catch((e) => { if (first) return { logs: [] }; throw e; });
  const sent = (await store.get('activity', [])).filter((a) => a.chainId === chainId && a.status === 'success' && /^0xa9059cbb/i.test(a.tx?.data ?? ''));
  await addFoundTokens(chainId, [
    ...logs.filter((l) => l.topics.length === 3 && !/^0x0*$/.test(l.data)).map((l) => ({ address: l.address })), // 4 topics = NFT
    ...sent.map((a) => ({ address: a.tx.to }))]);
  const all = await store.get('discovered', {});
  all[chainId] = { block: head, accounts: who.join(',') };
  await store.set('discovered', all);
}

// ---------- simulation: what a transaction does to balances, before signing ----------
// A node runs it against the current state (eth_simulateV1 with traceTransfers: standard RPC, no API);
// core.read_simulation interprets the logs. Null when no RPC of the network offers it in time.
const NATIVE_PSEUDO = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
// Asked of up to 8 RPCs at once; the first two answers are compared, so one lying or buggy node cannot
// show "you receive 100 USDC" alone: if they disagree, the screen says so.
async function simulateTx(chainId, from, { to, value, data }) {
  const net = await network(chainId);
  const params = [{ blockStateCalls: [{ calls: [{ from, to, value, data }] }], traceTransfers: true, validation: false }, 'latest'];
  const answers = [];
  await new Promise((done) => {
    let left = Math.min(8, net.rpcs.length);
    if (!left) return done();
    for (const url of net.rpcs.slice(0, 8)) {
      rpcAt(url, 'eth_simulateV1', params, 10000).then((r) => r?.[0]?.calls?.[0] && answers.push(r[0].calls[0]), () => {})
        .finally(() => { if (--left === 0 || answers.length >= 2) done(); });
    }
  });
  if (!answers.length) return null;
  const sim = JSON.parse(core.read_simulation(JSON.stringify(answers[0]), answers[1] ? JSON.stringify(answers[1]) : '', from));
  const info = (token) => (token === NATIVE_PSEUDO ? { symbol: net.symbol, decimals: net.decimals } : tokenInfo(chainId, token));
  const units = (raw, i) => (i ? core.format_units(raw, i.decimals) : raw);
  sim.changes = await Promise.all(sim.changes.map(async (c) => {
    const i = await info(c.token);
    const sign = c.delta[0];
    return { token: c.token, native: c.token === NATIVE_PSEUDO, symbol: i?.symbol ?? null, in: sign === '+',
      amount: c.nft ? `#${c.nft}` : `${sign === '-' ? '−' : '+'}${units(c.delta.slice(1), i)}`, nft: c.nft != null };
  }));
  sim.grants = await Promise.all(sim.grants.map(async (g) => {
    const i = await info(g.token);
    return { ...g, all: g.amount == null, symbol: i?.symbol ?? null, amount: g.amount && !g.unlimited ? units(g.amount, i) : null };
  }));
  return sim;
}

// ---------- transaction preparation (facts -> core) ----------
const prepared = new Map();

/** `opts.nonce` + `opts.bump` (old fee fields) prepare a replacement of a pending transaction. */
async function prepareTx(chainId, from, tx, opts = {}) {
  await ready;
  const net = await network(chainId);
  const q = (m, p = []) => rpc(chainId, m, p);
  const to = tx.to || null;
  const value = hex(tx.value ?? 0);
  const data = tx.data ?? tx.input ?? '0x';
  const [rpcChain, balance, nonceLatest, noncePending, block, code] = await Promise.all([
    q('eth_chainId'), q('eth_getBalance', [from, 'latest']),
    q('eth_getTransactionCount', [from, 'latest']), q('eth_getTransactionCount', [from, 'pending']),
    q('eth_getBlockByNumber', ['latest', false]), to ? q('eth_getCode', [to, 'latest']) : '0x',
  ]);
  // Plain coin transfers say everything in the intent; anything that runs code is simulated.
  const simulation = data !== '0x' || code !== '0x' ? simulateTx(chainId, from, { to, value, data }) : null;
  let gas = tx.gas ?? tx.gasLimit, estimateError = null;
  if (!gas) {
    try {
      gas = hex((BigInt(await q('eth_estimateGas', [{ from, to, value, data }])) * 12n) / 10n);
    } catch (e) {
      estimateError = e.message;
    }
  }
  let fees, feePerGas;
  if (block?.baseFeePerGas) {
    const prio = await q('eth_maxPriorityFeePerGas').then(BigInt, () => 1_500_000_000n);
    feePerGas = BigInt(block.baseFeePerGas) * 2n + prio;
    fees = { maxFeePerGas: hex(feePerGas), maxPriorityFeePerGas: hex(prio) };
  } else {
    feePerGas = BigInt(await q('eth_gasPrice'));
    fees = { gasPrice: hex(feePerGas) };
  }
  if (opts.bump) {
    fees = JSON.parse(core.bump_fees(JSON.stringify(opts.bump), JSON.stringify(fees)));
    feePerGas = BigInt(fees.maxFeePerGas ?? fees.gasPrice);
  }
  const nonce = opts.nonce != null ? hex(opts.nonce) : noncePending;
  const isContract = code !== '0x';
  const sel = data.slice(0, 10).toLowerCase();
  const token = isContract && ['0xa9059cbb', '0x095ea7b3', '0x23b872dd', '0x39509351'].includes(sel) ? await tokenInfo(chainId, to) : null;
  const tokenBalance = token && sel === '0xa9059cbb'
    ? await q('eth_call', [{ to, data: SEL.balanceOf + pad(from) }, 'latest']).catch(() => null)
    : null;

  const intent = JSON.parse(core.describe_transaction(JSON.stringify({
    to, value, data, nativeSymbol: net.symbol, nativeDecimals: net.decimals, token, toIsContract: to ? isContract : null,
  })));
  const preflight = JSON.parse(core.preflight(JSON.stringify({
    to: tx.to ?? null, value, data, nativeSymbol: net.symbol, nativeBalance: balance,
    expectedChainId: chainId, rpcChainId: Number(rpcChain), gas: gas ?? null, feePerGas: hex(feePerGas),
    estimateError, nonceLatest: Number(nonceLatest), noncePending: Number(nonce),
    tokenBalance, tokenSymbol: token?.symbol ?? null, tokenDecimals: token?.decimals ?? null,
  })));
  const id = crypto.randomUUID();
  const prep = {
    id, chainId, from, intent, preflight, simulation: await simulation,
    maxFee: `${core.format_units(preflight.max_fee, net.decimals)} ${net.symbol}`,
    tx: { chainId, nonce, to, value, data, gas: gas ?? '0x0', ...fees },
  };
  prepared.set(id, prep);
  return prep;
}

// Re-read the nonce at send time so two quick sends don't collide; a replacement keeps the old one.
const freshTx = async (prep) => ({ ...prep.tx, nonce: prep.replaces ? prep.tx.nonce : await rpc(prep.chainId, 'eth_getTransactionCount', [prep.from, 'pending']) });

/** `hw`: a device signature ({ v, r, s }) over the payload hwPayload gave for this prep. */
async function sendPrepared(prep, origin, hw = null) {
  if (!prep.preflight.ok) throw new Error(tr('bg.blocked'));
  const s = await current();
  if (prep.from.toLowerCase() !== s.address?.toLowerCase()) throw new Error(tr('bg.otherAccount'));
  let tx, raw;
  if (hw) {
    if (!prep.hwTx) throw new Error(tr('bg.reviewExpired'));
    tx = prep.hwTx;
    raw = core.assemble_transaction(JSON.stringify(tx), prep.from, hw.v, hw.r, hw.s);
  } else {
    const [secret, path] = await signerOf(s.account);
    tx = await freshTx(prep);
    raw = core.sign_transaction(secret, path, JSON.stringify(tx));
  }
  const nonce = tx.nonce;
  const hash = await rpc(prep.chainId, 'eth_sendRawTransaction', [raw]);
  prepared.delete(prep.id);
  const activity = await store.get('activity', []);
  const old = prep.replaces && activity.find((a) => a.hash === prep.replaces);
  if (old) old.status = 'replaced';
  activity.unshift({ hash, chainId: prep.chainId, from: prep.from, title: prep.intent.title, summary: prep.intent.summary, kind: prep.intent.kind, amount: prep.intent.amount ?? null, origin: origin ?? 'Lucid', time: Date.now(), status: 'pending',
    nonce: Number(nonce), tx, replaces: prep.replaces ?? null, mode: prep.mode ?? null });
  await store.set('activity', activity.slice(0, 100));
  return hash;
}

// ---------- last answers, for optimistic views ----------
// Pages show the last balances, activity or permissions of this account and network at once, then the fresh ones.
const cacheKey = (type, s) => `cache:${type}:${s.chainId}:${s.address?.toLowerCase()}`;
const remember = async (type, s, value) => { await store.set(cacheKey(type, s), { at: Date.now(), value }); return value; };

// ---------- verified balances ----------
// Ask up to 10 public RPCs in parallel and keep the first 3 that answer: many public endpoints
// are dead or rate-limited (HTTP 403/429), which says nothing about the balance itself.
async function readings(net, read) {
  const all = [];
  // The third good answer ends the wait: a dead node would hold the screen for its whole timeout.
  await new Promise((done) => {
    const urls = net.rpcs.slice(0, 10);
    if (!urls.length) done();
    urls.forEach(async (url) => {
      const source = new URL(url).host;
      try {
        const [block, value] = await Promise.all([rpcAt(url, 'eth_blockNumber', [], 6000), read(url)]);
        all.push({ source, block: Number(block), value });
      } catch (e) {
        all.push({ source, error: e.message });
      }
      if (all.length === urls.length || all.filter((r) => !r.error).length === 3) done();
    });
  });
  const ok = all.filter((r) => !r.error).slice(0, 3);
  // Failures only matter when fewer than 3 sources answered.
  return ok.length >= 3 ? ok : [...ok, ...all.filter((r) => r.error).slice(0, 3 - ok.length)];
}

async function balances() {
  await ready;
  const s = await current();
  detectTokens(s).catch(() => {}); // a token found now shows on the next pulse; a failure is retried on the next view
  let tokens = (await store.get('tokens', {}))[s.chainId] ?? [];
  const verdict = (rs, symbol, decimals) => {
    const v = JSON.parse(core.verify_balance(JSON.stringify(rs), symbol, decimals));
    const big = (x) => (x == null || x === '0x' ? null : BigInt(x));
    const fmt = (x) => (big(x) == null ? null : core.format_units(big(x).toString(), decimals));
    // Per-source readings let the UI show which sources agree, and at which block.
    const sources = rs.map((r) => ({ source: r.source, block: r.block ?? null, display: fmt(r.value), agrees: big(r.value) != null && v.value != null && big(r.value) === BigInt(v.value) }));
    return { ...v, display: fmt(v.value), sources };
  };
  const native = readings(s.net, (url) => rpcAt(url, 'eth_getBalance', [s.address, 'latest'], 6000));
  // Unverified tokens can be many (airdrops): one batched reading for all, so they do not use up the nodes' rate limits.
  const balanceCall = (t) => ['eth_call', [{ to: t.address, data: SEL.balanceOf + pad(s.address) }, 'latest']];
  const loose = tokens.filter((t) => t.unverified);
  const sure = new Map(tokens.filter((t) => !t.unverified).map((t) => [t, readings(s.net, (url) => rpcAt(url, ...balanceCall(t), 6000))]));
  const batch = await rpcBatch(s.chainId, loose.map(balanceCall)).catch(() => []);
  // Empty answer = no contract there: v0.4 could list a token of the network selected before. It does not belong here.
  const strays = new Set(loose.filter((t, i) => t.auto && batch[i] === '0x').map((t) => t.address));
  if (strays.size) {
    await edit('tokens', (all) => { all[s.chainId] = (all[s.chainId] ?? []).filter((t) => !(t.unverified && strays.has(t.address))); });
    tokens = tokens.filter((t) => !strays.has(t.address));
  }
  const toks = tokens.map(async (t) => {
    const raw = t.unverified ? batch[loose.indexOf(t)] : null;
    const rs = !t.unverified ? await sure.get(t)
      : [/^0x[0-9a-f]{1,64}$/i.test(raw ?? '') ? { source: 'RPC', value: raw } : { source: 'RPC', error: 'no answer' }];
    return { ...t, ...verdict(rs, t.symbol, t.decimals) };
  });
  return remember('balances', s, { native: { symbol: s.net.symbol, ...verdict(await native, s.net.symbol, s.net.decimals) }, tokens: await Promise.all(toks) });
}

/** A light reading the open assets screen compares with what it shows, so a deposit appears without a reload. */
async function pulse() {
  const s = await current();
  discoverTokens(s).catch(() => {}); // a token found now shows on the next pulse
  const tokens = (await store.get('tokens', {}))[s.chainId] ?? [];
  const native = ['eth_getBalance', [s.address, 'latest']];
  const raw = await rpcBatch(s.chainId, [native, ...tokens.map((t) => ['eth_call', [{ to: t.address, data: SEL.balanceOf + pad(s.address) }, 'latest']])])
    .catch(async () => [await rpc(s.chainId, ...native)]); // no node takes batches: the native coin alone
  return { chainId: s.chainId, address: s.address, native: raw[0], tokens: tokens.map((t, i) => ({ address: t.address, raw: raw[i + 1] ?? null })) };
}

// ---------- permissions center ----------
const TOPIC_APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
const TOPIC_APPROVAL_ALL = '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31';

// Logs from `from` to `head`: one call, else 5000-block chunks over at most the last 50k blocks.
// shortcut: public RPCs cap log ranges, so older history needs an indexer (phase 2)
async function getLogs(chainId, filter, head, from = 0) {
  try {
    return { from, logs: await rpc(chainId, 'eth_getLogs', [{ ...filter, fromBlock: hex(from), toBlock: hex(head) }], { anyNode: true }) };
  } catch {
    const STEP = 5000;
    const start = Math.max(from, head - 50_000);
    const logs = [];
    for (let b = start; b <= head; b += STEP) {
      logs.push(...(await rpc(chainId, 'eth_getLogs', [{ ...filter, fromBlock: hex(b), toBlock: hex(Math.min(head, b + STEP - 1)) }], { anyNode: true })));
    }
    return { from: start, logs };
  }
}

// Approval calls in this account's own transactions (Blockscout pages, fetched by the page like history):
// approve / increaseAllowance give ERC-20 allowances, setApprovalForAll gives a whole collection.
const APPROVE_CALLS = { '0x095ea7b3': 'erc20', '0x39509351': 'erc20', '0xa22cb465': 'nft' };
const PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
const approvalSource = async (s) => (await historySource(s)) && `${BLOCKSCOUT[s.chainId]}/api/v2/addresses/${s.address}/transactions?filter=from`;

async function scanPermissions(sent, source) {
  await ready;
  const s = await current();
  if (source !== (await approvalSource(s))) sent = null; // fetched for the network or account selected before
  const head = Number(await rpc(s.chainId, 'eth_blockNumber'));
  const filter = { topics: [[TOPIC_APPROVAL, TOPIC_APPROVAL_ALL], '0x' + pad(s.address)] };
  const { from, logs } = await getLogs(s.chainId, filter, head);
  const seen = new Map();
  for (const l of logs) {
    if (l.topics.length !== 3) continue; // 4 topics = ERC-721 single-token approval
    const kind = l.topics[0] === TOPIC_APPROVAL ? 'erc20' : 'nft';
    const spender = '0x' + l.topics[2].slice(26);
    seen.set(`${kind}|${l.address.toLowerCase()}|${spender}`, { kind, token: l.address, spender });
  }
  // Older approvals: every approval call this account ever sent (when the indexer is on for this network).
  const me = s.address.toLowerCase();
  const txs = (sent && (await approvalSource(s)) ? sent : []).flatMap((p) => p?.items ?? []);
  for (const tx of txs) {
    const input = String(tx.raw_input ?? '');
    const kind = APPROVE_CALLS[input.slice(0, 10).toLowerCase()];
    if (!kind || input.length < 74 || tx.from?.hash?.toLowerCase() !== me || !tx.to?.hash) continue;
    const spender = ('0x' + input.slice(34, 74)).toLowerCase();
    seen.set(`${kind}|${tx.to.hash.toLowerCase()}|${spender}`, { kind, token: tx.to.hash, spender });
  }
  // Permit2 allowances come from signatures, not calls: check it for every token in the list.
  for (const tk of (await store.get('tokens', {}))[s.chainId] ?? []) {
    seen.set(`erc20|${tk.address.toLowerCase()}|${PERMIT2}`, { kind: 'erc20', token: tk.address, spender: PERMIT2 });
  }
  const items = await Promise.all([...seen.values()].map(async (it) => {
    const call = (data) => rpc(s.chainId, 'eth_call', [{ to: it.token, data }, 'latest']).catch(() => '0x0');
    const info = await tokenInfo(s.chainId, it.token);
    if (it.kind === 'erc20') {
      const amount = BigInt(await call(SEL.allowance + pad(s.address) + pad(it.spender)) || '0x0');
      if (amount === 0n) return null;
      const unlimited = core.is_unlimited(amount.toString());
      return { ...it, symbol: info?.symbol ?? null, unlimited,
        amount: unlimited ? null : info ? core.format_units(amount.toString(), info.decimals) : amount.toString() };
    }
    const on = BigInt(await call(SEL.isApprovedForAll + pad(s.address) + pad(it.spender)) || '0x0') !== 0n;
    return on ? { ...it, symbol: info?.symbol ?? null, unlimited: true, amount: null } : null;
  }));
  return remember('permissions', s, { from, to: head, items: items.filter(Boolean), history: txs.length > 0 || !!sent });
}

// ---------- activity ----------
// Who receives the value: an ERC-20 transfer(to, amount) names it in the calldata, anything else in `to`.
const recipientOf = (tx) => (/^0xa9059cbb/i.test(tx?.data ?? '') && tx.data.length >= 138 ? `0x${tx.data.slice(34, 74)}` : tx?.to ?? '').toLowerCase();

const TOPIC_TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

// Incoming transfers of the tokens in the user's list (discoverTokens adds to it), found in Transfer logs over RPC (no API).
// shortcut: native coin received from outside leaves no log; finding it needs an indexer.
async function scanIncoming(s) {
  const tokens = (await store.get('tokens', {}))[s.chainId] ?? [];
  const key = `${s.chainId}:${s.address.toLowerCase()}`;
  const inbox = await store.get('inbox', {});
  const box = (inbox[key] ??= { block: null, tokens: '', items: [] });
  const list = tokens.map((tk) => tk.address.toLowerCase()).sort().join(',');
  if (!tokens.length) return box.items;
  const head = Number(await rpc(s.chainId, 'eth_blockNumber'));
  // A token added to the list is scanned from the start again.
  const from = box.tokens === list && box.block != null ? box.block + 1 : 0;
  if (from > head) return box.items;
  const { logs } = await getLogs(s.chainId, { address: tokens.map((tk) => tk.address), topics: [TOPIC_TRANSFER, null, '0x' + pad(s.address)] }, head, from);
  const times = new Map();
  for (const l of logs.filter((x) => x.topics.length === 3)) {
    if (box.items.some((i) => i.hash === l.transactionHash)) continue;
    const tk = tokens.find((x) => x.address.toLowerCase() === l.address.toLowerCase());
    if (!times.has(l.blockNumber)) {
      times.set(l.blockNumber, await rpc(s.chainId, 'eth_getBlockByNumber', [l.blockNumber, false]).then((b) => Number(b.timestamp) * 1000, () => Date.now()));
    }
    box.items.unshift({ hash: l.transactionHash, chainId: s.chainId, from: '0x' + l.topics[1].slice(26), to: s.address, kind: 'receive',
      token: tk.address, value: BigInt(l.data).toString(),
      amount: `${core.format_units(BigInt(l.data).toString(), tk.decimals)} ${tk.symbol}`, origin: null, time: times.get(l.blockNumber), status: 'success', scanned: true });
  }
  box.items = box.items.sort((a, b) => b.time - a.time).slice(0, 50);
  Object.assign(box, { block: head, tokens: list });
  await store.set('inbox', inbox);
  return box.items;
}

// ---------- history from Blockscout: a public explorer, no key; the user can turn it off ----------
// The RPC cannot list an address's transactions; an indexer can. Blockscout sees which address is asked about.
// A host outside *.blockscout.com must also be in the CSP of panel.html.
const BLOCKSCOUT = { 1: 'https://eth.blockscout.com', 10: 'https://explorer.optimism.io', 137: 'https://polygon.blockscout.com',
  324: 'https://zksync.blockscout.com', 8453: 'https://base.blockscout.com', 42161: 'https://arbitrum.blockscout.com',
  42220: 'https://celo.blockscout.com', 84532: 'https://base-sepolia.blockscout.com', 11155111: 'https://eth-sepolia.blockscout.com' };
// The page fetches (historySource gives the URLs): Cloudflare in front of some instances refuses requests
// from the extension's service worker but not from its pages. Parsing and filtering stay here.
const historyKey = (s) => `history:${s.chainId}:${s.address?.toLowerCase()}`;
async function historySource(s) {
  const base = BLOCKSCOUT[s.chainId];
  if (!base || !s.address || !(await store.get('useIndexer', true))) return null;
  return [`${base}/api/v2/addresses/${s.address}/transactions`, `${base}/api/v2/addresses/${s.address}/token-transfers?type=ERC-20`,
    `${base}/api/v2/addresses/${s.address}/token-balances`];
}

// shortcut: first page only (the latest 50 transactions and 50 token transfers); older ones need paging
async function indexed(s, [txs, transfers, held]) {
  const me = s.address.toLowerCase();
  const explorer = s.net.explorer ?? null;
  const items = new Map();
  for (const x of txs.items ?? []) {
    const from = x.from?.hash ?? '';
    const incoming = from.toLowerCase() !== me;
    const value = BigInt(x.value ?? 0);
    const amount = value > 0n ? `${core.format_units(value.toString(), s.net.decimals)} ${s.net.symbol}` : null;
    if (incoming && !amount) continue; // someone else's call that names this address: nothing came in
    const to = x.to?.hash ?? null;
    const title = !to ? tr('intent.deploy.title') : amount ? tr('intent.send.title', { amount }) : tr('intent.contractCall.title');
    items.set(x.hash, { hash: x.hash, chainId: s.chainId, from, to, incoming, amount, kind: incoming ? 'receive' : 'send', title,
      summary: !amount && to && x.method ? tr('activity.calledFunction', { method: x.method, contract: to }) : null,
      time: Date.parse(x.timestamp), status: x.status === 'ok' ? 'success' : x.status === 'error' ? 'failed' : 'pending', explorer, indexed: true });
  }
  const addressOf = (tk) => (tk?.address_hash ?? tk?.address ?? '').toLowerCase();
  // A contract can log a transfer "from" anyone (address poisoning): an outgoing one counts if this account sent the transaction.
  const real = (x) => x.to?.hash?.toLowerCase() === me || items.get(x.transaction_hash)?.incoming === false;
  const moved = (transfers.items ?? []).filter((x) => BigInt(x.total?.value ?? 0) > 0n && real(x)).map((x) => x.token);
  const owned = (Array.isArray(held) ? held : []).filter((x) => x.token?.type === 'ERC-20' && BigInt(x.value ?? 0) > 0n).map((x) => x.token);
  await addFoundTokens(s.chainId, [...moved, ...owned].filter((tk) => tk && tk.reputation !== 'scam')
    .slice(0, 100).map((tk) => ({ address: addressOf(tk), symbol: tk.symbol, decimals: tk.decimals }))).catch(() => {});
  const mine = (await store.get('tokens', {}))[s.chainId] ?? [];
  const loose = new Set(mine.filter((t) => t.unverified).map((t) => t.address.toLowerCase()));
  const listed = new Set([...mine.map((t) => t.address), ...(await knownTokens(s.chainId)).map(([a]) => a)].map((a) => a.toLowerCase()));
  for (const x of transfers.items ?? []) {
    const tk = x.token ?? {};
    const unverified = loose.has(addressOf(tk));
    if (tk.reputation === 'scam' || !listed.has(addressOf(tk)) || (unverified && !real(x))) continue;
    const raw = BigInt(x.total?.value ?? 0);
    if (raw === 0n) continue; // zero-value transfers are address-poisoning bait
    const prev = items.get(x.transaction_hash);
    if (prev?.token) continue; // shortcut: one transfer per transaction (a swap shows only one side)
    const from = x.from?.hash ?? '', to = x.to?.hash ?? '';
    const incoming = to.toLowerCase() === me && from.toLowerCase() !== me;
    const amount = `${core.format_units(raw.toString(), Number(x.total?.decimals ?? tk.decimals ?? 18))} ${tk.symbol ?? '?'}`;
    // The token transfer says more than the call that carried it.
    items.set(x.transaction_hash, { status: 'success', ...prev, hash: x.transaction_hash, chainId: s.chainId, from: prev?.from ?? from, to,
      incoming, amount, kind: incoming ? 'receive' : 'send', title: tr('intent.send.title', { amount }), summary: null,
      time: Date.parse(x.timestamp), explorer, indexed: true, token: true, unverified });
  }
  const list = [...items.values()];
  await sess.set(historyKey(s), list);
  return list;
}

// The selected account's view on the selected network: what it sent or signed, transfers to it from this
// wallet's other accounts, and incoming token transfers found on chain.
/** `history`: the raw answers of `from`, the first URL of historySource(). */
async function activity(history, from) {
  const s = await current();
  const me = s.address?.toLowerCase();
  if (!me) return [];
  const own = (await activityLog()).filter((a) => a.chainId === s.chainId)
    .map((a) => ({ ...a, incoming: a.from.toLowerCase() !== me }))
    .filter((a) => !a.incoming || (a.kind !== 'sign' && recipientOf(a.tx) === me && a.mode !== 'cancel' && ['pending', 'success'].includes(a.status)));
  // Where the indexer answers, it covers incoming transfers too: the slow RPC log scan is skipped.
  const source = await historySource(s);
  // The user may have switched network or account while the page fetched: another network's history is not shown here.
  const fromIndexer = !source ? null : history?.some(Boolean) && from === source[0] ? indexed(s, history.map((x) => x ?? {})) : sess.get(historyKey(s));
  const [found, idx] = await Promise.all([source ? [] : scanIncoming(s).catch(() => []), Promise.resolve(fromIndexer).then((x) => x ?? [], () => [])]);
  const explorer = s.net.explorer ?? null;
  const loose = new Set(((await store.get('tokens', {}))[s.chainId] ?? []).filter((t) => t.unverified).map((t) => t.address));
  const merged = [...own, ...found.map((f) => ({ ...f, incoming: true, explorer, unverified: loose.has(f.token) })), ...idx];
  const seen = new Set();
  // The first entry per hash wins: what this wallet logged, then the RPC scan, then the indexer.
  return remember('activity', s, merged.filter((a) => !a.hash || (!seen.has(a.hash) && seen.add(a.hash))).sort((a, b) => b.time - a.time));
}

async function activityLog() {
  const nets = await networks();
  // shortcut: incoming entries from scans live in `inbox`, this log holds what this wallet sent or signed
  const list = await store.get('activity', []);
  let changed = false;
  await Promise.all(list.filter((a) => a.status === 'pending' || a.status === 'replaced').map(async (a) => {
    const r = await rpc(a.chainId, 'eth_getTransactionReceipt', [a.hash]).catch(() => null);
    if (r) {
      const was = a.status;
      a.status = r.status === '0x1' ? 'success' : 'failed';
      changed = true;
      if (was === 'pending') notifyUser(`tx:${a.hash}`, tr(a.status === 'success' ? 'notify.confirmed' : 'notify.failed'), [a.title, nets.find((n) => n.id === a.chainId)?.name].filter(Boolean).join(' · '));
    } else if (a.status === 'pending' && a.nonce != null) {
      // Its nonce is used and it has no receipt: another transaction (a replacement) took the slot.
      const used = await rpc(a.chainId, 'eth_getTransactionCount', [a.from, 'latest']).then(Number, () => -1);
      if (used > a.nonce) { a.status = 'dropped'; changed = true; }
    }
  }));
  if (changed) await store.set('activity', list);
  return list.map((a) => ({ ...a, explorer: nets.find((n) => n.id === a.chainId)?.explorer ?? null }));
}

// ---------- alerts: polled every minute while the browser runs, wallet locked or not; the user can turn them off ----------
// Addresses are not secret in storage, so this needs no unlock. The RPC nodes already see these addresses.
const WATCH_ACCOUNTS = 10; // shortcut: polls the first 10 accounts on the selected network only; add more networks if asked
api.alarms.get('watch').then((a) => a ?? api.alarms.create('watch', { periodInMinutes: 1 }));
api.alarms.onAlarm.addListener((a) => a.name === 'watch' && watch().catch((e) => console.warn('watch', e)));
api.notifications?.onClicked.addListener((id) => {
  api.notifications.clear(id);
  api.windows.create({ url: api.runtime.getURL('panel.html?popup'), type: 'popup', width: 400, height: 680 });
});

async function updateBadge() {
  const items = await store.get('notifications', []);
  const count = items.filter((n) => !n.read).length;
  api.action.setBadgeText({ text: count > 0 ? String(count) : '' });
  api.action.setBadgeBackgroundColor({ color: '#E85D2A' });
}

async function notifyUser(id, title, message) {
  const items = await store.get('notifications', []);
  items.push({ id, title, message, time: Date.now(), read: false });
  await store.set('notifications', items.slice(-200));
  updateBadge();
  if (!api.notifications || !(await store.get('notify', true))) return;
  api.notifications.create(`${id}:${Date.now()}`, { type: 'basic', iconUrl: api.runtime.getURL('icon-128.png'), title, message });
}

async function watch() {
  await ready;
  await recordPortfolio().catch((e) => console.warn('portfolio', e));
  const notify = await store.get('notify', true);
  const s = await current();
  const log = await activityLog(); // also alerts when something this wallet sent is confirmed or fails
  const accounts = s.accounts.slice(0, WATCH_ACCOUNTS);
  const inbox = await store.get('inbox', {});
  const before = (a) => new Set((inbox[`${s.chainId}:${a.address.toLowerCase()}`]?.items ?? []).map((x) => x.hash));
  const seen = new Map(accounts.map((a) => [a.address, before(a)]));
  if (notify) await watchBalances(s, accounts, log);
  await discoverTokens(s).catch(() => {}); // tried again on the next check
  // Requests are reconciled even with notifications off. A payment that settles one says so once, as "request paid".
  const settled = await watchRequests();
  if (!notify || !((await store.get('tokens', {}))[s.chainId] ?? []).length) return;
  // An unverified token shows in the list but raises no alert: its name is the sender's text, often a lure.
  const loose = new Set(((await store.get('tokens', {}))[s.chainId] ?? []).filter((t) => t.unverified).map((t) => t.address));
  // Tokens of the user's list, from Transfer logs. Only recent ones: a token added to the list is scanned from the start.
  for (const a of accounts) {
    const items = await scanIncoming({ chainId: s.chainId, address: a.address }).catch(() => []);
    for (const x of items.filter((y) => !seen.get(a.address).has(y.hash) && !settled.has(y.hash) && !loose.has(y.token) && y.time > Date.now() - 10 * 60000)) {
      notifyUser(`token:${x.hash}`, tr('notify.received', { amount: x.amount, account: accountName(a) }), tr('notify.receivedText', { network: s.net.name }));
    }
  }
}

const accountName = (a) => a.name ?? `${a.address.slice(0, 6)}…${a.address.slice(-4)}`;

async function watchBalances(s, accounts, log) {
  if (!accounts.length) return;
  const balances = await store.get('watchBalances', {});
  const now = await rpcBatch(s.chainId, accounts.map((a) => ['eth_getBalance', [a.address, 'latest']])).catch(() => []);
  accounts.forEach((a, i) => {
    const key = `${s.chainId}:${a.address.toLowerCase()}`;
    const prev = balances[key];
    if (now[i] == null) return;
    const after = BigInt(now[i]).toString();
    balances[key] = { wei: after, at: Date.now() };
    if (!prev) return; // first reading: nothing to compare with
    const sent = log.some((x) => x.chainId === s.chainId && x.from.toLowerCase() === a.address.toLowerCase() && x.kind !== 'sign'
      && (x.status === 'pending' || x.time >= prev.at - 120000));
    const found = core.balance_alert(prev.wei, after, sent, !a.watch);
    if (!found) return;
    const { kind, amount } = JSON.parse(found);
    const value = `${core.format_units(amount, s.net.decimals)} ${s.net.symbol}`;
    notifyUser(`${kind}:${key}`, tr(`notify.${kind}`, { amount: value, account: accountName(a) }), tr(`notify.${kind}Text`, { network: s.net.name }));
  });
  await store.set('watchBalances', balances);
}

// ---------- payment requests, Pix style: one address; each request found by an ERC-8021 reference, its exact amount, or the
// code in its amount (core: payment.rs, docs/PAYMENTS.md) ----------
// Requests are in tokens with a stable value: a Pix-style charge is a fixed price, and the native coin's value moves.
const STABLE = /^(USDC|USDC\.E|USDT|DAI|USDS|PYUSD|TUSD|EURC|BRLA|BRZ)$/i;
const REQUEST_DAYS = 30; // shortcut: requests older than this are no longer reconciled on their own
const REQUEST_HOURS = [1, 24, 168];
const REQUEST_KEEP = 5000; // shortcut: storage.local keeps the newest 5,000 requests; export or archive them if a shop needs more
const unpaid = (r) => r.status === 'open' || r.status === 'expired';
const references = new Map(); // tx hash -> payment reference in its calldata ('' for none); a transaction never changes

/** The ERC-8021 payment reference a transaction carries, read once per hash. */
async function referenceOf(chainId, hash) {
  if (!references.has(hash)) {
    const tx = await rpc(chainId, 'eth_getTransactionByHash', [hash]).catch(() => null);
    if (!tx) return ''; // not cached: ask again next time
    references.set(hash, core.payment_reference(tx.input ?? tx.data ?? '0x'));
  }
  return references.get(hash);
}

/** Reconciles recent requests with the payments found for their addresses. Returns every hash that settled a request. */
async function watchRequests() {
  const list = await store.get('requests', []);
  const now = Date.now();
  let changed = false;
  for (const r of list) if (r.status === 'open' && now > r.expires) { r.status = 'expired'; changed = true; }
  const recent = list.filter((r) => now - r.created < REQUEST_DAYS * 86400000);
  const used = new Set(list.map((r) => r.payment?.hash).filter(Boolean));
  const dismissed = new Set(await store.get('dismissedPayments', []));
  const unmatched = [];
  const groups = new Map();
  for (const r of recent) {
    const key = `${r.chainId}:${r.to.toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  for (const rs of groups.values()) {
    if (!rs.some(unpaid) && !unmatchedSince(rs)) continue;
    const items = await scanIncoming({ chainId: rs[0].chainId, address: rs[0].to }).catch(() => []);
    const fresh = items.filter((x) => x.value && x.token && !used.has(x.hash) && !dismissed.has(x.hash));
    const payments = await Promise.all(fresh.map(async (x) => ({ hash: x.hash, chainId: x.chainId, token: x.token, to: x.to, value: x.value, time: x.time,
      reference: (await referenceOf(x.chainId, x.hash)) || null })));
    const res = JSON.parse(core.reconcile_payments(
      JSON.stringify(rs.map((r) => ({ id: r.id, chainId: r.chainId, token: r.token, decimals: r.decimals, to: r.to, amount: r.amount, tier: r.tier ?? 4,
        created: r.created, expires: r.expires, settled: !unpaid(r) }))),
      JSON.stringify(payments)));
    for (const p of res.paid) {
      const r = list.find((x) => x.id === p.id);
      const x = items.find((i) => i.hash === p.hash);
      const fee = p.fee ? `${core.format_units(BigInt(p.fee).toString(), r.decimals)} ${r.symbol}` : null;
      Object.assign(r, { status: p.late ? 'late' : 'paid',
        payment: { hash: x.hash, from: x.from, time: x.time, value: x.value, amount: x.amount, by: p.by, exact: p.exact, fee } });
      used.add(x.hash);
      changed = true;
      notifyUser(`paid:${r.id}`, tr('request.paidTitle', { amount: r.display }), r.note || `#${r.id}`);
    }
    for (const h of res.unmatched) {
      const x = items.find((i) => i.hash === h);
      unmatched.push({ hash: x.hash, chainId: x.chainId, token: x.token, to: x.to, from: x.from, value: x.value, time: x.time, amount: x.amount });
    }
  }
  if (changed) await store.set('requests', list);
  await store.set('unmatchedPayments', unmatched);
  return used;
}
// A group whose requests are all settled still reports wrong-amount payments for a day after the last one was made.
const unmatchedSince = (rs) => Date.now() - Math.max(...rs.map((r) => r.created)) < 86400000;

async function requestAssets(s) {
  const listed = (await store.get('tokens', {}))[s.chainId] ?? [];
  const known = (await knownTokens(s.chainId)).filter(([, symbol]) => STABLE.test(symbol))
    .map(([address, symbol, decimals]) => ({ address, symbol, decimals }));
  const out = [];
  for (const t of [...listed.filter((x) => !x.unverified && STABLE.test(x.symbol)), ...known]) {
    if (!out.some((o) => o.address.toLowerCase() === t.address.toLowerCase())) out.push({ address: t.address, symbol: t.symbol, decimals: t.decimals });
  }
  return out;
}

const withUri = (r) => ({ ...r, uri: core.payment_uri(BigInt(r.chainId), r.token, r.to, r.amount, r.id) });

// ---------- prices: approximate USD from the public DefiLlama API (no key) ----------
// Only mainnets: a testnet or local coin has no market price. The API sees which tokens are asked, not the address.
const LLAMA_CHAIN = { 1: 'ethereum', 10: 'optimism', 56: 'bsc', 100: 'xdai', 137: 'polygon', 146: 'sonic', 250: 'fantom', 324: 'era',
  5000: 'mantle', 8453: 'base', 42161: 'arbitrum', 42220: 'celo', 43114: 'avax', 59144: 'linea', 81457: 'blast', 534352: 'scroll' };
const NATIVE_PRICE_ID = { ETH: 'ethereum', BNB: 'binancecoin', POL: 'polygon-ecosystem-token', MATIC: 'polygon-ecosystem-token', XDAI: 'xdai',
  AVAX: 'avalanche-2', FTM: 'fantom', MNT: 'mantle', CELO: 'celo', S: 'sonic-3' };
let priceCache = { key: '', at: 0, data: null };

async function prices() {
  if (!(await store.get('showPrices', true))) return null;
  const s = await current();
  const slug = LLAMA_CHAIN[s.chainId];
  if (!slug || s.net.testnet || s.net.local) return null;
  const tokens = ((await store.get('tokens', {}))[s.chainId] ?? []).filter((tk) => !tk.unverified); // a spam token's price is easily faked
  const nativeId = NATIVE_PRICE_ID[s.net.symbol.toUpperCase()];
  const nativeKey = nativeId && `coingecko:${nativeId}`;
  const keys = [nativeKey, ...tokens.map((tk) => `${slug}:${tk.address.toLowerCase()}`)].filter(Boolean);
  if (!keys.length) return null;
  const key = keys.join(',');
  if (priceCache.key !== key || Date.now() - priceCache.at > 60_000) {
    const r = await fetch(`https://coins.llama.fi/prices/current/${key}`, { signal: AbortSignal.timeout(8000) }).then((x) => x.json()).catch(() => null);
    if (!r?.coins) return null;
    priceCache = { key, at: Date.now(), data: r.coins };
  }
  const c = priceCache.data;
  return remember('prices', s, { native: c[nativeKey]?.price ?? null, tokens: Object.fromEntries(tokens.map((tk) => [tk.address, c[`${slug}:${tk.address.toLowerCase()}`]?.price ?? null])) });
}

/** The selected account's value in dollars on every network with prices: `{ usd, missing: [network names] }`, or null. */
// shortcut: native coins and known tokens only, one node each; a network that does not answer is named, not guessed.
async function totalAll() {
  await ready;
  if (!(await store.get('showPrices', true))) return null;
  const { address } = await current();
  const all = { chainId: 'all', address };
  const old = await store.get(cacheKey('total', all));
  if (old && Date.now() - old.at < 120_000) return old.value;
  const nets = (await networks()).filter((n) => LLAMA_CHAIN[n.id] && !n.testnet && !n.local);
  const missing = [];
  const held = (await Promise.all(nets.map(async (net) => {
    const s = { chainId: net.id, net, address };
    try {
      await detectTokens(s);
      const tokens = ((await store.get('tokens', {}))[net.id] ?? []).filter((t) => !t.unverified);
      const [native, raw] = await Promise.all([rpc(net.id, 'eth_getBalance', [address, 'latest'], { anyNode: true }),
        tokenBalances(net.id, address, tokens.map((t) => t.address))]);
      return [{ key: llamaKey(s, 'native'), raw: native, decimals: net.decimals }, ...tokens.map((t, i) => ({ key: llamaKey(s, t.address), raw: raw[i], decimals: t.decimals }))]
        .filter((x) => x.key && x.raw && BigInt(x.raw) > 0n);
    } catch { missing.push(net.name); return []; }
  }))).flat();
  const keys = [...new Set(held.map((x) => x.key))];
  const coins = {};
  for (let i = 0; i < keys.length; i += 80) { // the keys go in the URL
    const r = await fetch(`https://coins.llama.fi/prices/current/${keys.slice(i, i + 80).join(',')}`, { signal: AbortSignal.timeout(8000) }).then((x) => x.json()).catch(() => null);
    if (!r?.coins) return old?.value ?? null;
    Object.assign(coins, r.coins);
  }
  const usd = held.reduce((sum, x) => sum + Number(core.format_units(BigInt(x.raw).toString(), x.decimals)) * (coins[x.key]?.price ?? 0), 0);
  return remember('total', all, { usd, missing });
}

// ---------- portfolio: the selected account's USD value, recorded at most once an hour (core: portfolio.rs) ----------
// shortcut: only the selected account on the selected chain is recorded; record every watched account if users ask.
const PORTFOLIO_EVERY = 3_600_000;
const portfolioKey = (s) => `${s.chainId}:${s.address.toLowerCase()}`;

// DefiLlama coin id of the native coin or a token of the selected chain, or null.
function llamaKey(s, token) {
  if (s.net.testnet || s.net.local) return null;
  const nativeId = NATIVE_PRICE_ID[s.net.symbol.toUpperCase()];
  if (token === 'native') return nativeId ? `coingecko:${nativeId}` : null;
  return LLAMA_CHAIN[s.chainId] ? `${LLAMA_CHAIN[s.chainId]}:${token.toLowerCase()}` : null;
}

/** What the selected account holds now, of the coins with a price: `[{ key, amount, price }]`, or null if a reading failed. */
async function holdings(s) {
  const px = await prices().catch(() => null);
  if (px?.native == null) return null;
  const tokens = ((await store.get('tokens', {}))[s.chainId] ?? []).filter((tk) => px.tokens[tk.address] != null);
  const raw = await rpcBatch(s.chainId, [['eth_getBalance', [s.address, 'latest']],
    ...tokens.map((tk) => ['eth_call', [{ to: tk.address, data: SEL.balanceOf + pad(s.address) }, 'latest']])]).catch(() => []);
  // A missing reading would show as a dip: no value rather than a wrong one.
  if (raw.length !== tokens.length + 1 || raw.some((v) => v == null)) return null;
  const units = (v, decimals) => Number(core.format_units(BigInt(v === '0x' ? 0 : v).toString(), decimals));
  return [{ key: llamaKey(s, 'native'), amount: units(raw[0], s.net.decimals), price: px.native },
    ...tokens.map((tk, i) => ({ key: llamaKey(s, tk.address), amount: units(raw[i + 1], tk.decimals), price: px.tokens[tk.address] }))];
}

async function recordPortfolio() {
  await ready;
  const s = await current();
  if (!s.address) return;
  const all = await store.get('portfolio', {});
  const points = all[portfolioKey(s)] ?? [];
  if (Date.now() - (points.at(-1)?.[0] ?? 0) < PORTFOLIO_EVERY) return;
  const held = await holdings(s);
  if (!held) return;
  points.push([Date.now(), Math.round(held.reduce((sum, x) => sum + x.amount * x.price, 0) * 100) / 100]);
  all[portfolioKey(s)] = JSON.parse(core.portfolio_compact(JSON.stringify(points), Date.now()));
  await store.set('portfolio', all);
}

// Range → DefiLlama chart query: how far back, how many points, how far apart.
const CHART_RANGES = { '1d': [1, 25, '1h'], '1w': [7, 29, '6h'], '1m': [30, 31, '1d'], '1y': [365, 53, '1w'] };

/** Past prices of several coins in one request: `{ key: { symbol, points: [[ms, usd], ...] } }`, or null. */
async function llamaChart(keys, range) {
  if (!keys.length || !(await store.get('showPrices', true))) return null;
  const [days, span, period] = CHART_RANGES[range] ?? CHART_RANGES['1w'];
  const start = Math.floor(Date.now() / 1000) - days * 86400;
  const r = await fetch(`https://coins.llama.fi/chart/${keys.join(',')}?start=${start}&span=${span}&period=${period}`, { signal: AbortSignal.timeout(8000) })
    .then((x) => x.json()).catch(() => null);
  if (!r?.coins) return null;
  return Object.fromEntries(Object.entries(r.coins).map(([k, c]) => [k, { symbol: c.symbol, points: c.prices.map((p) => [p.timestamp * 1000, p.price]) }]));
}

async function priceChart({ token, range }) {
  const key = llamaKey(await current(), token);
  return key ? ((await llamaChart([key], range)) ?? {})[key] ?? null : null;
}

/**
 * The account's value over `range`: the recorded points, and before the first of them an estimate (today's holdings
 * at past prices) so a new wallet has a line on day one. `estimatedUntil`: where the estimate ends, or null.
 */
async function valueHistory({ range }) {
  await recordPortfolio().catch(() => {});
  const s = await current();
  const since = Date.now() - (CHART_RANGES[range] ?? CHART_RANGES['1w'])[0] * 86_400_000;
  const recorded = ((await store.get('portfolio', {}))[portfolioKey(s)] ?? []).filter((p) => p[0] >= since);
  const firstRecorded = recorded[0]?.[0] ?? Date.now();
  const held = firstRecorded - since > PORTFOLIO_EVERY ? await holdings(s) : null;
  const past = held && (await llamaChart(held.map((x) => x.key), range));
  const grid = past?.[held[0].key]?.points.filter((p) => p[0] < firstRecorded) ?? [];
  // A coin's price at the i-th step of the grid; its own series has the same steps, else its last known price.
  const priceAt = (x, i) => past[x.key]?.points[i]?.[1] ?? x.price;
  const estimate = grid.map(([t], i) => [t, Math.round(held.reduce((sum, x) => sum + x.amount * priceAt(x, i), 0) * 100) / 100]);
  const out = { points: [...estimate, ...recorded], estimatedUntil: estimate.length ? firstRecorded : null };
  return range === '1w' ? remember('week', s, out) : out; // the assets screen's chart
}

// ---------- phishing sites (MetaMask's public eth-phishing-detect list, bundled) ----------
// Navigation to a listed domain is redirected to blocked.html by the browser itself (declarativeNetRequest
// dynamic rules, installed once): the background is not woken on every page. The regex substitution keeps the
// original URL in the hash, so the warning page can name it and continue if the user insists.
const PHISH_CHUNK = 10_000;
const phishFile = (f) => fetch(api.runtime.getURL(f)).then((r) => (r.ok ? r.text() : ''));
async function installPhishingRules() {
  const dnr = api.declarativeNetRequest;
  if (!dnr) return;
  const [lines, config] = await Promise.all([phishFile('phishing.txt'), phishFile('phishing.json')]);
  if (!lines) return;
  const domains = lines.split('\n').filter(Boolean);
  const allow = JSON.parse(config || '{}').allow ?? [];
  const old = (await dnr.getDynamicRules()).map((r) => r.id);
  const addRules = [];
  for (let i = 0; i < domains.length; i += PHISH_CHUNK) {
    addRules.push({ id: addRules.length + 1, priority: 1,
      action: { type: 'redirect', redirect: { regexSubstitution: `${EXT_ORIGIN}blocked.html#\\0` } },
      condition: { regexFilter: '^https?://.*', requestDomains: domains.slice(i, i + PHISH_CHUNK), excludedRequestDomains: allow, resourceTypes: ['main_frame'] } });
  }
  await dnr.updateDynamicRules({ removeRuleIds: old, addRules });
}
api.runtime.onInstalled.addListener(() => installPhishingRules().catch((e) => console.error('phishing rules', e)));
ready.then(() => updateBadge()).catch(() => {});
// Older versions added the system tokens that mirror the native coin, which counted it twice. Drop them, and the value history recorded with the double count.
ready.then(async () => {
  const tokens = await store.get('tokens', {});
  const hit = Object.keys(tokens).filter((c) => tokens[c].some((tk) => SYSTEM_TOKEN.test(tk.address)));
  if (!hit.length) return;
  for (const c of hit) tokens[c] = tokens[c].filter((tk) => !SYSTEM_TOKEN.test(tk.address));
  const history = await store.get('portfolio', {});
  for (const k of Object.keys(history)) if (hit.includes(k.split(':')[0])) delete history[k];
  await Promise.all([store.set('tokens', tokens), store.set('portfolio', history)]);
}).catch((e) => console.warn('system tokens', e));

let phishLoaded = null;
// Verdict for a site that asks something of the wallet (shown in the approval window).
async function checkSite(origin) {
  await ready;
  phishLoaded ??= Promise.all([phishFile('phishing.txt'), phishFile('phishing.json')]).then(([l, c]) => l && core.load_phishing(l, c));
  await phishLoaded;
  return JSON.parse(core.check_site(new URL(origin).hostname));
}

// ---------- dApp approvals ----------
const pending = new Map();

// One approval window at a time: further requests wait in line, and a site can queue at most 3, so a page
// cannot flood the screen with windows. A second connect request from a site shares the first one's answer.
const MAX_WAITING_PER_SITE = 3;
async function ask(kind, origin, payload) {
  const mine = [...pending.values()].filter((p) => p.origin === origin);
  const sameConnect = kind === 'connect' && mine.find((p) => p.kind === 'connect');
  if (sameConnect) return sameConnect.done;
  if (mine.length >= MAX_WAITING_PER_SITE) throw rpcError(-32002, 'Lucid already has requests from this site waiting. Answer them first.');
  const id = crypto.randomUUID();
  const p = { kind, origin, payload, windowId: null };
  p.done = new Promise((resolve, reject) => Object.assign(p, { resolve, reject }));
  pending.set(id, p);
  p.done.catch(() => {}).finally(() => showNextApproval());
  showNextApproval();
  return p.done;
}

async function showNextApproval() {
  if ([...pending.values()].some((p) => p.windowId != null)) return; // one is on screen
  const next = [...pending.entries()].find(([, p]) => p.windowId == null);
  if (!next) return;
  const [id, p] = next;
  p.windowId = 'opening';
  const win = await api.windows.create({ url: api.runtime.getURL(`confirm.html#${id}`), type: 'popup', width: 440, height: 720 });
  if (pending.has(id)) p.windowId = win.id;
  else api.windows.remove(win.id).catch(() => {});
}

api.windows.onRemoved.addListener((wid) => {
  for (const [id, p] of pending) {
    if (p.windowId === wid) {
      pending.delete(id);
      p.reject(rpcError(4001, 'User rejected the request.'));
    }
  }
});

async function approvalView(p) {
  const s = await current();
  const host = new URL(p.origin).host;
  switch (p.kind) {
    case 'connect': return { address: s.address, network: s.net.name };
    case 'tx': {
      p.prep ??= await prepareTx(s.chainId, s.address, p.payload.tx);
      return { ...p.prep, network: s.net.name, symbol: s.net.symbol };
    }
    case 'message': return { intent: JSON.parse(core.describe_message(p.payload.message.replace(/^0x/, ''), host)) };
    case 'typed': return { intent: JSON.parse(core.describe_typed_data(p.payload.data)) };
    case 'addChain': return { chain: p.payload };
    case 'switchChain': return { from: s.net.name, to: (await network(p.payload.chainId))?.name ?? `#${p.payload.chainId}` };
  }
}

// A signature leaves no trace on chain until someone uses it, so the wallet keeps its own record.
async function logSignature(s, p, intent) {
  const log = await store.get('activity', []);
  log.unshift({ id: crypto.randomUUID(), hash: null, chainId: s.chainId, from: s.address, kind: 'sign', signKind: intent.kind, risk: intent.risk,
    title: intent.title, summary: intent.summary, text: intent.text?.slice(0, 2000) ?? null, details: intent.details,
    origin: new URL(p.origin).host, time: Date.now(), status: 'signed' });
  await store.set('activity', log.slice(0, 100));
}

async function approve(p, hw = null) {
  const s = await current();
  if (hw && !s.account?.ledger) throw new Error(tr('hw.useDevice'));
  switch (p.kind) {
    case 'connect': {
      const c = await store.get('connected', {});
      c[p.origin] = { since: Date.now() };
      await store.set('connected', c);
      return [s.address];
    }
    case 'tx': return sendPrepared(p.prep, p.origin, hw);
    case 'message': {
      const msg = p.payload.message.replace(/^0x/, '');
      const sig = hw ? core.assemble_message_signature(msg, s.address, hw.v, hw.r, hw.s) : core.personal_sign(...(await signerOf(s.account)), msg);
      await logSignature(s, p, JSON.parse(core.describe_message(p.payload.message.replace(/^0x/, ''), new URL(p.origin).host)));
      return sig;
    }
    case 'typed': {
      const sig = hw ? core.assemble_typed_signature(p.payload.data, BigInt(s.chainId), s.address, hw.v, hw.r, hw.s)
        : core.sign_typed_data(...(await signerOf(s.account)), p.payload.data, BigInt(s.chainId));
      await logSignature(s, p, JSON.parse(core.describe_typed_data(p.payload.data)));
      return sig;
    }
    case 'switchChain': return switchChain(p.payload.chainId).then(() => null);
    case 'addChain': {
      const c = p.payload;
      const net = {
        id: Number(c.chainId), name: c.chainName, symbol: c.nativeCurrency?.symbol ?? 'ETH', decimals: c.nativeCurrency?.decimals ?? 18,
        rpcs: (c.rpcUrls ?? []).filter((u) => /^https:\/\//.test(u)), explorer: c.blockExplorerUrls?.[0] ?? null, custom: true,
      };
      if (!net.rpcs.length) throw rpcError(-32602, tr('bg.needRpc'));
      const custom = (await store.get('customNetworks', [])).filter((n) => n.id !== net.id);
      await store.set('customNetworks', [net, ...custom]);
      await switchChain(net.id);
      return null;
    }
  }
}

// ---------- EIP-1193 provider (requests from pages) ----------
const READ_METHODS = new Set(['eth_blockNumber', 'eth_call', 'eth_estimateGas', 'eth_gasPrice', 'eth_getBalance', 'eth_getBlockByHash',
  'eth_getBlockByNumber', 'eth_getCode', 'eth_getLogs', 'eth_getStorageAt', 'eth_getTransactionByHash', 'eth_getTransactionCount',
  'eth_getTransactionReceipt', 'eth_feeHistory', 'eth_maxPriorityFeePerGas', 'web3_clientVersion']);

async function handleProvider(origin, method, params = []) {
  // Opaque origins (sandboxed frames, data: URLs) all read as "null": one approval would cover every one of them.
  if (!/^https?:\/\//.test(origin)) throw rpcError(4100, 'Lucid only connects to http(s) sites.');
  const s = await current();
  const connected = !!(await store.get('connected', {}))[origin];
  const requireConnected = () => {
    if (!connected) throw rpcError(4100, 'Connect this site to Lucid first.');
  };
  switch (method) {
    case 'eth_chainId': return hex(s.chainId);
    case 'net_version': return String(s.chainId);
    case 'eth_accounts': return connected && s.address ? [s.address] : [];
    case 'eth_requestAccounts':
    case 'wallet_requestPermissions':
      if (!s.address) throw rpcError(4100, 'Create or import a wallet in Lucid first.');
      if (!connected) await ask('connect', origin, {});
      return method === 'eth_requestAccounts' ? [(await current()).address] : [{ parentCapability: 'eth_accounts' }];
    case 'wallet_getPermissions': return connected ? [{ parentCapability: 'eth_accounts' }] : [];
    case 'wallet_revokePermissions': {
      const c = await store.get('connected', {});
      delete c[origin];
      await store.set('connected', c);
      return null;
    }
    case 'wallet_switchEthereumChain': {
      // The network is the whole wallet's (every open site sees it): only a connected site may ask, and the user confirms.
      requireConnected();
      const id = Number(params[0]?.chainId);
      if (!(await network(id))) throw rpcError(4902, `Unrecognized chain ${params[0]?.chainId}. Add it with wallet_addEthereumChain.`);
      if (id !== s.chainId) await ask('switchChain', origin, { chainId: id });
      return null;
    }
    case 'wallet_addEthereumChain':
      if (await network(Number(params[0]?.chainId))) return handleProvider(origin, 'wallet_switchEthereumChain', params);
      return ask('addChain', origin, params[0]);
    case 'eth_sendTransaction': {
      requireConnected();
      const tx = params[0] ?? {};
      if (tx.from && tx.from.toLowerCase() !== s.address.toLowerCase()) throw rpcError(4100, 'The transaction is from an account that is not selected.');
      return ask('tx', origin, { tx });
    }
    case 'personal_sign': {
      requireConnected();
      // some dApps swap the parameter order
      const message = isAddress(params[0]) && !isAddress(params[1]) ? params[1] : params[0];
      return ask('message', origin, { message });
    }
    case 'eth_signTypedData_v4': {
      requireConnected();
      const data = typeof params[1] === 'string' ? params[1] : JSON.stringify(params[1]);
      return ask('typed', origin, { data });
    }
    case 'eth_sign':
      throw rpcError(4200, 'eth_sign is disabled in Lucid: it signs arbitrary hashes blindly.');
    default:
      if (READ_METHODS.has(method)) return rpc(s.chainId, method, params);
      throw rpcError(4200, `Lucid does not support ${method}.`);
  }
}

const ports = new Set();
api.runtime.onConnect.addListener((port) => {
  if (port.name !== 'provider') return;
  const origin = port.sender?.origin ?? new URL(port.sender.url).origin;
  port.origin = origin;
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  port.onMessage.addListener(async ({ id, method, params }) => {
    let reply;
    try {
      reply = { id, result: await handleProvider(origin, method, params) };
    } catch (e) {
      reply = { id, error: { code: e.code ?? -32603, message: e.message } };
    }
    try { port.postMessage(reply); } catch { /* page went away */ }
  });
});

async function broadcast(event, data) {
  const connected = await store.get('connected', {});
  for (const p of ports) {
    if (event === 'accountsChanged' && !connected[p.origin]) continue;
    try { p.postMessage({ event, data }); } catch { ports.delete(p); }
  }
}

// ---------- extension pages API (panel + confirm window) ----------
const handlers = {
  ping: () => true,
  async getNotifications() { return await store.get('notifications', []); },
  async markNotificationsRead() {
    const items = await store.get('notifications', []);
    for (const n of items) n.read = true;
    await store.set('notifications', items);
    updateBadge();
    return items;
  },
  async language() {
    await ready;
    return { current: resolveLang(await store.get('lang')), list: JSON.parse(core.languages()) };
  },
  async setLanguage({ code }) {
    await ready;
    const lang = resolveLang(code);
    await store.set('lang', lang);
    core.set_locale(lang);
    return lang;
  },
  async setUiMode({ mode }) {
    if (mode !== 'panel' && mode !== 'popup') throw new Error('Unknown UI mode.'); // programming error, not shown to users
    await store.set('uiMode', mode);
    await applyUiMode(mode);
  },
  async renameAccount({ index, name }) {
    const accounts = await store.get('accounts', []);
    const a = accounts.find((x) => x.index === index);
    if (a) a.name = String(name ?? '').trim().slice(0, 32) || undefined;
    await store.set('accounts', accounts);
  },
  async removeAccount({ index, password }) {
    await ready;
    const accounts = await store.get('accounts', []);
    const a = accounts.find((x) => x.index === index);
    if (!a) return;
    if (accounts.length === 1) throw new Error(tr('bg.lastAccount'));
    const rest = accounts.filter((x) => x !== a);
    const id = walletIdOf(a);
    // The password is always checked; the secret goes only with the wallet's last account.
    await rewriteVault(password, (k) => {
      if (id && !rest.some((x) => walletIdOf(x) === id)) k.wallets = k.wallets.filter((w) => w.id !== id);
    });
    await store.set('accounts', rest);
    if ((await store.get('account', 0)) === index) await handlers.selectAccount({ index: rest[0].index });
  },
  async addWatch({ address, name }) {
    await ready;
    if (!isAddress(address?.trim())) throw new Error(tr('check.recipient.invalid', { value: address ?? '' }));
    const checksummed = core.checksum_address(address.trim());
    const accounts = await store.get('accounts', []);
    if (accounts.some((a) => a.address.toLowerCase() === checksummed.toLowerCase())) throw new Error(tr('bg.walletExists'));
    const index = nextIndex(accounts);
    accounts.push({ index, watch: true, address: checksummed, name: String(name ?? '').trim().slice(0, 32) || undefined });
    await store.set('accounts', accounts);
    await handlers.selectAccount({ index });
    return { index };
  },
  prices: () => prices(),
  valueHistory: (q) => valueHistory(q),
  priceChart: (q) => priceChart(q),
  // Every account's balance on the selected network, for the "all accounts" total. One RPC per read:
  // quick totals, not the 3-source verification of the assets tab.
  async portfolio() {
    await ready;
    const s = await current();
    const tokens = ((await store.get('tokens', {}))[s.chainId] ?? []).filter((tk) => !tk.unverified);
    const px = await prices().catch(() => null);
    const read = (to, who) => rpc(s.chainId, 'eth_call', [{ to, data: SEL.balanceOf + pad(who) }, 'latest']).then((v) => BigInt(v === '0x' ? 0 : v), () => null);
    const accounts = await Promise.all(s.accounts.map(async (a) => {
      const native = await rpc(s.chainId, 'eth_getBalance', [a.address, 'latest']).then(BigInt, () => null);
      const toks = await Promise.all(tokens.map(async (tk) => ({ address: tk.address, symbol: tk.symbol, decimals: tk.decimals, raw: await read(tk.address, a.address) })));
      return { index: a.index, native, tokens: toks };
    }));
    const units = (raw, d) => (raw == null ? null : core.format_units(raw.toString(), d));
    const usdOf = (acc) => (px ? (Number(units(acc.native ?? 0n, s.net.decimals)) * (px.native ?? 0))
      + acc.tokens.reduce((t, tk) => t + Number(units(tk.raw ?? 0n, tk.decimals)) * (px.tokens[tk.address] ?? 0), 0) : null);
    const sum = (f) => accounts.reduce((t, a) => t + (f(a) ?? 0n), 0n);
    return {
      symbol: s.net.symbol,
      accounts: accounts.map((a) => ({ index: a.index, native: units(a.native, s.net.decimals), usd: usdOf(a), failed: a.native == null })),
      total: {
        native: units(sum((a) => a.native), s.net.decimals),
        tokens: tokens.map((tk, i) => ({ symbol: tk.symbol, amount: units(sum((a) => a.tokens[i].raw), tk.decimals) })).filter((x) => x.amount !== '0'),
        usd: px ? accounts.reduce((t, a) => t + usdOf(a), 0) : null,
      },
    };
  },
  async setShowPrices({ on }) {
    await store.set('showPrices', !!on);
  },
  async setUseIndexer({ on }) {
    await store.set('useIndexer', !!on);
  },
  async setNotify({ on }) {
    await store.set('notify', !!on);
  },
  watchNow: () => watch(), // the alarm's check, on demand (tests)
  // ----- payment requests -----
  requestAssets: async () => requestAssets(await current()),
  async createRequest({ token, amount, note, hours }) {
    await ready;
    const s = await current();
    if (!s.address) throw new Error(tr('request.noAccount'));
    if (!REQUEST_HOURS.includes(hours)) throw new Error('Unknown request validity.'); // programming error
    const asset = (await requestAssets(s)).find((a) => a.address.toLowerCase() === String(token).toLowerCase());
    if (!asset) throw new Error(tr('bg.noToken', { address: token, network: s.net.name }));
    // Only listed tokens are scanned for incoming transfers: list it, as the user would.
    await handlers.addToken({ address: asset.address });
    const base = core.parse_units(String(amount ?? '').trim().replace(',', '.'), asset.decimals);
    const list = await store.get('requests', []);
    const open = list.filter((r) => unpaid(r) && r.chainId === s.chainId && r.token.toLowerCase() === asset.address.toLowerCase()
      && r.to.toLowerCase() === s.address.toLowerCase()).map((r) => ({ amount: r.amount, tier: r.tier ?? 4 }));
    const code = JSON.parse(core.request_amount(base, asset.decimals, JSON.stringify(open), BigInt(crypto.getRandomValues(new Uint32Array(1))[0])));
    const value = BigInt(code.amount).toString();
    const id = [...crypto.getRandomValues(new Uint8Array(3))].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    const now = Date.now();
    const r = { id, chainId: s.chainId, token: core.checksum_address(asset.address), symbol: asset.symbol, decimals: asset.decimals, to: s.address,
      amount: value, code: code.code, tier: code.tier, display: `${core.format_units(value, asset.decimals)} ${asset.symbol}`, requested: `${core.format_units(base, asset.decimals)} ${asset.symbol}`,
      note: String(note ?? '').trim().slice(0, 80), created: now, expires: now + hours * 3600000, status: 'open' };
    await store.set('requests', [r, ...list].slice(0, REQUEST_KEEP));
    return withUri(r);
  },
  async requests() {
    const s = await current();
    const mine = (x) => x.chainId === s.chainId && x.to.toLowerCase() === s.address?.toLowerCase();
    return { list: (await store.get('requests', [])).filter(mine), unmatched: (await store.get('unmatchedPayments', [])).filter(mine) };
  },
  async request({ id }) {
    const r = (await store.get('requests', [])).find((x) => x.id === id);
    return r ? withUri(r) : null;
  },
  checkRequests: () => watchRequests().then(() => true),
  async cancelRequest({ id }) {
    const list = await store.get('requests', []);
    const r = list.find((x) => x.id === id);
    if (r && unpaid(r)) r.status = 'cancelled';
    await store.set('requests', list);
  },
  // A payment the amount could not tell apart (an exchange fee, a partial payment): the user says which request it paid.
  async linkPayment({ id, hash }) {
    const list = await store.get('requests', []);
    const r = list.find((x) => x.id === id);
    const p = (await store.get('unmatchedPayments', [])).find((x) => x.hash === hash);
    if (!r || !p || !unpaid(r)) throw new Error(tr('request.linkGone'));
    Object.assign(r, { status: 'manual', payment: { hash: p.hash, from: p.from, time: p.time, value: p.value, amount: p.amount, by: 'manual' } });
    await store.set('requests', list);
    await store.set('unmatchedPayments', (await store.get('unmatchedPayments', [])).filter((x) => x.hash !== hash));
  },
  async dismissPayment({ hash }) {
    await store.set('dismissedPayments', [...(await store.get('dismissedPayments', [])), hash].slice(-1000));
    await store.set('unmatchedPayments', (await store.get('unmatchedPayments', [])).filter((x) => x.hash !== hash));
  },
  async setLockMinutes({ minutes }) {
    if (!LOCK_CHOICES.includes(minutes)) throw new Error('Unknown lock time.'); // programming error
    await store.set('lockMinutes', minutes);
    if (await sess.get('keyring')) await keyring(); // re-arm with the new delay
  },
  async changePassword({ password, newPassword }) {
    await rewriteVault(password, null, newPassword);
  },
  async qr({ text }) {
    await ready;
    return JSON.parse(core.qr(text));
  },
  contacts: () => store.get('contacts', []),
  async saveContact({ name, address }) {
    await ready;
    if (!isAddress(address?.trim())) throw new Error(tr('check.recipient.invalid', { value: address ?? '' }));
    if (!name?.trim()) throw new Error(tr('bg.nameRequired'));
    const a = core.checksum_address(address.trim());
    const list = (await store.get('contacts', [])).filter((c) => c.address.toLowerCase() !== a.toLowerCase());
    list.push({ name: name.trim().slice(0, 40), address: a });
    list.sort((x, y) => x.name.localeCompare(y.name));
    await store.set('contacts', list);
  },
  async removeContact({ address }) {
    await store.set('contacts', (await store.get('contacts', [])).filter((c) => c.address !== address));
  },
  async networkInfo({ id }) {
    const net = await network(id);
    builtin ??= await fetch(api.runtime.getURL('networks.json')).then((r) => r.json());
    return { net, builtin: builtin.find((n) => n.id === Number(id)) ?? null, edited: (await store.get('customNetworks', [])).some((n) => n.id === Number(id)) };
  },
  async rpcHealth({ rpcs }) {
    return Promise.all(rpcs.slice(0, 12).map(async (url) => {
      const t0 = performance.now();
      try {
        const [id, block] = await Promise.all([rpcAt(url, 'eth_chainId', [], 5000), rpcAt(url, 'eth_blockNumber', [], 5000)]);
        return { url, ok: true, chainId: Number(id), block: Number(block), ms: Math.round(performance.now() - t0) };
      } catch (e) {
        return { url, ok: false, error: e.message };
      }
    }));
  },
  async saveNetwork({ id, name, symbol, rpcs, explorer }) {
    id = Number(id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error(tr('bg.badChainId'));
    if (!name?.trim()) throw new Error(tr('bg.nameRequired'));
    const local = (u) => /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(u);
    rpcs = [...new Set((rpcs ?? []).map((u) => u.trim()).filter(Boolean))];
    const bad = rpcs.find((u) => !/^https:\/\//.test(u) && !local(u));
    if (bad || !rpcs.length) throw new Error(bad ? tr('bg.rpcScheme', { url: bad }) : tr('bg.needRpc'));
    if (explorer && !/^https:\/\//.test(explorer.trim())) throw new Error(tr('bg.rpcScheme', { url: explorer }));
    // The first RPC must answer with this chain id: a wrong one would sign for another network.
    const got = await rpcAt(rpcs[0], 'eth_chainId', [], 6000).then(Number, (e) => { throw new Error(tr('bg.rpcDown', { url: rpcs[0], error: e.message })); });
    if (got !== id) throw new Error(tr('bg.rpcWrongChain', { got, expected: id }));
    const base = (await network(id)) ?? {};
    const custom = (await store.get('customNetworks', [])).filter((n) => n.id !== id);
    custom.unshift({ ...base, id, name: name.trim(), symbol: (symbol?.trim() || base.symbol || 'ETH').slice(0, 12), decimals: base.decimals ?? 18,
      rpcs, explorer: explorer?.trim().replace(/\/$/, '') || null, custom: true, local: base.local ?? local(rpcs[0]) });
    await store.set('customNetworks', custom);
    return { id };
  },
  async resetNetwork({ id }) { // an edited built-in returns to its defaults; a custom one is removed
    await store.set('customNetworks', (await store.get('customNetworks', [])).filter((n) => n.id !== Number(id)));
    if (!(await network(await store.get('chainId', 1)))) await switchChain(1);
  },
  async txDetails({ hash }) {
    const s0 = await current();
    const a = (await activityLog()).find((x) => x.hash === hash || x.id === hash)
      ?? ((await store.get('inbox', {}))[`${s0.chainId}:${s0.address?.toLowerCase()}`]?.items ?? []).find((x) => x.hash === hash)
      ?? ((await sess.get(historyKey(s0))) ?? []).find((x) => x.hash === hash);
    if (!a) throw new Error(tr('bg.unknownTx'));
    const net = await network(a.chainId);
    const r = a.hash ? await rpc(a.chainId, 'eth_getTransactionReceipt', [a.hash]).catch(() => null) : null;
    const fmt = (v) => (v == null ? null : `${core.format_units(BigInt(v).toString(), net?.decimals ?? 18)} ${net?.symbol ?? ''}`.trim());
    const me = (await current()).address?.toLowerCase();
    return { ...a, network: net?.name ?? `#${a.chainId}`, symbol: net?.symbol, incoming: a.from.toLowerCase() !== me, recipient: recipientOf(a.tx) || a.to?.toLowerCase() || null, explorer: net?.explorer ?? null,
      value: a.tx ? fmt(a.tx.value) : null,
      // The fee is this account's only when it sent the transaction: a relayer pays for gasless transfers.
      receipt: r && { block: Number(r.blockNumber), gasUsed: Number(r.gasUsed),
        fee: r.from?.toLowerCase() === me ? fmt(BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice ?? 0)) : null } };
  },
  async prepareReplace({ hash, mode }) {
    await ready;
    const a = (await store.get('activity', [])).find((x) => x.hash === hash);
    if (!a?.tx || a.status !== 'pending') throw new Error(tr('bg.notPending'));
    const s = await current();
    if (a.from.toLowerCase() !== s.address?.toLowerCase() || a.chainId !== s.chainId) throw new Error(tr('bg.otherAccount'));
    const fees = Object.fromEntries(['maxFeePerGas', 'maxPriorityFeePerGas', 'gasPrice'].filter((f) => a.tx[f]).map((f) => [f, a.tx[f]]));
    const tx = mode === 'cancel' ? { to: a.from, value: '0x0', data: '0x', gas: '0x5208' } : { to: a.tx.to, value: a.tx.value, data: a.tx.data, gas: a.tx.gas };
    const prep = await prepareTx(a.chainId, a.from, tx, { nonce: a.tx.nonce, bump: fees });
    return Object.assign(prep, { replaces: hash, mode: mode === 'cancel' ? 'cancel' : 'speedUp' });
  },
  async state() {
    const s = await current();
    const [hasVault, k, connected] = await Promise.all([store.get('vault'), openKeyring(), store.get('connected', {})]);
    // `imported`: the account comes from a private key (one account, nothing to derive). Flags only, never secrets.
    const imported = (a) => !!(k && a && isKey(walletOf(k, a)?.secret ?? ''));
    return { hasVault: !!hasVault, locked: !k, chainId: s.chainId, network: s.net, connected: Object.keys(connected),
      accounts: s.accounts.map((a) => ({ ...a, imported: imported(a) })), account: s.account && { ...s.account, imported: imported(s.account) },
      imported: imported(s.account), canDerive: !!k?.wallets.some((w) => !isKey(w.secret)),
      lockMinutes: await store.get('lockMinutes', LOCK_MINUTES), lockChoices: LOCK_CHOICES, uiMode: await store.get('uiMode', 'panel'), showPrices: await store.get('showPrices', true),
      useIndexer: await store.get('useIndexer', true), notify: await store.get('notify', true), indexer: !!BLOCKSCOUT[s.chainId],
      unreadNotifications: (await store.get('notifications', [])).filter((n) => !n.read).length };
  },
  async generate({ entropyHex = '', words = 12 }) {
    await ready;
    return core.generate_mnemonic(entropyHex, words);
  },
  async checkPhrase({ mnemonic }) {
    await ready;
    return core.normalize_secret(mnemonic);
  },
  save: ({ mnemonic, password }) => saveVault(mnemonic, password),
  addWallet: ({ mnemonic, password }) => addWallet(mnemonic, password),
  unlock: ({ password }) => unlock(password),
  lock: () => lock(),
  wipeClipboardLater: () => api.alarms.create('clipboard', { delayInMinutes: 1 }),
  async reveal({ password, key }) { // the secret behind the current account only; `key`: its private key, not the phrase
    await ready;
    const { account } = await current();
    const w = walletOf(parseKeyring(core.vault_decrypt(await store.get('vault'), password)), account);
    if (!w) throw new Error(tr('bg.watchOnly'));
    return key ? core.private_key(w.secret, account.path ?? account.index) : w.secret;
  },
  async networks({ q = '', kind = 'all' }) {
    const of = { all: () => true, main: (n) => !n.testnet && !n.local, testnet: (n) => n.testnet && !n.local, local: (n) => n.local, mine: (n) => n.custom };
    const all = (await networks()).filter(of[kind]);
    const term = q.trim().toLowerCase();
    const list = term
      ? all.filter((n) => `${n.name} ${n.id} ${n.symbol}`.toLowerCase().includes(term))
      : all.filter((n) => n.featured || n.custom);
    return { total: all.length, list: list.slice(0, 60) };
  },
  async probeLocal() {
    const locals = (await networks()).filter((n) => n.local);
    return Object.fromEntries(await Promise.all(locals.map(async (n) => {
      const id = await rpcAt(n.rpcs[0], 'eth_chainId', [], 1200).then(Number, () => null);
      return [n.id, id === n.id];
    })));
  },
  switchChain: ({ id }) => switchChain(id),
  async addAccount() { // next address of the current account's phrase, else of the first phrase
    await ready;
    const [k, { account, accounts }] = await Promise.all([keyring(), current()]);
    const own = walletOf(k, account);
    const w = own && !isKey(own.secret) ? own : k.wallets.find((x) => !isKey(x.secret));
    if (!w) throw new Error(tr('vault.singleKey'));
    const path = Math.max(-1, ...accounts.filter((a) => walletIdOf(a) === w.id).map((a) => a.path ?? a.index)) + 1;
    const index = nextIndex(accounts);
    accounts.push({ index, wallet: w.id, path, address: core.derive_address(w.secret, path) });
    await store.set('accounts', accounts);
    return handlers.selectAccount({ index });
  },
  async selectAccount({ index }) {
    await store.set('account', index);
    broadcast('accountsChanged', [(await current()).address]);
  },
  balances: () => balances(),
  pulse: () => pulse(),
  totalAll: () => totalAll(),
  async tokens() {
    const s = await current();
    return (await store.get('tokens', {}))[s.chainId] ?? [];
  },
  async addToken({ address }) {
    if (!isAddress(address)) throw new Error(tr('bg.notTokenAddress'));
    const s = await current();
    const info = await tokenInfo(s.chainId, address);
    if (!info) throw new Error(tr('bg.noToken', { address, network: s.net.name }));
    await edit('tokens', (tokens) => {
      const list = (tokens[s.chainId] ??= []);
      const own = list.find((t) => t.address.toLowerCase() === address.toLowerCase());
      if (own) delete own.unverified; // added by hand: the user vouches for this contract
      else list.push({ address: core.checksum_address(address), ...info });
    });
    const hidden = await store.get('hiddenTokens', {});
    hidden[s.chainId] = (hidden[s.chainId] ?? []).filter((a) => a !== address.toLowerCase());
    await store.set('hiddenTokens', hidden);
    return info;
  },
  async removeToken({ address }) {
    const s = await current();
    await edit('tokens', (tokens) => { tokens[s.chainId] = (tokens[s.chainId] ?? []).filter((t) => t.address !== address); });
    // A removed token stays out: discovery would add it back while it has a balance.
    const hidden = await store.get('hiddenTokens', {});
    hidden[s.chainId] = [...new Set([...(hidden[s.chainId] ?? []), address.toLowerCase()])];
    await store.set('hiddenTokens', hidden);
  },
  // A pasted or scanned payment link: the send form filled in, with the request's reference to write into the payment.
  async readPaymentLink({ uri }) {
    await ready;
    const s = await current();
    const raw = core.read_payment_uri(String(uri ?? ''));
    if (!raw) return null;
    const link = JSON.parse(raw);
    if (link.chainId != null && link.chainId !== s.chainId) {
      const net = await network(link.chainId);
      throw new Error(tr('send.linkNetwork', { network: net?.name ?? `#${link.chainId}` }));
    }
    const find = async () => ((await store.get('tokens', {}))[s.chainId] ?? []).find((x) => x.address.toLowerCase() === link.token.toLowerCase());
    if (!(await find())) await handlers.addToken({ address: link.token }); // a link does not vouch for a token already marked unverified
    const t = await find();
    if (!t) throw new Error(tr('bg.unknownToken'));
    return { asset: t.address, to: core.checksum_address(link.to), amount: core.format_units(BigInt(link.amount).toString(), t.decimals), reference: link.reference };
  },
  async prepareSend({ asset, to, amount, reference }) {
    await ready;
    const s = await current();
    if (asset === 'native') return prepareTx(s.chainId, s.address, { to, value: core.parse_units(amount, s.net.decimals) });
    const t = ((await store.get('tokens', {}))[s.chainId] ?? []).find((x) => x.address === asset);
    if (!t) throw new Error(tr('bg.unknownToken'));
    if (!isAddress(to)) throw new Error(tr('check.recipient.invalid', { value: to }));
    // A payment request's reference rides after the call (ERC-8021): the token ignores it, the receiver reads it.
    const suffix = reference ? core.reference_suffix(String(reference)).slice(2) : '';
    return prepareTx(s.chainId, s.address, { to: t.address, data: core.encode_transfer(to, BigInt(core.parse_units(amount, t.decimals)).toString()) + suffix });
  },
  async prepareRevoke({ kind, token, spender }) {
    await ready;
    const s = await current();
    const data = kind === 'erc20' ? core.encode_approve(spender, '0') : core.encode_set_approval_for_all(spender, false);
    return prepareTx(s.chainId, s.address, { to: token, data });
  },
  async confirmSend({ id, hw }) {
    const prep = prepared.get(id);
    if (!prep) throw new Error(tr('bg.reviewExpired'));
    return sendPrepared(prep, undefined, hw);
  },
  // What a hardware account must sign for a prepared send (`prep`) or a pending dApp request (`approval`).
  async hwPayload({ prep: prepId, approval }) {
    await ready;
    const s = await current();
    if (!s.account?.ledger) throw new Error(tr('hw.useDevice'));
    const p = approval ? pending.get(approval) : null;
    const prep = prepId ? prepared.get(prepId) : p?.kind === 'tx' ? p.prep : null;
    if (prep) {
      prep.hwTx = await freshTx(prep);
      return { kind: 'tx', path: s.account.path, payload: core.tx_signing_payload(JSON.stringify(prep.hwTx)) };
    }
    if (p?.kind === 'message') return { kind: 'message', path: s.account.path, message: p.payload.message.replace(/^0x/, '') };
    if (p?.kind === 'typed') {
      const hashes = JSON.parse(core.typed_data_hashes(p.payload.data, BigInt(s.chainId)));
      return { kind: 'typed', path: s.account.path, domain: hashes.domain, messageHash: hashes.message };
    }
    throw new Error(tr('bg.requestExpired'));
  },
  async addLedger({ address, path, name }) {
    await ready;
    if (!isAddress(address) || !/^44'\/60'(\/\d+'?){1,3}$/.test(path ?? '')) throw new Error(tr('check.recipient.invalid', { value: address ?? '' }));
    const checksummed = core.checksum_address(address);
    const accounts = await store.get('accounts', []);
    if (accounts.some((a) => a.address.toLowerCase() === checksummed.toLowerCase())) throw new Error(tr('bg.walletExists'));
    const index = nextIndex(accounts);
    accounts.push({ index, ledger: true, path, address: checksummed, name: String(name ?? '').trim().slice(0, 32) || undefined });
    await store.set('accounts', accounts);
    await handlers.selectAccount({ index });
    return { index };
  },
  activity: ({ history, from } = {}) => activity(history, from),
  historySource: async () => historySource(await current()),
  cached: async ({ view }) => (['balances', 'activity', 'permissions', 'prices', 'week'].includes(view) ? store.get(cacheKey(view, await current()))
    : view === 'total' ? store.get(cacheKey(view, { chainId: 'all', address: (await current()).address })) : null),
  permissions: ({ sent, from } = {}) => scanPermissions(sent, from),
  approvalSource: async () => approvalSource(await current()),
  // Address poisoning check for a typed recipient: does it imitate an address this account dealt with?
  async checkRecipient({ address }) {
    await ready;
    const s = await current();
    const counterparts = [...(await store.get('activity', [])), ...((await store.get('inbox', {}))[`${s.chainId}:${s.address?.toLowerCase()}`]?.items ?? []),
      ...((await sess.get(historyKey(s))) ?? [])].flatMap((a) => [a.from, a.to, recipientOf(a.tx)]);
    const known = [...new Set([...s.accounts.map((a) => a.address), ...(await store.get('contacts', [])).map((c) => c.address), ...counterparts]
      .filter(isAddress).map((a) => a.toLowerCase()))];
    return core.similar_address(address, JSON.stringify(known)) || null;
  },
  async disconnect({ origin }) {
    const c = await store.get('connected', {});
    delete c[origin];
    await store.set('connected', c);
  },
  async 'approval:get'({ id }) {
    const p = pending.get(id);
    if (!p) throw Object.assign(new Error(tr('bg.requestExpired')), { code: 'expired' });
    const { hasVault, locked, account } = await handlers.state();
    return { kind: p.kind, origin: p.origin, hasVault, locked, account: hasVault ? account : null, view: locked ? null : await approvalView(p),
      site: await checkSite(p.origin).catch(() => null) };
  },
  // "Continue anyway" on blocked.html: allowed until the browser restarts (session rule).
  async allowSite({ host }) {
    if (!/^[a-z0-9.-]+$/i.test(host ?? '')) throw new Error('Bad host.'); // programming error
    // The rule covers subdomains too: allowing a host that is not on the list, like "com", would open every site under it.
    if ((await checkSite(`https://${host}`)).status !== 'blocked') throw new Error('Not a blocked site.');
    const id = 100_000 + (Math.abs([...host].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)) % 1_000_000);
    await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id],
      addRules: [{ id, priority: 2, action: { type: 'allow' }, condition: { requestDomains: [host.toLowerCase()], resourceTypes: ['main_frame'] } }] });
  },
  async 'approval:resolve'({ id, approved, hw }) {
    const p = pending.get(id);
    if (!p) throw Object.assign(new Error(tr('bg.requestExpired')), { code: 'expired' });
    if (!approved) {
      pending.delete(id);
      p.reject(rpcError(4001, 'User rejected the request.'));
      return null;
    }
    try {
      const result = await approve(p, hw ?? null);
      pending.delete(id);
      p.resolve(result);
      return result;
    } catch (e) {
      if (e.code !== 4100) { pending.delete(id); p.reject(e); }
      throw e;
    }
  },
};

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Only our own pages may call this API (content scripts share the extension id).
  if (sender.id !== api.runtime.id || !sender.url?.startsWith(EXT_ORIGIN) || !handlers[msg?.type]) return false;
  ready
    .then(() => handlers[msg.type](msg))
    .then((result) => sendResponse({ result }), async (e) => {
      await ready;
      sendResponse({ error: { message: e.message, code: e.code, explained: JSON.parse(core.explain_error(e.message)) } });
    });
  return true;
});

// The toolbar button opens the UI as a side panel (Chromium) / sidebar (Firefox), or as a popup.
async function applyUiMode(mode) {
  const popup = mode === 'popup';
  await api.action.setPopup({ popup: popup ? 'panel.html?popup' : '' });
  await api.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: !popup }).catch(() => {});
}
// Only fires when no popup is set, i.e. in sidebar mode on Firefox.
if (api.sidebarAction) api.action.onClicked.addListener(() => api.sidebarAction.toggle());
store.get('uiMode', 'panel').then(applyUiMode);
