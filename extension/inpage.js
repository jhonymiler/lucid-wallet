// Runs in the page (world MAIN). Exposes an EIP-1193 provider, announced via EIP-6963.
// It never touches keys: every request is relayed to the extension background.
(() => {
  if (window.__lucidInjected) return;
  window.__lucidInjected = true;

  const target = location.origin === 'null' ? '*' : location.origin;
  const pending = new Map();
  const listeners = new Map();
  let nextId = 0;

  const emit = (event, data) => (listeners.get(event) ?? []).forEach((fn) => {
    try { fn(data); } catch (e) { console.error(e); }
  });

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (e.source !== window || m?.target !== 'lucid-inpage') return;
    if (m.event) return emit(m.event, m.data);
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(Object.assign(new Error(m.error.message), { code: m.error.code }));
    else p.resolve(m.result);
  });

  const provider = Object.freeze({
    isLucid: true,
    request({ method, params } = {}) {
      if (typeof method !== 'string') return Promise.reject(Object.assign(new Error('Invalid request'), { code: -32600 }));
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        window.postMessage({ target: 'lucid-content', id, method, params }, target);
      });
    },
    on(event, fn) {
      listeners.set(event, [...(listeners.get(event) ?? []), fn]);
      return provider;
    },
    removeListener(event, fn) {
      listeners.set(event, (listeners.get(event) ?? []).filter((f) => f !== fn));
      return provider;
    },
    // Legacy callers.
    enable: () => provider.request({ method: 'eth_requestAccounts' }),
  });

  const info = Object.freeze({
    uuid: crypto.randomUUID(),
    name: 'Lucid',
    rdns: 'invalid.lucid.wallet',
    icon: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="30" fill="#ff793d"/><g transform="translate(64 64.6) scale(1.25)" fill="none" stroke="#251006" stroke-width="9" stroke-linejoin="round"><path d="M-29-32v63h60M-12-32h43v45"/><path d="m-9 10 24-24" stroke-width="7" stroke-linecap="round"/></g></svg>'),
  });
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
  window.addEventListener('eip6963:requestProvider', announce);
  announce();

  // Legacy window.ethereum only if no other wallet took it: we never fight over it (EIP-6963 is the real path).
  if (!('ethereum' in window)) {
    Object.defineProperty(window, 'ethereum', { value: provider, configurable: true, writable: true });
  }
})();
