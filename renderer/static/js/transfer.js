import { tx, language } from './language.js';
import { state, unwrap } from './api.js';
import { confirmDialog, el, icon, openDialog, toast } from './ui.js';

const invoke = (action, body) => unwrap(window.desktop.transfer(action, body));
let managerOpen = false;

function select(label, options) {
  return el('select', { class: 'field-input', 'aria-label': label },
    ...options.map(([value, text]) => el('option', { value }, text)));
}

function checkbox(text, available) {
  const input = el('input', { type: 'checkbox', checked: available, disabled: !available });
  return { input, node: el('label', { class: 'check-row' }, input, text) };
}

function recordPicker(label, items, preset = null) {
  const mode = select(label, [['all', `${tx("Tümü (")}${items.length})`], ['pick', tx('Tek tek seç')], ['none', tx('Hiçbiri')]]);
  mode.disabled = !items.length;
  const search = el('input', { type: 'search', class: 'field-input', 'aria-label': label + tx(' içinde ara'), placeholder: tx('Ara…') });
  const list = el('div', { class: 'transfer-list' });
  const count = el('span', { class: 'hint', role: 'status' }, tx('0 seçili'));
  const picker = el('div', { class: 'transfer-picker', hidden: true }, search, list, count);
  const chosen = new Set(preset || []);
  if (chosen.size) {
    mode.value = 'pick';
    picker.hidden = false;
    count.textContent = chosen.size + tx(' seçili');
    render();
  }

  function render() {
    const query = search.value.trim().toLocaleLowerCase(language);
    const visible = items.filter((item) => `${item.name} ${item.detail ?? ''}`.toLocaleLowerCase(language).includes(query));
    list.replaceChildren(...visible.map((item) => {
      const control = el('input', { type: 'checkbox', checked: chosen.has(item.id), onchange: (event) => {
        if (event.target.checked) chosen.add(item.id);
        else chosen.delete(item.id);
        count.textContent = `${chosen.size}${tx(" seçili")}`;
      } });
      return el('label', { class: 'check-row' }, control, el('span', {}, item.name,
        item.detail && el('small', { class: 'hint' }, item.detail)));
    }));
    if (!visible.length) list.append(el('p', { class: 'hint' }, tx('Eşleşen kayıt bulunamadı.')));
  }

  mode.addEventListener('change', () => {
    picker.hidden = mode.value !== 'pick';
    if (!picker.hidden) render();
  });
  search.addEventListener('input', render);
  return {
    node: el('div', { class: 'transfer-choice' }, el('label', {}, label, mode), picker),
    value: () => mode.value === 'all' ? 'all' : mode.value === 'pick' ? [...chosen] : [],
  };
}

function selectionFields(summary, connectionIds = null) {
  const connections = recordPicker(tx('Bağlantılar'), summary.connections, connectionIds);
  const credentials = recordPicker(tx('Kayıtlı kimlik bilgileri'), summary.credentials);
  const folders = select(tx('Klasörler'), [
    ['all', `${tx("Tümü (")}${summary.folders})`], ['related', tx('Seçili bağlantıların klasörleri')], ['none', tx('Hiçbiri')],
  ]);
  folders.disabled = !summary.folders;
  if (connectionIds?.length && summary.folders) folders.value = 'related';
  const settings = checkbox(tx('Uygulama ayarları, terminal komutları ve yer imleri'), summary.settings);
  const avatar = checkbox(tx('Profil resmi'), summary.avatar);
  const passwords = checkbox(tx('Kayıtlı parolalar, SSH özel anahtarları ve otomasyon sırları'), summary.passwords);
  const secure = el('div', { class: 'transfer-secure' }, credentials.node,
    el('div', { class: 'transfer-checks' }, settings.node, avatar.node, passwords.node),
    summary.credentials.length ? el('p', { class: 'hint' }, tx('Bağlantıya atanmış paylaşılan kimlik bilgilerini kendi listesinden seçin.')) : null);
  return {
    node: el('div', { class: 'transfer-options' }, connections.node,
      el('div', { class: 'transfer-choice' }, el('label', {}, tx('Klasörler'), folders)), secure),
    setCsv: (csv) => { secure.hidden = csv; },
    value: () => ({ connections: connections.value(), credentials: credentials.value(), folders: folders.value,
      settings: settings.input.checked, avatar: avatar.input.checked, passwords: passwords.input.checked }),
  };
}

function passwordField(label) {
  const input = el('input', { class: 'field-input', type: 'password', maxlength: 512, autocomplete: 'off', 'aria-label': label });
  return { input, node: el('div', { class: 'transfer-choice' }, el('label', {}, label, input)) };
}

