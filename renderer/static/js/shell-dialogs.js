import { tx } from './language.js';
// Oturum özellikleri, anahtar yöneticisi, hızlı komutlar, vurgulama, seçenekler ve diğer pencereler.
import { openSessionProperties } from './session-properties.js';
import { state, get, post, put, del, savePrefs } from './api.js';
import { QUICK_TYPES, QUICK_MENU_ACTIONS, QUICK_ICONS } from './quick-actions.js';
import { chooseQuickSet, quickFolderPath, quickSetPath, quickFolderOptions } from './quick-folders.js';
import { SCHEMES, FONTS } from './schemes.js';
import { el, icon, openDialog, confirmDialog, formDialog, toast, pickFile } from './ui.js';

const TAG_COLORS = ['', '#ad3042', '#e0a15c', '#5fbf8e', '#62c7d7', '#7aa7ff', '#b27bea', '#f06f8d', '#8d8d8d'];

const opt = (value, label, sel) => el('option', { value, selected: String(value) === String(sel ?? '') }, label);
const select = (options, value) => el('select', {}, ...options.map((o) => opt(o.value, o.label, value)));

// ===================================================================== Oturum özellikleri
export function sessionDialog(app, session = null, settings = {}) {
  return openSessionProperties(app, session, settings).catch((e) => toast(e.message, 'err'));
}

export function bulkEditDialog(app, ids, scope = null) {
  return sessionDialog(app, null, {
    bulkIds: ids, bulkScope: scope, folderName: scope?.all_sessions ? tx('Tüm Oturumlar') : '',
  });
}

