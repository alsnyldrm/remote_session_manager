import { tx } from './language.js';
// SFTP dosya aktarım penceresi (Xftp benzeri) — açık terminal bağlantısını kullanır.
import { terminal, state, unwrap } from './api.js';
import { el, icon, openDialog, showMenu, confirmDialog, formDialog, toast, fmtBytes, fmtDate } from './ui.js';
import { sftpEditor } from './sftp-editor.js';
import { sftpBookmarks } from './sftp-bookmarks.js';

export function sftpWindow(tab) {
  if (!tab || !tab.tid) { toast(tx('SFTP için bağlı bir terminal sekmesi gerekli.'), 'warn'); return; }
  const tid = tab.tid;
  const generation = state.terminalHandles.get(tid)?.generation;
  let sudoId, busy = false, disposed = false;
  const detail = () => ({ id: tid, generation, sudoId });
  const request = (operation, params) => terminal('sftp', { ...detail(), operation, ...params });
  let cwd = '.';
  let entries = [];
  let selected = new Set();
  const pathInput = el('input', { spellcheck: 'false', 'aria-label': tx('Uzak klasör yolu') });
  const tbody = el('tbody');
  const status = el('span', {}, tx('Hazır'));
  const bar = el('i');
  const progress = el('div', { class: 'progress', hidden: true }, bar);
  let transferId=null;
  const cancelTransfer=el('button',{class:'btn sm',type:'button',hidden:true,onclick:()=>{if(transferId)terminal('cancel-transfer',{...detail(),transfer_id:transferId}).catch(error=>toast(error.message,'err'));}},tx('Aktarımı iptal et'));
  const stopBatch = el('button', { class: 'btn sm', type: 'button', hidden: true }, tx('Silmeyi durdur'));
  stopBatch.addEventListener('click', async () => {
    stopBatch.disabled = true;
    try { await terminal('cancel-transfer', { ...detail(), transfer_id: stopBatch.dataset.id }); }
    catch (error) { if (busy) toast(error.message, 'err'); }
  });
  let removalPrompt = null;
  const stopProgress=window.desktop.onTerminal(event=>{
    if (event.id !== tid || event.generation !== generation) return;
    if (event.t === 'sftp-confirm-removal' && removalPrompt && event.promptId === removalPrompt.id) {
      const prompt = removalPrompt;
      let confirmed = false;
      const body = el('div', { class: 'sftp-removal-body' },
        el('div', {}, event.warning),
        el('pre', { dir: 'ltr', tabindex: 0 }, event.paths));
      prompt.dialog = openDialog({
        title: tx('SFTP ile kalıcı silme'), icon: 'trash', width: 360, body,
        footLeft: el('span', {}, tx('Seçilen öğe sayısı') + ' · ' + event.count),
        buttons: [
          { label: tx('İptal') },
          { label: tx('Kalıcı olarak sil'), danger: true, onClick: () => { confirmed = true; } },
        ],
        onClose: () => {
          if (removalPrompt !== prompt) return;
          void terminal('reply', { id: tid, generation, request_id: event.request_id, confirmed })
            .catch(error => { if (!disposed && busy) toast(error.message, 'err'); });
        },
      });
      prompt.dialog.el.classList.add('sftp-removal-dialog');
      prompt.dialog.el.setAttribute('aria-label', tx('SFTP ile kalıcı silme'));
      return;
    }
    if (event.t === 'sftp-sudo-closed' && sudoId && event.sudoId === sudoId) {
      setMode(undefined);
      toast(tx('Sudo oturumu kapalı.'), 'warn');
      void load('.');
    }
    if (['sftp-removal', 'sftp-chmod'].includes(event.t) && busy) {
      const chmod = event.t === 'sftp-chmod';
      stopBatch.dataset.id = event.transfer_id;
      stopBatch.textContent = chmod ? tx('İzin değişikliğini durdur') : tx('Silmeyi durdur');
      stopBatch.hidden = false;
      status.textContent = chmod ? `${tx('İzni değiştirilen öğe sayısı')} · ${event.changed}`
        : `${tx('Silinen öğe sayısı')} · ${event.removed}`;
      return;
    }
    if (event.t !== 'transfer') return;
    transferId=event.done?null:event.transfer_id;progress.hidden=event.done;cancelTransfer.hidden=event.done;
    bar.style.width = (event.total ? Math.min(100, event.loaded / event.total * 100) : 0) + '%';
    const label = event.cancelled ? tx('İptal: ') : event.direction === 'upload' ? tx('Yükleme: ') : tx('İndirme: ');
    status.textContent = label + event.name + (event.total ? ' · ' + fmtBytes(event.loaded) + ' / ' + fmtBytes(event.total) : '');
    status.title = status.textContent;
  });
  const tableWrap = el('div', { class: 'table-wrap' });
  const bookmarks = sftpBookmarks(tid, openBookmark, () => draw());
  let loadSequence = 0;
  let loading = false;
  const sudo = el('button', { class: 'btn sm sftp-sudo', type: 'button', 'aria-pressed': 'false' },
    icon('shield', 'sm'), el('span', {}, tx('Sudo modu')));
  function setMode(id) {
    sudoId = id;
    sudo.setAttribute('aria-pressed', String(!!id));
    sudo.querySelector('span').textContent = id ? tx('Sudo açık · root') : tx('Sudo modu');
    entries = [];
    selected.clear();
    draw();
  }
  function setBusy(value) {
    busy = value;
    body.querySelector('.sftp-bar').inert = value;
    tableWrap.inert = value || loading;
    sudo.disabled = value;
    if (!value) {
      stopBatch.hidden = true;
      stopBatch.disabled = false;
      status.title = '';
      status.textContent = `${entries.length}${tx(" öğe")}`;
    }
  }
  const endSudo = id => terminal('sftp-sudo', { id: tid, generation, sudoId: id, enabled: false });
  sudo.addEventListener('click', async () => {
    if (busy || loading || transferId) return;
    setBusy(true);
    try {
      if (sudoId) {
        const oldId = sudoId;
        setMode(undefined);
        try { await endSudo(oldId); } finally { await load('.'); }
        return;
      }
      if (!await confirmDialog(tx('Bu penceredeki dosya işlemleri root yetkisiyle yapılacak. Pencere kapandığında sudo modu sona erer.'),
        { title: tx('SFTP sudo modu'), okLabel: tx('Sudo modunu aç'), danger: true })) return;
      if (disposed) return;
      status.textContent = tx('Sudo ile bağlanılıyor…');
      const enable = password => terminal('sftp-sudo', { id: tid, generation, enabled: true, confirmed: true, password });
      let result;
      try { result = await enable(); }
      catch (error) {
        if (error.status !== 401 || disposed) throw error;
        const answer = await formDialog({ title: tx('SFTP sudo modu'), icon: 'shield',
          intro: tx('Sunucu sudo parolası istiyor. Parola kaydedilmez.'),
          fields: [{ name: 'password', label: tx('Sudo parolası'), type: 'password' }],
          okLabel: tx('Sudo modunu aç') });
        if (!answer || disposed) return;
        const pending = enable(answer.password);
        answer.password = '';
        result = await pending;
      }
      if (disposed) { await endSudo(result.sudoId); return; }
      setMode(result.sudoId);
      await load(cwd);
    } catch (error) { if (!disposed) toast(error.message, 'err'); }
    finally { setBusy(false); }
  });

  const join = (name) => (cwd.endsWith('/') ? cwd + name : `${cwd}/${name}`);
  const parent = () => { const p = cwd.replace(/\/+$/, ''); const i = p.lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); };

  async function load(path, selectName = null) {
    const keepSelection=path===cwd;
    const sequence = ++loadSequence;
    tableWrap.inert=true;
    loading = true;
    bookmarks.setTarget(null, false);
    status.textContent = tx('Yükleniyor…');
    try {
      const r = await request('list', { path });
      if (sequence !== loadSequence) return;
      cwd = r.path;
      entries = r.entries;
      selected = new Set(selectName && entries.some((e) => e.name === selectName) ? [selectName] : keepSelection?[...selected].filter(name=>entries.some(e=>e.name===name)):[]);
      pathInput.value = cwd;
      draw();
      if (selectName) {
        tbody.querySelector('tr.selected')?.scrollIntoView({ block: 'nearest' });
        if (!selected.size) toast(tx('Yer imindeki dosya bu klasörde bulunamadı.'), 'warn');
      }
      status.textContent = `${entries.length}${tx(" öğe")}`;
    } catch (e) {
      if (sequence !== loadSequence) return;
      status.textContent = e.message;
      pathInput.value = cwd;
      toast(e.message, 'err');
    } finally {
      if (sequence === loadSequence) { loading = false;tableWrap.inert=busy; updateBookmarkTarget(); }
    }
  }

  function openBookmark(item) {
    if (item.kind !== 'file') return load(item.path);
    const slash = item.path.lastIndexOf('/');
    return load(item.path.slice(0, slash) || '/', item.path.slice(slash + 1));
  }

  function updateBookmarkTarget() {
    const items = entries.filter((entry) => selected.has(entry.name));
    const entry = items.length === 1 ? items[0] : null;
    bookmarks.setTarget(entry ? { path: join(entry.name), kind: entry.dir ? 'directory' : 'file' } : null, !loading);
  }

  function draw() {
    tbody.replaceChildren();
    if (cwd !== '/') {
      const up = el('tr', {}, el('td', {}, icon('folder', 'sm'), ' ..'), el('td'), el('td'), el('td'), el('td'));
      up.addEventListener('dblclick', () => load(parent()));
      tbody.append(up);
    }
    for (const e of entries) {
      const tr = el('tr', { class: selected.has(e.name) ? 'selected' : '' },
        el('td', {}, icon(e.dir ? 'folder' : 'new', 'sm'), ' ', e.name, e.link ? ' ↪' : '', bookmarks.has(join(e.name)) ? icon('star', 'sm sftp-row-star') : null),
        el('td', { style: { textAlign: 'right' } }, e.dir ? '' : fmtBytes(e.size)),
        el('td', {}, fmtDate(e.mtime)),
        el('td', { class: 'mono' }, e.perm),
        el('td', {}, `${e.owner || e.uid}:${e.group || e.gid}`));
      tr.addEventListener('click', (ev) => {
        if (ev.ctrlKey || ev.metaKey) selected.has(e.name) ? selected.delete(e.name) : selected.add(e.name);
        else selected = new Set([e.name]);
        draw();
      });
      tr.addEventListener('dblclick', () => (e.dir ? load(join(e.name)) : download(e)));
      tr.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        if (!selected.has(e.name)) selected = new Set([e.name]);
        draw();
        showMenu(event.clientX, event.clientY, [
          bookmarks.contextItem({ path: join(e.name), kind: e.dir ? 'directory' : 'file' }),
          { label: tx('Editör ile aç'), icon: 'edit', disabled: e.dir || selected.size !== 1, action: actions.edit },
          { label: tx('İndir'), icon: 'download', disabled: e.dir, action: actions.download },
          '-',
          { label: tx('Yeniden adlandır'), icon: 'edit', action: actions.rename },
          { label: tx('İzinler (chmod)'), icon: 'shield', action: actions.chmod },
          { label: tx('Sil'), icon: 'trash', danger: true, action: actions.remove },
        ]);
      });
      tbody.append(tr);
    }
    updateBookmarkTarget();
  }

  async function download(e){try{await terminal('download-local',{...detail(),path:join(e.name)});}catch(error){toast(error.message,'err');}}
  async function runBatch(message, task) {
    if (busy || loading || transferId || disposed) return;
    setBusy(true);
    status.textContent = message;
    try { await task(); }
    catch (error) { toast(error.message, 'err', 8500); }
    finally {
      if (!disposed) await load(cwd);
      setBusy(false);
    }
  }
  function upload(folders, files) {
    return runBatch(tx('Yükleniyor…'), async () => {
      const target = { ...detail(), path: cwd };
      const result = files ? await unwrap(window.desktop.uploadDrop(target, files))
        : await terminal('upload-local', { ...target, folders });
      if (!result) return;
      const summary = [`${tx('Dosya')} · ${result.files}`, `${tx('Klasör')} · ${result.folders}`];
      if (result.skipped) summary.push(`${tx('Atlanan')} · ${result.skipped}`);
      toast(tx('Yükleme tamamlandı.') + ' ' + summary.join('   '), result.skipped ? 'warn' : 'ok');
    });
  }

  const sel = () => entries.filter((e) => selected.has(e.name));
  async function op(body) { await request('op', { body }); }
  const actions = {
    up: () => load(parent()),
    home: () => load('.'),
    refresh: () => load(cwd),
    edit: async () => {
      const files = sel();
      if (files.length !== 1 || files[0].dir) return toast(tx('Düzenlemek için tek bir dosya seçin.'), 'warn');
      const scope = detail();
      const text = (method, path, body) => terminal('sftp', { ...scope, operation: 'text', method, path, body });
      await sftpEditor(text, join(files[0].name), () => load(cwd), !!scope.sudoId);
    },
    mkdir: async () => { const v = await formDialog({ title: tx('Yeni Klasör'), fields: [{ name: 'n', label: tx('Klasör adı') }] }); if (v?.n) { await op({ op: 'mkdir', path: join(v.n) }); load(cwd); } },
    touch: async () => { const v = await formDialog({ title: tx('Yeni Dosya'), fields: [{ name: 'n', label: tx('Dosya adı') }] }); if (v?.n) { await op({ op: 'touch', path: join(v.n) }); load(cwd); } },
    download: () => { const s = sel().filter((e) => !e.dir); if (!s.length) toast(tx('İndirilecek dosya seçin.'), 'warn'); s.forEach(download); },
    rename: async () => {
      const [e] = sel(); if (!e) return toast(tx('Bir öğe seçin.'), 'warn');
      const v = await formDialog({ title: tx('Yeniden Adlandır'), fields: [{ name: 'n', label: tx('Yeni ad'), value: e.name }] });
      if (v?.n && v.n !== e.name) { await op({ op: 'rename', path: join(e.name), target: join(v.n) }); load(cwd); }
    },
    chmod: async () => {
      const selectedItems = sel();
      if (selectedItems.length !== 1) return toast(tx('İzinleri değiştirmek için tek bir öğe seçin.'), 'warn');
      const [item] = selectedItems;
      if (item.link) return toast(tx('Sembolik bağlantının izinleri değiştirilemez.'), 'warn');
      const target = { ...detail(), path: join(item.name) };
      const fields = [{ name: 'mode', label: tx('Sekizlik izin'), value: item.perm.padStart(3, '0') }];
      if (item.dir) fields.push({
        name: 'scope', label: tx('Uygulama kapsamı'), type: 'select', value: 'self',
        options: [
          { value: 'self', label: tx('Yalnızca bu klasör') },
          { value: 'folders', label: tx('Bu klasör ve tüm alt klasörler') },
          { value: 'all', label: tx('Bu klasör, alt klasörler ve dosyalar') },
        ],
        hint: tx('Dosyalara aynı izin yalnızca son seçenekte uygulanır. Sembolik bağlantılar atlanır.'),
      });
      const answer = await formDialog({ title: tx('İzinleri Değiştir'), width: 540, icon: 'shield',
        intro: target.path, fields, okLabel: tx('Uygula') });
      if (!answer) return;
      await runBatch(tx('İzinler değiştiriliyor…'), async () => {
        const result = await terminal('sftp', { ...target, operation: 'op',
          body: { op: 'chmod', path: target.path, mode: answer.mode, scope: answer.scope } });
        toast(`${tx('İzni değiştirilen öğe sayısı')} · ${result.changed}`, 'ok');
      });
    },
    remove: async () => {
      const items = sel().map(({ name, dir }) => ({ name, dir }));
      if (!items.length) return toast(tx('Silinecek öğe seçin.'), 'warn');
      await runBatch(tx('Siliniyor…'), async () => {
        const prompt = removalPrompt = { id: crypto.randomUUID() };
        let result;
        try {
          result = await request('remove', { path: cwd, items, promptId: prompt.id });
        } finally {
          removalPrompt = null;
          await prompt.dialog?.close(true);
        }
        if (!result.cancelled) {
          selected.clear();
          toast(`${tx('Silinen öğe sayısı')} · ${result.removed}`, 'ok');
        }
      });
    },
  };
  const b = (ic, title, fn) => { const x = el('button', { class: 'tb-btn', title }, icon(ic)); x.addEventListener('click', () => Promise.resolve(fn()).catch((e) => toast(e.message, 'err'))); return x; };
  const uploadButton = el('button', { class: 'tb-btn', type: 'button', title: tx('Yükle'), 'aria-haspopup': 'menu' },
    icon('upload'), icon('chev-d', 'sm'));
  uploadButton.addEventListener('click', () => showMenu(0, 0, [
    { label: tx('Dosya yükle…'), icon: 'upload', action: () => upload(false) },
    { label: tx('Klasör yükle…'), icon: 'folder', action: () => upload(true) },
  ], { anchor: uploadButton }));
  pathInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); load(pathInput.value); } });
  tableWrap.append(el('table', { class: 'grid' }, el('thead', {}, el('tr', {}, ...[tx('Ad'), tx('Boyut'), tx('Değiştirilme'), tx('İzinler'), tx('Sahip')].map((h) => el('th', {}, h)))), tbody));
  tableWrap.addEventListener('dragover', (e) => { e.preventDefault(); tableWrap.classList.add('dragging'); });
  tableWrap.addEventListener('dragleave', () => tableWrap.classList.remove('dragging'));
  tableWrap.addEventListener('drop', (e) => { e.preventDefault(); tableWrap.classList.remove('dragging'); if (e.dataTransfer.files.length) void upload(false, [...e.dataTransfer.files]); });

  const body = el('div', { class: 'sftp' },
    el('div', { class: 'sftp-bar' }, b('up', tx('Üst klasör'), actions.up), b('home', tx('Ev dizini'), actions.home), b('refresh', tx('Yenile'), actions.refresh), pathInput, ...bookmarks.controls,
      b('folder-plus', tx('Yeni klasör'), actions.mkdir), b('new', tx('Yeni dosya'), actions.touch), uploadButton, b('download', tx('İndir'), actions.download),
      el('button', { class: 'tb-btn sftp-edit-button', title: tx('Editör ile aç'), type: 'button', onclick: () => actions.edit().catch((e) => toast(e.message, 'err')) }, icon('edit'), tx('Editör ile aç')),
      b('edit', tx('Yeniden adlandır'), actions.rename), b('shield', tx('İzinler (chmod)'), actions.chmod), b('trash', tx('Sil'), actions.remove)),
    tableWrap,
    el('div', { class: 'sftp-status' }, sudo, status, stopBatch, progress,cancelTransfer, el('span', { class: 'hint' }, tx('Dosya veya klasörleri buraya sürükleyip bırakın.'))));
  openDialog({ title: `SFTP — ${tab.info?.username || ''}@${tab.info?.host || tab.title}`, icon: 'sftp', width: 980, body, beforeClose: () => !busy,
    onClose: () => {
      disposed = true;
      ++loadSequence;
      bookmarks.dispose();
      stopProgress();
      if (sudoId) void endSudo(sudoId).catch(() => {});
    } });
  load(tab.session?.options?.sftp_directory || '.');
}
