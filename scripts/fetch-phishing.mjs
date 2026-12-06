// Builds extension/phishing.txt (one blocked domain per line) and extension/phishing.json (look-alike targets,
// allowed domains, tolerance) from MetaMask's public eth-phishing-detect list. Bundled: no lookup leaves the browser.
// Usage: node scripts/fetch-phishing.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SOURCE = 'https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/main/src/config.json';
const res = await fetch(SOURCE);
if (!res.ok) throw new Error(`${SOURCE}: HTTP ${res.status}`);
const c = await res.json();
// Chrome's requestDomains takes lowercase ASCII hosts only.
const blocked = [...new Set(c.blacklist.map((d) => d.trim().toLowerCase()))].filter((d) => /^[a-z0-9.-]+\.[a-z0-9-]+$/.test(d)).sort();
const ext = (f) => fileURLToPath(new URL(`../extension/${f}`, import.meta.url));
writeFileSync(ext('phishing.txt'), blocked.join('\n'));
writeFileSync(ext('phishing.json'), JSON.stringify({ version: c.version, tolerance: c.tolerance, fuzzy: c.fuzzylist, allow: c.whitelist }));
console.log(`${blocked.length} blocked domains, ${c.fuzzylist.length} look-alike targets -> extension/phishing.txt, extension/phishing.json`);
