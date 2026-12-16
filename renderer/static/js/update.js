import { tx } from './language.js';
import { unwrap } from './api.js';
import { el, fmtBytes, openDialog } from './ui.js';

let current;
let installedVersion;

// The palette is available only after the workspace has been unlocked.
function present(offer) {
  if (!offer || !document.getElementById('lockScreen').hidden) return;
  if (!current) updateDialog(installedVersion, offer);
  else current.showOffer(offer);
}
window.desktop.onUpdateOffer(present);

export async function showPendingUpdate(version) {
  installedVersion = version;
  try { present(await unwrap(window.desktop.pendingUpdate())); }
  catch { /* The vault may have locked again. */ }
}

export function updateDialog(version, initial = null) {
  if (current) return;
  let offer, downloading = false;
  const beta = el('input', { type: 'checkbox', disabled: true });
  const channel = el('label', { class: 'check-row' }, beta, tx('Beta sürümüne katıl'));
  const status = el('div', { class: 'hint', role: 'status' });
  const details = el('div', { class: 'update-details', hidden: true });
  const percent = el('strong');
  const size = el('span', { class: 'hint' });
  const bar = el('progress', { max: 100, value: 0, 'aria-label': tx('Kurucu indiriliyor…') });
  const meter = el('div', { class: 'update-meter', hidden: true }, bar, size, percent);
  const dialog = openDialog({
    title: tx('Yazılım Güncellemesi'), icon: 'download', width: 376,
    body: el('div', { class: 'update-panel' },
      el('div', { class: 'update-version' }, tx('Kurulu sürüm'), el('strong', {}, version)),
      channel, details, status, meter),
    buttons: [
      { id: 'close', label: tx('Kapat') },
      { id: 'check', label: tx('Güncellemeleri denetle'), primary: true, onClick: checkUpdates },
      { id: 'install', label: tx('İndir ve kur'), icon: 'download', primary: true, onClick: install },
    ],
    beforeClose: () => !downloading,
    onClose: () => {
      stopProgress();
      current = null;
      if (offer && !downloading) void window.desktop.decideUpdate(offer.id, false);
    },
  });
  current = { showOffer };
  dialog.el.classList.add('update-dialog');
  const buttons = dialog.buttons;
  const dismiss = dialog.el.querySelector('.x');
  buttons.install.hidden = true;
  buttons.check.disabled = true;
  const stopProgress = window.desktop.onUpdateProgress(event => {
    if (!downloading || event.id !== offer.id) return;
    if (event.phase === 'download') {
      bar.value = event.percent;
      percent.textContent = event.percent + '%';
      size.textContent = fmtBytes(event.received) + ' / ' + fmtBytes(event.total);
    } else {
      status.textContent = event.phase === 'verify' ? tx('Kurucu doğrulanıyor…') : tx('Kurulum başlatılıyor…');
    }
  });

  function showOffer(result) {
    if (downloading || offer || !dialog.el.isConnected) return;
    offer = result;
    channel.hidden = buttons.check.hidden = true;
    details.hidden = buttons.install.hidden = false;
    buttons.close.textContent = tx('Daha sonra');
    details.replaceChildren(el('div', { class: 'update-version' }, result.beta ? tx('Beta güncellemesi') : tx('Yeni sürüm'),
      el('strong', {}, result.version)));
    if (result.changes.length) details.append(el('ul', {}, ...result.changes.map(line => el('li', {}, tx(line)))));
    status.textContent = tx('Kurulum sırasında uygulama ve açık oturumlar kapanacak.');
    buttons.close.focus();
  }

  async function syncChannel(enabled) {
    beta.disabled = buttons.check.disabled = true;
    try {
      beta.checked = await unwrap(window.desktop.betaUpdates(enabled));
      if (!offer) status.textContent = beta.checked ? tx('Kararlı ve beta sürümleri denetlenecek.') : tx('Yalnızca kararlı sürümler denetlenecek.');
    } catch (error) {
      if (enabled !== undefined) beta.checked = !enabled;
      if (!offer) status.textContent = error.message;
    } finally {
      beta.disabled = buttons.check.disabled = false;
    }
  }

  async function checkUpdates() {
    beta.disabled = true;
    status.textContent = tx('Güncellemeler denetleniyor…');
    try {
      const result = await unwrap(window.desktop.checkUpdates());
      if (result?.installable && result.state === 'available') {
        if (dialog.el.isConnected) showOffer(result);
        else if (current) current.showOffer(result);
        else await window.desktop.decideUpdate(result.id, false);
        return false;
      }
      const messages = {
        current: tx('Uygulama güncel.'),
        missing: tx('Kararlı yayında imzalı güncelleme bildirimi bulunamadı.'),
        'private-missing': tx('Kararlı yayın bulunamadı veya cihazın yayın erişimi eksik.'),
        'managed-access': tx('Bu cihaz için güncelleme erişimi hazırlanmalı. Kurulum yöneticisine başvurun.'),
        'access-unreadable': tx('Kayıtlı GitHub güncelleme yetkisi bu Windows hesabında açılamadı. Cihaz erişimini yeniden hazırlayın.'),
        locked: tx('Güncelleme denetimi için kasayı açın.'),
        available: tx('Windows x64 güncellemesi hazır.'),
      };
      if (!offer) status.textContent = messages[result?.state] || tx('Güncelleme işlemi sürüyor.');
    } catch (error) {
      if (!offer) status.textContent = error.message;
    } finally {
      beta.disabled = false;
    }
    return false;
  }

  async function install() {
    if (!offer || downloading) return false;
    downloading = dismiss.disabled = true;
    dialog.foot.hidden = true;
    meter.hidden = false;
    bar.value = 0;
    percent.textContent = '0%';
    size.textContent = '';
    status.textContent = tx('Kurucu indiriliyor…');
    try {
      await unwrap(window.desktop.decideUpdate(offer.id, true));
    } catch (error) {
      offer = null;
      downloading = dismiss.disabled = false;
      dialog.foot.hidden = channel.hidden = buttons.check.hidden = false;
      buttons.install.hidden = meter.hidden = details.hidden = true;
      buttons.close.textContent = tx('Kapat');
      status.textContent = error.message;
    }
    return false;
  }

  beta.addEventListener('change', () => syncChannel(beta.checked));
  if (initial) showOffer(initial);
  void syncChannel();
}
