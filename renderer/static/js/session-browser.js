import { folderActions, folderBulk, folderTemplates } from './folder-settings.js';
import { tx, language } from './language.js';
import { openTransferManager } from './transfer.js';
// Kayıtlı oturumları klasör, tablo, simge ve ağaç görünümünde yönetir.
import { state, on, post, put, del, savePrefs } from './api.js';
import { el, icon, openDialog, showMenu, showDropdown, formDialog, confirmDialog, toast, fmtDate } from './ui.js';
import { connectionProtocol, symbols } from './shell-ui.js';
import { styleFolders as folderIconDialog } from './icons.js';

const VIEWS = { large: tx('Büyük simgeler'), small: tx('Küçük simgeler'), list: tx('Liste'), details: tx('Ayrıntılar'), tree: tx('Ağaç görünümü') };
const keyOf = (entry) => `${entry.type}:${entry.item.id}`;
export function sessionBrowser(app) {
  if (app.sessionBrowserWindow?.el.isConnected) { app.sessionBrowserWindow.el.focus(); return app.sessionBrowserWindow; }
  let folderId = state.tree.folders.some((f) => f.id === state.prefs.session_browser_folder) ? state.prefs.session_browser_folder : null;
  let view = VIEWS[state.prefs.session_browser_view] ? state.prefs.session_browser_view : 'details';
  let sortKey = 'name', direction = 1, anchorKey = null, visible = [];
  const selected = new Set(), expanded = new Set(state.tree.folders.map((f) => f.id));
  const body = el('div', { class: 'session-browser' });
  const toolbar = el('div', { class: 'browser-toolbar' });
  const address = el('nav', { class: 'browser-breadcrumbs', 'aria-label': tx('Oturum klasörü yolu') });
  const search = el('input', { class: 'field-input browser-search', type: 'search', placeholder: tx('Ad, ana makine veya kullanıcı ara…'), 'aria-label': tx('Oturumlarda ara') });
  const content = el('div', { class: 'browser-content', tabindex: 0, 'aria-label': tx('Kayıtlı oturumlar') });
  const status = el('div', { class: 'hint', role: 'status' });
  const startup = el('input', { type: 'checkbox', checked: state.prefs.show_session_browser });
  startup.addEventListener('change', () => savePrefs({ show_session_browser: startup.checked }));
  let dialog;
  const records = () => [...state.tree.folders.map((item) => ({ type: 'folder', item })), ...state.tree.connections.map((item) => ({ type: 'session', item }))];
  const chosen = () => records().filter((r) => selected.has(keyOf(r)));
  const subtree = (ids) => {
    const set = new Set(ids), queue = [...ids];
    while (queue.length) { const parent = queue.shift(); state.tree.folders.filter((f) => f.parent_id === parent).forEach((f) => { if (!set.has(f.id)) { set.add(f.id); queue.push(f.id); } }); }
    return set;
  };
  const selectedSessions = () => { const entries = chosen(); const ids = subtree(entries.filter((r) => r.type === 'folder').map((r) => r.item.id)); return state.tree.connections.filter((s) => selected.has(`session:${s.id}`) || ids.has(s.folder_id)); };
  const refresh = () => app.reloadTree();
  const setView = (value) => { view = value; savePrefs({ session_browser_view: view }); render(); };
  const viewMenu = () => Object.entries(VIEWS).map(([value, label]) => ({ label, checked: view === value, action: () => setView(value) }));
  function navigate(id) { folderId = id || null; selected.clear(); anchorKey = null; search.value = ''; savePrefs({ session_browser_folder: folderId || '' }); render(); }
  function breadcrumbs() {
    const path = [], seen = new Set(); let id = folderId;
    while (id && !seen.has(id)) { seen.add(id); const f = state.tree.folders.find((x) => x.id === id); if (!f) break; path.unshift(f); id = f.parent_id; }
    address.replaceChildren(el('button', { type: 'button', onclick: () => navigate(null) }, icon('server', 'sm'), tx('Tüm Oturumlar')),
      ...path.flatMap((f) => [el('span', { 'aria-hidden': true }, '›'), el('button', { type: 'button', onclick: () => navigate(f.id) }, f.name)]));
  }
  const compare = (a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
    const av = sortKey === 'type' ? connectionProtocol(a.item) : a.item[sortKey] || '';
    const bv = sortKey === 'type' ? connectionProtocol(b.item) : b.item[sortKey] || '';
    return direction * (typeof av === 'number' ? av - bv : String(av).localeCompare(String(bv), language, { numeric: true }));
  };
  function entries() {
    const filter = search.value.toLocaleLowerCase(language).trim();
    const scope = folderId ? subtree([folderId]) : null;
    if (filter) return records().filter((r) => (!scope || scope.has(r.type === 'folder' ? r.item.parent_id : r.item.folder_id)) &&
      [r.item.name, r.item.host, r.item.username, r.item.description].some((s) => String(s || '').toLocaleLowerCase(language).includes(filter))).sort(compare);
    if (view !== 'tree') return records().filter((r) => (r.type === 'folder' ? r.item.parent_id : r.item.folder_id) === folderId).sort(compare);
    const output = [], visited = new Set();
    const walk = (parent, depth) => records().filter((r) => (r.type === 'folder' ? r.item.parent_id : r.item.folder_id) === parent).sort(compare).forEach((r) => {
      if (visited.has(keyOf(r))) return; visited.add(keyOf(r)); output.push({ ...r, depth });
      if (r.type === 'folder' && expanded.has(r.item.id)) walk(r.item.id, depth + 1);
    });
    walk(folderId, 0); return output;
  }
  function select(entry, event) {
    const key = keyOf(entry), keys = visible.map(keyOf);
    if (event.shiftKey && anchorKey && keys.includes(anchorKey)) {
      const a = keys.indexOf(anchorKey), b = keys.indexOf(key); if (!event.ctrlKey) selected.clear(); keys.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((k) => selected.add(k));
    } else if (event.ctrlKey || event.metaKey) { selected.has(key) ? selected.delete(key) : selected.add(key); anchorKey = key; }
    else { selected.clear(); selected.add(key); anchorKey = key; }
    updateSelection(); content.focus({ preventScroll: true });
  }
  function updateSelection() {
    content.querySelectorAll('[data-entry]').forEach((node) => { const value = selected.has(node.dataset.entry); node.classList.toggle('selected', value); node.setAttribute('aria-selected', String(value)); });
    toolbar.querySelectorAll('[data-needs]').forEach((btn) => { btn.disabled = !selected.size; });
    if (dialog) dialog.buttons.connect.disabled = !selectedSessions().length;
    status.textContent = `${visible.length}${tx(" öğe · ")}${selected.size}${tx(" seçili")}`;
  }
  async function connectSelection() {
    const sessions = selectedSessions(); if (!sessions.length) return false;
    if (sessions.length > 15 && !(await confirmDialog(`${sessions.length}${tx(" oturum açılacak. Devam edilsin mi?")}`))) return false;
    sessions.forEach((s) => app.openSession(s)); return true;
  }
  function activate(entry) { if (entry.type === 'folder') navigate(entry.item.id); else { app.openSession(entry.item); dialog.close(); } }
  function clipboard(action) {
    app.treeClipboard = { action, folder_ids: chosen().filter((r) => r.type === 'folder').map((r) => r.item.id), session_ids: chosen().filter((r) => r.type === 'session').map((r) => r.item.id) };
    renderToolbar(); status.textContent = `${selected.size}${tx(" öğe ")}${action === 'move' ? tx('taşımak') : tx('kopyalamak')}${tx(" için seçildi.")}`;
  }
  async function paste() {
    if (!app.treeClipboard) return;
    const payload = { ...app.treeClipboard, target_folder_id: folderId };
    const result = await post('/api/tree/transfer', payload);
    if (payload.action === 'move') app.treeClipboard = null;
    await refresh(); toast(`${result.folders}${tx(" klasör, ")}${result.sessions}${tx(" oturum ")}${payload.action === 'move' ? tx('taşındı') : tx('kopyalandı')}.`, 'ok');
  }
  async function rename() {
    const entry = chosen()[0]; if (!entry || selected.size !== 1) return;
    const value = await formDialog({ title: tx('Yeniden Adlandır'), fields: [{ name: 'name', label: tx('Ad'), value: entry.item.name }] });
    if (!value?.name?.trim()) return;
    if (entry.type === 'folder') await put(`/api/folders/${entry.item.id}`, { name: value.name.trim(), parent_id: entry.item.parent_id, sort: entry.item.sort || 0 });
    else await put(`/api/connections/${entry.item.id}`, app.sessionBody(entry.item, { name: value.name.trim() }));
    await refresh();
  }
  async function properties() {
    const rows = chosen();
    if (rows.length === 1 && rows[0].type === 'session') return app.editConnection(rows[0].item.id);
    if (rows.length === 1) return app.folderProps(rows[0].item);
    const sessions = selectedSessions();
    if (sessions.length) return app.editMany(sessions);
    toast(tx('Düzenlenecek oturum veya tek klasör seçin.'), 'info');
  }
  async function remove() {
    const rows = chosen(); if (!rows.length || !(await confirmDialog(`${rows.length}${tx(" seçili öğe ve klasör içerikleri kalıcı olarak silinsin mi?")}`, { danger: true, okLabel: tx('Sil') }))) return;
    const folders = rows.filter((r) => r.type === 'folder').map((r) => r.item.id);
    const roots = folders.filter((id) => !folders.some((other) => other !== id && subtree([other]).has(id)));
    const covered = subtree(roots), sessions = rows.filter((r) => r.type === 'session' && !covered.has(r.item.folder_id));
    if (sessions.length) await post('/api/connections/bulk', { ids: sessions.map((r) => r.item.id), action: 'delete' });
    for (const id of roots) await del(`/api/folders/${id}`);
    selected.clear(); await refresh();
  }
  const newMenu = () => [{ label: tx('Oturum…'), icon: 'new', action: () => app.newConnection(folderId) }, { label: tx('Klasör…'), icon: 'folder-plus', action: () => app.newFolder(folderId) }];
  function context(event, entry = null) {
    event.preventDefault(); event.stopPropagation();
    if (entry && !selected.has(keyOf(entry))) { selected.clear(); selected.add(keyOf(entry)); }
    updateSelection();
    const folderRows = chosen().filter((r) => r.type === 'folder').map((r) => r.item);
    showMenu(event.clientX, event.clientY, [
      { label: tx('Aç / Bağlan'), icon: 'connect', disabled: !selected.size, action: () => chosen().length === 1 && chosen()[0].type === 'folder' ? navigate(chosen()[0].item.id) : connectSelection().then((done) => { if (done) dialog.close(); }) },
      { label: tx('Kes'), shortcut: 'Ctrl+X', disabled: !selected.size, action: () => clipboard('move') },
      { label: tx('Kopyala'), icon: 'copy', shortcut: 'Ctrl+C', disabled: !selected.size, action: () => clipboard('copy') },
      { label: tx('Yapıştır'), icon: 'paste', shortcut: 'Ctrl+V', disabled: !app.treeClipboard, action: paste },
      { label: tx('Yeniden adlandır…'), icon: 'edit', disabled: selected.size !== 1, action: rename },
      { label: tx('Sil'), icon: 'trash', danger: true, disabled: !selected.size, action: remove },
      ...(folderRows.length ? [{ label: `${tx("Toplu simge değiştir… (")}${folderRows.length}${tx(" klasör)")}`, icon: 'palette', action: () => folderIconDialog(app, folderRows) }] : []),
      ...(selected.size === 1 && folderRows.length === 1 ? folderActions(app, folderRows[0]) : []),
      ...(folderRows.length && selectedSessions().length > 1 ? [{ label: tx('Klasör bağlantılarını toplu düzenle…'), icon: 'props',
        action: () => selected.size === 1 ? folderBulk(app, folderRows[0]) : app.editMany(selectedSessions()) }] : []),
      '-', { label: tx('Yeni'), icon: 'plus', submenu: newMenu }, { label: tx('Görünüm'), icon: 'grid', submenu: viewMenu },
      { label: tx('Tümünü genişlet'), disabled: view !== 'tree', action: () => { state.tree.folders.forEach((f) => expanded.add(f.id)); render(); } },
      { label: tx('Tümünü daralt'), disabled: view !== 'tree', action: () => { expanded.clear(); render(); } },
      '-', { label: tx('Özellikler…'), icon: 'props', disabled: !selected.size, action: properties },
    ]);
  }
  function attach(node, entry) {
    node.dataset.entry = keyOf(entry); node.setAttribute('aria-selected', String(selected.has(keyOf(entry))));
    node.addEventListener('click', (e) => select(entry, e)); node.addEventListener('dblclick', () => activate(entry)); node.addEventListener('contextmenu', (e) => context(e, entry));
    return node;
  }
  function entryName(entry) {
    const name = el('span', { class: 'browser-entry-name' }, icon(entry.type === 'folder' ? entry.item.icon || 'folder' : symbols(entry.item)), el('span', {}, entry.item.name));
    if (view === 'tree' && entry.depth) name.style.paddingLeft = `${entry.depth * 20}px`;
    if (view === 'tree' && entry.type === 'folder') {
      const toggle = el('button', { class: 'tb-btn sm', type: 'button', 'aria-label': `${entry.item.name}${tx(" alt klasörlerini aç/kapat")}`, onclick: (e) => { e.stopPropagation(); expanded.has(entry.item.id) ? expanded.delete(entry.item.id) : expanded.add(entry.item.id); render(); } }, icon(expanded.has(entry.item.id) ? 'chev-d' : 'chev-r', 'sm'));
      name.prepend(toggle);
    }
    return name;
  }
  function renderToolbar() {
    const btn = (name, ic, fn, needs = false) => el('button', { class: 'btn sm', type: 'button', title: name, dataset: needs ? { needs: 'true' } : {}, onclick: (e) => { try { fn(e)?.catch?.((error) => toast(error.message, 'err')); } catch (error) { toast(error.message, 'err'); } } }, icon(ic, 'sm'), name);
    toolbar.replaceChildren(btn(tx('Yeni'), 'plus', (e) => showDropdown(e.currentTarget, newMenu())),
      btn(tx('Kes'), 'edit', () => clipboard('move'), true), btn(tx('Kopyala'), 'copy', () => clipboard('copy'), true),
      el('button', { class: 'btn sm', type: 'button', disabled: !app.treeClipboard, onclick: () => paste().catch((e) => toast(e.message, 'err')) }, icon('paste', 'sm'), tx('Yapıştır')),
      btn(tx('Sil'), 'trash', remove, true), btn(tx('Özellikler'), 'props', properties, true),
      btn(tx('Klasör Şablonları'), 'layers', () => {
        const target = chosen();
        folderTemplates(app, target.length === 1 && target[0].type === 'folder' ? target[0].item : null);
      }),
      btn(tx('Görünüm'), 'grid', (e) => showDropdown(e.currentTarget, viewMenu())),
      btn(tx('İçe aktar'), 'import', () => openTransferManager(app, { mode: 'import', folderId })),
      btn(tx('Dışa aktar'), 'export', exportSelection), btn(tx('Panelde göster'), 'sidebar', () => {
        const current = chosen()[0];
        dialog.close();
        if (current) app.revealInTree(current.item.id, current.type === 'folder' ? 'f' : 'c');
        else if (folderId) app.revealInTree(folderId, 'f');
        else app.toggleSidebar(true);
      }));
  }
  function exportSelection() {
    const connectionIds = selectedSessions().map((session) => session.id);
    return openTransferManager(app, { format: 'csv', connectionIds });
  }
  function render() {
    if (folderId && !state.tree.folders.some((f) => f.id === folderId)) folderId = null;
    visible = entries(); const keys = new Set(visible.map(keyOf)); for (const k of selected) if (!keys.has(k)) selected.delete(k);
    breadcrumbs(); renderToolbar(); content.replaceChildren(); content.dataset.view = view;
    if (view === 'details') {
      const headers = [['name',tx('Ad')],['host',tx('Ana makine')],['username',tx('Kullanıcı adı')],['type',tx('Protokol')],['port','Port'],['description',tx('Açıklama')],['updated_at',tx('Değiştirilme')]];
      const table = el('table', { class: 'grid browser-table' }, el('thead', {}, el('tr', {}, ...headers.map(([key, title]) => el('th', { 'aria-sort': sortKey === key ? direction > 0 ? 'ascending' : 'descending' : 'none' },
        el('button', { type: 'button', onclick: () => { direction = sortKey === key ? -direction : 1; sortKey = key; render(); } }, title, sortKey === key ? direction > 0 ? ' ↑' : ' ↓' : ''))))));
      const tbody = el('tbody');
      visible.forEach((entry) => tbody.append(attach(el('tr', {}, el('td', {}, entryName(entry)), el('td', {}, entry.item.host || ''), el('td', {}, entry.item.username || ''),
        el('td', {}, entry.type === 'session' ? connectionProtocol(entry.item) : tx('Klasör')), el('td', {}, entry.item.protocol === 'serial' ? '' : entry.item.port || ''), el('td', {}, entry.item.description || entry.item.options?.description || ''), el('td', {}, fmtDate(entry.item.updated_at || entry.item.created_at))), entry)));
      table.append(tbody); content.append(table);
    } else visible.forEach((entry) => content.append(attach(el('div', { class: 'browser-entry', role: 'option', title: entry.item.host || entry.item.name }, entryName(entry)), entry)));
    if (!visible.length) content.append(el('p', { class: 'hint browser-empty' }, search.value ? tx('Aramayla eşleşen öğe yok.') : tx('Bu klasörde henüz oturum veya alt klasör yok. Yeni menüsünden ekleyin.')));
    updateSelection();
  }
  search.addEventListener('input', () => { selected.clear(); render(); });
  content.addEventListener('contextmenu', (e) => { if (!e.target.closest('[data-entry]')) { selected.clear(); context(e); } });
  content.addEventListener('keydown', (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const operations = { Delete: remove, F2: rename, Enter: () => chosen().length === 1 ? activate(chosen()[0]) : connectSelection().then((done) => { if (done) dialog.close(); }) };
    if (['ArrowDown','ArrowUp','Home','End'].includes(e.key) && visible.length) {
      e.preventDefault(); e.stopPropagation();
      const current = visible.findIndex((r) => keyOf(r) === anchorKey);
      const index = e.key === 'Home' ? 0 : e.key === 'End' ? visible.length - 1 : Math.max(0, Math.min(visible.length - 1, current + (e.key === 'ArrowDown' ? 1 : -1)));
      select(visible[index], e); content.querySelector(`[data-entry="${keyOf(visible[index])}"]`)?.scrollIntoView({ block: 'nearest' }); return;
    }
    if (ctrl && ['a','c','x','v'].includes(e.key.toLowerCase())) {
      e.preventDefault(); e.stopPropagation();
      if (e.key.toLowerCase() === 'a') { visible.forEach((r) => selected.add(keyOf(r))); updateSelection(); }
      else if (e.key.toLowerCase() === 'v') paste().catch((error) => toast(error.message, 'err'));
      else clipboard(e.key.toLowerCase() === 'x' ? 'move' : 'copy');
    } else if (operations[e.key]) { e.preventDefault(); e.stopPropagation(); Promise.resolve(operations[e.key]()).catch((error) => toast(error.message, 'err')); }
  });
  body.append(toolbar, el('div', { class: 'browser-address' }, el('button', { class: 'tb-btn', title: tx('Üst klasör'), onclick: () => navigate(state.tree.folders.find((f) => f.id === folderId)?.parent_id || null) }, icon('up')),
    address, el('button', { class: 'tb-btn', title: tx('Oturumları yenile'), onclick: () => refresh().catch((e) => toast(e.message, 'err')) }, icon('refresh'))), search, content, status);
  const unsubscribe = on('tree', render);
  dialog = openDialog({ title: tx('Oturumları Aç ve Yönet'), icon: 'server', width: 1160, body,
    footLeft: el('label', { class: 'check-row' }, startup, tx('Başlangıçta bu pencereyi göster')),
    onClose: () => { unsubscribe(); if (app.sessionBrowserWindow === dialog) app.sessionBrowserWindow = null; },
    buttons: [{ id: 'connect', label: tx('Bağlan'), primary: true, onClick: connectSelection }, { label: tx('Kapat') }],
  });
  app.sessionBrowserWindow = dialog; render(); return dialog;
}
