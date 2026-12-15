import { tx } from './language.js';
import { unwrap } from './api.js';
import { el, openDialog } from './ui.js';

export function updateDialog(version) {
  const beta = el('input', { type: 'checkbox', disabled: true });
  const status = el('div', { class: 'hint', role: 'status' });
  const dialog = openDialog({
    title: tx('Yazılım Güncellemesi'), icon: 'download', width: 440,
    body: el('div', { class: 'update-panel' },
      el('div', { class: 'update-version' }, tx('Kurulu sürüm'), el('strong', {}, version)),
      el('label', { class: 'check-row' }, beta, tx('Beta sürümüne katıl')),
      status),
    buttons: [
      { label: tx('Kapat') },
      { id: 'update', label: tx('Güncelle'), icon: 'download', primary: true, onClick: checkUpdates },
    ],
  });

  function channelMessage() {
    return beta.checked ? tx('Kararlı ve beta sürümleri denetlenecek.') : tx('Yalnızca kararlı sürümler denetlenecek.');
  }

  async function syncChannel(enabled) {
    beta.disabled = dialog.buttons.update.disabled = true;
    try {
      beta.checked = await unwrap(window.desktop.betaUpdates(enabled));
      status.textContent = channelMessage();
      beta.disabled = dialog.buttons.update.disabled = false;
    } catch (error) {
      if (enabled !== undefined) {
        beta.checked = !enabled;
        beta.disabled = dialog.buttons.update.disabled = false;
      }
      status.textContent = error.message;
    }
  }
  beta.addEventListener('change', () => syncChannel(beta.checked));
  void syncChannel();

  async function checkUpdates() {
    beta.disabled = true;
    status.textContent = tx('Güncellemeler denetleniyor…');
    try {
      const result = await unwrap(window.desktop.checkUpdates());
      const messages = {
        current: tx('Uygulama güncel.'),
        missing: tx('Kararlı yayında imzalı güncelleme bildirimi bulunamadı.'),
        'private-missing': tx('Kararlı yayın bulunamadı veya cihazın yayın erişimi eksik.'),
        'managed-access': tx('Bu cihaz için güncelleme erişimi hazırlanmalı. Kurulum yöneticisine başvurun.'),
        'access-unreadable': tx('Kayıtlı GitHub güncelleme yetkisi bu Windows hesabında açılamadı. Cihaz erişimini yeniden hazırlayın.'),
        locked: tx('Güncelleme denetimi için kasayı açın.'),
        available: tx('Windows x64 güncellemesi hazır.'),
      };
      status.textContent = messages[result?.state] || channelMessage();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      beta.disabled = false;
    }
    return false;
  }
}
