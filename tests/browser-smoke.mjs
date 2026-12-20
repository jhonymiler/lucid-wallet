// Loads the unpacked extension in a headless Chromium browser and drives it over CDP:
// onboarding -> Ganache network -> verified balance -> send with checklist -> dApp connect/sign.
// Usage: node tests/browser-smoke.mjs [browserBinary]   (needs Ganache on 127.0.0.1:8545)
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const BIN = process.argv[2] ?? 'brave-browser';
const EXT = fileURLToPath(new URL('../extension', import.meta.url));
const PORT = 9333;
const RPC = 'http://127.0.0.1:8545';
// SHOTS=<dir> saves screenshots of the main screens for visual review.
// Minimal ERC-20 (symbol TUSD, 6 decimals, transfer emits Transfer), solc 0.8.24 --optimize, evm paris.
const TOKEN_CODE = '60c06040526004608090815263151554d160e21b60a05260009061002390826100fb565b506001805460ff1916600617905534801561003d57600080fd5b5033600090815260026020526040902064e8d4a5100090556101ba565b634e487b7160e01b600052604160045260246000fd5b600181811c9082168061008457607f821691505b6020821081036100a457634e487b7160e01b600052602260045260246000fd5b50919050565b601f8211156100f6576000816000526020600020601f850160051c810160208610156100d35750805b601f850160051c820191505b818110156100f2578281556001016100df565b5050505b505050565b81516001600160401b038111156101145761011461005a565b610128816101228454610070565b846100aa565b602080601f83116001811461015d57600084156101455750858301515b600019600386901b1c1916600185901b1785556100f2565b600085815260208120601f198616915b8281101561018c5788860151825594840194600190910190840161016d565b50858210156101aa5787850151600019600388901b60f8161c191681555b5050505050600190811b01905550565b610369806101c96000396000f3fe608060405234801561001057600080fd5b506004361061004c5760003560e01c8063313ce5671461005157806370a082311461007557806395d89b41146100a3578063a9059cbb146100b8575b600080fd5b60015461005e9060ff1681565b60405160ff90911681526020015b60405180910390f35b610095610083366004610222565b60026020526000908152604090205481565b60405190815260200161006c565b6100ab6100db565b60405161006c9190610244565b6100cb6100c6366004610293565b610169565b604051901515815260200161006c565b600080546100e8906102bd565b80601f0160208091040260200160405190810160405280929190818152602001828054610114906102bd565b80156101615780601f1061013657610100808354040283529160200191610161565b820191906000526020600020905b81548152906001019060200180831161014457829003601f168201915b505050505081565b3360009081526002602052604081208054839190839061018a90849061030d565b90915550506001600160a01b038316600090815260026020526040812080548492906101b7908490610320565b90915550506040518281526001600160a01b0384169033907fddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef9060200160405180910390a35060015b92915050565b80356001600160a01b038116811461021d57600080fd5b919050565b60006020828403121561023457600080fd5b61023d82610206565b9392505050565b60006020808352835180602085015260005b8181101561027257858101830151858201604001528201610256565b506000604082860101526040601f19601f8301168501019250505092915050565b600080604083850312156102a657600080fd5b6102af83610206565b946020939093013593505050565b600181811c908216806102d157607f821691505b6020821081036102f157634e487b7160e01b600052602260045260246000fd5b50919050565b634e487b7160e01b600052601160045260246000fd5b81810381811115610200576102006102f7565b80820180821115610200576102006102f756fea2646970667358221220a08fb8e06c901a5ede710ba42fcc911a40d5f95c493ff6bfca5d04bfa48e56b264736f6c63430008180033';
const SHOTS = process.env.SHOTS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), 'lucid-smoke-'));

const dapp = createServer((_, res) => res.end('<!doctype html><title>dapp</title><h1>test dapp</h1>')).listen(8099, '127.0.0.1');
const browser = spawn(BIN, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check', 'about:blank',
], { stdio: 'ignore', detached: true });
// Interrupted (Ctrl+C, timeout): take the browser down too, or it keeps holding the debugging port.
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { try { process.kill(-browser.pid, 'SIGTERM'); } catch { /* gone */ } process.exit(130); });

async function targets() {
  for (let i = 0; i < 50; i++) {
    try { return await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); } catch { await sleep(200); }
  }
  throw new Error('browser did not start');
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const waiting = new Map();
  const errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; waiting.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ready = new Promise((r) => { ws.onopen = r; });
  return {
    errors,
    send: async (...a) => { await ready; return send(...a); },
    async eval(expr) {
      await ready;
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) throw new Error(`${expr.slice(0, 80)}… -> ${r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text}`);
      return r.result?.result?.value;
    },
    enable: async () => { await ready; await send('Runtime.enable'); },
    async shot(name) {
      if (!SHOTS) return;
      mkdirSync(SHOTS, { recursive: true });
      await send('Page.bringToFront'); // background tabs produce no frames to capture
      await send('Emulation.setDeviceMetricsOverride', { width: 380, height: 760, deviceScaleFactor: 1, mobile: false });
      await sleep(300);
      // shortcut: headless capture sometimes never answers; skip that shot instead of hanging the run.
      const r = await Promise.race([send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }), sleep(10000).then(() => null)]);
      if (r?.result) writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.result.data, 'base64'));
      else console.log('screenshot timed out:', name);
    },
    close: () => ws.close(),
  };
}

