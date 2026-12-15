import { tx } from './language.js';
// SFTP dosya aktarım penceresi (Xftp benzeri) — açık terminal bağlantısını kullanır.
import { api, post, terminal, state } from './api.js';
import { el, icon, openDialog, showMenu, confirmDialog, formDialog, toast, fmtBytes, fmtDate } from './ui.js';
import { sftpEditor } from './sftp-editor.js';
import { sftpBookmarks } from './sftp-bookmarks.js';

export function sftpWindow(tab) {
  if (!tab || !tab.tid) { toast(tx('SFTP için bağlı bir terminal sekmesi gerekli.'), 'warn'); return; }
  const tid = tab.tid;
  let cwd = '.';
  let entries = [];
  let selected = new Set();
  const pathInput = el('input', { spellcheck: 'false', 'aria-label': tx('Uzak klasör yolu') });
  const tbody = el('tbody');
  const status = el('span', {}, tx('Hazır'));
  const bar = el('i');
  const progress = el('div', { class: 'progress', hidden: true }, bar);
  let transferId=null;
  const cancelTransfer=el('button',{class:'btn sm',type:'button',hidden:true,onclick:()=>{if(transferId)terminal('cancel-transfer',{id:tid,generation:state.terminalHandles.get(tid)?.generation,transfer_id:transferId}).catch(error=>toast(error.message,'err'));}},tx('Aktarımı iptal et'));
  const stopProgress=window.desktop.onTerminal(event=>{
    if(event.id!==tid||event.t!=='transfer')return;transferId=event.done?null:event.transfer_id;progress.hidden=event.done;cancelTransfer.hidden=event.done;
    bar.style.width=(event.total?Math.min(100,event.loaded/event.total*100):0)+'%';status.textContent=(event.cancelled?tx('İptal: '):event.direction==='upload'?tx('Yükleme: '):tx('İndirme: '))+event.name+' · '+fmtBytes(event.loaded)+' / '+fmtBytes(event.total);
  });
  const tableWrap = el('div', { class: 'table-wrap' });
  const bookmarks = sftpBookmarks(tid, openBookmark, () => draw());
  let loadSequence = 0;
  let loading = false;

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
      const r = await api('GET', `/api/sftp/${tid}/list?path=${encodeURIComponent(path)}`);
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
      if (sequence === loadSequence) { loading = false;tableWrap.inert=false; updateBookmarkTarget(); }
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

  const detail=()=>({id:tid,generation:state.terminalHandles.get(tid)?.generation});
  async function download(e){try{await terminal('download-local',{...detail(),path:join(e.name)});}catch(error){toast(error.message,'err');}}
  async function upload(files){
    try{progress.hidden=false;for(const file of files){status.textContent=tx('Yükleniyor: ')+file.name;await terminal('sftp',{...detail(),operation:'upload-bytes',path:join(file.name),bytes:new Uint8Array(await file.arrayBuffer())});}await load(cwd);}
    catch(error){toast(error.message,'err');}finally{progress.hidden=true;bar.style.width='0';}
  }

  const sel = () => entries.filter((e) => selected.has(e.name));
  async function op(body) { await post(`/api/sftp/${tid}/op`, body); }
  const actions = {
    up: () => load(parent()),
    home: () => load('.'),
    refresh: () => load(cwd),
    edit: async () => {
      const files = sel();
      if (files.length !== 1 || files[0].dir) return toast(tx('Düzenlemek için tek bir dosya seçin.'), 'warn');
      await sftpEditor(tid, join(files[0].name), () => load(cwd));
    },
    mkdir: async () => { const v = await formDialog({ title: tx('Yeni Klasör'), fields: [{ name: 'n', label: tx('Klasör adı') }] }); if (v?.n) { await op({ op: 'mkdir', path: join(v.n) }); load(cwd); } },
    touch: async () => { const v = await formDialog({ title: tx('Yeni Dosya'), fields: [{ name: 'n', label: tx('Dosya adı') }] }); if (v?.n) { await op({ op: 'touch', path: join(v.n) }); load(cwd); } },
    legacyUpload: () => { const i = el('input', { type: 'file', multiple: true, style: { display: 'none' } }); i.addEventListener('change', () => { upload([...i.files]); i.remove(); }); document.body.append(i); i.click(); },
    upload: async()=>{await terminal('upload-local',{...detail(),path:cwd});await load(cwd);},
    download: () => { const s = sel().filter((e) => !e.dir); if (!s.length) toast(tx('İndirilecek dosya seçin.'), 'warn'); s.forEach(download); },
    rename: async () => {
      const [e] = sel(); if (!e) return toast(tx('Bir öğe seçin.'), 'warn');
      const v = await formDialog({ title: tx('Yeniden Adlandır'), fields: [{ name: 'n', label: tx('Yeni ad'), value: e.name }] });
      if (v?.n && v.n !== e.name) { await op({ op: 'rename', path: join(e.name), target: join(v.n) }); load(cwd); }
    },
    chmod: async () => {
      const [e] = sel(); if (!e) return toast(tx('Bir öğe seçin.'), 'warn');
      const v = await formDialog({ title: tx('İzinleri Değiştir'), fields: [{ name: 'm', label: tx('Sekizlik izin'), value: '644', hint: `${tx("Mevcut: ")}${e.perm}` }] });
      if (v?.m) { await op({ op: 'chmod', path: join(e.name), mode: v.m }); load(cwd); }
    },
    remove: async () => {
      const s = sel(); if (!s.length) return toast(tx('Silinecek öğe seçin.'), 'warn');
      if (!(await confirmDialog(`${s.length}${tx(" öğe kalıcı olarak silinsin mi?\n")}${s.map((e) => e.name).join('\n')}`, { danger: true, okLabel: tx('Sil') }))) return;
      for (const e of s) await op({ op: e.dir ? 'rmdir' : 'delete', path: join(e.name) });
      load(cwd);
    },
  };
  const b = (ic, title, fn) => { const x = el('button', { class: 'tb-btn', title }, icon(ic)); x.addEventListener('click', () => Promise.resolve(fn()).catch((e) => toast(e.message, 'err'))); return x; };
  pathInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); load(pathInput.value); } });
  tableWrap.append(el('table', { class: 'grid' }, el('thead', {}, el('tr', {}, ...[tx('Ad'), tx('Boyut'), tx('Değiştirilme'), tx('İzinler'), tx('Sahip')].map((h) => el('th', {}, h)))), tbody));
  tableWrap.addEventListener('dragover', (e) => { e.preventDefault(); tableWrap.classList.add('dragging'); });
  tableWrap.addEventListener('dragleave', () => tableWrap.classList.remove('dragging'));
  tableWrap.addEventListener('drop', (e) => { e.preventDefault(); tableWrap.classList.remove('dragging'); if (e.dataTransfer.files.length) upload([...e.dataTransfer.files]); });

  const body = el('div', { class: 'sftp' },
    el('div', { class: 'sftp-bar' }, b('up', tx('Üst klasör'), actions.up), b('home', tx('Ev dizini'), actions.home), b('refresh', tx('Yenile'), actions.refresh), pathInput, ...bookmarks.controls,
      b('folder-plus', tx('Yeni klasör'), actions.mkdir), b('new', tx('Yeni dosya'), actions.touch), b('upload', tx('Yükle'), actions.upload), b('download', tx('İndir'), actions.download),
      el('button', { class: 'tb-btn sftp-edit-button', title: tx('Editör ile aç'), type: 'button', onclick: () => actions.edit().catch((e) => toast(e.message, 'err')) }, icon('edit'), tx('Editör ile aç')),
      b('edit', tx('Yeniden adlandır'), actions.rename), b('shield', tx('İzinler (chmod)'), actions.chmod), b('trash', tx('Sil'), actions.remove)),
    tableWrap,
    el('div', { class: 'sftp-status' }, status, progress,cancelTransfer, el('span', { class: 'hint' }, tx('Dosyaları buraya sürükleyip bırakarak yükleyebilirsiniz.'))));
  openDialog({ title: `SFTP — ${tab.info?.username || ''}@${tab.info?.host || tab.title}`, icon: 'sftp', width: 980, body, onClose: () => {bookmarks.dispose();stopProgress();} });
  load(tab.session?.options?.sftp_directory || '.');
}
