// Builds extension/networks.json from the public ethereum-lists/chains registry
// (the same source MetaMask, Rabby and chainlist.org use), plus curation and local nodes.
// Usage: node scripts/fetch-chains.mjs
import { writeFileSync } from 'node:fs';

const SOURCE = 'https://chainid.network/chains.json';

// Shown by default, in this order.
const FEATURED = [1, 8453, 42161, 10, 137, 56, 43114, 59144, 324, 534352, 100, 250, 81457, 5000, 42220];
const TESTNETS = [11155111, 560048, 17000, 84532, 421614, 11155420, 80002, 97, 43113, 59141, 300, 534351];
// Local dev nodes: chainlist assigns these ids to unrelated legacy chains, so we override them.
const LOCAL = [
  { id: 1337, name: 'Ganache (local)', symbol: 'ETH', decimals: 18, rpcs: ['http://127.0.0.1:8545'], explorer: null, testnet: true, local: true },
  { id: 31337, name: 'Anvil / Hardhat (local)', symbol: 'ETH', decimals: 18, rpcs: ['http://127.0.0.1:8545'], explorer: null, testnet: true, local: true },
];
// Public endpoints that tend to be reliable go first; the wallet fails over in order.
const PREFERRED = /publicnode|drpc|llamarpc|ankr|blastapi|1rpc/;
const TESTNET_HINT = /test|sepolia|holesky|hoodi|goerli|amoy|fuji|chiado|devnet|mumbai/i;

const res = await fetch(SOURCE);
if (!res.ok) throw new Error(`${SOURCE}: HTTP ${res.status}`);
const chains = await res.json();
const localIds = new Set(LOCAL.map((n) => n.id));

const nets = chains
  .filter((c) => c.status !== 'deprecated' && !localIds.has(c.chainId))
  .map((c) => {
    const rpcs = (c.rpc ?? [])
      .filter((u) => u.startsWith('https://') && !u.includes('${'))
      .sort((a, b) => PREFERRED.test(b) - PREFERRED.test(a))
      .slice(0, 12);
    return {
      id: c.chainId,
      name: c.name,
      symbol: c.nativeCurrency?.symbol ?? 'ETH',
      decimals: c.nativeCurrency?.decimals ?? 18,
      rpcs,
      explorer: c.explorers?.[0]?.url?.replace(/\/$/, '') ?? null,
      testnet: TESTNETS.includes(c.chainId) || c.slip44 === 1 || TESTNET_HINT.test(`${c.name} ${c.title ?? ''}`) || (c.faucets?.length ?? 0) > 0,
      ...(c.redFlags?.length ? { redFlags: c.redFlags } : {}),
    };
  })
  .filter((n) => n.rpcs.length > 0);

const rank = (n) => {
  const f = FEATURED.indexOf(n.id), t = TESTNETS.indexOf(n.id);
  return f >= 0 ? f : t >= 0 ? 100 + t : 1000;
};
for (const n of nets) {
  if (FEATURED.includes(n.id)) { n.featured = true; n.testnet = false; }
  if (TESTNETS.includes(n.id)) { n.featured = true; n.testnet = true; }
}
nets.sort((a, b) => rank(a) - rank(b) || a.id - b.id);

const out = [...LOCAL.map((n) => ({ ...n, featured: true })), ...nets];
const missing = [...FEATURED, ...TESTNETS].filter((id) => !out.some((n) => n.id === id));
const path = new URL('../extension/networks.json', import.meta.url);
writeFileSync(path, JSON.stringify(out));
console.log(`networks.json: ${out.length} networks (${out.filter((n) => n.featured).length} featured)`);
if (missing.length) console.warn('featured ids not found in registry:', missing.join(', '));
