// Ledger over WebHID (experimental): the Ethereum app's documented APDUs, with no Ledger library.
// Runs in pages only (WebHID needs a page and a user gesture). The device never reveals keys: it returns
// addresses and signatures, and the background rebuilds and checks every signature before using it.
import { t } from './ui.js';

const VENDOR = 0x2c97;
const CHANNEL = 0x0101;
const TAG = 0x05;
const PACKET = 64;
const CLA = 0xe0;
const INS = { address: 0x02, tx: 0x04, personal: 0x08, typedHashed: 0x0c };
// Derivations offered when adding accounts: Ledger Live (one account per index) and the older MEW/legacy one.
export const PATHS = { live: (i) => `44'/60'/${i}'/0/0`, legacy: (i) => `44'/60'/0'/${i}` };

let device = null;

async function open() {
  if (!navigator.hid) throw new Error(t('hw.noWebHid'));
  device ??= (await navigator.hid.getDevices()).find((d) => d.vendorId === VENDOR) ?? null;
  device ??= (await navigator.hid.requestDevice({ filters: [{ vendorId: VENDOR }] }))[0] ?? null;
  if (!device) throw new Error(t('hw.notFound'));
  if (!device.opened) await device.open();
  return device;
}

// HID framing: each 64-byte report is channel(2) tag(1) sequence(2) + data; the first carries the APDU length.
function frames(apdu) {
  const data = new Uint8Array(apdu.length + 2);
  data.set([apdu.length >> 8, apdu.length & 255]);
  data.set(apdu, 2);
  const out = [];
  for (let off = 0, seq = 0; off < data.length; seq++) {
    const p = new Uint8Array(PACKET);
    p.set([CHANNEL >> 8, CHANNEL & 255, TAG, seq >> 8, seq & 255]);
    const chunk = data.subarray(off, off + PACKET - 5);
    p.set(chunk, 5);
    out.push(p);
    off += chunk.length;
  }
  return out;
}

const STATUS = { 0x6985: 'hw.rejected', 0x5515: 'hw.locked', 0x6d00: 'hw.openApp', 0x6e00: 'hw.openApp', 0x6e01: 'hw.openApp', 0x6511: 'hw.openApp', 0x6a80: 'hw.blindSigning' };

async function exchange(apdu) {
  const d = await open();
  const reply = new Promise((resolve, reject) => {
    let buf = new Uint8Array(0), need = 0, seq = 0;
    const done = (fn, v) => { d.removeEventListener('inputreport', onReport); clearTimeout(timer); fn(v); };
    const onReport = (e) => {
      const p = new Uint8Array(e.data.buffer);
      if (((p[0] << 8) | p[1]) !== CHANNEL || p[2] !== TAG || ((p[3] << 8) | p[4]) !== seq) return;
      let body = p.subarray(5);
      if (seq++ === 0) { need = (body[0] << 8) | body[1]; body = body.subarray(2); }
      const merged = new Uint8Array(buf.length + body.length);
      merged.set(buf);
      merged.set(body, buf.length);
      buf = merged;
      if (buf.length >= need) done(resolve, buf.slice(0, need));
    };
    // The user may take a while to read the device screen.
    const timer = setTimeout(() => done(reject, new Error(t('hw.timeout'))), 180_000);
    d.addEventListener('inputreport', onReport);
  });
  for (const f of frames(apdu)) await d.sendReport(0, f);
  const res = await reply;
  const sw = (res[res.length - 2] << 8) | res[res.length - 1];
  if (sw !== 0x9000) throw Object.assign(new Error(t(STATUS[sw] ?? 'hw.status', { code: sw.toString(16) })), { code: 'hw' });
  return res.subarray(0, -2);
}

const apdu = (ins, p1, data) => Uint8Array.from([CLA, ins, p1, 0x00, data.length, ...data]);
const hexBytes = (h) => Uint8Array.from(h.replace(/^0x/, '').match(/../g) ?? [], (b) => parseInt(b, 16));
const toHex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

function pathBytes(path) {
  const parts = path.split('/').map((p) => (p.endsWith("'") ? (parseInt(p, 10) | 0x80000000) >>> 0 : parseInt(p, 10)));
  const out = new Uint8Array(1 + parts.length * 4);
  out[0] = parts.length;
  parts.forEach((n, i) => new DataView(out.buffer).setUint32(1 + i * 4, n));
  return out;
}

// First APDU: path + head; then 0x80 continuations of at most 255 bytes.
async function chunked(ins, first, rest) {
  const all = new Uint8Array(first.length + rest.length);
  all.set(first);
  all.set(rest, first.length);
  let res;
  for (let off = 0; off < all.length; off += 255) res = await exchange(apdu(ins, off === 0 ? 0x00 : 0x80, all.subarray(off, off + 255)));
  return res;
}

const vrs = (res) => ({ v: res[0], r: toHex(res.subarray(1, 33)), s: toHex(res.subarray(33, 65)) });

export async function getAddress(path) {
  const res = await exchange(apdu(INS.address, 0x00, pathBytes(path)));
  const pk = res[0];
  const len = res[1 + pk];
  return '0x' + new TextDecoder().decode(res.subarray(2 + pk, 2 + pk + len));
}

export const signTransaction = async (path, payloadHex) => vrs(await chunked(INS.tx, pathBytes(path), hexBytes(payloadHex)));

export async function signPersonalMessage(path, messageHex) {
  const msg = hexBytes(messageHex);
  const head = new Uint8Array(pathBytes(path).length + 4);
  head.set(pathBytes(path));
  new DataView(head.buffer).setUint32(head.length - 4, msg.length);
  return vrs(await chunked(INS.personal, head, msg));
}

export const signTypedDataHashed = async (path, domainHex, messageHex) =>
  vrs(await exchange(apdu(INS.typedHashed, 0x00, [...pathBytes(path), ...hexBytes(domainHex), ...hexBytes(messageHex)])));

/** Signs what the background asked for (`hwPayload`), returning { v, r, s } for it to check and use. */
export function sign(job) {
  if (job.kind === 'tx') return signTransaction(job.path, job.payload);
  if (job.kind === 'message') return signPersonalMessage(job.path, job.message);
  return signTypedDataHashed(job.path, job.domain, job.messageHash);
}

// For tests: framing and path encoding without a device.
export const _internals = { frames, pathBytes };