// ===================================================================== Hızlı komutlar
export function quickCommandManager(app, { setId = null } = {}) {
  let currentSet = chooseQuickSet(setId || state.prefs.quick_command_set)?.id || null;
  let currentFolder = state.quick.sets.find((s) => s.id === currentSet)?.folder_id || null;
  const collapsed = new Set();
  const setList = el('div', { class: 'props-nav', style: { minHeight: '360px', overflow: 'auto' }, 'aria-label': tx('Komut klasörleri') });
  const right = el('div', { class: 'props-panel' });

  const drawSets = () => {
    setList.replaceChildren();
    const walk = (parent, depth, seen = new Set()) => {
      for (const folder of (state.quick.folders || []).filter((f) => (f.parent_id || null) === parent && !seen.has(f.id))) {
        const line = el('div', { style: { display: 'flex', paddingLeft: `${depth * 12}px` } });
        const toggle = el('button', { title: `${folder.name}${tx(": aç / kapat")}`, 'aria-expanded': String(!collapsed.has(folder.id)), style: { width: '28px', flex: 'none' } }, icon(collapsed.has(folder.id) ? 'chev-r' : 'chev-d', 'sm'));
        toggle.addEventListener('click', () => { collapsed.has(folder.id) ? collapsed.delete(folder.id) : collapsed.add(folder.id); drawSets(); });
        const btn = el('button', { class: !currentSet && currentFolder === folder.id ? 'active' : '', title: quickFolderPath(folder.id), style: { minWidth: '0', flex: '1', textAlign: 'left' } }, icon('folder'), folder.name);
        btn.addEventListener('click', () => { currentFolder = folder.id; currentSet = null; drawSets(); drawCmds(); });
        btn.addEventListener('dblclick', () => editFolder(folder));
        line.append(toggle, btn); setList.append(line);
        if (!collapsed.has(folder.id)) walk(folder.id, depth + 1, new Set([...seen, folder.id]));
      }
      for (const set of state.quick.sets.filter((item) => (item.folder_id || null) === parent)) {
        const btn = el('button', { class: set.id === currentSet ? 'active' : '', title: quickSetPath(set), style: { paddingLeft: `${depth * 12 + 12}px`, textAlign: 'left' } }, icon('bolt'), set.name);
        btn.addEventListener('click', () => { currentSet = set.id; currentFolder = set.folder_id || null; drawSets(); drawCmds(); });
        btn.addEventListener('dblclick', () => renameSet(set)); setList.append(btn);
      }
    };
    const root = el('button', { title: tx('Kök klasörü seç') }, icon('folder'), tx('Hızlı Komutlar'));
    root.addEventListener('click', () => { currentFolder = null; currentSet = null; drawSets(); drawCmds(); });
    setList.append(root); walk(null, 0);
    const add = el('button', {}, icon('plus'), tx('Yeni küme…')); add.addEventListener('click', addSet);
    const addFolder = el('button', {}, icon('folder'), tx('Yeni klasör…')); addFolder.addEventListener('click', () => editFolder(null));
    setList.append(el('div', { class: 'menu-sep' }), addFolder, add);
  };

  const drawCmds = () => {
    const set = state.quick.sets.find((s) => s.id === currentSet);
    if (!set) {
      const folder = (state.quick.folders || []).find((f) => f.id === currentFolder);
      const buttons = el('div', { class: 'list-toolbar' });
      const add = el('button', { class: 'btn sm' }, icon('plus'), tx('Buraya küme ekle')); add.addEventListener('click', addSet); buttons.append(add);
      if (folder) {
        const edit = el('button', { class: 'btn sm' }, icon('edit'), tx('Klasörü düzenle / taşı')); edit.addEventListener('click', () => editFolder(folder));
        const remove = el('button', { class: 'btn sm danger' }, icon('trash'), tx('Boş klasörü sil'));
        remove.addEventListener('click', async () => {
          if (!(await confirmDialog(`"${folder.name}${tx("\" boş klasörü silinsin mi?")}`, { danger: true, okLabel: tx('Sil') }))) return;
          await del(`/api/quick-command-folders/${folder.id}`); currentFolder = folder.parent_id || null; await reload(false);
        }); buttons.append(edit, remove);
      }
      right.replaceChildren(el('h3', {}, quickFolderPath(currentFolder) || tx('Hızlı Komutlar')), buttons,
        el('div', { class: 'hint' }, tx('Soldan bir komut kümesi seçin. Klasör okları alt klasörleri açar ve kapatır.')));
      return;
    }
    const cmds = state.quick.commands.filter((c) => c.set_id === set.id);
    const tbody = el('tbody', {}, ...cmds.map((c, i) => {
      const up = el('button', { class: 'tb-btn sm', title: tx('Yukarı'), disabled: i === 0 }, icon('up'));
      up.addEventListener('click', () => move(c, -1, cmds));
      const down = el('button', { class: 'tb-btn sm', title: tx('Aşağı'), disabled: i === cmds.length - 1 }, icon('chev-d'));
      down.addEventListener('click', () => move(c, 1, cmds));
      const duplicate = el('button', { class: 'tb-btn sm', title: tx('Çoğalt') }, icon('duplicate'));
      duplicate.addEventListener('click', async () => {
        await post('/api/quick-commands', { ...c, label: `${c.label}${tx(" (kopya)")}`.slice(0, 120), sort: cmds.length }); await reload();
      });
      const ed = el('button', { class: 'tb-btn sm', title: tx('Düzenle') }, icon('edit'));
      ed.addEventListener('click', () => editCommand(c));
      const rm = el('button', { class: 'tb-btn sm', title: tx('Sil') }, icon('trash'));
      rm.addEventListener('click', async () => { if (await confirmDialog(`"${c.label}${tx("\" silinsin mi?")}`, { danger: true, okLabel: tx('Sil') })) { await del(`/api/quick-commands/${c.id}`); await reload(); } });
      const tr = el('tr', {}, el('td', {}, icon(c.options?.icon || 'terminal', 'sm'), ' ', c.label), el('td', { class: 'mono wrap' }, c.command.length > 90 ? c.command.slice(0, 90) + '…' : c.command), el('td', {}, c.append_enter ? '⏎' : ''), el('td', {}, up, down, duplicate, ed, rm));
      tr.addEventListener('dblclick', () => editCommand(c));
      return tr;
    }));
    const addBtn = el('button', { class: 'btn sm primary' }, icon('plus'), tx('Komut ekle'));
    addBtn.addEventListener('click', () => editCommand(null));
    const renBtn = el('button', { class: 'btn sm' }, icon('edit'), tx('Kümeyi yeniden adlandır'));
    renBtn.addEventListener('click', () => renameSet(set));
    const delBtn = el('button', { class: 'btn sm danger' }, icon('trash'), tx('Kümeyi sil'));
    delBtn.addEventListener('click', async () => {
      if (!(await confirmDialog(`"${set.name}${tx("\" kümesi ve içindeki ")}${cmds.length}${tx(" komut silinsin mi?")}`, { danger: true, okLabel: tx('Sil') }))) return;
      await del(`/api/quick-command-sets/${set.id}`);
      currentSet = null;
      await reload();
    });
    const useBtn = el('button', { class: 'btn sm' }, icon('check'), tx('Çubukta göster'));
    useBtn.addEventListener('click', async () => { await savePrefs({ quick_command_set: set.id }); app.renderQuickbar(); toast(`"${set.name}${tx("\" hızlı komut çubuğunda.")}`, 'ok'); });
    right.replaceChildren(
      el('div', { class: 'list-toolbar' }, addBtn, useBtn, el('span', { class: 'grow' }), renBtn, delBtn),
      el('div', { class: 'table-wrap' }, el('table', { class: 'grid' }, el('thead', {}, el('tr', {}, el('th', {}, tx('Etiket')), el('th', {}, tx('Komut')), el('th', {}, 'Enter'), el('th', {}, ''))), tbody)),
      el('div', { class: 'hint', style: { marginTop: '8px' } }, tx('Komutlar kasada şifreli saklanır. Çubuktaki düğmeye tıklamak komutu geçerli gönderim hedefine (sekme / tüm sekmeler) yollar.')));
  };

  async function reload(selectFallback = true) {
    state.quick = await get('/api/quick-commands');
    if (selectFallback && currentSet && !state.quick.sets.find((s) => s.id === currentSet)) currentSet = state.quick.sets[0]?.id || null;
    drawSets(); drawCmds(); app.renderQuickbar();
  }
  async function addSet() {
    const v = await formDialog({ title: tx('Yeni Komut Kümesi'), fields: [{ name: 'name', label: tx('Küme adı') }, { name: 'folder_id', label: tx('Klasör'), type: 'select', value: currentFolder || '', options: quickFolderOptions() }] });
    if (!v || !v.name.trim()) return;
    const s = await post('/api/quick-command-sets', { name: v.name, sort: state.quick.sets.length, folder_id: v.folder_id || null });
    currentSet = s.id;
    await reload();
  }
  async function renameSet(s) {
    const v = await formDialog({ title: tx('Komut Kümesini Düzenle'), fields: [{ name: 'name', label: tx('Küme adı'), value: s.name }, { name: 'folder_id', label: tx('Klasör'), type: 'select', value: s.folder_id || '', options: quickFolderOptions() }] });
    if (!v || !v.name.trim()) return;
    await put(`/api/quick-command-sets/${s.id}`, { name: v.name, sort: s.sort, folder_id: v.folder_id || null });
    await reload();
  }
  async function editFolder(folder) {
    const value = await formDialog({ title: folder ? tx('Komut Klasörünü Düzenle') : tx('Yeni Komut Klasörü'), fields: [
      { name: 'name', label: tx('Klasör adı'), value: folder?.name || '' },
      { name: 'parent_id', label: tx('Üst klasör'), type: 'select', value: folder ? (folder.parent_id || '') : (currentFolder || ''), options: quickFolderOptions(folder?.id) },
    ] });
    if (!value || !value.name.trim()) return;
    const body = { name: value.name, parent_id: value.parent_id || null, sort: folder?.sort || 0 };
    const saved = folder ? await put(`/api/quick-command-folders/${folder.id}`, body) : await post('/api/quick-command-folders', body);
    currentFolder = saved.id; currentSet = null; collapsed.delete(saved.parent_id); await reload(false);
  }
  async function move(c, d, cmds) {
    const i = cmds.indexOf(c);
    const other = cmds[i + d];
    if (!other) return;
    await Promise.all([
      put(`/api/quick-commands/${c.id}`, { ...c, sort: i + d }),
      put(`/api/quick-commands/${other.id}`, { ...other, sort: i }),
    ]);
    await reload();
  }
  async function editCommand(c) {
    if (c) {
      if (!await editQuickCommand(c)) return;
    } else {
      const v = await quickCommandForm(null, currentSet);
      if (!v) return;
      await post('/api/quick-commands', { ...v, sort: state.quick.commands.filter((x) => x.set_id === v.set_id).length });
    }
    await reload();
  }
  drawSets(); drawCmds();
  const dlg = openDialog({ title: tx('Hızlı Komutlar'), icon: 'bolt', width: 900, body: el('div', { class: 'props' }, setList, right), buttons: [{ label: tx('Kapat') }] });
  dlg.body.style.padding = '0';
}

