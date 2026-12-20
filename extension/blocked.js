// Shown instead of a site on the phishing list (the browser redirects here; the original URL is in the hash).
import { api, call, h, fill, icon, brandMark, notice, t, loadLang } from './ui.js';

const url = (() => { try { const u = new URL(location.hash.slice(1)); return /^https?:$/.test(u.protocol) ? u : null; } catch { return null; } })();
const host = url?.hostname ?? '';

async function leave() {
  const tab = await api.tabs.getCurrent().catch(() => null);
  if (tab?.id != null) api.tabs.remove(tab.id);
  else location.replace('about:blank');
}

async function proceed() {
  await call('allowSite', { host });
  location.replace(url.href);
}

loadLang().finally(() => {
  document.title = t('phish.title');
  fill(document.getElementById('app'), h('main', { class: 'blocked stack' },
    brandMark(),
    h('span', { class: 'coin danger' }, icon('alert')),
    h('h1', {}, t('phish.title')),
    h('p', { class: 'lead' }, t('phish.text', { host })),
    notice('danger', 'alert', t('phish.neverTitle'), t('phish.neverText')),
    h('button', { class: 'btn primary full', onclick: leave }, icon('close'), t('phish.leave')),
    h('small', {}, t('phish.source')),
    url ? h('details', {}, h('summary', {}, t('phish.more')),
      h('p', {}, t('phish.mistake')),
      h('button', { class: 'btn danger small', onclick: proceed }, t('phish.continue', { host }))) : null));
});
