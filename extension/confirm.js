// Approval window for dApp requests. It lives outside the page, so a site cannot draw or fake it.
import { call, h, fill, short, accountLabel, icon, badge, notice, intro, kv, brandMark, intentCard, simulationCard, checks, blockedNotice, errorBox, skeleton, keepAlive, t, loadLang, loadLogos } from './ui.js';

const root = document.getElementById('app');
const id = location.hash.slice(1);
keepAlive();

let req = null; // the request on screen (approval:get)

const answer = async (approved) => {
  let hw = null;
  // A Ledger account signs on the device; the background checks the signature before using it.
  if (approved && req?.account?.ledger && ['tx', 'message', 'typed'].includes(req.kind)) {
    hw = await (await import('./ledger.js')).sign(await call('hwPayload', { approval: id }));
  }
  await call('approval:resolve', { id, approved, hw });
  window.close();
};

/** Window frame: header, origin, account line, body, footer buttons. */
function frame(r, body, buttons) {
  const origin = r ? h('div', { class: 'origin' }, h('span', { class: 'coin uni' }, icon('globe')),
    h('div', { class: 'grow' }, h('small', {}, t('confirm.requestedBy')), h('strong', {}, r.origin)), icon('external')) : null;
  const acct = r?.account ? h('div', { class: 'confirmation-account' }, h('span', { class: 'avatar' }, r.account.watch ? icon('eye') : r.account.index + 1),
    `${accountLabel(r.account)} · ${short(r.account.address)}`) : null;
  fill(root, h('article', { class: 'wallet confirm' },
    h('header', { class: 'wallet-header' }, h('div', { class: 'row between top' }, brandMark(), badge('', 'shield', t('confirm.badge')))),
    h('div', { class: 'wallet-body' }, origin, acct, body),
    h('footer', { class: 'wallet-footer' }, h('div', { class: 'row' }, buttons))));
}

const reject = (primary = false) => h('button', { class: `btn${primary ? ' primary' : ''}`, onclick: () => answer(false) }, t('confirm.reject'));
const close = () => h('button', { class: 'btn', onclick: () => window.close() }, t('common.close'));

/** Approve button; high-risk requests swap emphasis so the safe choice is the primary one. */
function approveButtons(label, { enabled = true, risky = false, out }) {
  const ok = h('button', { class: `btn ${risky ? 'danger' : 'primary'}`, disabled: !enabled }, risky ? t('confirm.signAnyway') : label);
  ok.addEventListener('click', async () => {
    ok.disabled = true;
    ok.textContent = req?.account?.ledger ? t('hw.confirmOnDevice') : t('confirm.working');
    out.replaceChildren();
    try {
      await answer(true);
    } catch (e) {
      if (e.code === 4100) return load(); // locked meanwhile: show unlock again
      fill(out, errorBox(e));
      ok.disabled = false;
      ok.textContent = t('common.tryAgain');
    }
  });
  return [reject(risky), ok];
}

const VIEWS = {
  connect: (r, v, out) => [[
    intro(t('confirm.connectTitle'), t('confirm.connectText', { network: v.network })),
    notice('good', 'shield', t('confirm.safeTitle'), t('confirm.safeText')),
    kv([[t('confirm.account'), v.address], [t('check.network'), v.network]]), out,
  ], approveButtons(t('confirm.connect'), { out })],
  tx: (r, v, out) => [[
    intro(t('confirm.txTitle', { network: v.network })),
    out,
    v.preflight.ok ? null : blockedNotice(v.preflight),
    intentCard(v.intent),
    simulationCard(v.simulation, v.chainId, v.symbol),
    checks(v.preflight, v.maxFee),
  ], approveButtons(v.preflight.ok ? t('review.confirm') : t('review.blocked'), { enabled: v.preflight.ok, risky: v.intent.risk === 'high', out })],
  message: (r, v, out) => [[
    intro(t('confirm.signTitle')), intentCard(v.intent), out,
  ], approveButtons(t('confirm.sign'), { risky: v.intent.risk === 'high', out })],
  typed: (r, v, out) => [[
    intro(t('confirm.signTitle')), intentCard(v.intent),
    v.intent.risk === 'high' ? notice('warn', 'alert', t('confirm.beforeTitle'), t('confirm.beforeText')) : null, out,
  ], approveButtons(t('confirm.sign'), { risky: v.intent.risk === 'high', out })],
  switchChain: (r, v, out) => [[
    intro(t('confirm.switchTitle'), t('confirm.switchText', { site: new URL(r.origin).host, from: v.from, to: v.to })),
    notice('', 'info', t('confirm.switchNoteTitle'), t('confirm.switchNote')), out,
  ], approveButtons(t('confirm.switch'), { out })],
  addChain: (r, { chain: c }, out) => [[
    intro(t('confirm.addChainTitle')),
    kv([[t('confirm.name'), String(c.chainName ?? '?')], [t('confirm.chainId'), String(Number(c.chainId))], [t('confirm.currency'), String(c.nativeCurrency?.symbol ?? '?')],
      ...(c.rpcUrls ?? []).map((u, i) => [i ? '' : t('confirm.rpcUrl'), h('span', { class: 'mono', title: String(u) }, String(u))])]),
    notice('warn', 'alert', t('confirm.rpcTrust'), t('confirm.rpcTrustText')),
    out,
  ], approveButtons(t('confirm.addChain'), { out })],
};

function unlockView(r) {
  const pw = h('input', { type: 'password', autocomplete: 'current-password', placeholder: t('common.password') });
  const out = h('div');
  const go = async () => {
    try { await call('unlock', { password: pw.value }); load(); } catch (e) { fill(out, errorBox(e)); }
  };
  pw.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  frame(r, [intro(t('confirm.unlockTitle'), t('confirm.unlockText')), h('label', { class: 'field' }, t('common.password'), pw), out],
    [reject(), h('button', { class: 'btn primary', onclick: go }, t('common.unlock'))]);
  pw.focus();
}

async function load() {
  frame(null, skeleton(t('confirm.loading')), [reject(), h('button', { class: 'btn primary', disabled: true }, t('confirm.loadingBtn'))]);
  try {
    const r = req = await call('approval:get', { id });
    if (!r.hasVault) return frame(r, intro(t('confirm.noWalletTitle'), t('confirm.noWalletText')), [close()]);
    if (r.locked) return unlockView(r);
    if (r.account?.watch && ['tx', 'message', 'typed'].includes(r.kind)) {
      return frame(r, [intro(t('confirm.signTitle')), notice('warn', 'eye', t('watch.cannotSign'), t('watch.cannotSignText'))], [reject(true)]);
    }
    const out = h('div');
    const [body, buttons] = VIEWS[r.kind](r, r.view, out);
    // A listed phishing site, or a look-alike of a known one, gets the warning above everything else.
    const host = new URL(r.origin).hostname;
    const site = r.site?.status === 'blocked' ? notice('danger', 'alert', t('phish.confirmTitle'), t('phish.confirmText', { host }))
      : r.site?.status === 'lookalike' ? notice('danger', 'alert', t('phish.lookalikeTitle'), t('phish.lookalikeText', { host, target: r.site.matched })) : null;
    frame(r, [site, ...body], buttons);
  } catch (e) {
    frame(null, e.code === 'expired'
      ? notice('danger', 'fail', t('confirm.expiredTitle'), t('confirm.expiredText'), h('div', {}, h('strong', {}, t('err.whatToDo')), h('p', {}, t('confirm.expiredAction'))))
      : errorBox(e), [close()]);
  }
}

Promise.all([loadLang(), loadLogos()]).then(load, load);
