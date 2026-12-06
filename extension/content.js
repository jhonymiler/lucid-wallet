// Isolated-world bridge between the page provider (inpage.js) and the background.
// Connects lazily, so pages that never use a wallet never wake the background.
const api = globalThis.browser ?? globalThis.chrome;
const target = location.origin === 'null' ? '*' : location.origin;
const inFlight = new Set();
let port = null;

const toPage = (m) => window.postMessage({ target: 'lucid-inpage', ...m }, target);

function getPort() {
  if (port) return port;
  port = api.runtime.connect({ name: 'provider' });
  port.onMessage.addListener((m) => {
    if (m.id != null) inFlight.delete(m.id);
    toPage(m);
  });
  port.onDisconnect.addListener(() => {
    port = null;
    // The background restarted: fail in-flight requests instead of hanging the dApp.
    for (const id of inFlight) toPage({ id, error: { code: 4900, message: 'Lucid restarted. Please try again.' } });
    inFlight.clear();
  });
  return port;
}

window.addEventListener('message', (e) => {
  const m = e.data;
  if (e.source !== window || m?.target !== 'lucid-content') return;
  inFlight.add(m.id);
  try {
    getPort().postMessage({ id: m.id, method: m.method, params: m.params });
  } catch {
    port = null;
    getPort().postMessage({ id: m.id, method: m.method, params: m.params });
  }
});
