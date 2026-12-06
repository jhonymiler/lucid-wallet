// Builds extension/tokenlist.json and extension/logos/ from the Uniswap default token list and Trust Wallet's
// network logos: the tokens Lucid looks for on its own (balanceOf over RPC) and the images it shows.
// Logos ship inside the extension: no image is fetched at run time, so no host learns which tokens you hold.
// A curated list keeps spam tokens with lure names out of the wallet. Needs ImageMagick (`magick`).
// Usage: node scripts/fetch-tokens.mjs
import { writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = 'https://tokens.uniswap.org';
const TRUST = (chain) => `https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/${chain}/info/logo.png`;
// Network logo by chain id (testnets use their mainnet's), and native coin logo by symbol.
const CHAINS = { 1: 'ethereum', 8453: 'base', 42161: 'arbitrum', 10: 'optimism', 137: 'polygon', 56: 'smartchain', 43114: 'avalanchec',
  59144: 'linea', 324: 'zksync', 534352: 'scroll', 100: 'xdai', 250: 'fantom', 81457: 'blast', 5000: 'mantle', 42220: 'celo', 146: 'sonic',
  11155111: 'ethereum', 560048: 'ethereum', 17000: 'ethereum', 84532: 'base', 421614: 'arbitrum', 11155420: 'optimism', 80002: 'polygon',
  97: 'smartchain', 43113: 'avalanchec', 59141: 'linea', 300: 'zksync', 534351: 'scroll' };
const NATIVES = { ETH: 'ethereum', POL: 'polygon', MATIC: 'polygon', BNB: 'smartchain', AVAX: 'avalanchec', XDAI: 'xdai', FTM: 'fantom',
  MNT: 'mantle', CELO: 'celo', S: 'sonic' };

const ext = fileURLToPath(new URL('../extension/', import.meta.url));
const dir = join(ext, 'logos');
mkdirSync(dir, { recursive: true });
const tmp = join(tmpdir(), `lucid-logo-${process.pid}`);

// One file per image URL (the same token on many chains shares it): 64 px WebP, about 2 KB.
const done = new Map();
async function logo(url) {
  if (!url?.startsWith('https://')) return null;
  if (done.has(url)) return done.get(url);
  const name = createHash('sha1').update(url).digest('hex').slice(0, 12) + '.webp';
  const job = (async () => {
    if (existsSync(join(dir, name))) return name;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) return null;
      writeFileSync(tmp + name, Buffer.from(await r.arrayBuffer()));
      execFileSync('magick', [tmp + name + '[0]', '-resize', '64x64', '-quality', '82', join(dir, name)], { stdio: 'ignore' });
      return name;
    } catch {
      return null;
    } finally {
      rmSync(tmp + name, { force: true });
    }
  })();
  done.set(url, job);
  return job;
}

async function pool(items, n, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

const res = await fetch(SOURCE);
if (!res.ok) throw new Error(`${SOURCE}: HTTP ${res.status}`);
const tokens = (await res.json()).tokens.filter((tk) => /^0x[0-9a-fA-F]{40}$/.test(tk.address) && Number.isInteger(tk.decimals)
  // Low system addresses (Polygon's 0x…1010 MATIC) mirror the native coin, which the wallet already shows.
  && !/^0x0{30}/.test(tk.address));
const logos = await pool(tokens, 16, (tk) => logo(tk.logoURI));
const byChain = {};
tokens.forEach((tk, i) => (byChain[tk.chainId] ??= []).push([tk.address, tk.symbol, tk.decimals, logos[i]]));
const chains = Object.fromEntries(await pool(Object.entries(CHAINS), 8, async ([id, c]) => [id, await logo(TRUST(c))]));
const natives = Object.fromEntries(await pool(Object.entries(NATIVES), 8, async ([sym, c]) => [sym, await logo(TRUST(c))]));
writeFileSync(join(ext, 'tokenlist.json'), JSON.stringify({ tokens: byChain, chains, natives }));
console.log(`${tokens.length} tokens on ${Object.keys(byChain).length} chains, ${logos.filter(Boolean).length} with logos -> extension/tokenlist.json, extension/logos/`);
