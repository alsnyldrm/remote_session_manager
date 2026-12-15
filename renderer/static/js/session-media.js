import { tx } from './language.js';
import { get, media } from './api.js';
import { confirmDialog, copyText, el, fmtDate, formDialog, openDialog, toast } from './ui.js';

function frameSurface() {
  const image = el('img', { class: 'media-preview', alt: tx('Uzak masaüstü görüntüsü'), hidden: true });
  let url = null;
  return {
    image,
    show(bytes) {
      const next = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
      if (url) URL.revokeObjectURL(url);
      url = next;
      image.src = url;
      image.hidden = false;
    },
    close() {
      image.removeAttribute('src');
      if (url) URL.revokeObjectURL(url);
      url = null;
    },
  };
}

export async function recordTab(tab) {
  if (!tab) return;
  if (tab.recording) { await tab.perform('record-stop'); return; }
  const confirmed = await confirmDialog(tx('Bu sekmenin görüntüsü şifreli oturum kaydı olarak bu bilgisayarda saklansın mı?'),
    { title: tx('Oturum kaydını başlat'), okLabel: tx('Kaydı başlat') });
  if (confirmed) await tab.perform('record-start', { confirm: true });
}

export async function shareTab(tab) {
  if (!tab) return;
  if (tab.sharing) { await tab.perform('share-stop'); return; }
  try {
    const { addresses } = await media('endpoints');
    if (!addresses.length) { toast(tx('İzleme daveti için yerel ağ adresi bulunamadı.'), 'warn'); return; }
    const picked = await formDialog({
      title: tx('Oturumu paylaşıma aç'), okLabel: tx('Daveti oluştur'), icon: 'remote',
      intro: tx('Davet bir izleyici tarafından 10 dakika içinde kullanılabilir. İzleyici sekme açıkken ekranı görür.'),
      fields: [{ name: 'address', label: tx('Yerel ağ adresi'), type: 'select', options: addresses.map((address) => ({ value: address, label: address })) }],
    });
    if (!picked) return;
    const result = await tab.perform('share-start', { address: picked.address, confirm: true });
    if (!result) return;
    const field = el('textarea', { class: 'field-input mono', readonly: true, rows: 4, 'aria-label': tx('İzleme daveti') });
    field.value = result.code;
    openDialog({
      title: tx('İzleme daveti'), icon: 'remote', width: 620,
      body: el('div', {}, el('p', {}, tx('Davet kodunu izleyiciye iletin. Son kullanım: ') + fmtDate(new Date(result.expires).toISOString())), field),
      buttons: [
        { label: tx('Kapat') },
        { label: tx('Kodu kopyala'), primary: true, onClick: async () => { await copyText(field.value); toast(tx('Davet kodu kopyalandı.'), 'ok'); return false; } },
      ],
      onClose: () => { field.value = ''; },
    });
  } catch (error) { toast(error.message, 'err'); }
}

export async function watchSession() {
  const input = await formDialog({
    title: tx('Paylaşılan oturumu izle'), okLabel: tx('Bağlan'), icon: 'remote',
    fields: [{ name: 'invite', label: tx('İzleme daveti'), type: 'textarea', rows: 5 }],
  });
  if (!input?.invite?.trim()) return;
  const canvas = frameSurface();
  const status = el('p', { class: 'hint', role: 'status' }, tx('İzleme oturumuna bağlanılıyor…'));
  let closed = false;
  const unsubscribe = window.desktop.onMedia((event) => {
    if (closed) return;
    if (event.type === 'viewer-frame') {
      status.textContent = '';
      canvas.show(event.jpeg);
    } else if (event.type === 'viewer-end') status.textContent = tx('İzleme sona erdi.');
  });
  openDialog({
    title: tx('Paylaşılan oturum'), icon: 'remote', width: 1050,
    body: el('div', { class: 'media-surface' }, status, canvas.image),
    buttons: [{ label: tx('Kapat') }],
    onClose: () => {
      closed = true;
      canvas.close();
      unsubscribe();
      void media('view-close').catch(() => {});
    },
  });
  try {
    await media('view-open', { code: input.invite.trim() });
    if (closed) await media('view-close');
    else status.textContent = tx('Bağlandı. Görüntü bekleniyor…');
  } catch (error) { if (!closed) status.textContent = error.message; }
  finally { input.invite = ''; }
}

async function playRecording(record) {
  const canvas = frameSurface();
  const status = el('p', { class: 'hint', role: 'status' }, tx('Şifreli kayıt açılıyor…'));
  let closed = false;
  let waitTimer;
  let releaseWait;
  openDialog({
    title: record.title + tx(' · Oturum kaydı'), icon: 'monitor', width: 1050,
    body: el('div', { class: 'media-surface' }, status, canvas.image),
    buttons: [{ label: tx('Kapat') }],
    onClose: () => {
      closed = true;
      clearTimeout(waitTimer);
      releaseWait?.();
      canvas.close();
      void media('play-close').catch(() => {});
    },
  });
  try {
    await media('play-open', { id: record.id });
    if (closed) { await media('play-close'); return; }
    while (!closed) {
      const frame = await media('play-next');
      if (frame.ended) { status.textContent = tx('Kayıt tamamlandı.'); break; }
      if (frame.wait > 0) await new Promise((resolve) => {
        releaseWait = resolve;
        waitTimer = setTimeout(resolve, frame.wait);
      });
      if (!closed) { status.textContent = ''; canvas.show(frame.jpeg); }
    }
  } catch (error) { if (!closed) status.textContent = error.message; }
}

export function recordingLibrary() {
  const list = el('div', { class: 'recording-list' }, el('p', { class: 'hint' }, tx('Yükleniyor…')));
  const load = async () => {
    try {
      const records = await get('/api/recordings');
      list.replaceChildren(...records.map((entry) => el('div', { class: 'recording-row' },
        el('div', {}, el('b', {}, entry.title), el('div', { class: 'hint' },
          fmtDate(entry.at) + ' · ' + String(Math.round(entry.duration / 1000)) + tx(' sn'))),
        el('div', { class: 'row-actions' },
          el('button', { class: 'btn', onclick: () => playRecording(entry) }, tx('Oynat')),
          el('button', { class: 'btn danger', onclick: async () => {
            if (!await confirmDialog(tx('Bu oturum kaydı kalıcı olarak silinsin mi?'), { okLabel: tx('Sil'), danger: true })) return;
            try { await media('record-delete', { id: entry.id, confirm: true }); await load(); }
            catch (error) { toast(error.message, 'err'); }
          } }, tx('Sil'))))));
      if (!records.length) list.append(el('p', { class: 'hint' }, tx('Henüz oturum kaydı yok.')));
    } catch (error) { list.replaceChildren(el('p', { class: 'hint' }, error.message)); }
  };
  void load();
  openDialog({ title: tx('Oturum kayıtları'), icon: 'list', width: 690, body: list, buttons: [{ label: tx('Kapat') }] });
}
