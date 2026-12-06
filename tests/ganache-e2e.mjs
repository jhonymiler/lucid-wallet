// End-to-end check of the WASM core against a local Ganache/Anvil node.
// Usage: node tests/ganache-e2e.mjs [rpcUrl]   (default http://127.0.0.1:8545)
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import init, * as core from '../extension/pkg/wallet_core.js';

const RPC = process.argv[2] ?? 'http://127.0.0.1:8545';
await init({ module_or_path: readFileSync(new URL('../extension/pkg/wallet_core_bg.wasm', import.meta.url)) });

async function rpc(method, params = []) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}
const waitReceipt = async (hash) => {
  for (let i = 0; i < 50; i++) {
    const r = await rpc('eth_getTransactionReceipt', [hash]);
    if (r) return r;
    await new Promise((s) => setTimeout(s, 200));
  }
  throw new Error('receipt timeout');
};

// 1. vault + user entropy
const phrase = core.generate_mnemonic('deadbeef', 12);
const vault = core.vault_encrypt(phrase, 'correct horse');
assert.equal(core.vault_decrypt(vault, 'correct horse'), phrase);
assert.throws(() => core.vault_decrypt(vault, 'wrong pass'), /Wrong password/);
const me = core.derive_address(phrase, 0);
console.log('ok vault, account', me);

// 2. preflight on an empty account: must explain missing gas
const chainId = Number(await rpc('eth_chainId'));
const [funder, other] = await rpc('eth_accounts');
const facts = (balance, gas, error) => ({
  to: other, value: '0x1', data: '0x', nativeSymbol: 'ETH', nativeBalance: balance,
  expectedChainId: chainId, rpcChainId: chainId, gas, feePerGas: '0x3b9aca00',
  estimateError: error, nonceLatest: 0, noncePending: 0,
});
let pf = JSON.parse(core.preflight(JSON.stringify(facts('0x0', '0x5208', null))));
assert.equal(pf.ok, false);
assert.ok(pf.steps.some((s) => s.status === 'fail'));
console.log('ok preflight blocks empty account:', pf.steps.filter((s) => s.status === 'fail').map((s) => s.detail).join(' | '));

// 3. fund our account from a Ganache unlocked account
await waitReceipt(await rpc('eth_sendTransaction', [{ from: funder, to: me, value: '0xde0b6b3a7640000' }]));
const bal = await rpc('eth_getBalance', [me, 'latest']);
assert.equal(BigInt(bal), 10n ** 18n);

// 4. sign an EIP-1559 tx in WASM and broadcast it
const block = await rpc('eth_getBlockByNumber', ['latest', false]);
const maxFee = BigInt(block.baseFeePerGas ?? '0x3b9aca00') * 2n + 1_000_000_000n;
const value = 10n ** 17n;
pf = JSON.parse(core.preflight(JSON.stringify({ ...facts(bal, '0x5208', null), value: '0x' + value.toString(16), feePerGas: '0x' + maxFee.toString(16) })));
assert.equal(pf.ok, true, JSON.stringify(pf.steps));
const raw = core.sign_transaction(phrase, 0, JSON.stringify({
  chainId, nonce: await rpc('eth_getTransactionCount', [me, 'pending']), to: other,
  value: '0x' + value.toString(16), gas: '0x5208',
  maxFeePerGas: '0x' + maxFee.toString(16), maxPriorityFeePerGas: '0x3b9aca00',
}));
const receipt = await waitReceipt(await rpc('eth_sendRawTransaction', [raw]));
assert.equal(receipt.status, '0x1');
assert.equal(receipt.from.toLowerCase(), me.toLowerCase());
console.log('ok signed tx mined in block', Number(receipt.blockNumber));

// 5. intent + balance verification + error translation
const intent = JSON.parse(core.describe_transaction(JSON.stringify({ to: other, value: '0x' + value.toString(16), data: '0x', nativeSymbol: 'ETH' })));
assert.equal(intent.title, 'Send 0.1 ETH');
const head = Number(await rpc('eth_blockNumber'));
const v = JSON.parse(core.verify_balance(JSON.stringify([
  { source: 'rpc-a', block: head, value: await rpc('eth_getBalance', [me, 'latest']) },
  { source: 'indexer', block: head - 2, value: '0x0' },
]), 'ETH', 18));
assert.equal(v.status, 'stale');
// an unfunded account (index 1) must be rejected by the node and the error explained
const empty = core.derive_address(phrase, 1);
const broke = core.sign_transaction(phrase, 1, JSON.stringify({
  chainId, nonce: 0, to: other, value: '0x1', gas: '0x5208',
  maxFeePerGas: '0x' + maxFee.toString(16), maxPriorityFeePerGas: '0x3b9aca00',
}));
const rejected = await rpc('eth_sendRawTransaction', [broke]).then(() => null, (e) => e);
assert.ok(rejected, `unfunded ${empty} tx accepted`);
const x = JSON.parse(core.explain_error(rejected.message));
assert.equal(x.title, 'Insufficient funds.', rejected.message);
console.log('ok unfunded tx rejected ->', x.title);
console.log('ALL OK');
