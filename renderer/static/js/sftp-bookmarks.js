import { tx } from './language.js';
import { api, on, emit } from './api.js';
import { el, icon, showMenu, toast } from './ui.js';

export function sftpBookmarks(tid, navigate, onChange = () => {}) {
  const endpoint = `/api/sftp/${tid}/bookmarks`;
  const source = {};
  let items = [], serverKey = '', target = null, ready = false, busy = false, enabled = false, disposed = false;
  const star = el('button', { class: 'tb-btn sftp-bookmark-toggle', type: 'button', disabled: true, 'aria-pressed': 'false' }, icon('star'));
  const list = el('button', { class: 'tb-btn sftp-bookmark-list', type: 'button', title: tx('Bu sunucunun yer imleri'), 'aria-haspopup': 'menu' }, icon('star'), tx('Yer imleri'), icon('chev-d', 'sm'));
  const has = (path) => items.some((item) => item.path === path);
  const actionLabel = (item) => has(item.path) ? tx('Yer imlerinden kaldır') : tx('Yer imlerine ekle');

  function draw() {
    const active = !!target && has(target.path);
    star.classList.toggle('on', active);
    star.setAttribute('aria-pressed', String(active));
    star.title = target ? `${actionLabel(target)}: ${target.path}` : tx('Yer imleri için tek bir dosya veya klasör seçin');
    star.setAttribute('aria-label', star.title);
    star.disabled = !ready || busy || !enabled || !target;
    list.disabled = busy;
  }
  function apply(result) {
    if (disposed) return;
    items = (result.bookmarks || []).map((item) => ({ path: item.path, kind: item.kind || 'directory' }));
    serverKey = JSON.stringify(result.server);
    ready = true;
    draw();
    onChange();
  }
  async function refresh() { apply(await api('GET', endpoint)); }
  async function change(item, starred) {
    if (busy || disposed) return;
    busy = true; draw();
    try {
      apply(await api('PUT', endpoint, { path: item.path, kind:item.kind, starred }));
      emit('sftp-bookmarks', { source, serverKey });
      toast(starred ? tx('Öğe yer imlerine eklendi.') : tx('Öğe yer imlerinden kaldırıldı.'), 'ok', 1800);
    } finally { busy = false; if (!disposed) draw(); }
  }
  function contextItem(item) {
    return { label: actionLabel(item), icon: 'star', disabled: !ready || busy, action: () => change(item, !has(item.path)) };
  }
  const report = (error) => { if (!disposed) toast(error.message, 'err'); };
  star.addEventListener('click', () => { if (target) change(target, !has(target.path)).catch(report); });
  list.addEventListener('click', async (event) => {
    if (busy) return;
    busy = true; draw();
    try {
      await refresh();
      if (disposed) return;
      const choices = items.map((item) => ({ label: item.path, icon: item.kind === 'file' ? 'new' : 'folder', action: () => navigate(item) }));
      const menu = showMenu(0, 0, [
        { title: tx('Bu sunucunun yer imleri') },
        ...(choices.length ? choices : [{ label: tx('Henüz yer imi yok'), disabled: true }]),
        '-',
        ...(target ? [{ ...contextItem(target), disabled: !enabled }] : [{ label: tx('Bir dosya veya klasör seçin'), disabled: true }]),
        ...(items.length ? [{ label: tx('Yer imini kaldır'), icon: 'trash', submenu: items.map((item) => ({ label: item.path, action: () => change(item, false) })) }] : []),
      ], { anchor: list });
      menu.classList.add('sftp-bookmark-menu');
      if (event.detail === 0) menu.querySelector('.menu-item:not(:disabled)')?.focus();
    } catch (error) { report(error); }
    finally { busy = false; if (!disposed) draw(); }
  });
  const unsubscribe = on('sftp-bookmarks', (event) => {
    if (event.source !== source && event.serverKey === serverKey) refresh().catch(report);
  });
  draw();
  refresh().catch(report);
  return {
    controls: [star, list], has, contextItem,
    setTarget(item, canUse = true) { target = item; enabled = canUse; draw(); },
    dispose() { disposed = true; unsubscribe(); },
  };
}