export async function editQuickCommand(command) {
  const values = await quickCommandForm(command);
  if (!values) return false;
  await put(`/api/quick-commands/${command.id}`, values);
  return true;
}

export async function quickCommandForm(c, setId) {
  return new Promise((resolve) => {
    let done = false;
    const opts = { type: 'text', target: 'current', icon: 'terminal', color: '', menu_action: 'focus-compose', delay_ms: 150, ...(c?.options || {}) };
    const label = el('input', { value: c?.label || '', maxlength: 120, 'aria-label': tx('Etiket') });
    const setSel = select(state.quick.sets.map((s) => ({ value: s.id, label: quickSetPath(s) })), c?.set_id || setId);
    const type = select(Object.entries(QUICK_TYPES).map(([value, label]) => ({ value, label })), opts.type); type.setAttribute('aria-label', tx('Eylem türü'));
    const target = select([{ value: 'current', label: tx('Geçerli oturum') }, { value: 'group', label: tx('Geçerli sekme grubu') }, { value: 'all', label: tx('Tüm bağlı oturumlar') }], opts.target);
    target.setAttribute('aria-label', tx('Çalıştırma hedefi'));
    const ic = select(QUICK_ICONS.map((value) => ({ value, label: value })), opts.icon); ic.setAttribute('aria-label', tx('Simge'));
    const color = select([['', tx('Varsayılan')], ['#e46868', tx('Kırmızı')], ['#e0a15c', tx('Turuncu')], ['#e3cf67', tx('Sarı')], ['#5fbf8e', tx('Yeşil')], ['#7aa7ff', tx('Mavi')], ['#b27bea', tx('Mor')], ['#62c7d7', tx('Camgöbeği')], ['#b9987c', tx('Kahverengi')], ['#aab1bb', tx('Gri')]].map(([value, label]) => ({ value, label })), opts.color);
    color.setAttribute('aria-label', tx('Simge rengi'));
    const iconPreview = icon(opts.icon); iconPreview.style.color = opts.color || 'var(--text)';
    ic.addEventListener('change', () => iconPreview.querySelector('use').setAttribute('href', `#i-${ic.value}`));
    color.addEventListener('change', () => { iconPreview.style.color = color.value || 'var(--text)'; });
    const menu = select(QUICK_MENU_ACTIONS.map(([value, label]) => ({ value, label })), opts.menu_action); menu.setAttribute('aria-label', tx('Menü eylemi'));
    const cmd = el('textarea', { rows: 6, 'aria-label': tx('Komut veya betik') }); cmd.value = c?.command || '';
    const desc = el('textarea', { rows: 2, maxlength: 400, 'aria-label': tx('Açıklama') }); desc.value = c?.description || '';
    const enter = el('input', { type: 'checkbox', checked: c ? c.append_enter : true });
    const delay = el('input', { type: 'number', value: opts.delay_ms, min: 0, max: 10000, 'aria-label': tx('Satır gecikmesi') });
    const load = el('button', { class: 'btn sm', type: 'button' }, icon('upload'), tx('Betik dosyası seç…'));
    load.addEventListener('click', async () => {
      const file = await pickFile('.sh,.txt,.conf'); if (!file) return;
      if (file.size > 20000) { toast(tx('Betik en fazla 20 KB olabilir.'), 'warn'); return; }
      cmd.value = await file.text(); type.value = 'script'; sync();
    });
    const payloadLabel = el('label');
    const payload = el('div', {}, cmd, el('div', { style: { marginTop: '6px' } }, load));
    const menuLabel = el('label', {}, tx('Menü eylemi'));
    const hint = el('div', { class: 'full hint' });
    const sync = () => {
      const isMenu = type.value === 'menu', isUrl = type.value === 'url';
      payload.hidden = isMenu; payloadLabel.hidden = isMenu; menu.hidden = !isMenu; menuLabel.hidden = !isMenu;
      load.hidden = type.value !== 'script';
      target.disabled = isUrl;
      payloadLabel.textContent = isUrl ? tx('Web adresi') : type.value === 'script' ? tx('SSH betiği') : tx('Gönderilecek metin');
      cmd.placeholder = isUrl ? 'https://uygulama.example' : tx('SSH oturumuna gönderilecek içerik');
      hint.textContent = isUrl ? tx('Web uygulaması yeni sekmede açılır. Tarayıcı yerel .exe veya Xshell betik motorunu çalıştıramaz.')
        : type.value === 'script' ? tx('Metin / shell betiği seçilen SSH hedefinde gecikmeli ve satır satır gönderilir. Yerel JavaScript/VBScript çalıştırılmaz.')
        : isMenu ? tx('Düğme seçilen uygulama menüsü işlemini gerçekleştirir.') : tx('Çok satırlı metinler seçilen gecikmeyle satır satır gönderilir.');
    };
    type.addEventListener('change', sync); sync();
    openDialog({
      title: c ? tx('Hızlı Komutu Düzenle') : tx('Yeni Hızlı Komut'), icon: 'bolt', width: 680,
      body: el('div', { class: 'form-grid' },
        el('label', {}, tx('Etiket')), label, el('label', {}, tx('Küme')), setSel,
        el('label', {}, tx('Açıklama')), desc, el('label', {}, tx('Eylem türü')), type,
        el('label', {}, tx('Simge / renk')), el('div', { class: 'inline' }, iconPreview, ic, color),
        menuLabel, menu, payloadLabel, payload,
        el('label', {}, tx('Çalıştırma hedefi')), target,
        el('label', {}, tx('Satırlar arası gecikme (ms)')), delay,
        el('span'), el('label', { class: 'check-row' }, enter, tx('Sonuna Enter ekle')), hint),
      buttons: [{ label: tx('İptal'), onClick: () => { done = true; resolve(null); } }, {
        label: tx('Kaydet'), primary: true, onClick: () => {
          if (!label.value.trim() || (type.value !== 'menu' && !cmd.value.trim())) { toast(tx('Etiket ve içerik zorunlu.'), 'err'); return false; }
          if (!setSel.value) { toast(tx('Önce bir komut kümesi oluşturun.'), 'err'); return false; }
          if (type.value === 'url') {
            try { const url = new URL(cmd.value.trim()); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(); }
            catch { toast(tx('Kimlik bilgisi içermeyen bir http / https adresi girin.'), 'err'); return false; }
          }
          const milliseconds = Number(delay.value);
          if (!Number.isInteger(milliseconds) || milliseconds < 0 || milliseconds > 10000) { toast(tx('Gecikme 0–10000 ms olmalı.'), 'err'); return false; }
          done = true;
          resolve({ set_id: setSel.value, label: label.value.trim(), command: type.value === 'menu' ? '' : cmd.value,
            description: desc.value, append_enter: enter.checked, sort: c?.sort || 0,
            options: { type: type.value, target: target.value, icon: ic.value, color: color.value, menu_action: menu.value, delay_ms: milliseconds } });
        },
      }],
      onClose: () => { if (!done) resolve(null); },
    });
  });
}