async function openTab(url) {
  const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
  const c = cdp(t.webSocketDebuggerUrl);
  await c.enable();
  await sleep(800);
  return c;
}

async function rpc(method, params = []) {
  const j = await (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

try {
  let sw;
  for (let i = 0; i < 30 && !sw; i++) {
    sw = (await targets()).find((t) => t.type === 'service_worker' && t.url.endsWith('/background.js'));
    if (!sw) await sleep(300);
  }
  assert.ok(sw, 'extension service worker not found: ' + JSON.stringify((await targets()).map((t) => t.type + ' ' + t.url)));
  const extId = new URL(sw.url).host;
  console.log('ok extension loaded', extId);

  const panel = await openTab(`chrome-extension://${extId}/panel.html`);
  const call = (type, data = {}) => panel.eval(`chrome.runtime.sendMessage(${JSON.stringify({ type, ...data })}).then(r => { if (r?.error) throw new Error(r.error.message); return r?.result; })`);

  // Tests assert English labels; the browser's own locale may differ. Saving it reloads the page.
  await call('setLanguage', { code: 'en' });
  await sleep(1500);
  await panel.shot('1-welcome');
  const phrase = await call('generate', { entropyHex: 'aa'.repeat(32), words: 12 });
  assert.equal(phrase.split(' ').length, 12);
  await call('save', { mnemonic: phrase, password: 'smoke-test-pass' });
  let st = await call('state');
  assert.equal(st.locked, false);
  const me = st.account.address;
  console.log('ok onboarding (entropy board path), account', me);

  // Unlocked, the session storage holds a sealed keyring only.
  const held = await panel.eval(`chrome.storage.session.get(null).then((s) => JSON.stringify(s))`);
  assert.ok(held.includes('"keyring"') && !phrase.split(' ').some((w) => held.includes(w)), 'the phrase is readable in session storage');
  console.log('ok session keyring sealed');

  const nets = await call('networks', { q: '' });
  assert.ok(nets.total > 2000, `only ${nets.total} networks`);
  const online = await call('probeLocal');
  assert.equal(online[1337], true, 'Ganache not detected as online');
  await call('switchChain', { id: 1337 });
  console.log(`ok ${nets.total} networks, Ganache online, switched`);

  const [funder, other] = await rpc('eth_accounts');
  const fund = await rpc('eth_sendTransaction', [{ from: funder, to: me, value: '0x1bc16d674ec80000' }]); // 2 ETH
  for (let i = 0; i < 50 && !(await rpc('eth_getTransactionReceipt', [fund])); i++) await sleep(200);
  const bal = await call('balances');
  assert.equal(bal.native.display, '2', JSON.stringify(bal.native));
  await panel.eval('location.reload(); true');
  await sleep(2500);
  await panel.shot('2-assets');
  // A deposit shows on the open screen without a reload.
  const dep = await rpc('eth_sendTransaction', [{ from: funder, to: me, value: '0x6f05b59d3b20000' }]); // 0.5 ETH
  const shownBalance = () => panel.eval(`document.querySelector('.balance-number')?.textContent ?? ''`);
  for (let i = 0; i < 40 && !(await shownBalance()).startsWith('2.5 '); i++) await sleep(500);
  assert.ok((await shownBalance()).startsWith('2.5 '), `deposit ${dep} not shown: ${await shownBalance()}`);
  // The list starts with the native coin of the selected network, and shows no other network.
  assert.equal(await panel.eval(`document.querySelectorAll('.asset-row').length`), 1);
  assert.match(await panel.eval(`document.querySelector('.asset-row').textContent`), /^ETHGanache \(local\)2\.5/);
  await panel.shot('2-assets-after-deposit');
  console.log('ok deposit shown without a reload');
  console.log('ok verified balance:', bal.native.display, bal.native.status, '-', bal.native.diagnosis);

  // Alerts: the first check records balances, the next one tells about money that arrived in between.
  // Headless browsers keep no notifications, so the service worker's notifications.create is replaced to record them.
  const worker = cdp(sw.webSocketDebuggerUrl);
  await worker.eval(`globalThis.shown = []; chrome.notifications.create = async (id, o) => { shown.push({ id, ...o }); return id; }; true`);
  await call('watchNow');
  const gift = await rpc('eth_sendTransaction', [{ from: funder, to: me, value: '0x16345785d8a0000' }]); // 0.1 ETH
  for (let i = 0; i < 50 && !(await rpc('eth_getTransactionReceipt', [gift])); i++) await sleep(200);
  await call('watchNow');
  const shown = await worker.eval('shown');
  assert.ok(shown.some((n) => n.id.startsWith('received:1337:') && n.title.includes('0.1 ETH')), `no "received" notification: ${JSON.stringify(shown)}`);
  console.log('ok notification for an incoming transfer');

  const bad = await call('prepareSend', { asset: 'native', to: other, amount: '5' });
  assert.equal(bad.preflight.ok, false);
  console.log('ok checklist blocks overspend:', bad.preflight.steps.filter((s) => s.status === 'fail').map((s) => s.detail).join(' | '));
  for (let i = 0; i < 4; i++) { // every tab renders, including empty states (activity is still empty here)
    await panel.eval(`document.querySelectorAll('nav.tabs button')[${i}].click(); true`);
    await sleep(800);
    const text = await panel.eval(`document.querySelector('.wallet-body').textContent`);
    assert.ok(!/\[object|\bnull\b|\bundefined\b/.test(text), `tab ${i} rendered a non-text value: ${text.slice(0, 160)}`);
  }
  await panel.eval(`document.querySelectorAll('nav.tabs button')[0].click(); true`);
  if (SHOTS) {
    await panel.eval(`[...document.querySelectorAll('nav.tabs button')].find(b => b.textContent === 'Send').click(); true`);
    for (let i = 0; i < 20 && !(await panel.eval(`document.querySelectorAll('.wallet-body input').length >= 2`)); i++) await sleep(200);
    await panel.eval(`(() => { const [to, amount] = document.querySelectorAll('.wallet-body input'); to.value = '${other}'; amount.value = '5'; document.querySelector('.wallet-footer button.primary').click(); return true; })()`);
    await sleep(2500);
    await panel.shot('3-send-blocked');
  }
  const good = await call('prepareSend', { asset: 'native', to: other, amount: '0.25' });
  assert.equal(good.preflight.ok, true, JSON.stringify(good.preflight.steps));
  const hash = await call('confirmSend', { id: good.id });
  let act;
  for (let i = 0; i < 40 && (act = await call('activity'))[0].status === 'pending'; i++) await sleep(250);
  assert.equal(act[0].hash, hash);
  assert.equal(act[0].status, 'success');
  console.log('ok sent from panel:', good.intent.title, hash);
  await sleep(1500);
  await call('watchNow');
  const told = await worker.eval('shown');
  assert.ok(told.some((n) => n.id.startsWith('tx:') && n.title === 'Transaction confirmed'), `no confirmation notification: ${JSON.stringify(told)}`);
  console.log('ok notification when a sent transaction is confirmed');

  // dApp side: EIP-6963 discovery, connect and personal_sign through the confirmation window.
  const page = await openTab('http://127.0.0.1:8099/');
  const discovered = await page.eval(`new Promise(r => { window.addEventListener('eip6963:announceProvider', e => r(e.detail.info.name)); window.dispatchEvent(new Event('eip6963:requestProvider')); })`);
  assert.equal(discovered, 'Lucid');
  assert.equal(await page.eval(`window.ethereum.request({ method: 'eth_chainId' })`), '0x539');
  await page.eval(`window.__acc = window.ethereum.request({ method: 'eth_requestAccounts' }); true`);

  const confirmTab = async () => {
    for (let i = 0; i < 30; i++) {
      const t = (await targets()).find((x) => x.url.includes('/confirm.html'));
      if (t) { const c = cdp(t.webSocketDebuggerUrl); await c.enable(); await sleep(700); return c; }
      await sleep(200);
    }
    throw new Error('confirmation window did not open');
  };
  let confirm = await confirmTab();
  assert.match(await confirm.eval('document.body.innerText'), /Connect this site\?/);
  await confirm.shot('4-confirm-connect');
  await confirm.eval(`document.querySelector('button.primary').click(); true`);
  const accounts = await page.eval('window.__acc');
  assert.equal(accounts[0].toLowerCase(), me.toLowerCase());
  console.log('ok dApp connected via confirmation window');

  await page.eval(`window.__sig = window.ethereum.request({ method: 'personal_sign', params: ['0x68656c6c6f', '${me}'] }); true`);
  await sleep(500);
  confirm = await confirmTab();
  assert.match(await confirm.eval('document.body.innerText'), /Sign a text message/);
  await confirm.shot('5-confirm-sign');
  await confirm.eval(`document.querySelector('button.primary').click(); true`);
  const sig = await page.eval('window.__sig');
  assert.match(sig, /^0x[0-9a-f]{130}$/);
  console.log('ok personal_sign', sig.slice(0, 18) + '…');
  const signed = (await call('activity')).find((a) => a.kind === 'sign');
  assert.equal(signed?.text, 'hello');
  assert.equal(signed.origin, '127.0.0.1:8099');

  await panel.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true })); true`);
  await sleep(400);
  await panel.shot('6-palette');

  // Keyring: a private key added next to the phrase; both wallets sign, nothing is replaced.
  const KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
  await assert.rejects(call('addWallet', { mnemonic: KEY, password: 'wrong-password' }), /password/i);
  await assert.rejects(call('addWallet', { mnemonic: phrase, password: 'smoke-test-pass' }), /already/);
  const added = await call('addWallet', { mnemonic: KEY, password: 'smoke-test-pass' });
  st = await call('state');
  assert.equal(st.account.index, added.index);
  assert.equal(st.account.imported, true);
  assert.equal(st.accounts.length, 2);
  const keyAddr = st.account.address;
  const fk = await rpc('eth_sendTransaction', [{ from: funder, to: keyAddr, value: '0xde0b6b3a7640000' }]); // 1 ETH
  for (let i = 0; i < 50 && !(await rpc('eth_getTransactionReceipt', [fk])); i++) await sleep(200);
  await call('lock');
  await call('unlock', { password: 'smoke-test-pass' });
  const fromKey = await call('prepareSend', { asset: 'native', to: other, amount: '0.1' });
  const keyHash = await call('confirmSend', { id: fromKey.id });
  let kr; for (let i = 0; i < 50 && !(kr = await rpc('eth_getTransactionReceipt', [keyHash])); i++) await sleep(200);
  assert.equal(kr.from.toLowerCase(), keyAddr.toLowerCase());
  await call('addAccount'); // the key cannot derive: the next address comes from the phrase
  st = await call('state');
  assert.equal(st.accounts.length, 3);
  assert.equal(st.account.imported, false);
  assert.equal(st.account.path, 1);
  // Activity is per account: the recipient sees an incoming entry, never the sender's other sends.
  const second = st.account;
  await call('selectAccount', { index: 0 });
  const toSecond = await call('prepareSend', { asset: 'native', to: second.address, amount: '0.05' });
  const inHash = await call('confirmSend', { id: toSecond.id });
  for (let i = 0; i < 50 && !(await rpc('eth_getTransactionReceipt', [inHash])); i++) await sleep(200);
  await call('selectAccount', { index: second.index });
  const seen = await call('activity');
  assert.deepEqual(seen.map((a) => [a.hash, a.incoming, a.amount]), [[inHash, true, '0.05 ETH']]);
  await call('selectAccount', { index: 0 });
  assert.equal((await call('activity')).find((a) => a.hash === inHash)?.incoming, false);
  assert.ok(!(await call('activity')).some((a) => a.hash === keyHash));
  // A token the user lists: transfers to the account from outside the wallet are found in its logs (RPC only).
  const deploy = await rpc('eth_sendTransaction', [{ from: funder, data: '0x' + TOKEN_CODE, gas: '0x200000' }]);
  let dr; for (let i = 0; i < 50 && !(dr = await rpc('eth_getTransactionReceipt', [deploy])); i++) await sleep(200);
  const tokenAddr = dr.contractAddress;
  const pad32 = (v) => v.replace(/^0x/, '').padStart(64, '0');
  const tin = await rpc('eth_sendTransaction', [{ from: funder, to: tokenAddr, data: '0xa9059cbb' + pad32(second.address.toLowerCase()) + pad32((25_000_000).toString(16)) }]);
  for (let i = 0; i < 50 && !(await rpc('eth_getTransactionReceipt', [tin])); i++) await sleep(200);
  await call('selectAccount', { index: second.index });
  // Nobody listed this token: the transfer alone brings it in, marked unverified and kept out of payment requests.
  await call('watchNow');
  const foundToken = (await call('tokens')).find((x) => x.address.toLowerCase() === tokenAddr.toLowerCase());
  assert.deepEqual([foundToken?.symbol, foundToken?.decimals, foundToken?.unverified], ['TUSD', 6, true]);
  assert.equal((await call('balances')).tokens[0].display, '25');
  assert.ok(!(await call('requestAssets')).some((x) => x.address === foundToken.address));
  // A removed token stays out, and adding it by hand vouches for it.
  await call('removeToken', { address: foundToken.address });
  await worker.eval(`chrome.storage.local.remove('discovered')`);
  await call('watchNow');
  assert.equal((await call('tokens')).length, 0);
  console.log('ok unknown token received: listed as unverified, stays removed');
  await call('addToken', { address: tokenAddr });
  const withToken = await call('activity');
  assert.deepEqual(withToken.filter((a) => a.scanned).map((a) => [a.hash, a.incoming, a.amount, a.from.toLowerCase()]), [[tin, true, '25 TUSD', funder.toLowerCase()]]);
  const pf = await call('portfolio');
  assert.equal(pf.accounts.length, st.accounts.length);
  assert.deepEqual(pf.total.tokens, [{ symbol: 'TUSD', amount: '25' }]);
  console.log('ok activity per account: incoming transfer, token found in logs, all-accounts total', pf.total.native, pf.symbol);
  // Payment requests, Pix style: the shop (account 0) charges in TUSD; each payment is found by its exact amount, the code in
  // the amount after an exchange fee, or the ERC-8021 reference Lucid writes when it pays a request link.
  await call('selectAccount', { index: 0 });
  const shop = (await call('state')).account.address;
  const mk = (amount) => call('createRequest', { token: tokenAddr, amount, note: 'order', hours: 24 });
  const [rA, rB, rC, rD, rE] = [await mk('5'), await mk('5'), await mk('7'), await mk('9'), await mk('3')];
  assert.ok([rA, rB, rC].every((r) => r.tier === 2 && r.uri.endsWith(`&reference=${r.id}`)), JSON.stringify(rA));
  const payShop = async (value) => {
    const h = await rpc('eth_sendTransaction', [{ from: funder, to: tokenAddr, data: '0xa9059cbb' + pad32(shop.toLowerCase()) + pad32(value.toString(16)) }]);
    for (let i = 0; i < 50 && !(await rpc('eth_getTransactionReceipt', [h])); i++) await sleep(200);
    return h;
  };
  await payShop(BigInt(rA.amount));                     // exact
  await payShop(BigInt(rB.amount) - 1_000_000n);        // an exchange took 1 TUSD
  await payShop(BigInt(rC.amount) - 15_000n);           // an exchange took 0.015 TUSD
  const rounded = await payShop(BigInt(rD.amount) / 1_000_000n * 1_000_000n); // the payer typed 9: no code left
  // Lucid pays rE from the link, with a different amount: the reference in the calldata still finds it.
  await call('selectAccount', { index: second.index });
  const link = await call('readPaymentLink', { uri: rE.uri });
  assert.deepEqual([link.to, link.reference], [shop, rE.id]);
  const prepE = await call('prepareSend', { ...link, amount: '2.5' });
  assert.equal(prepE.intent.kind, 'send_token');
  const hE = await call('confirmSend', { id: prepE.id });
  for (let i = 0; i < 50 && !(await rpc('eth_getTransactionReceipt', [hE])); i++) await sleep(200);
  assert.match((await rpc('eth_getTransactionByHash', [hE])).input, /80218021802180218021802180218021$/);
  await call('selectAccount', { index: 0 });
  await call('checkRequests');
  const reqs = await call('requests');
  const got = (r) => { const x = reqs.list.find((y) => y.id === r.id); return [x.status, x.payment?.by ?? null, x.payment?.fee ?? null]; };
  assert.deepEqual([rA, rB, rC, rD, rE].map(got), [
    ['paid', 'amount', null], ['paid', 'code', '1 TUSD'], ['paid', 'code', '0.015 TUSD'], ['open', null, null],
    ['paid', 'reference', `${(Number(BigInt(rE.amount) - 2_500_000n) / 1e6).toString()} TUSD`]]);
  assert.deepEqual(reqs.unmatched.map((u) => u.hash), [rounded]);
  console.log('ok payment requests: exact amount, fee of 1 and 0.015 found by code, rounded left unmatched, reference from Lucid');
  await call('selectAccount', { index: second.index });
  await call('removeToken', { address: (await call('tokens'))[0].address });
  await call('selectAccount', { index: 0 });
  assert.equal(await call('reveal', { password: 'smoke-test-pass' }), phrase);
  assert.match(await call('reveal', { password: 'smoke-test-pass', key: true }), /^0x[0-9a-f]{64}$/);
  await assert.rejects(call('reveal', { password: 'wrong-password', key: true }), /password/i);
  console.log('ok keyring: phrase + private key side by side, key account sent', keyHash.slice(0, 18) + '…');

  // Account management: rename, watch-only, remove (password checked).
  await call('renameAccount', { index: 0, name: 'Main' });
  assert.equal((await call('state')).accounts.find((a) => a.index === 0).name, 'Main');
  const watched = await call('addWatch', { address: other.toLowerCase(), name: 'Watched' });
  st = await call('state');
  assert.equal(st.account.watch, true);
  assert.equal(st.account.address, (await call('qr', { text: 'x' })) && st.account.address); // checksummed below
  assert.match(st.account.address, /[A-F]/);
  await assert.rejects(call('reveal', { password: 'smoke-test-pass' }), /watch-only/);
  const fromWatch = await call('prepareSend', { asset: 'native', to: me, amount: '0.01' });
  await assert.rejects(call('confirmSend', { id: fromWatch.id }), /watch-only/);
  await assert.rejects(call('removeAccount', { index: watched.index, password: 'nope-nope-1' }), /password/i);
  await call('removeAccount', { index: watched.index, password: 'smoke-test-pass' });
  st = await call('state');
  assert.ok(!st.accounts.some((a) => a.watch));
  assert.equal(st.account.index, 0);
  console.log('ok accounts: rename, watch-only cannot sign, remove');
  // A phrase whose first account was removed stays in the vault for its other account: importing it again brings it back.
  const HH = 'test test test test test test test test test test test junk';
  const h0 = await call('addWallet', { mnemonic: HH, password: 'smoke-test-pass' });
  const h0addr = (await call('state')).account.address;
  await call('addAccount');
  const h1 = (await call('state')).account;
  assert.equal(h1.path, 1);
  await call('removeAccount', { index: h0.index, password: 'smoke-test-pass' });
  await assert.rejects(call('addWallet', { mnemonic: HH, password: 'wrong-password' }), /password/i);
  const back = await call('addWallet', { mnemonic: HH, password: 'smoke-test-pass' });
  st = await call('state');
  assert.deepEqual([st.account.address, st.account.path], [h0addr, 0]);
  await assert.rejects(call('addWallet', { mnemonic: HH, password: 'smoke-test-pass' }), /already/);
  for (const i of [back.index, h1.index]) await call('removeAccount', { index: i, password: 'smoke-test-pass' });
  await call('selectAccount', { index: 0 });
  st = await call('state');

  // Settings, address book, networks, QR.
  await call('setLockMinutes', { minutes: 30 });
  await assert.rejects(call('setLockMinutes', { minutes: 7 }));
  await call('changePassword', { password: 'smoke-test-pass', newPassword: 'smoke-test-pass-2' });
  await call('lock');
  await assert.rejects(call('unlock', { password: 'smoke-test-pass' }));
  await call('unlock', { password: 'smoke-test-pass-2' });
  await call('changePassword', { password: 'smoke-test-pass-2', newPassword: 'smoke-test-pass' });
  await assert.rejects(call('saveContact', { name: 'x', address: '0x123' }));
  await call('saveContact', { name: 'Bob', address: other });
  assert.equal((await call('contacts'))[0].name, 'Bob');
  await call('removeContact', { address: (await call('contacts'))[0].address });
  assert.equal((await call('contacts')).length, 0);
  await assert.rejects(call('saveNetwork', { id: 5, name: 'Wrong', rpcs: [RPC] }), /1337/);
  await assert.rejects(call('saveNetwork', { id: 1337, name: 'Plain', rpcs: ['http://example.com'] }), /https/);
  await call('saveNetwork', { id: 1337, name: 'Ganache edited', symbol: 'ETH', rpcs: [RPC] });
  assert.equal((await call('networkInfo', { id: 1337 })).edited, true);
  assert.equal((await call('state')).network.name, 'Ganache edited');
  const [health] = await call('rpcHealth', { rpcs: [RPC] });
  assert.equal(health.ok && health.chainId, 1337);
  await call('resetNetwork', { id: 1337 });
  assert.equal((await call('networkInfo', { id: 1337 })).edited, false);
  const q = await call('qr', { text: me });
  assert.equal(q.bits.length, q.size * q.size);
  console.log('ok settings, password change, contacts, network edit + RPC check, QR');

  // Speed up and cancel a pending transaction (mining paused so it stays pending).
  const replaceFlow = async (mode) => {
    await rpc('miner_stop');
    const p = await call('prepareSend', { asset: 'native', to: other, amount: '0.01' });
    const orig = await call('confirmSend', { id: p.id });
    const r = await call('prepareReplace', { hash: orig, mode });
    assert.equal(r.preflight.ok, true, JSON.stringify(r.preflight.steps));
    assert.ok(BigInt(r.tx.maxFeePerGas ?? r.tx.gasPrice) > BigInt(p.tx.maxFeePerGas ?? p.tx.gasPrice));
    const repl = await call('confirmSend', { id: r.id });
    await rpc('miner_start');
    let rr; for (let i = 0; i < 50 && !(rr = await rpc('eth_getTransactionReceipt', [repl])); i++) await sleep(200);
    assert.ok(rr, `${mode}: replacement not mined`);
    assert.equal(rr.to.toLowerCase(), mode === 'cancel' ? me.toLowerCase() : other.toLowerCase());
    assert.equal(await rpc('eth_getTransactionReceipt', [orig]), null, `${mode}: original mined too`);
    const act = await call('activity');
    assert.equal(act.find((a) => a.hash === orig).status, 'replaced');
    assert.equal(act.find((a) => a.hash === repl).status, 'success');
  };
  await replaceFlow('speedUp');
  await replaceFlow('cancel');
  console.log('ok speed up and cancel replace a pending transaction');

  // History fetched for one network and delivered after a switch must not show, or list its tokens, on the new one.
  await call('switchChain', { id: 8453 });
  const [own] = await call('historySource');
  const late = [{ items: [] }, { items: [{ transaction_hash: '0x' + 'ab'.repeat(32), from: { hash: other }, to: { hash: me }, timestamp: '2026-01-01T00:00:00Z',
    total: { value: '5000000', decimals: '6' }, token: { address_hash: '0x' + '12'.repeat(20), symbol: 'LATE', decimals: '6', type: 'ERC-20' } }] }, []];
  const isLate = (x) => x.hash === late[1].items[0].transaction_hash;
  await call('activity', { history: late, from: own.replace('base.', 'eth.') });
  assert.ok(!(await call('activity')).some(isLate) && !(await call('tokens')).some((x) => x.symbol === 'LATE'), "another network's history was accepted");
  assert.ok((await call('activity', { history: late, from: own })).some(isLate));
  await call('switchChain', { id: 1337 });
  assert.ok(!(await call('activity')).some(isLate));
  console.log('ok activity and tokens stay on their network');

  // Prices: none for local/testnets; on mainnet they need internet, so only reported, not asserted.
  assert.equal(await call('prices'), null);
  await call('switchChain', { id: 1 });
  console.log('info mainnet ETH price:', (await call('prices').catch((e) => e.message))?.native ?? 'unavailable (offline?)');
  await call('switchChain', { id: 1337 });

  // New screens render without errors or raw values.
  const screens = [
    ['settings', `[...document.querySelectorAll('header button')].find(b => b.title === 'Settings').click()`],
    ['contacts', `[...document.querySelectorAll('.list-row')].find(b => b.textContent.includes('Address book')).click()`],
    ['assets', `document.querySelector('.overlay-title button').click()`],
    ['receive', `[...document.querySelectorAll('.wallet-body button')].find(b => b.textContent.includes('Receive')).click()`],
    ['request-new', `[...document.querySelectorAll('.wallet-body button')].find(b => b.textContent.includes('Request an exact amount')).click()`],
    ['requests', `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'All requests').click()`],
    ['request-paid-by-code', `[...document.querySelectorAll('.list-row')].find(b => b.textContent.includes('order7.')).click()`],
    ['accounts', `document.querySelectorAll('.selector')[1].click()`],
    ['watch', `[...document.querySelectorAll('.list-row')].find(b => b.textContent.includes('Watch an address')).click()`],
    ['networks', `document.querySelectorAll('.selector')[0].click()`],
    ['networks-testnets', `document.querySelectorAll('.chips .chip')[2].click()`],
    ['networks-local', `document.querySelectorAll('.chips .chip')[3].click()`],
    ['network', `[...document.querySelectorAll('.wallet-body button')].find(b => b.textContent.includes('Manage network')).click()`],
    ['activity', `document.querySelectorAll('nav.tabs button')[3].click()`],
    ['tx', `document.querySelector('.tx-row').click()`],
    ['ledger', `document.querySelectorAll('.selector')[1].click(); [...document.querySelectorAll('.list-row')].find(b => b.textContent.includes('Ledger (experimental)')).click()`],
    ['phrase', `document.querySelectorAll('.selector')[1].click(); [...document.querySelectorAll('.list-row')].find(b => b.textContent.includes('Create a new recovery phrase')).click()`],
    ['entropy (advanced)', `[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Advanced')).click()`],
    ['phrase (advanced)', `[...document.querySelectorAll('button')].find(b => b.textContent.includes('Skip / continue')).click()`],
    ['backup (check)', `document.querySelector('.checkbox input').click(); [...document.querySelectorAll('footer button, button')].reverse().find(b => b.textContent.trim() === 'Continue').click()`],
  ];
  await panel.eval(`window.csp = []; document.addEventListener('securitypolicyviolation', (e) => csp.push(e.violatedDirective + ' ' + e.blockedURI)); true`);
  for (const [name, js] of screens) {
    await panel.eval(`(() => { ${js}; return true; })()`);
    await sleep(1200);
    const text = await panel.eval(`document.querySelector('.wallet-body').textContent`);
    assert.ok(text.length > 20 && !/\[object|\bnull\b|\bundefined\b|NaN/.test(text), `${name}: ${text.slice(0, 160)}`);
    await panel.shot(`7-${name.split(' ')[0]}`);
  }
  assert.deepEqual(await panel.eval('csp'), [], 'our own pages break the CSP');
  console.log('ok new screens render');

  // Toolbar button can open the side panel or a popup; the popup is the same page at 360x600.
  await call('setUiMode', { mode: 'popup' });
  await call('setUiMode', { mode: 'panel' });
  await assert.rejects(call('setUiMode', { mode: 'window' }));
  console.log('ok popup / side panel switch');

  // A domain on the bundled phishing list never loads: the browser redirects it to the warning page.
  const listed = readFileSync(new URL('../extension/phishing.txt', import.meta.url), 'utf8').split('\n')[0];
  const trap = await openTab(`https://${listed}/claim?x=1`);
  await sleep(1500);
  const landed = await trap.eval('location.href');
  assert.ok(landed.startsWith(`chrome-extension://${extId}/blocked.html#https://${listed}/claim`), `not blocked: ${landed}`);
  assert.match(await trap.eval(`document.querySelector('h1').textContent`), /blocked/i);
  await trap.shot('9-phishing-blocked');
  trap.close();
  console.log('ok phishing site redirected to the warning page:', listed);

  // A site cannot frame the warning page (clickjacking "continue"), and only a listed host can be let through.
  await page.eval(`new Promise((r) => { const f = document.createElement('iframe'); f.onload = r; f.src = 'chrome-extension://${extId}/blocked.html#https://${listed}/'; document.body.append(f); setTimeout(r, 3000); })`);
  const framed = (await targets()).filter((x) => x.type === 'iframe');
  for (const f of framed) { const c = cdp(f.webSocketDebuggerUrl); assert.equal(await c.eval(`!!document.querySelector('#app')`), false, 'blocked.html rendered in a frame'); c.close(); }
  await assert.rejects(call('allowSite', { host: listed.split('.').pop() }), /Not a blocked site/);
  await call('allowSite', { host: listed });
  const odd = await openTab(`chrome-extension://${extId}/blocked.html#javascript:alert(1)`);
  assert.equal(await odd.eval(`document.querySelectorAll('details').length`), 0);
  odd.close();
  console.log('ok warning page: not framed, no javascript: link, only listed hosts allowed');

  // An explorer URL from a dApp that is not https is dropped, also when an older version already saved it.
  const net9 = (id, explorer) => ({ id, name: 'X', symbol: 'X', decimals: 18, rpcs: [RPC], explorer, custom: true });
  await worker.eval(`chrome.storage.local.set({ customNetworks: ${JSON.stringify([net9(990001, 'javascript:alert(1)'), net9(990002, 'https://scan.example/')])} })`);
  assert.equal((await call('networkInfo', { id: 990001 })).net.explorer, null);
  assert.equal((await call('networkInfo', { id: 990002 })).net.explorer, 'https://scan.example');
  console.log('ok explorer links: https only');

  // Clipboard: the alarm set by copying a secret replaces it. The alarm is shortened here.
  await panel.send('Browser.grantPermissions', { origin: `chrome-extension://${extId}`, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  await panel.send('Page.bringToFront');
  await panel.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await panel.eval(`navigator.clipboard.writeText('secret').then(() => true)`);
  assert.equal(await panel.eval('navigator.clipboard.readText()'), 'secret');
  await call('wipeClipboardLater');
  assert.ok(await worker.eval(`chrome.alarms.get('clipboard').then((a) => !!a)`));
  await worker.eval(`chrome.alarms.create('clipboard', { when: Date.now() + 500 }).then(() => true)`);
  let clip; for (let i = 0; i < 40 && (clip = await panel.eval('navigator.clipboard.readText()')) === 'secret'; i++) await sleep(1000);
  assert.equal(clip.trim(), '');
  console.log('ok copied secret wiped from the clipboard');

  // The computer's screen locks: so does the wallet, and the sealing key goes away.
  assert.equal((await call('state')).locked, false);
  await worker.eval(`chrome.idle.onStateChanged.dispatch('locked'); true`);
  await sleep(500);
  assert.equal((await call('state')).locked, true);
  assert.equal(await worker.eval(`new Promise((r) => { const o = indexedDB.open('seal', 1); o.onsuccess = () => { const q = o.result.transaction('keys').objectStore('keys').count(); q.onsuccess = () => { o.result.close(); r(q.result); }; }; })`), 0);
  console.log('ok wallet locks with the screen');

  // Address poisoning: same first and last 4 characters as a known account, different middle.
  const fake = other.slice(0, 6) + [...other.slice(6, 38)].map((c) => (c === '0' ? '1' : '0')).join('') + other.slice(38);
  assert.equal((await call('checkRecipient', { address: fake }))?.toLowerCase(), other.toLowerCase());
  assert.equal(await call('checkRecipient', { address: other }), null);
  console.log('ok look-alike recipient flagged');
  const errs = [...panel.errors, ...page.errors];
  assert.deepEqual(errs, [], 'uncaught page errors');
  console.log('ALL OK');
} finally {
  try { process.kill(-browser.pid, 'SIGTERM'); } catch { /* already gone */ }
  dapp.close();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}
