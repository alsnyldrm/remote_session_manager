import { tx } from './language.js';
// Uzak metin yalnız bu pencerenin belleğinde tutulur; tarayıcı deposuna yazılmaz.
import { api } from './api.js';
import { el, openDialog, formDialog, confirmDialog, toast } from './ui.js';

export async function sftpEditor(tid, initialPath, onSaved) {
  const endpoint = (path) => `/api/sftp/${tid}/text?path=${encodeURIComponent(path)}`;
  const initial = await api('GET', endpoint(initialPath));
  let path = initialPath, revision = initial.revision;
  let original = initial.content.replace(/\r\n?/g, '\n');
  const newline = initial.content.includes('\r\n') ? 'crlf' : initial.content.includes('\r') ? 'cr' : 'lf';
  let busy = false;
  const text = el('textarea', { class: 'sftp-editor-text', 'aria-label': tx('Dosya içeriği'), spellcheck: 'false', wrap: 'off', autocomplete: 'off', autocapitalize: 'off' });
  text.value = original;
  const pathLabel = el('span', { class: 'sftp-editor-path' }, path);
  const savedLabel = el('span', { role: 'status', 'aria-live': 'polite' });
  const position = el('span');
  const dirty = () => text.value !== original;
  const saveBtn = el('button', { class: 'btn primary', type: 'button', title: tx('Kaydet (Ctrl+S)') }, tx('Kaydet'));
  const saveAsBtn = el('button', { class: 'btn', type: 'button', title: tx('Farklı Kaydet (Ctrl+Shift+S)') }, tx('Farklı Kaydet'));
  const closeBtn = el('button', { class: 'btn', type: 'button' }, tx('Kapat'));
  const wrap = el('input', { type: 'checkbox', 'aria-label': tx('Sözcük kaydır') });
  wrap.addEventListener('change', () => { text.wrap = wrap.checked ? 'soft' : 'off'; });
  const body = el('div', { class: 'sftp-editor' },
    el('div', { class: 'sftp-editor-toolbar' }, saveBtn, saveAsBtn, el('label', { class: 'sftp-editor-wrap' }, wrap, tx('Sözcük kaydır')), closeBtn),
    el('div', { class: 'sftp-editor-location' }, pathLabel, savedLabel), text,
    el('div', { class: 'sftp-editor-status' }, position, el('span', {}, `UTF-8${initial.bom ? ' BOM' : ''} · ${newline.toUpperCase()}`)));

  function update() {
    savedLabel.textContent = busy ? tx('Kaydediliyor…') : dirty() ? tx('Kaydedilmemiş değişiklikler') : tx('Kaydedildi');
    dialog.el.querySelector('.dlg-title > span').textContent = `${dirty() ? '* ' : ''}${path.split('/').pop()}${tx(" — Editör")}`;
    const prefix = text.value.slice(0, text.selectionStart);
    const lines = prefix.split('\n');
    position.textContent = `${tx("Satır ")}${lines.length}${tx(", Sütun ")}${lines.at(-1).length + 1}`;
    saveBtn.disabled = busy || !dirty();
    saveAsBtn.disabled = busy;
    text.readOnly = busy;
  }

  async function save(as = false) {
    if (busy) return false;
    busy = true; update();
    try {
      let target = path, expected = revision;
      if (as) {
        const value = await formDialog({ title: tx('Farklı Kaydet'), okLabel: tx('Kaydet'), fields: [{ name: 'path', label: tx('Uzak dosya yolu'), value: path, required: true, hint: tx('Tam yol veya mevcut klasöre göre bir dosya adı girin.') }] });
        if (!value?.path?.trim()) return false;
        const name = value.path.trim();
        target = name.startsWith('/') ? name : path.slice(0, path.lastIndexOf('/') + 1) + name;
        if (target !== path) {
          expected = null;
          try {
            const existing = await api('GET', endpoint(target));
            if (!(await confirmDialog(`“${target}${tx("” zaten var. Üzerine yazılsın mı?")}`, { title: tx('Farklı Kaydet'), okLabel: tx('Üzerine yaz'), danger: true }))) return false;
            expected = existing.revision;
          } catch (error) {
            // SFTP sunucuları olmayan dosyayı 400 ile bildirir. Exclusive create
            // izin/bağlantı hatalarında da var olan dosyayı asla kesmez.
            if (![400, 404].includes(error.status)) throw error;
          }
        }
      }
      const snapshot = text.value;
      const result = await api('PUT', endpoint(target), { content: snapshot, revision: expected, bom: initial.bom, newline });
      original = snapshot; path = target; revision = result.revision;
      pathLabel.textContent = path;
      pathLabel.title = path;
      toast(tx('Dosya kaydedildi.'), 'ok', 1800);
      onSaved?.();
      return true;
    } catch (error) {
      toast(error.message, 'err');
      return false;
    } finally { busy = false; update(); }
  }

  async function beforeClose() {
    if (busy) return false;
    if (!dirty()) return true;
    const choice = await new Promise((resolve) => {
      openDialog({ title: tx('Değişiklikleri kaydet'), icon: 'warning', width: 460,
        body: el('div', {}, `“${path.split('/').pop()}${tx("” dosyasındaki değişiklikler kaydedilsin mi?")}`),
        buttons: [
          { label: tx('Kaydetme'), onClick: () => { resolve('discard'); } },
          { label: tx('İptal'), onClick: () => { resolve('cancel'); } },
          { label: tx('Kaydet'), primary: true, onClick: () => { resolve('save'); } },
        ], onClose: () => resolve('cancel') });
    });
    return choice === 'discard' || (choice === 'save' && await save());
  }
  const unload = (event) => { if (dirty() || busy) { event.preventDefault(); event.returnValue = ''; } };
  const dialog = openDialog({ title: `${path.split('/').pop()}${tx(" — Editör")}`, icon: 'edit', width: 1040, body, beforeClose,
    onClose: () => { window.removeEventListener('beforeunload', unload); text.value = ''; original = ''; } });
  dialog.el.classList.add('sftp-editor-dialog');
  window.addEventListener('beforeunload', unload);
  text.addEventListener('input', update);
  text.addEventListener('keyup', update);
  text.addEventListener('click', update);
  dialog.el.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault(); event.stopPropagation(); save(event.shiftKey);
    }
  });
  saveBtn.addEventListener('click', () => save());
  saveAsBtn.addEventListener('click', () => save(true));
  closeBtn.addEventListener('click', () => dialog.close());
  update();
}