// ===================================================================== Vurgulama kümeleri
export function highlightManager(app) {
  let current = state.prefs.highlight_set || state.highlights[0]?.id || null;
  const nav = el('div', { class: 'props-nav', style: { minHeight: '360px' } });
  const panel = el('div', { class: 'props-panel' });
  const drawNav = () => {
    nav.replaceChildren(...state.highlights.map((h) => {
      const b = el('button', { class: h.id === current ? 'active' : '' }, icon('highlight'), h.name, state.prefs.highlight_set === h.id ? el('span', { class: 'pill ok', style: { marginLeft: 'auto' } }, 'aktif') : null);
      b.addEventListener('click', () => { current = h.id; drawNav(); drawPanel(); });
      return b;
    }));
    const add = el('button', {}, icon('plus'), tx('Yeni küme…'));
    add.addEventListener('click', async () => {
      const v = await formDialog({ title: tx('Yeni Vurgulama Kümesi'), fields: [{ name: 'name', label: tx('Ad') }] });
      if (!v?.name) return;
      const h = await post('/api/highlight-sets', { name: v.name, rules: [] });
      current = h.id; await reload();
    });
    nav.append(el('div', { class: 'menu-sep' }), add);
  };
  const drawPanel = () => {
    const h = state.highlights.find((x) => x.id === current);
    if (!h) { panel.replaceChildren(el('div', { class: 'tree-empty' }, tx('Bir küme seçin.'))); return; }
    const rules = h.rules.map((r) => ({ ...r }));
    const tbody = el('tbody');
    const drawRules = () => {
      tbody.replaceChildren(...rules.map((r, i) => {
        const p = el('input', { class: 'field-input mono', value: r.pattern });
        p.addEventListener('input', () => { r.pattern = p.value; });
        const rx = el('input', { type: 'checkbox', checked: r.regex }); rx.addEventListener('change', () => { r.regex = rx.checked; });
        const cs = el('input', { type: 'checkbox', checked: r.case }); cs.addEventListener('change', () => { r.case = cs.checked; });
        const bold = el('input', { type: 'checkbox', checked: r.bold }); bold.addEventListener('change', () => { r.bold = bold.checked; });
        const fg = el('input', { type: 'color', value: r.fg || '#ffffff' }); fg.addEventListener('input', () => { r.fg = fg.value; });
        const bg = el('input', { type: 'color', value: r.bg || '#000000' });
        const bgOn = el('input', { type: 'checkbox', checked: !!r.bg, title: tx('Arka plan rengi') });
        bg.addEventListener('input', () => { if (bgOn.checked) r.bg = bg.value; });
        bgOn.addEventListener('change', () => { r.bg = bgOn.checked ? bg.value : ''; });
        const rm = el('button', { class: 'tb-btn sm' }, icon('trash'));
        rm.addEventListener('click', () => { rules.splice(i, 1); drawRules(); });
        return el('tr', {}, el('td', { style: { width: '45%' } }, p), el('td', {}, rx), el('td', {}, cs), el('td', {}, bold), el('td', {}, fg), el('td', {}, bgOn, bg), el('td', {}, rm));
      }));
    };
    drawRules();
    const addRule = el('button', { class: 'btn sm' }, icon('plus'), tx('Kural ekle'));
    addRule.addEventListener('click', () => { rules.push({ pattern: '', regex: false, case: false, fg: '#f06f8d', bg: '', bold: true, underline: false }); drawRules(); });
    const saveBtn = el('button', { class: 'btn sm primary' }, icon('check'), tx('Kaydet'));
    saveBtn.addEventListener('click', async () => {
      try {
        await put(`/api/highlight-sets/${h.id}`, { name: h.name, rules: rules.filter((r) => r.pattern) });
        await reload(); toast(tx('Vurgulama kümesi kaydedildi.'), 'ok');
      } catch (e) { toast(e.message, 'err'); }
    });
    const activeBtn = el('button', { class: 'btn sm' }, icon('check'), state.prefs.highlight_set === h.id ? tx('Devre dışı bırak') : tx('Etkinleştir'));
    activeBtn.addEventListener('click', async () => {
      await savePrefs({ highlight_set: state.prefs.highlight_set === h.id ? null : h.id });
      app.tabs.forEach((t) => t.applyHighlightSet?.()); drawNav(); drawPanel();
    });
    const delBtn = el('button', { class: 'btn sm danger' }, icon('trash'), tx('Sil'));
    delBtn.addEventListener('click', async () => {
      if (!(await confirmDialog(`"${h.name}${tx("\" silinsin mi?")}`, { danger: true, okLabel: tx('Sil') }))) return;
      await del(`/api/highlight-sets/${h.id}`);
      if (state.prefs.highlight_set === h.id) await savePrefs({ highlight_set: null });
      current = null; await reload();
    });
    panel.replaceChildren(
      el('div', { class: 'list-toolbar' }, addRule, saveBtn, activeBtn, el('span', { class: 'grow' }), delBtn),
      el('div', { class: 'table-wrap' }, el('table', { class: 'grid' }, el('thead', {}, el('tr', {}, ...[tx('Desen'), 'Regex', tx('Büyük/küçük'), tx('Kalın'), tx('Yazı'), tx('Arka plan'), ''].map((x) => el('th', {}, x)))), tbody)),
      el('div', { class: 'hint', style: { marginTop: '8px' } }, tx('Eşleşen sözcükler terminal çıktısında renklendirilir (vim/top gibi tam ekran uygulamalarda devre dışıdır).')));
  };
  async function reload() {
    state.highlights = await get('/api/highlight-sets');
    drawNav(); drawPanel();
    app.tabs.forEach((t) => t.applyHighlightSet?.());
  }
  drawNav(); drawPanel();
  openDialog({ title: tx('Vurgulama Kümeleri'), icon: 'highlight', width: 920, body: el('div', { class: 'props' }, nav, panel), buttons: [{ label: tx('Kapat') }] }).body.style.padding = '0';
}

