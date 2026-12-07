#!/usr/bin/env node
// Reloads the unpacked Lucid extension in a running Brave/Chrome so it picks up the files in ./extension.
// Needs the browser started with --remote-debugging-port (default 9222; override with PORT=...).
// The wallet locks after a reload: the unlocked keyring lives only in session memory.
// Usage: node scripts/reload-extension.mjs
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = process.env.PORT ?? 9222;
const base = `http://127.0.0.1:${PORT}`;
const dir = resolve(fileURLToPath(new URL('../extension', import.meta.url)));
const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));

// The extension id of an unpacked extension depends on its folder: find it in the browser profiles.
function findId() {
  for (const root of ['.config/BraveSoftware/Brave-Browser', '.config/google-chrome', '.config/chromium']) {
    const r = join(homedir(), root);
    if (!existsSync(r)) continue;
    for (const profile of readdirSync(r)) {
      const p = join(r, profile, 'Preferences');
      if (!existsSync(p)) continue;
      const settings = JSON.parse(readFileSync(p, 'utf8')).extensions?.settings ?? {};
      for (const [id, e] of Object.entries(settings)) if (e.path && resolve(e.path) === dir) return id;
    }
  }
  return null;
}

const id = findId();
if (!id) throw new Error(`No browser profile loads ${dir} as an unpacked extension.`);
const json = (path, method = 'GET') => fetch(base + path, { method }).then((r) => r.json());
const evaluate = (ws, expression) => new Promise((done) => {
  const s = new WebSocket(ws);
  s.onopen = () => s.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  s.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { s.close(); done(d.result?.result?.value); } };
  s.onerror = () => done(undefined);
  setTimeout(() => done(undefined), 5000);
});
// An extension page wakes the idle service worker and can call chrome.runtime.reload().
const openPage = () => json(`/json/new?chrome-extension://${id}/panel.html`, 'PUT');
const tab = await openPage();
await new Promise((r) => setTimeout(r, 1500));
await evaluate(tab.webSocketDebuggerUrl, 'chrome.runtime.reload()');
await new Promise((r) => setTimeout(r, 2500));
const check = await openPage();
await new Promise((r) => setTimeout(r, 1500));
const version = await evaluate(check.webSocketDebuggerUrl, 'chrome.runtime.getManifest().version');
await fetch(`${base}/json/close/${check.id}`).catch(() => {});
if (version !== manifest.version) throw new Error(`Reload failed: the browser runs ${version}, the folder has ${manifest.version}.`);
console.log(`Reloaded ${manifest.name} ${version} (${id}). The wallet is locked: unlock it with your password.`);