export async function openTransferManager(app, options = {}) {
  if (managerOpen) return;
  managerOpen = true;
  try {
    const workspace = await invoke('info');
    if (app.lockMode) { managerOpen = false; return; }
    transferDialog(app, workspace, options);
  } catch (error) {
    managerOpen = false;
    toast(error.message, 'err');
  }
}

function transferDialog(app, workspace, { format: initialFormat = 'rsmcfg', mode: initialMode = 'export', folderId = null, connectionIds = null }) {
  const settings = selectionFields(workspace, connectionIds);
  const exportPassword = passwordField(tx('Mevcut kasa şifresi'));
  const importPassword = passwordField(tx('Dosyanın kasa şifresi'));
  const format = select(tx('Dışa aktarım biçimi'), [
    ['rsmcfg', tx('Şifreli çalışma alanı (.rsmcfg)')], ['csv', tx('Bağlantı listesi (.csv)')], ['backup', tx('Tam kasa yedeği (.rsmcfg)')],
  ]);
  format.value = initialFormat;
  const formatHint = el('div', { class: 'hint' });
  const exportPane = el('div', { class: 'transfer-options' },
    el('div', { class: 'transfer-choice' }, el('label', {}, tx('Dosya biçimi'), format)), formatHint, settings.node, exportPassword.node);
  const importPane = el('div', { class: 'transfer-options', hidden: true });
  const target = select(tx('Hedef klasör'), [
    ['', tx('Tüm Bağlantılar (kök)')],
    ...state.tree.folders.map((folder) => [folder.id, app.folderPath(folder.id)]),
  ]);
  target.value = state.tree.folders.some((folder) => folder.id === folderId) ? folderId : '';
  const work = el('fieldset', { class: 'transfer-work' }, exportPane, importPane);
  const notice = el('p', { class: 'transfer-notice', role: 'status' });
  let mode = 'export';
  let busy = false;
  let file;
  let preview;
  let importSettings;

  const modes = [
    el('button', { type: 'button', class: 'btn primary', 'aria-pressed': 'true', onclick: () => changeMode('export') }, icon('export'), tx('Dışa aktarım')),
    el('button', { type: 'button', class: 'btn', 'aria-pressed': 'false', onclick: () => changeMode('import') }, icon('upload'), tx('İçe aktarım')),
  ];
  const location = el('div', { class: 'transfer-location' }, el('div', {}, el('span', { class: 'hint' }, tx('Yerel kasa dosyası')),
    el('code', { title: workspace.path }, workspace.path)),
  el('button', { type: 'button', class: 'btn sm', onclick: () => run(() => invoke('locate')) }, icon('folder-open'), tx('Konumu aç')));
  const panel = openDialog({
    title: tx('Kasa aktarım aracı'), icon: 'shield', width: 640,
    body: el('div', { class: 'transfer-manager' }, location, el('div', { class: 'seg', 'aria-label': tx('Aktarım yönü') }, modes), work, notice),
    buttons: [{ label: tx('Kapat') }, { id: 'apply', label: tx('Dışa aktar…'), primary: true, onClick: () => run(perform) }],
    beforeClose: () => !busy,
    onClose: () => { managerOpen = false; if (file) void invoke('discard', { id: file.id }).catch(() => {}); },
  });
  panel.el.setAttribute('aria-label', tx('Kasa aktarım aracı'));

  format.addEventListener('change', updateFormat);
  updateFormat();
  updateImport();
  if (initialMode === 'import') changeMode('import');

  function updateFormat() {
    const csv = format.value === 'csv';
    const backup = format.value === 'backup';
    settings.node.hidden = backup;
    settings.setCsv(csv);
    exportPassword.node.hidden = csv || backup;
    exportPassword.input.value = '';
    formatHint.textContent = {
      rsmcfg: tx('Seçtiğiniz veriler mevcut kasa şifrenizle açılabilen ayrı bir dosyaya kaydedilir.'),
      csv: tx('Bağlantı adları, sunucu adresleri, klasörler ve açıklamalar açık metin olarak kaydedilir.'),
      backup: tx('Kasa dosyanızın tamamı kopyalanır. Tam geri yüklemede bu yedeğin alındığı kasa şifresi kullanılır.'),
    }[format.value];
  }

  function syncAction() {
    panel.buttons.apply.textContent = mode === 'export' ? tx('Dışa aktar…')
      : !file ? tx('Dosya seç…') : !preview ? tx('Dosyayı doğrula') : tx('İçe aktar');
  }

  function changeMode(next) {
    mode = next;
    exportPane.hidden = mode !== 'export';
    importPane.hidden = mode !== 'import';
    exportPassword.input.value = importPassword.input.value = '';
    modes.forEach((button, index) => {
      const active = index === (mode === 'export' ? 0 : 1);
      button.classList.toggle('primary', active);
      button.setAttribute('aria-pressed', String(active));
    });
    clearNotice();
    syncAction();
  }

  function clearNotice() {
    notice.textContent = '';
    notice.classList.remove('error');
  }

  async function run(action) {
    if (busy) return false;
    busy = work.disabled = true;
    panel.buttons.apply.disabled = true;
    for (const button of modes) button.disabled = true;
    clearNotice();
    try { await action(); }
    catch (error) {
      if (panel.el.isConnected) { notice.textContent = error.message; notice.classList.add('error'); }
      else if (error.status !== 423) toast(error.message, 'err');
    }
    finally {
      busy = work.disabled = false;
      panel.buttons.apply.disabled = false;
      for (const button of modes) button.disabled = false;
      if (mode === 'import' && file?.format === 'rsmcfg' && !preview && panel.el.isConnected) importPassword.input.focus();
    }
    return false;
  }

  function updateImport() {
    const label = file
      ? el('div', { class: 'transfer-file' }, el('strong', {}, file.name),
        el('button', { type: 'button', class: 'btn sm', onclick: () => run(browse) }, tx('Dosyayı değiştir…')))
      : el('p', { class: 'hint' }, tx('.rsmcfg, .csv, .xml, .xts, .xsh veya OpenSSH config dosyası seçin.'));
    let options;
    if (file?.format === 'rsmcfg') {
      if (preview) {
        importSettings = selectionFields(preview);
        options = importSettings.node;
      } else options = importPassword.node;
    } else if (preview) {
      options = el('div', { class: 'transfer-options' },
        el('p', { class: 'hint' }, `${preview.rows}${tx(" aktarılabilir kayıt.")}` + (preview.skipped ? ' ' + preview.skipped + tx(' kayıt atlandı.') : '')),
        ...(preview.mRemoteNG ? [el('p', { class: 'hint' }, tx('mRemoteNG klasörleri ve RDP/SSH bağlantıları aktarılır. Parolalar ve başlangıç komutları aktarılmaz.'))] : []),
        el('div', { class: 'transfer-choice' }, el('label', {}, tx('Hedef klasör')), target),
      );
    }
    importPane.replaceChildren(label,
      el('p', { class: 'hint' }, tx('Seçili kayıtlar kasaya eklenir. Mevcut kayıtlar korunur ve değişikliklerden önce şifreli yedek alınır.')),
      ...(options ? [options] : []), el('button', { type: 'button', class: 'linkbtn', onclick: () => run(restore) }, tx('Tam kasayı geri yükle…')));
    syncAction();
  }

  async function browse() {
    const next = await invoke('browse');
    if (!next) return;
    if (!panel.el.isConnected) { await invoke('discard', { id: next.id }); return; }
    file = next;
    preview = importSettings = null;
    importPassword.input.value = '';
    updateImport();
    if (file.format !== 'rsmcfg') await inspectFile();
  }

  async function inspectFile() {
    const password = importPassword.input.value;
    importPassword.input.value = '';
    preview = await invoke('preview', { id: file.id, password });
    updateImport();
  }

  async function perform() {
    if (mode === 'export') {
      const password = exportPassword.input.value;
      if (format.value === 'rsmcfg' && !password) throw new Error(tx('Mevcut kasa şifresini girin.'));
      exportPassword.input.value = '';
      const saved = await invoke('export', { format: format.value, selection: settings.value(), password });
      if (saved) notice.textContent = `${saved.name} kaydedildi.`;
    } else if (!file) await browse();
    else if (!preview) await inspectFile();
    else {
      const selection = file.format === 'rsmcfg' ? importSettings.value() : { folder_id: target.value || null };
      const result = await invoke('import', { id: file.id, selection });
      panel.close(true);
      await app.reloadAfterTransfer(result.settings);
      if (!result.backup) { toast(tx('Aktarılacak yeni veri bulunamadı.'), 'info'); return; }
      const count = `${result.connections_created}${tx(" bağlantı, ")}${result.folders_created}${tx(" klasör, ")}${result.credentials_created ?? 0}${tx(" kimlik bilgisi eklendi.")}`;
      const corrected = (result.folders_corrected ?? 0) + (result.connections_corrected ?? 0);
      toast(count + (corrected ? ' ' + corrected + tx(' kayıt adı düzeltildi.') : '')
        + ` ${result.duplicates}${tx(" mevcut kayıt korundu. Kasa yedeklendi.")}`, 'ok', 6500);
    }
  }

  async function restore() {
    if (!await confirmDialog(tx('Kasa kilitlenir ve açık oturumlar kapatılır. Seçilen dosya doğrulanırsa mevcut kasa yedeklenir.'),
      { title: tx('Tam kasayı geri yükle'), okLabel: tx('Kasayı kilitle ve dosya seç') })) return;
    await app.lock();
    await app.chooseConfig();
  }
}