// ===================================================================== Toplu komut (oturum seçiminden)
export function bulkCommandDialog(app, sessions) {
  if (!sessions.length) { toast(tx('Önce sağ panelden oturum seçin (Ctrl/Shift ile çoklu).'), 'warn'); return; }
  const text = el('textarea', { class: 'field-input', rows: 8, placeholder: tx('Seçili tüm oturumlara gönderilecek komut(lar)…') });
  const quickSel = select([{ value: '', label: tx('— Hızlı komuttan seç —') }, ...state.quick.commands.map((c) => ({ value: c.id, label: c.label }))], '');
  quickSel.addEventListener('change', () => { const c = state.quick.commands.find((x) => x.id === quickSel.value); if (c) text.value = c.command; });
  const reuse = el('input', { type: 'checkbox', checked: true });
  openDialog({
    title: `${tx("Toplu Komut — ")}${sessions.length}${tx(" oturum")}`, icon: 'broadcast', width: 620,
    body: el('div', { class: 'form-grid' },
      el('label', {}, tx('Hedefler')), el('div', { class: 'hint' }, sessions.map((s) => s.name).join(', ')),
      el('label', {}, tx('Hızlı komut')), quickSel,
      el('label', {}, tx('Komut')), text,
      el('span'), el('label', { class: 'check-row' }, reuse, tx('Açık sekmesi olan oturumlarda mevcut sekmeyi kullan')),
      el('div', { class: 'full hint' }, tx('Kapalı oturumlar yeni sekmede açılır; bağlantı kurulunca komut otomatik gönderilir.'))),
    buttons: [{ label: tx('İptal') }, {
      label: tx('Gönder'), primary: true, icon: 'send', onClick: () => {
        if (!text.value.trim()) { toast(tx('Komut boş.'), 'warn'); return false; }
        const payload = text.value.replace(/\r?\n/g, '\r') + (text.value.endsWith('\n') ? '' : '\r');
        app.sendToSessions(sessions, payload, reuse.checked);
        return true;
      },
    }],
  });
}

