import { tx } from './language.js';
// Yalnız parmak izi gösterilip açıkça onaylanan anahtarlar otomatik tanınır.
import { post } from './api.js';
import { el, icon, openDialog, toast } from './ui.js';

export async function hostKeyApprovalDialog({ ids = [], host = '', port = 22 } = {}) {
  const tbody = el('tbody');
  const status = el('p', { class: 'hint', role: 'status' }, tx('SSH anahtarları getiriliyor…'));
  const selected = new Map();
  let closed = false;
  const ack = el('input', { type: 'checkbox' });
  const table = el('table', { class: 'grid host-key-preview' },
    el('thead', {}, el('tr', {}, ...[tx('Seç'), tx('Sunucu'), tx('Algoritma / Parmak izi'), tx('Durum')].map((v) => el('th', {}, v)))), tbody);
  const dialog = openDialog({ title: tx('SSH Anahtarlarını Onayla — Sonraki Bağlantılarda Otomatik Kabul'), icon: 'shield', width: 1050,
    body: el('div', {}, el('p', { class: 'hint' }, tx('Parmak izlerini sistem yöneticinizden doğrulayın, kabul edeceğiniz satırları seçin. Kaydedilen anahtar eşleştiğinde yeni uyarı açılmaz. Değişen anahtarlar otomatik kabul edilmez.')),
      status, el('div', { class: 'table-wrap host-key-table' }, table),
      el('label', { class: 'check-row host-key-confirm' }, ack, tx('Seçtiğim parmak izlerini doğruladım; eşleşen anahtarlar sonraki bağlantılarda otomatik kabul edilsin.'))),
    onClose: () => { closed = true; },
    buttons: [{ label: tx('İptal') }, { label: tx('Onayla ve otomatik kabul et'), primary: true, onClick: async () => {
      if (!selected.size || !ack.checked) { toast(tx('En az bir anahtar seçip doğrulama kutusunu işaretleyin.'), 'warn'); return false; }
      const values = [...selected.values()]; let total = 0;
      for (let offset = 0; offset < values.length; offset += 100) {
        const result = await post('/api/host-keys/approve', { keys: values.slice(offset, offset + 100), confirmed: true }); total += result.count;
      }
      toast(`${total}${tx(" SSH anahtarı kaydedildi. Eşleşen anahtarlar otomatik kabul edilecek.")}`, 'ok');
    } }],
  });
  dialog.buttons[tx('Onayla ve otomatik kabul et')].disabled = true;
  try {
    const batches = ids.length ? Array.from({ length: Math.ceil(ids.length / 100) }, (_, n) => ({ ids: ids.slice(n * 100, (n + 1) * 100) })) : [{ host, port }];
    let loaded = 0;
    for (const batch of batches) {
      const response = await post('/api/host-keys/preview', batch);
      if (closed) return;
      for (const key of response.keys) {
        loaded++;
        const cb = el('input', { type: 'checkbox', disabled: !!key.error || key.changed || key.trusted, 'aria-label': `${key.host}:${key.port}${tx(" anahtarını seç")}` });
        cb.addEventListener('change', () => { const id = `${key.host}:${key.port}`; if (cb.checked) selected.set(id, { host: key.host, port: key.port, public_key: key.public_key, fingerprint: key.fingerprint }); else selected.delete(id); });
        const label = key.error || (key.changed ? tx('Anahtar DEĞİŞMİŞ — terminalden doğrulayın') : key.trusted ? tx('Kayıtlı — otomatik kabul edilir') : tx('Onay bekliyor'));
        tbody.append(el('tr', { class: key.changed ? 'host-key-changed' : '' }, el('td', {}, cb),
          el('td', {}, el('strong', {}, key.name), el('div', { class: 'mono' }, `${key.host}:${key.port}`)),
          el('td', {}, el('div', {}, key.key_type || '—'), el('code', {}, key.fingerprint || '—')), el('td', {}, label)));
      }
      status.textContent = `${loaded}${tx(" sunucunun anahtarı kontrol edildi.")}`;
    }
    dialog.buttons[tx('Onayla ve otomatik kabul et')].disabled = false;
  } catch (e) { if (!closed) { status.textContent = e.message; toast(e.message, 'err'); } }
}
