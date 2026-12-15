import { DEFAULT_PALETTES } from './palette-data.js';
import { tx, language, paletteLabels } from './language.js';
import { installShell, newConnection as newUnifiedConnection, editConnection as editUnifiedConnection, connectionProtocol, symbols, terminalTab } from './shell-ui.js';
import { TermTab } from './terminal-tab.js';
import { sessionDialog } from './shell-dialogs.js';
import { updateDialog } from './update.js';
import { parseAddress } from './address.js';
// Remote Session Manager masaüstü çalışma alanı.
import { state, get, post, put, del, on, savePrefs, unwrap, emit } from './api.js';
import { el, icon, showMenu, showDropdown, closeMenu, openDialog, confirmDialog, formDialog, toast, hasOpenDialog, dismissDialogs, pickFile, scrollTabIntoView, fmtDate } from './ui.js';
import { loadIcons, styleFolders, styleConnections, styleDialog, COLORS } from './icons.js';
import { connectionDialog, folderOptions } from './connection-dialog.js';
import { credentialForm, credentialManager, credentialsFor, renderCredentialSidebar } from './credentials.js';
import { profileDialog, settingsDialog, vaultSettingsDialog } from './options.js';
import { applyPersonalization } from './personalization.js';
import { DEFAULT_SCHEMES } from './schemes.js';
import { paletteManager } from './palette-manager.js';
import { RdpTab } from './rdp-tab.js';
import { recordTab, recordingLibrary, shareTab, watchSession } from './session-media.js';
import { openTransferManager } from './transfer.js';

const DISPLAY_STATUS = {
  fixed: tx('Sabit çözünürlük'),
  pending: tx('Uzak çözünürlük bekleniyor'),
  limited: tx('Sunucu çözünürlük sınırı'),
  rejected: tx('Sunucu boyutu uygulamadı'),
  unavailable: tx('Uzak ekran kanalı hazır değil'),
};
const DISPLAY_CHANNEL_STATUS = {
  'waiting-dvc': tx('Dinamik kanal kurulmadı'),
  'waiting-open': tx('Sunucu ekran kanalını açmadı'),
  'waiting-caps': tx('Sunucu ekran sınırlarını bildirmedi'),
  closed: tx('Uzak ekran kanalı kapandı'),
};
const VAULT_LOCK_MESSAGES = {
  timeout: tx('Hareketsizlik süresi dolduğu için kasa kilitlendi.'),
  screen: tx('Yerel Windows oturumu kilitlendiği için kasa kilitlendi.'),
  suspend: tx('Bilgisayar uykuya geçtiği için kasa kilitlendi.'),
  process: tx('Arayüz işlemi yeniden başlatıldığı için kasa kilitlendi.'),
};

const $ = (id) => document.getElementById(id);
const sortFn = (a, b) => ((a.sort || 0) - (b.sort || 0)) || a.name.localeCompare(b.name, language, { numeric: true });
const K = { CTRL: 0xffe3, ALT: 0xffe9, DEL: 0xffff, END: 0xff57, LEFT: 0xff51, RIGHT: 0xff53, ENTER: 0xff0d, WIN: 0xffeb, ESC: 0xff1b, TAB: 0xff09 };

class App {
  constructor() {
    this.tabs = [];
    this.active = null;
    this.sel = new Set();
    this.anchor = null;
    this.expanded = new Set();
    this.started = false;
    this.lockMode = null;
    this.lockBusy = false;
    this.lockView = 0;
    this.vaultDeadline = null;
    this.vaultDeadlineSample = null;
    this.addrHistory = [];
    this.sessionsEl = $('sessions');
    installShell(this);
  }

  // ================================================================ başlangıç
  async init() {
    on('toast', ({ msg, type }) => toast(msg, type));
    window.addEventListener('unhandledrejection', (e) => { if (e.reason?.message) toast(e.reason.message, 'err'); });
    on('vault-status-check', () => { if (!this.lockMode) void this.refreshVaultClock?.(); });
    let st;
    try {
      [st] = await Promise.all([get('/api/state'), loadIcons()]);
    } catch (e) { $('lockText').textContent = e.message; return; }
    state.prefs = st.prefs;
    applyPersonalization();
    $('vaultForm').addEventListener('submit', (event) => { event.preventDefault(); void this.submitVault(); });
    $('configOpen').addEventListener('click', () => this.chooseConfig());
    $('configCancel').addEventListener('click', () => this.showLock(this.modeOf(this.vaultStatus)));
    $('vaultMore').addEventListener('click', () => this.showLock('found'));
    $('vaultContinue').addEventListener('click', () => this.showLock(this.vaultStatus.has_vault ? 'unlock' : 'restore'));
    $('vaultNew').addEventListener('click', () => this.showLock('new'));
    $('lockForgot').addEventListener('click', () => this.forgotPassword());
    $('vaultForm').addEventListener('input', () => this.vaultInput());
    this.version = st.version;
    $('stVersion').textContent = `${tx("Sürüm ")}${st.version}`;
    this.connectPresence(st);
    this.bindActivity();
    this.bindRdpLayout();
    if (st.unlocked) {
      await this.start();
      this.revealWorkspace();
    } else {
      this.showLock(this.modeOf(st), VAULT_LOCK_MESSAGES[st.lock_reason]);
    }
  }

  async start() {
    const view = this.lockView;
    const [tree, credentials, profile, palettes] = await Promise.all([
      get('/api/tree'), get('/api/credentials'), get('/api/profile'), get('/api/palettes'),
    ]);
    if (view !== this.lockView) return;
    state.tree = tree;
    state.credentials = credentials;
    state.palettes = paletteLabels(palettes, DEFAULT_PALETTES);
    await this.reloadShell();
    if(view!==this.lockView)return;
    this.setAvatar(profile.avatar);
    this.betaUpdates = await unwrap(window.desktop.betaUpdates());
    if (view !== this.lockView) return;
    if (!this.started) {
      this.started = true;
      this.buildMenus();
      this.buildToolbar();
      this.bindChrome();
      this.bindKeys();
      $('app').hidden = false;
      this.expanded = Array.isArray(state.prefs.tree_expanded)
        ? new Set(state.prefs.tree_expanded)
        : new Set([...state.tree.folders.map((f) => f.id), '__fav']);
    }
    this.applyPrefs();
    this.renderTree();
    this.renderCredentials();
    this.renderWelcome();
    this.updateStatus();
  }

  async reloadTree() {
    state.tree = await get('/api/tree');
    this.tabs.forEach((t) => { const c = state.tree.connections.find((x) => x.id === t.conn.id); if (c) {t.conn = c;if(t.term)t.session=c;} });
    this.syncSessionTextStyles();
    this.refreshPalette();
    emit('tree',state.tree);
    this.renderTree();
    this.renderCredentials();
    this.renderWelcome();
  }

  async reloadAfterTransfer(settings) {
    if (settings) {
      const status = await get('/api/state');
      state.prefs = status.prefs;
      this.expanded = new Set(status.prefs.tree_expanded ?? []);
    }
    await this.start();
    emit('tree', state.tree);
    void this.refreshVaultClock();
  }

  modalOpen() { return hasOpenDialog() || !$('lockScreen').hidden || !!document.querySelector('.menu'); }

  modeOf(status) { return status.has_vault ? 'unlock' : status.has_local_backup ? 'found' : 'setup'; }

  setAvatar(avatar) {
    state.avatar = avatar;
    const photo = $('profileAvatar');
    if (avatar) photo.src = 'data:image/png;base64,' + avatar;
    else photo.removeAttribute('src');
    photo.hidden = !avatar;
    $('profileIcon').toggleAttribute('hidden', Boolean(avatar));
  }

  showLock(mode, message = null) {
    this.asciiGeneration++;this.broadcast=false;
    for(const t of [...this.tabs])if(t.term)void this.closeTab(t,{force:true,discard:true});
    state.keys=[];state.quick={folders:[],sets:[],commands:[]};state.highlights=[];state.terminalPalettes=null;this.treeClipboard=null;
    this.resetCompose();
    this.lockView++;
    this.lockBusy = false;
    this.lockMode = mode;
    this.renderQuickbar();
    if (mode !== 'import') this.configFile = null;
    dismissDialogs();
    closeMenu();
    $('app').inert = true;
    this.setAvatar(null);
    state.credentials = [];
    state.tree = { folders: [], connections: [] };
    if (this.started) { this.renderTree(); this.renderCredentials(); this.renderWelcome(); }
    $('lockScreen').hidden = false;
    const found = mode === 'found';
    const create = mode === 'setup' || mode === 'new';
    const opening = mode === 'import' || mode === 'restore';
    $('vaultForm').hidden = found;
    $('vaultChoices').hidden = !found;
    this.refitAll();
    const titles = {
      found: tx('Kasa yedeği bulundu'), setup: tx('Kasa şifresi oluşturun'), new: tx('Yeni kasa oluştur'),
      restore: tx('Yerel kasa yedeğini aç'), import: tx('Şifreli çalışma alanı aç'), unlock: tx('Kasa kilitli'),
    };
    const copy = {
      found: tx('Belgeler’deki şifreli çalışma alanından devam edin veya yeni bir kasa oluşturun.'),
      setup: this.vaultStatus?.legacy_workspace
        ? tx('Eski kasa dosyalarının şifreli yedeği korundu. Yeni bir kasa oluşturabilir veya taşınabilir dosya açabilirsiniz.')
        : tx('Bağlantı kasanız için en az 12 karakterli bir şifre belirleyin.'),
      new: this.vaultStatus?.has_vault
        ? tx('Mevcut kasa şifreli olarak arşivlenecek. En az 12 karakterli yeni bir şifre belirleyin.')
        : tx('Bulunan şifreli yedek korunacak. En az 12 karakterli bir şifre belirleyin.'),
      restore: tx('Yedek alınırken kullanılan kasa şifresini girin.'),
      import: tx('Dosyanın kasa şifresini girin.'),
      unlock: tx('Çalışma alanını açmak için kasa şifrenizi girin.'),
    };
    $('lockTitle').textContent = titles[mode];
    $('lockText').textContent = message || copy[mode];
    $('vaultSubmit').textContent = create ? tx('Şifreyi kaydet ve kasayı aç') : tx('Kasayı aç');
    $('vaultConfirmField').hidden = !create;
    $('configOpen').hidden = opening || mode === 'new';
    $('configCancel').hidden = !(opening || mode === 'new' || (found && this.vaultStatus.has_vault));
    $('vaultMore').hidden = mode !== 'unlock';
    $('lockForgot').hidden = mode !== 'unlock';
    $('lockError').textContent = this.vaultStatus?.password_locked_until
      ? tx('Çok fazla hatalı deneme yapıldı. Tekrar denemeden önce bekleyin.') : '';
    this.vaultFeedback('idle');
    this.clearVaultForm();
    this.busyVault(false);
    this.renderVaultTimer();
    $(found ? 'vaultContinue' : 'vaultPassword').focus();
  }

  busyVault(busy) {
    this.lockBusy = busy;
    for (const control of $('vaultForm').elements) control.disabled = busy;
    $('lockForgot').disabled = $('configOpen').disabled = $('configCancel').disabled = busy;
    $('vaultContinue').disabled = $('vaultNew').disabled = $('vaultMore').disabled = busy;
    $('vaultForm').setAttribute('aria-busy', String(busy));
  }

  clearVaultForm() {
    for (const input of $('vaultForm').querySelectorAll('input')) input.value = '';
  }

  vaultFeedback(state) {
    $('lockCard').dataset.feedback = state;
    $('lockGlyph').setAttribute('href', state === 'success' ? '#i-check' : state === 'error' ? '#i-warning' : '#i-lock');
  }

  pulseVault(element, frames, duration) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    element.getAnimations().forEach((animation) => animation.cancel());
    return element.animate(frames, { duration, easing: 'cubic-bezier(.2, .65, .3, 1)' });
  }

  vaultInput() {
    $('lockError').textContent = '';
    this.vaultFeedback('idle');
  }

  revealWorkspace() {
    $('lockScreen').hidden = true;
    $('app').inert = false;
    this.lockMode = null;
    this.refreshPalette();
    void this.refreshVaultClock();
    this.refitAll();
    if (!this.startupManagerChecked && state.prefs.show_session_browser) this.manageConnections();
    else if (this.active) this.active.focus();
    else $('address').focus();
    this.startupManagerChecked = true;
  }

  async chooseConfig() {
    if (this.lockBusy) return;
    const view = this.lockView;
    const file = await pickFile('.rsmcfg');
    if (!file || this.lockView !== view) return;
    if (file.size > 64 * 1024 * 1024) { toast(tx('Çalışma alanı en fazla 64 MB olabilir.'), 'err'); return; }
    if (this.vaultStatus?.has_vault && !await confirmDialog(
      tx('Dosya açıldığında mevcut şifreli kasanız yedeklenir.'), { title: tx('Çalışma alanını değiştir'), okLabel: tx('Devam et'), parent: $('lockScreen') },
    )) return;
    if (this.lockView !== view) return;
    this.configFile = file;
    this.showLock('import', file.name + tx(' dosyasının kasa şifresini girin.'));
  }

  async submitVault() {
    if (this.lockBusy) return;
    const view = this.lockView;
    const mode = this.lockMode;
    if (!mode || mode === 'found') return;
    const create = mode === 'setup' || mode === 'new';
    const password = $('vaultPassword').value;
    const confirm = $('vaultConfirm').value;
    this.busyVault(true);
    $('lockError').textContent = '';
    this.vaultFeedback('checking');
    try {
      if (!password) throw new Error(tx('Kasa şifresini girin.'));
      if (create && password.trim().length < 12) throw new Error(tx('Kasa şifresi en az 12 karakter olmalıdır.'));
      if (create && password !== confirm) throw new Error(tx('Kasa şifreleri eşleşmiyor.'));
      this.clearVaultForm();
      const body = mode === 'import'
        ? { password, confirm: true, bytes: new Uint8Array(await this.configFile.arrayBuffer()) }
        : { password, ...(mode === 'new' && { confirm: true }) };
      await post('/api/vault/' + mode, body);
      if (this.lockView !== view) return;
      if (['import', 'new', 'restore'].includes(mode)) {
        this.closeAll(true);
        this.sel.clear();
      }
      const status = await get('/api/state');
      if (this.lockView !== view) return;
      this.vaultStatus = status;
      state.prefs = status.prefs;
      this.expanded = new Set(status.prefs.tree_expanded ?? []);
      applyPersonalization();
      if (this.lockView !== view) return;
      this.vaultFeedback('success');
      $('lockTitle').textContent = tx('Kasa açıldı');
      const motion = this.pulseVault($('lockEmblem'), [{ transform: 'scale(.84)', opacity: .55 },
        { transform: 'scale(1.12)', opacity: 1, offset: .54 }, { transform: 'scale(1)', opacity: 1 }], 410);
      await Promise.all([this.start(), motion?.finished.catch(() => {})]);
      if (this.lockView === view) this.revealWorkspace();
    } catch (error) {
      if (this.lockView !== view) return;
      if ($('lockCard').dataset.feedback === 'success') {
        await post('/api/vault/lock').catch(() => {});
        if (this.lockView !== view) { toast(error.message, 'err'); return; }
      }
      $('lockError').textContent = error.message;
      this.vaultFeedback('error');
      this.pulseVault($('lockEmblem'), [{ transform: 'translateX(0)' }, { transform: 'translateX(-7px)' },
        { transform: 'translateX(6px)' }, { transform: 'translateX(-3px)' }, { transform: 'translateX(0)' }], 355);
    } finally {
      if (this.lockView === view) {
        this.busyVault(false);
        if (!$('lockScreen').hidden) $('vaultPassword').focus();
      }
    }
  }

  async forgotPassword() {
    const v = await formDialog({
      title: tx('Kasayı sıfırla'), icon: 'warning', okLabel: tx('Kasayı sıfırla'), parent: $('lockScreen'),
      intro: tx('Mevcut şifreli kasa yedeklenir. Yeni kasa boş açılır. Onaylamak için SIFIRLA yazın.'),
      fields: [{ name: 'confirm', label: tx('Onay'), placeholder: tx('SIFIRLA') }],
    });
    if (!v) return;
    try {
      await post('/api/vault/reset', { confirm: v.confirm });
      this.closeAll(true);
      this.vaultStatus = await get('/api/vault/status');
      this.showLock('setup');
    } catch (e) { toast(e.message, 'err'); }
  }

  async lock() {
    await post('/api/vault/lock');
    if (!this.lockMode) this.showLock('unlock', tx('Kasa kilitlendi.'));
  }

  connectPresence(initial) {
    const sync = (status) => {
      this.vaultStatus = status;
      if (this.vaultDeadlineSample !== status.idle_deadline) {
        this.vaultDeadlineSample = status.idle_deadline;
        this.vaultDeadline = status.remaining_ms === null ? null : performance.now() + status.remaining_ms;
      }
    };
    sync(initial);
    window.desktop.onPresence((event) => {
      if (event.type !== 'locked' || event.reason === 'vault_reset') return;
      this.showLock('unlock', VAULT_LOCK_MESSAGES[event.reason]);
      void this.refreshVaultClock();
    });
    const refresh = async () => {
      if (this.lockBusy && $('lockCard').dataset.feedback === 'checking') return;
      const view = this.lockView;
      const mode = this.lockMode;
      try {
        const status = await get('/api/vault/status');
        if (this.lockView !== view || this.lockMode !== mode) return;
        sync(status);
        if (!status.unlocked && (!mode || (mode === 'unlock' && !status.has_vault))) {
          this.showLock(this.modeOf(status), VAULT_LOCK_MESSAGES[status.lock_reason]);
        }
        this.renderVaultTimer();
      } catch { /* A subsequent refresh can recover from a closed bridge. */ }
    };
    this.refreshVaultClock = refresh;
    setInterval(refresh, 3000);
    setInterval(() => this.renderVaultTimer(), 1000);
  }

  bindActivity() {
    let last = -Infinity;
    const mark = (event) => {
      const now = performance.now();
      if (!event.isTrusted || event.repeat || now - last < 1000 || this.lockMode) return;
      last = now;
      window.desktop.activity();
    };
    for (const name of ['keydown', 'pointerdown', 'wheel']) document.addEventListener(name, mark, { passive: true, capture: true });
  }

  bindRdpLayout() {
    window.desktop.onRdp((event) => {
      if (event.type === 'layout') { for (const tab of this.tabs) tab.lastGeometry = ''; this.refitAll(); }
      else this.tabs.find((tab) => tab.id === event.id)?.event(event);
    });
    window.addEventListener('focus', () => this.refitAll());
    window.addEventListener('blur', () => this.refitAll());
    document.addEventListener('visibilitychange', () => this.refitAll());
    const layout = new MutationObserver((changes) => {
      if (!this.tabs.length) return;
      if (changes.some((change) => change.target === $('workspace') || change.target === $('lockScreen')
        || $('layer').contains(change.target) || change.target === document.body)) this.refitAll();
    });
    layout.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class'] });
  }

  renderVaultTimer() {
    const pill = $('vaultPill');
    const t = $('vaultTimer');
    const glyph = this.lockMode ? '#i-lock' : '#i-unlock';
    const use = pill.querySelector('use');
    if (use.getAttribute('href') !== glyph) use.setAttribute('href', glyph);
    const left = this.vaultDeadline === null ? null : Math.max(0, Math.ceil((this.vaultDeadline - performance.now()) / 1000));
    const text = this.lockMode ? tx('Kasa kilitli') : left === null ? tx('Kasa açık · süresiz')
      : `${tx("Kasa açık · ")}${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    if (t.textContent !== text) t.textContent = text;
    pill.classList.toggle('warn', !this.lockMode && left !== null && left < 60);
  }

  // ================================================================ menüler
  menuDefs() {
    const t = this.active;
    const on = t?.status === 'connected';
    const p = state.prefs;
    const sc = this.selectedConnections();
    const m = {
      Dosya: [
        { label: tx('Yeni bağlantı…'), icon: 'plus', shortcut: 'Alt+N', action: () => this.newConnection() },
        { label: tx('Yeni klasör…'), icon: 'folder-plus', action: () => this.newFolder(this.selectedFolderId()) },
        { label: tx('Hızlı bağlan'), icon: 'connect', shortcut: 'Ctrl+Shift+T', action: () => this.focusAddress() },
        '-',
        { label: tx('Kasa aktarım aracı…'), icon: 'export', action: () => openTransferManager(this) },
        '-',
        { label: tx('Kasayı kilitle'), icon: 'lock', shortcut: 'Ctrl+Alt+L', action: () => this.lock() },
        { label: tx('Uygulamadan çık'), icon: 'logout', action: () => unwrap(window.desktop.exit()) },
      ],
      Düzen: [
        { label: tx('Özellikler…'), icon: 'props', shortcut: 'F2', disabled: !this.sel.size, action: () => this.sideAction('properties') },
        { label: tx('Çoğalt'), icon: 'duplicate', disabled: sc.length !== 1 || this.selectedFolders().length > 0, action: () => this.duplicate(sc[0]) },
        { label: tx('Yeniden adlandır…'), icon: 'edit', disabled: this.sel.size !== 1, action: () => this.renameSelected() },
        { label: tx('Klasöre taşı…'), icon: 'folder-open', disabled: !this.sel.size, action: () => this.moveSelected() },
        { label: tx('Simge ve renk…'), icon: 'palette', disabled: !this.sel.size, action: () => this.styleSelected() },
        '-',
        { label: tx('Tümünü seç'), shortcut: 'Ctrl+A', action: () => { this.sel = new Set(state.tree.connections.map((c) => `c:${c.id}`)); this.renderTree(); } },
        { label: tx('Sil'), icon: 'trash', danger: true, shortcut: 'Del', disabled: !this.sel.size, action: () => this.sideAction('delete-selected') },
      ],
      Görünüm: [
        { label: tx('Bağlantı yöneticisi'), checked: p.show_sidebar !== false, shortcut: 'F9', action: () => this.toggleSidebar() },
        { label: tx('Paneli sola taşı'), checked: p.sidebar_side === 'left', action: () => this.setChromePrefs({ sidebar_side: 'left', show_sidebar: true }) },
        { label: tx('Paneli sağa taşı'), checked: p.sidebar_side !== 'left', action: () => this.setChromePrefs({ sidebar_side: 'right', show_sidebar: true }) },
        { label: tx('Paneli otomatik gizle'), checked: !!p.sidebar_autohide, action: () => this.setChromePrefs({ sidebar_autohide: !p.sidebar_autohide, show_sidebar: true }) },
        { label: tx('Öğe ayrıntıları'), checked: p.show_details !== false, action: () => this.setChromePrefs({ show_details: p.show_details === false }) },
        { label: tx('Araç çubuğu'), checked: p.show_toolbar !== false, action: () => this.setChromePrefs({ show_toolbar: p.show_toolbar === false }) },
        { label: tx('Adres çubuğu'), checked: p.show_addressbar !== false, action: () => this.setChromePrefs({ show_addressbar: p.show_addressbar === false }) },
        '-',
        { label: tx('Tam ekran'), icon: 'fullscreen', shortcut: 'Ctrl+Alt+Enter', action: () => this.fullscreen() },
      ],
      Oturum: [
        { label: tx('Bağlan'), icon: 'connect', shortcut: 'Enter', disabled: !sc.length, action: () => this.sideAction('open-selected') },
        { label: tx('Yeniden bağlan'), icon: 'reconnect', disabled: !t, action: () => t.reconnect() },
        { label: tx('Bağlantıyı kes'), icon: 'disconnect', disabled: !on, action: () => t.disconnect() },
        '-',
        { label: tx('Ctrl+Alt+Del gönder'), icon: 'keyboard', shortcut: 'Ctrl+Alt+End', disabled: !on, action: () => t.sendCtrlAltDel() },
        { label: tx('Tuş gönder'), icon: 'keyboard', disabled: !on, submenu: () => this.keysMenu(t) },
        { label: tx('Uzak panoya metin gönder…'), icon: 'paste', disabled: !on || !t?.conn.options.clipboard, action: () => this.pasteText(t) },
        { label: tx('Uzak panodan metin al…'), icon: 'copy', disabled: !on || !t?.conn.options.clipboard, action: () => t.readClipboard() },
        '-',
        { label: t?.recording ? tx('Kaydı durdur') : tx('Oturumu kaydet…'), icon: 'monitor', disabled: !on, action: () => recordTab(t) },
        { label: t?.sharing ? tx('Paylaşımı kapat') : tx('İzleme daveti oluştur…'), icon: 'remote', disabled: !on, action: () => shareTab(t) },
        { label: tx('Paylaşılan oturumu izle…'), icon: 'remote', action: watchSession },
        { label: tx('Oturum kayıtları…'), icon: 'list', action: recordingLibrary },
        '-',
        { label: tx('Görüntü tanısını kopyala'), icon: 'copy', disabled: !on || !t?.displayInfo, action: () => t.copyDisplayInfo() },
        { label: tx('Bağlantı özellikleri…'), icon: 'props', disabled: !t?.conn.id, action: () => this.editConnection(t.conn.id) },
      ],
      Sekme: this.tabMenu(t),
      Araçlar: [
        { label: tx('Kimlik bilgisi yöneticisi…'), icon: 'key', action: () => credentialManager(this) },
        { label: tx('Renk Paleti…'), icon: 'palette', action: () => paletteManager(this) },
        ...(sc.length > 1 ? [{ label: tx('Seçili bağlantıları toplu düzenle…'), icon: 'layers', action: () => this.bulkEdit() }] : []),
        '-',
        { label: tx('Güvenlik ve kasa…'), icon: 'shield', action: vaultSettingsDialog },
      ],
    };
    m['Yardım'] = [
      { label: tx('Güncelleme'), icon: 'download', action: updateDialog },
      { label: tx('Beta sürümüne katıl'), checked: this.betaUpdates, action: async () => {
        try {
          this.betaUpdates = await unwrap(window.desktop.betaUpdates(!this.betaUpdates));
          toast(this.betaUpdates ? tx('Kararlı ve beta sürümleri denetlenecek.') : tx('Yalnızca kararlı sürümler denetlenecek.'), 'ok');
          if (this.betaUpdates) await updateDialog();
        } catch (error) { toast(error.message, 'err'); }
      } },
      { label: tx('Klavye kısayolları'), icon: 'keyboard', action: () => this.shortcutsDialog() },
      { label: tx('Remote Session Manager hakkında'), icon: 'info', action: () => this.aboutDialog() },
    ];
    return m;
  }

  keysMenu(t) {
    const send = (keys) => () => t.sendKeys(keys);
    return [
      { label: 'Ctrl+Alt+Del', action: () => t.sendCtrlAltDel() },
      { label: tx('Windows tuşu'), action: send([K.WIN]) },
      { label: tx('Windows+R (Çalıştır)'), action: send([K.WIN, 0x72]) },
      { label: tx('Windows+E (Gezgin)'), action: send([K.WIN, 0x65]) },
      { label: tx('Windows+L (Kilitle)'), action: send([K.WIN, 0x6c]) },
      { label: 'Alt+Tab', action: send([K.ALT, K.TAB]) },
      { label: 'Alt+F4', action: send([K.ALT, 0xffc1]) },
      { label: tx('Ctrl+Shift+Esc (Görev Yöneticisi)'), action: send([K.CTRL, 0xffe1, K.ESC]) },
      { label: 'Print Screen', action: send([0xff61]) },
    ];
  }

  tabMenu(t) {
    return [
      { label: tx('Yeniden bağlan'), icon: 'reconnect', disabled: !t, action: () => t.reconnect() },
      { label: tx('Bağlantıyı kes'), icon: 'disconnect', disabled: t?.status !== 'connected', action: () => t.disconnect() },
      { label: tx('Sekmeyi çoğalt (yeni oturum)'), icon: 'duplicate', disabled: !t, action: () => this.openTab(t.conn) },
      { label: tx('Yeniden adlandır…'), icon: 'edit', disabled: !t, action: () => this.renameTab(t) },
      { label: tx('Sekme rengi'), icon: 'palette', disabled: !t, submenu: () => COLORS.map(([c, n]) => ({ label: n, checked: (t.color || '') === c, action: () => { t.color = c; this.renderTabs(); } })) },
      '-',
      { label: tx('Ctrl+Alt+Del gönder'), icon: 'keyboard', disabled: t?.status !== 'connected', action: () => t.sendCtrlAltDel() },
      { label: tx('Tam ekran'), icon: 'fullscreen', disabled: !t, action: () => this.fullscreen() },
      { label: tx('Bağlantı özellikleri…'), icon: 'props', disabled: !t?.conn.id, action: () => this.editConnection(t.conn.id) },
      { label: tx('Bağlantı yöneticisinde göster'), icon: 'search', disabled: !t?.conn.id, action: () => this.revealInTree(t.conn.id) },
      '-',
      { label: tx('Sekmeyi kapat'), icon: 'close', disabled: !t, action: () => this.closeTab(t) },
      { label: tx('Diğer sekmeleri kapat'), disabled: this.tabs.length < 2, action: () => this.closeOthers(t) },
      { label: tx('Sağdaki sekmeleri kapat'), disabled: !t || this.tabs.indexOf(t) === this.tabs.length - 1, action: () => this.closeRight(t) },
      { label: tx('Tüm sekmeleri kapat'), disabled: !this.tabs.length, action: () => this.closeAll() },
    ];
  }

  buildMenus() {
    const nav = $('menus');
    nav.replaceChildren();
    for (const name of Object.keys(this.menuDefs())) {
      const b = el('button', { class: 'menu-top' }, tx(name, name === 'Görünüm' ? 'View' : undefined));
      const open = () => showDropdown(b, this.menuDefs()[name]);
      b.addEventListener('mousedown', (e) => { e.preventDefault(); if (b.classList.contains('open')) closeMenu(); else open(); });
      b.addEventListener('keydown', (e) => { if (['ArrowDown', 'Enter', ' '].includes(e.key)) { e.preventDefault(); open(); document.querySelector('.menu .menu-item:not(:disabled)')?.focus(); } });
      b.addEventListener('mouseenter', () => { if (document.querySelector('.menu-top.open') && !b.classList.contains('open')) open(); });
      nav.append(b);
    }
  }

  buildToolbar() {
    const tb = $('toolbar');
    const b = (ic, title, fn, id = null, label = null) => {
      const x = el('button', { class: 'tb-btn', title, id }, icon(ic), label ? el('span', { class: 'tb-label' }, label) : null);
      x.addEventListener('click', (e) => fn(e, x));
      return x;
    };
    const sep = () => el('span', { class: 'sep' });
    tb.replaceChildren(
      b('plus', tx('Yeni bağlantı (Alt+N)'), () => this.newConnection(), null, tx('Yeni')),
      b('folder-plus', tx('Yeni klasör'), () => this.newFolder(this.selectedFolderId())),
      b('folder-open', tx('Bağlantıları aç ve yönet (Ctrl+O)'), () => this.manageConnections()),
      b('props', tx('Özellikler (F2)'), () => this.sideAction('properties')),
      b('trash', tx('Sil'), () => this.sideAction('delete-selected')),
      sep(),
      b('connect', tx('Bağlan'), () => this.sideAction('open-selected'), null, tx('Bağlan')),
      b('reconnect', tx('Yeniden bağlan'), () => this.active?.reconnect(), 'tbReconnect'),
      b('disconnect', tx('Bağlantıyı kes'), () => this.active?.disconnect(), 'tbDisconnect'),
      sep(),
      b('keyboard', tx('Ctrl+Alt+Del gönder (Ctrl+Alt+End)'), () => this.active?.sendCtrlAltDel(), 'tbCad', 'Ctrl+Alt+Del'),
      b('paste', tx('Uzak panoya metin gönder'), () => this.pasteText(this.active), 'tbPaste'),
      b('copy', tx('Uzak panodan metin al'), () => this.active?.readClipboard(), 'tbCopy'),
      b('fullscreen', tx('Tam ekran (Ctrl+Alt+Enter)'), () => this.fullscreen()),
      sep(),
      b('key', tx('Kimlik bilgisi yöneticisi'), () => credentialManager(this), null, tx('Kimlik Bilgileri')),
      b('palette', tx('Simge ve renk'), () => this.styleSelected()),
      b('folder-open', tx('Klasöre taşı'), () => this.moveSelected()),
      sep(),
      b('lock', tx('Kasayı kilitle (Ctrl+Alt+L)'), () => this.lock()),
      b('settings', tx('Ayarlar'), () => settingsDialog(this)),
      b('sidebar', tx('Bağlantı yöneticisi (F9)'), () => this.toggleSidebar()),
    );
  }

  // ================================================================ chrome
  bindChrome() {
    $('profileBtn').addEventListener('click', (e) => {
      showDropdown(e.currentTarget, [
        { label: tx('Profil'), icon: 'user', action: () => profileDialog(this) },
        '-',
        { label: tx('Açık tema'), checked: state.prefs.theme === 'light', action: () => this.setChromePrefs({ theme: 'light' }) },
        { label: tx('Koyu tema'), checked: state.prefs.theme !== 'light', action: () => this.setChromePrefs({ theme: 'dark' }) },
        '-',
        { label: tx('Kasayı kilitle'), icon: 'lock', shortcut: 'Ctrl+Alt+L', action: () => this.lock() },
        { label: tx('Uygulamadan çık'), icon: 'logout', action: () => unwrap(window.desktop.exit()) },
      ]);
    });
    $('vaultPill').addEventListener('click', vaultSettingsDialog);
    const addr = $('address');
    addr.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.connectAddress(addr.value); } });
    $('addrGo').addEventListener('click', () => this.connectAddress(addr.value));
    $('addrHistory').addEventListener('click', (e) => {
      const recent = state.tree.connections.filter((c) => c.last_connected_at).sort((a, b) => b.last_connected_at.localeCompare(a.last_connected_at)).slice(0, 12);
      showDropdown(e.currentTarget, [
        { title: tx('Son bağlantılar') },
        ...(recent.length ? recent.map((c) => ({ label: `${c.name}  (${c.host})`, icon: c.icon || 'monitor', action: () => this.connect(c.id) })) : [{ label: tx('Henüz yok'), disabled: true }]),
        ...(this.addrHistory.length ? ['-', { title: tx('Hızlı bağlantılar') }, ...this.addrHistory.map((h) => ({ label: h, icon: 'connect', action: () => this.connectAddress(h) }))] : []),
      ]);
    });
    $('tabAdd').addEventListener('click', () => this.focusAddress());
    $('tabList').addEventListener('click', (e) => {
      showDropdown(e.currentTarget, this.tabs.length ? this.tabs.map((t, i) => ({ label: `${i + 1}. ${t.title}`, checked: t === this.active, action: () => this.activate(t) })) : [{ label: tx('Açık sekme yok'), disabled: true }]);
    });
    $('tabs').addEventListener('wheel', (e) => { const s = $('tabs'); if (s.scrollWidth > s.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); s.scrollLeft += e.deltaY; } }, { passive: false });
    $('tabbar').addEventListener('contextmenu', (e) => { if (!e.target.closest('.tab')) { e.preventDefault(); showMenu(e.clientX, e.clientY, [
      { label: tx('Hızlı bağlan'), icon: 'connect', action: () => this.focusAddress() },
      { label: tx('Yeni bağlantı…'), icon: 'plus', action: () => this.newConnection() },
      '-', { label: tx('Tüm sekmeleri kapat'), disabled: !this.tabs.length, action: () => this.closeAll() }]); } });
    document.querySelectorAll('.side-tab').forEach((b) => b.addEventListener('click', () => {
      document.querySelectorAll('.side-tab').forEach((x) => x.classList.toggle('active', x === b));
      document.querySelectorAll('.side-pane').forEach((p) => { p.hidden = p.dataset.pane !== b.dataset.pane; });
      if (b.dataset.pane === 'open') this.renderOpenList();
    }));
    document.querySelectorAll('[data-action]').forEach((b) => b.addEventListener('click', () => this.sideAction(b.dataset.action)));
    this.bindDocking();
    $('sidePin').addEventListener('click', () => this.setChromePrefs({ sidebar_autohide: !state.prefs.sidebar_autohide, show_sidebar: true }));
    $('sideOptions').addEventListener('click', (e) => showDropdown(e.currentTarget, [
      { label: tx('Sola taşı'), icon: 'chev-l', checked: state.prefs.sidebar_side === 'left', action: () => this.setChromePrefs({ sidebar_side: 'left', show_sidebar: true }) },
      { label: tx('Sağa taşı'), icon: 'chev-r', checked: state.prefs.sidebar_side !== 'left', action: () => this.setChromePrefs({ sidebar_side: 'right', show_sidebar: true }) },
      { label: tx('Otomatik gizle / üzerine gelince aç'), checked: !!state.prefs.sidebar_autohide, action: () => this.setChromePrefs({ sidebar_autohide: !state.prefs.sidebar_autohide, show_sidebar: true }) },
      { label: tx('Öğe ayrıntıları'), checked: state.prefs.show_details !== false, action: () => this.setChromePrefs({ show_details: state.prefs.show_details === false }) },
      { label: tx('Paneli gizle'), icon: 'close', action: () => this.toggleSidebar(false) },
    ]));
    $('sideClose').addEventListener('click', () => this.toggleSidebar(false));
    $('treeSearch').addEventListener('input', () => this.renderTree());
    $('treeSearch').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { const first = this.visibleRows.find((r) => r.type === 'connection'); if (first) this.connect(first.item.id); }
      if (e.key === 'Escape') { e.target.value = ''; this.renderTree(); }
    });
    $('credSearch').addEventListener('input', () => this.renderCredentials());
    const tree = $('tree');
    tree.addEventListener('contextmenu', (e) => { if (e.target === tree || e.target.closest('.tree-empty')) { e.preventDefault(); this.backgroundMenu(e); } });
    tree.addEventListener('keydown', (e) => this.treeKey(e));
    tree.addEventListener('dragover', (e) => { if (e.target === tree) e.preventDefault(); });
    tree.addEventListener('drop', (e) => { if (e.target === tree) { e.preventDefault(); this.dropOn(null); } });
    tree.addEventListener('mousedown', (e) => { if (e.target === tree) { this.clearSelection(); tree.focus({ preventScroll: true }); } });
    const sp = $('splitter');
    sp.addEventListener('mousedown', (e) => {
      e.preventDefault();
      sp.classList.add('drag');
      const startX = e.clientX;
      const startW = $('sidebar').offsetWidth;
      const move = (ev) => document.documentElement.style.setProperty('--sidebar-w', `${Math.max(200, Math.min(700, startW + (ev.clientX - startX) * (state.prefs.sidebar_side === 'left' ? 1 : -1)))}px`);
      const up = () => { sp.classList.remove('drag'); document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); savePrefs({ sidebar_width: $('sidebar').offsetWidth }); this.refitAll(); };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    let rt;
    window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { this.applyPanelPrefs(); this.refitAll(); }, 200); });
    window.desktop.onWindowLayout((layout) => this.syncFullscreen(layout));
    void unwrap(window.desktop.windowState('state')).then((layout) => this.syncFullscreen(layout));
    $('exitFullscreen').addEventListener('click', () => this.fullscreen());
    setInterval(() => this.renderClock(), 1000);
    this.renderClock();
  }

  bindDocking() {
    const workspace = $('workspace');
    const sidebar = $('sidebar');
    const edge = $('sideReveal');
    const reveal = () => {
      if (!workspace.classList.contains('autohide') && state.prefs.show_sidebar !== false) return;
      clearTimeout(this.sideHideTimer);
      sidebar.hidden = false;
      workspace.classList.add('side-peek');
    };
    const collapse = () => {
      if (!workspace.classList.contains('side-peek')) return;
      const restoreFocus = document.hasFocus() && sidebar.contains(document.activeElement) && !this.modalOpen();
      workspace.classList.remove('side-peek');
      sidebar.hidden = state.prefs.show_sidebar === false;
      if (restoreFocus) {
        if (this.active) this.active.focus();
        else edge.focus({ preventScroll: true });
      }
    };
    const hide = () => {
      clearTimeout(this.sideHideTimer);
      if (!workspace.classList.contains('side-peek')) return;
      this.sideHideTimer = setTimeout(() => {
        if (sidebar.matches(':hover') || edge.matches(':hover') || document.querySelector('.menu')) return;
        collapse();
      }, 250);
    };
    edge.addEventListener('mouseenter', reveal);
    edge.addEventListener('click', () => { reveal(); $('treeSearch').focus(); });
    edge.addEventListener('mouseleave', hide);
    sidebar.addEventListener('mouseenter', () => clearTimeout(this.sideHideTimer));
    sidebar.addEventListener('mouseleave', hide);
    sidebar.addEventListener('focusout', (event) => { if (!sidebar.contains(event.relatedTarget)) hide(); });
    on('menu-closed', hide);
    window.addEventListener('blur', collapse);
    $('sideGrip').addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-rsm-sidebar', '1'); e.dataTransfer.effectAllowed = 'move'; });
    workspace.addEventListener('dragover', (e) => {
      if (e.dataTransfer.types.includes('application/x-rsm-sidebar')) { e.preventDefault(); workspace.dataset.dropSide = e.clientX < innerWidth / 2 ? 'left' : 'right'; }
    });
    workspace.addEventListener('drop', (e) => {
      delete workspace.dataset.dropSide;
      if (e.dataTransfer.getData('application/x-rsm-sidebar')) { e.preventDefault(); this.setChromePrefs({ sidebar_side: e.clientX < innerWidth / 2 ? 'left' : 'right', show_sidebar: true }); }
    });
    workspace.addEventListener('dragleave', (e) => { if (!workspace.contains(e.relatedTarget)) delete workspace.dataset.dropSide; });
  }

  async setChromePrefs(patch) {
    Object.assign(state.prefs, patch);
    this.applyPrefs();
    await savePrefs(patch);
  }

  applyPanelPrefs() {
    const p = state.prefs;
    const ws = $('workspace');
    const wasAuto = ws.classList.contains('autohide');
    const autohide = !!p.sidebar_autohide || innerWidth < 760;
    ws.dataset.side = p.sidebar_side || 'right';
    ws.classList.toggle('autohide', autohide);
    if (!autohide || !wasAuto || p.show_sidebar === false) ws.classList.remove('side-peek');
    $('sidebar').hidden = p.show_sidebar === false;
    $('sideReveal').hidden = !autohide && p.show_sidebar !== false;
    $('splitter').hidden = p.show_sidebar === false || autohide;
    $('sidePin').classList.toggle('on', !autohide);
    $('sidePin').title = autohide ? tx('Paneli sabitle') : tx('Paneli otomatik gizle');
    $('details').hidden = p.show_details === false;
  }

  refreshPalette() {
    applyPersonalization(state.prefs);
  }

  applyPrefs() {
    const p = state.prefs;
    this.refreshPalette();
    document.documentElement.style.setProperty('--sidebar-w', `${p.sidebar_width || 320}px`);
    this.applyPanelPrefs();
    $('addressbar').hidden = p.show_addressbar === false;
    $('toolbar').hidden = p.show_toolbar === false;
    this.refitAll();
  }

  toggleSidebar(force) {
    const show = force !== undefined ? force : state.prefs.show_sidebar === false;
    this.setChromePrefs({ show_sidebar: show });
    if (show) setTimeout(() => $('treeSearch').focus(), 50);
  }

  renderClock() {
    $('stClock').textContent = new Intl.DateTimeFormat(document.documentElement.lang === 'tr' ? 'tr-TR' : 'en-US', { timeZone: state.prefs.timezone||'Europe/Istanbul', hour12:state.prefs.clock_format==='12', dateStyle: 'short', timeStyle: 'medium' }).format(new Date());
  }

  refitAll() { requestAnimationFrame(() => this.tabs.forEach((t) => t.fit())); }

  // ================================================================ klavye
  bindKeys() {
    document.addEventListener('keydown', (e) => {
      if (this.lockMode || hasOpenDialog()) return;
      const inRdp = e.target.closest?.('.rdp-display');
      if (inRdp && this.active?.status === 'connected') return; // RDP sekmesi oturum kısayollarını işler.
      const typing = e.target.matches('input, textarea, select');
      const key = e.key.toLowerCase();
      if (e.altKey && !e.ctrlKey && key === 'n') { e.preventDefault(); this.newConnection(); return; }
      if (e.ctrlKey && e.shiftKey && key === 't') { e.preventDefault(); this.focusAddress(); return; }
      if (e.ctrlKey && e.altKey && key === 'l') { e.preventDefault(); this.lock(); return; }
      if (e.ctrlKey && e.altKey && e.key === 'Enter') { e.preventDefault(); this.fullscreen(); return; }
      if (e.ctrlKey && e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); this.cycleTab(e.key === 'ArrowRight' ? 1 : -1); return; }
      if (e.key === 'F9') { e.preventDefault(); this.toggleSidebar(); return; }
      if (!typing && e.key === 'F2' && this.sel.size) { e.preventDefault(); this.sideAction('properties'); }
    });
  }

  handleSessionShortcut(action) {
    if (this.lockMode || hasOpenDialog()) return;
    if (action === 'next' || action === 'previous') this.cycleTab(action === 'next' ? 1 : -1);
    if (action === 'fullscreen') void this.fullscreen();
    if (action === 'sidebar') this.toggleSidebar();
  }

  // ================================================================ ağaç (bağlantı yöneticisi)
  folderPath(fid) {
    const parts = [];
    const map = new Map(state.tree.folders.map((f) => [f.id, f]));
    let guard = 0;
    while (fid && map.has(fid) && guard++ < 64) { parts.unshift(map.get(fid).name); fid = map.get(fid).parent_id; }
    return parts.join(' / ');
  }

  descendants(folderIds) {
    const out = new Set(folderIds);
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of state.tree.folders) if (out.has(f.parent_id) && !out.has(f.id)) { out.add(f.id); changed = true; }
    }
    return out;
  }

  selectedFolders() { return state.tree.folders.filter((f) => this.sel.has(`f:${f.id}`)); }

  selectedFolderId() { return this.selectedFolders()[0]?.id || null; }

  /** Seçili bağlantılar + seçili klasörlerin (alt klasörler dahil) içindeki bağlantılar. */
  selectedConnections() {
    const fids = this.descendants(this.selectedFolders().map((f) => f.id));
    return state.tree.connections.filter((c) => this.sel.has(`c:${c.id}`) || (c.folder_id && fids.has(c.folder_id)));
  }

  selectionScope() {
    return { ids: [...this.sel].filter((k) => k.startsWith('c:')).map((k) => k.slice(2)), folder_ids: this.selectedFolders().map((f) => f.id) };
  }

  selectOnly(key) { this.sel = new Set([key]); this.anchor = key; this.renderTree(); }

  renderTree() {
    const tree = $('tree');
    const scroll = tree.scrollTop;
    const q = $('treeSearch').value.trim().toLocaleLowerCase(language);
    const open = new Set(this.tabs.filter((t) => t.status !== 'disconnected').map((t) => t.conn.id));
    const rows = [];
    if (q) {
      state.tree.connections.filter((c) => `${c.name} ${c.host} ${c.username || ''} ${c.options?.description || ''} ${this.folderPath(c.folder_id)}`.toLocaleLowerCase(language).includes(q))
        .sort(sortFn).forEach((c) => rows.push({ type: 'connection', item: c, depth: 0, path: this.folderPath(c.folder_id) }));
    } else {
      const favs = state.tree.connections.filter((c) => c.favorite).sort(sortFn);
      if (favs.length) {
        rows.push({ type: 'virtual', id: '__fav', name: tx('Sık Kullanılanlar'), depth: 0, count: favs.length });
        if (this.expanded.has('__fav')) favs.forEach((c) => rows.push({ type: 'connection', item: c, depth: 1, fav: true }));
      }
      rows.push({ type: 'virtual', id: '__root', name: tx('Tüm Bağlantılar'), depth: 0, count: state.tree.connections.length });
      const walk = (pid, depth, guides) => {
        const items = [...state.tree.folders.filter((f) => (f.parent_id || null) === pid).sort(sortFn).map((item) => ({ type: 'folder', item })),
          ...state.tree.connections.filter((c) => (c.folder_id || null) === pid).sort(sortFn).map((item) => ({ type: 'connection', item }))];
        items.forEach(({ type, item }, i) => {
          const last = i === items.length - 1;
          rows.push({ type, item, depth, last, guides });
          if (type === 'folder' && this.expanded.has(item.id) && depth < 30) walk(item.id, depth + 1, [...guides, !last]);
        });
      };
      if (!this.expanded.has('__rootc')) walk(null, 1, []);
    }
    this.visibleRows = rows;
    tree.replaceChildren(...rows.map((r) => this.treeRow(r, open)));
    tree.scrollTop = scroll;
    if (!state.tree.connections.length && !state.tree.folders.length) {
      tree.append(el('div', { class: 'tree-empty' }, tx('Henüz bağlantı yok.'), el('br'),
        el('button', { class: 'btn sm primary', style: { marginTop: '10px' }, onclick: () => this.newConnection() }, icon('plus'), tx('Yeni bağlantı')), ' ',
        el('button', { class: 'btn sm', style: { marginTop: '10px' }, onclick: () => this.newFolder(null) }, icon('folder-plus'), tx('Yeni klasör'))));
    }
    this.renderDetails();
    this.renderFoot();
    $('addressList').replaceChildren(...state.tree.connections.map((c) => el('option', { value: c.name }, `${c.host}:${c.port}`)));
  }

  renderFoot() {
    const n = this.selectedConnections().length;
    $('treeFoot').textContent = `${state.tree.connections.length}${tx(" bağlantı · ")}${state.tree.folders.length}${tx(" klasör")}${this.sel.size ? ` · ${this.sel.size}${tx(" seçili (")}${n}${tx(" bağlantı)")}` : ''}`;
  }

  treeRow(r, open) {
    const pad = 6 + r.depth * 16;
    if (r.type === 'virtual') {
      const collapsed = r.id === '__root' ? this.expanded.has('__rootc') : !this.expanded.has('__fav');
      const row = el('div', { class: 'tree-row folder virtual', style: { paddingLeft: `${pad}px` } },
        el('span', { class: 'twisty' }, icon(collapsed ? 'chev-r' : 'chev-d', 'sm')), el('span', { class: 'kind' }, icon(r.id === '__fav' ? 'star' : 'server')),
        el('span', { class: 'name' }, r.name), el('span', { class: 'host' }, String(r.count)));
      row.addEventListener('click', () => {
        const key = r.id === '__root' ? '__rootc' : '__fav';
        if (this.expanded.has(key)) this.expanded.delete(key); else this.expanded.add(key);
        this.renderTree(); this.persistTree();
      });
      if (r.id === '__root') {
        row.addEventListener('dragover', (e) => { e.preventDefault(); row.classList.add('drop'); });
        row.addEventListener('dragleave', () => row.classList.remove('drop'));
        row.addEventListener('drop', (e) => { e.preventDefault(); row.classList.remove('drop'); this.dropOn(null); });
        row.addEventListener('contextmenu', (e) => { e.preventDefault(); this.backgroundMenu(e); });
      }
      return row;
    }
    const key = `${r.type === 'folder' ? 'f' : 'c'}:${r.item.id}`;
    const selected = this.sel.has(key);
    let row;
    if (r.type === 'folder') {
      const f = r.item;
      const isOpen = this.expanded.has(f.id);
      const count = state.tree.connections.filter((c) => this.descendants([f.id]).has(c.folder_id)).length;
      const tw = el('span', { class: 'twisty' }, icon(isOpen ? 'chev-d' : 'chev-r', 'sm'));
      tw.addEventListener('click', (e) => { e.stopPropagation(); this.toggleFolder(f.id); });
      const kind = el('span', { class: 'kind' }, icon(f.icon || (isOpen ? 'folder-open' : 'folder')));
      if (f.color) kind.style.color = f.color;
      row = el('div', { class: `tree-row folder ${selected ? 'selected' : ''}`, style: { paddingLeft: `${pad}px` }, draggable: 'true', title: this.folderPath(f.id) },
        tw, kind, el('span', { class: 'name' }, f.name), el('span', { class: 'host' }, count ? String(count) : ''));
      if (f.color) row.style.setProperty('--row-color', f.color);
      row.addEventListener('dblclick', () => this.toggleFolder(f.id));
      row.addEventListener('dragover', (e) => { e.preventDefault(); row.classList.add('drop'); });
      row.addEventListener('dragleave', () => row.classList.remove('drop'));
      row.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); row.classList.remove('drop'); this.dropOn(f.id); });
    } else {
      const c = r.item;
      const kind = el('span', { class: 'kind' }, icon(symbols(c)));
      if (c.color) kind.style.color = c.color;
      const user = c.username ? `${c.domain ? c.domain + '\\' : ''}${c.username}@` : '';
      row = el('div', { class: `tree-row session ${selected ? 'selected' : ''}`, style: { paddingLeft: `${pad}px` }, draggable: 'true',
        title: `${c.name}\n${user}${c.host}:${c.port}${c.options?.description ? '\n' + c.options.description : ''}${r.path ? '\n📁 ' + r.path : ''}` },
      el('span', { class: 'twisty' }), kind, el('span', { class: 'name' }, c.name),
      c.favorite && !r.fav ? el('span', { class: 'fav', title: tx('Sık kullanılan') }, icon('star', 'sm')) : null,
      open.has(c.id) ? el('span', { class: 'live', title: tx('Açık oturum') }) : null,
      el('span', { class: 'host' }, r.path ? `${r.path} · ${c.host}` : c.host));
      row.addEventListener('dblclick', () => this.connect(c.id));
    }
    row.dataset.key = key;
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-selected', String(selected));
    row.classList.toggle('last-child', !!r.last);
    if (r.depth) row.prepend(el('span', { class: 'tree-guides', 'aria-hidden': 'true' }, ...(r.guides || []).map((cont) => el('i', { class: cont ? 'continued' : '' })), el('i', { class: 'branch' })));
    let collapse = false;
    row.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      collapse = !e.ctrlKey && !e.metaKey && !e.shiftKey && this.sel.has(key) && this.sel.size > 1 && !e.target.closest('.twisty');
      if (!collapse) this.select(key, e);
    });
    row.addEventListener('click', (e) => { if (collapse) this.select(key, e); collapse = false; });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (!this.sel.has(key)) { this.sel = new Set([key]); this.anchor = key; this.refreshSelection(); }
      if (r.type === 'folder') this.folderMenu(e, r.item); else this.connectionMenu(e, r.item);
    });
    row.addEventListener('dragstart', (e) => {
      collapse = false;
      if (!this.sel.has(key)) { this.sel = new Set([key]); this.refreshSelection(); }
      e.dataTransfer.setData('text/x-rsm-tree', '1');
      e.dataTransfer.effectAllowed = 'move';
    });
    return row;
  }

  renderDetails() {
    const panel = $('details');
    const keys = [...this.sel];
    const key = keys.length === 1 ? keys[0] : '';
    const c = key.startsWith('c:') ? state.tree.connections.find((x) => x.id === key.slice(2)) : null;
    const f = key.startsWith('f:') ? state.tree.folders.find((x) => x.id === key.slice(2)) : null;
    if (!c && !f) { panel.replaceChildren(el('div', { class: 'session-details-empty' }, keys.length > 1 ? `${keys.length}${tx(" öğe seçildi · ")}${this.selectedConnections().length}${tx(" bağlantı")}` : tx('Ayrıntıları görmek için bir bağlantı seçin.'))); return; }
    const cred = c?.credential_id ? state.credentials.find((x) => x.id === c.credential_id) : null;
    const certStatus = c?.options?.cert_policy === 'accept' ? tx('uyarısız bağlanır')
      : c?.cert_fingerprint ? tx('✓ onaylı') : c?.options?.cert_policy === 'reject' ? tx('onaysız bağlantı reddedilir') : tx('ilk bağlantıda sorulur');
    let fields = c ? [
      [tx('Ad'), c.name], [tx('Sunucu'), `${c.host}:${c.port}`], [tx('Kullanıcı'), c.username ? `${c.domain ? c.domain + '\\' : ''}${c.username}` : cred ? `🔑 ${cred.name}` : '—'],
      [tx('Klasör'), this.folderPath(c.folder_id) || tx('Tüm Bağlantılar')], [tx('Güvenlik'), (c.options?.security || 'any').toUpperCase()],
      [tx('Sertifika'), certStatus],
      [tx('Son bağlantı'), c.last_connected_at ? fmtDate(c.last_connected_at) : '—'], [tx('Açıklama'), c.options?.description || '—'],
    ] : [[tx('Ad'), f.name], [tx('Konum'), this.folderPath(f.parent_id) || tx('Tüm Bağlantılar')], [tx('Alt klasör'), this.descendants([f.id]).size - 1], [tx('Bağlantı'), this.selectedConnections().length]];
    if(c?.protocol==='ssh')fields=[[tx('Ad'),c.name],[tx('Protokol'),'SSH2'],[tx('Sunucu'),`${c.host}:${c.port}`],[tx('Kullanıcı'),cred?`🔑 ${cred.name}`:c.username||'—'],[tx('Kimlik doğrulama'),c.auth_method||'password'],[tx('Sunucu anahtarı'),'SHA-256 · known_hosts'],[tx('Klasör'),this.folderPath(c.folder_id)||tx('Tüm Bağlantılar')],[tx('Son bağlantı'),c.last_connected_at?fmtDate(c.last_connected_at):'—'],[tx('Açıklama'),c.description||'—']];
    if(c?.protocol==='serial')fields=[[tx('Ad'),c.name],[tx('Protokol'),connectionProtocol(c)],[tx('Aygıt'),c.host],['Baud',c.options.baud_rate],[tx('Veri / dur biti'),`${c.options.data_bits} / ${c.options.stop_bits}`],[tx('Eşlik'),c.options.parity],[tx('Akış denetimi'),c.options.rtscts?'RTS/CTS':c.options.xon||c.options.xoff?'XON/XOFF':tx('Kapalı')],[tx('Kodlama'),c.options.encoding],[tx('Klasör'),this.folderPath(c.folder_id)||tx('Tüm Bağlantılar')]];
    const grid = el('dl', { class: 'session-property-grid' }, ...fields.flatMap(([l, v]) => [el('dt', {}, l), el('dd', { title: String(v ?? '') }, String(v ?? '—'))]));
    grid.querySelector('dd').append(el('button', { class: 'details-edit', title: tx('Özellikler'), onclick: () => (c ? this.editConnection(c.id) : this.folderProps(f)) }, '…'));
    panel.replaceChildren(grid);
  }

  persistTree() { savePrefs({ tree_expanded: [...this.expanded].filter((id) => id.startsWith('__') || state.tree.folders.some((f) => f.id === id)) }); }

  toggleFolder(id) { if (this.expanded.has(id)) this.expanded.delete(id); else this.expanded.add(id); this.renderTree(); this.persistTree(); }

  setBranch(folderId, expand) {
    const ids = folderId ? this.descendants([folderId]) : new Set(state.tree.folders.map((f) => f.id));
    ids.forEach((id) => (expand ? this.expanded.add(id) : this.expanded.delete(id)));
    if (!folderId && expand) this.expanded.delete('__rootc');
    this.renderTree(); this.persistTree();
  }

  select(key, e) {
    const keys = this.visibleRows.filter((r) => r.type !== 'virtual').map((r) => `${r.type === 'folder' ? 'f' : 'c'}:${r.item.id}`);
    if (e.shiftKey && this.anchor) {
      const a = keys.indexOf(this.anchor);
      const b = keys.indexOf(key);
      if (a >= 0 && b >= 0) { const [x, y] = a < b ? [a, b] : [b, a]; this.sel = new Set(keys.slice(x, y + 1)); }
    } else if (e.ctrlKey || e.metaKey) {
      if (this.sel.has(key)) this.sel.delete(key); else this.sel.add(key);
      this.anchor = key;
    } else { this.sel = new Set([key]); this.anchor = key; }
    this.refreshSelection();
    $('tree').focus({ preventScroll: true });
  }

  refreshSelection() {
    $('tree').querySelectorAll('[data-key]').forEach((row) => { const s = this.sel.has(row.dataset.key); row.classList.toggle('selected', s); row.setAttribute('aria-selected', String(s)); });
    this.renderDetails();
    this.renderFoot();
  }

  clearSelection() { this.sel.clear(); this.anchor = null; this.refreshSelection(); }

  treeKey(e) {
    const keys = this.visibleRows.filter((r) => r.type !== 'virtual').map((r) => `${r.type === 'folder' ? 'f' : 'c'}:${r.item.id}`);
    const cur = keys.indexOf(this.anchor);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = keys[Math.max(0, Math.min(keys.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (n) { this.sel = e.shiftKey ? new Set([...this.sel, n]) : new Set([n]); this.anchor = n; this.refreshSelection(); $('tree').querySelector(`[data-key="${n}"]`)?.scrollIntoView({ block: 'nearest' }); }
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const id = this.anchor?.startsWith('f:') ? this.anchor.slice(2) : null;
      if (id) { e.preventDefault(); if (e.key === 'ArrowRight') this.expanded.add(id); else this.expanded.delete(id); this.renderTree(); this.persistTree(); }
    } else if (e.key === 'Enter') { e.preventDefault(); this.sideAction('open-selected'); }
    else if (e.key === 'Delete') { e.preventDefault(); this.sideAction('delete-selected'); }
    else if (e.key === 'F2') { e.preventDefault(); this.sideAction('properties'); }
    else if (e.key === 'Escape') { this.clearSelection(); }
    else if (e.key.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.sel = new Set(keys.filter((k) => k.startsWith('c:'))); this.refreshSelection(); }
  }

  async dropOn(folderId) {
    const scope = this.selectionScope();
    const folders = scope.folder_ids.filter((id) => id !== folderId);
    try {
      if (folders.some((id) => folderId && this.descendants([id]).has(folderId))) { toast(tx('Klasör kendi alt klasörüne taşınamaz.'), 'warn'); return; }
      if (scope.ids.length) await post('/api/connections/bulk', { ids: scope.ids, action: 'move', folder_id: folderId });
      if (folders.length) await post('/api/folders/bulk', { ids: folders, action: 'move', parent_id: folderId });
      if (folderId) this.expanded.add(folderId);
      await this.reloadTree();
      this.persistTree();
      toast(`${scope.ids.length + folders.length}${tx(" öğe taşındı.")}`, 'ok');
    } catch (e) { toast(e.message, 'err'); }
  }

  // ---------------------------------------------------------------- sağ tık menüleri
  connectionMenu(e, c) {
    const sel = this.selectedConnections();
    const multi = sel.length > 1;
    showMenu(e.clientX, e.clientY, [
      { label: tx('Bağlan'), icon: 'connect', shortcut: 'Enter', action: () => this.connect(c.id) },
      { label: `${tx("Seçilenlere bağlan (")}${sel.length})`, icon: 'tabs', disabled: !multi, action: () => this.sideAction('open-selected') },
      '-',
      { label: tx('Özellikler…'), icon: 'props', shortcut: 'F2', action: () => (multi ? this.bulkEdit() : this.editConnection(c.id)) },
      ...(multi ? [{ label: `${tx("Toplu düzenle (")}${sel.length})…`, icon: 'layers', action: () => this.bulkEdit() }] : []),
      { label: tx('Yeniden adlandır…'), icon: 'edit', disabled: multi, action: () => this.renameConnection(c) },
      { label: tx('Çoğalt'), icon: 'duplicate', disabled: multi, action: () => this.duplicate(c) },
      '-',
      { label: multi ? `${tx("Klasöre taşı (")}${sel.length})…` : tx('Klasöre taşı…'), icon: 'folder-open', action: () => this.moveSelected() },
      { label: multi ? `${tx("Simge ve renk (")}${sel.length})…` : tx('Simge ve renk…'), icon: 'palette', action: () => styleConnections(this, sel) },
      { label: tx('Renk'), icon: 'tag', submenu: () => COLORS.map(([col, n]) => ({ label: n, checked: !multi && (c.color || '') === col, action: () => this.bulkConn(sel, { color: col }) })) },
      { label: c.favorite ? tx('Sık kullanılanlardan çıkar') : tx('Sık kullanılanlara ekle'), icon: 'star', action: () => this.bulkConn(sel, { favorite: !c.favorite }) },
      { label: tx('Kimlik bilgisi ata'), icon: 'key', submenu: () => [
        { label: tx('Kimlik bilgisi kullanma'), checked: !c.credential_id, action: () => this.bulkConn(sel, { set_credential: true, credential_id: null }) },
        ...(state.credentials.length ? ['-'] : []),
        ...credentialsFor(c.protocol || 'rdp').filter((cr) => !cr.protocol || sel.every((item) => (item.protocol || 'rdp') === cr.protocol)).map((cr) => ({ label: cr.name, checked: c.credential_id === cr.id, action: () => this.bulkConn(sel, { set_credential: true, credential_id: cr.id }) })),
        '-', { label: tx('Yeni kimlik bilgisi…'), icon: 'plus', action: async () => { const cr = await credentialForm(this, null, c.protocol === 'ssh' ? 'ssh' : 'rdp'); if (cr) this.bulkConn(sel, { set_credential: true, credential_id: cr.id }); } }] },
      '-',
      { label: tx('Sunucu adresini kopyala'), icon: 'copy', disabled: multi, action: () => navigator.clipboard.writeText(`${c.host}:${c.port}`).then(() => toast(tx('Kopyalandı.'), 'ok', 1500)) },
      { label: tx('Sertifika onayını sıfırla'), icon: 'certificate', disabled: multi || !c.cert_fingerprint, action: () => this.resetCert(c) },
      '-',
      { label: multi ? `${tx("Sil (")}${sel.length})` : tx('Sil'), icon: 'trash', danger: true, shortcut: 'Del', action: () => this.sideAction('delete-selected') },
    ]);
  }

  folderMenu(e, f) {
    const folders = this.selectedFolders();
    const multi = folders.length > 1 || this.sel.size > 1;
    const inside = this.selectedConnections();
    showMenu(e.clientX, e.clientY, [
      { label: tx('Bu klasörde yeni bağlantı…'), icon: 'plus', action: () => this.newConnection(f.id) },
      { label: tx('Yeni alt klasör…'), icon: 'folder-plus', action: () => this.newFolder(f.id) },
      '-',
      { label: `${tx("Tümüne bağlan (")}${inside.length})`, icon: 'tabs', disabled: !inside.length, action: () => this.sideAction('open-selected') },
      { label: tx('Tümünü genişlet'), icon: 'chev-d', action: () => this.setBranch(f.id, true) },
      { label: tx('Tümünü daralt'), icon: 'chev-r', action: () => this.setBranch(f.id, false) },
      '-',
      { label: multi ? `${tx("Klasör özellikleri (")}${folders.length}${tx(" klasör)…")}` : tx('Klasör özellikleri…'), icon: 'props', action: () => (multi ? this.styleSelected() : this.folderProps(f)) },
      ...(inside.length > 1 ? [{ label: `${tx("İçindeki bağlantıları toplu düzenle (")}${inside.length}${tx(", alt klasörler dahil)…")}`,
        icon: 'layers', action: () => this.bulkEdit() }] : []),
      { label: multi ? `${tx("Simge ve renk (")}${folders.length}${tx(" klasör)…")}` : tx('Simge ve renk…'), icon: 'palette', action: () => styleFolders(this, folders.length ? folders : [f]) },
      { label: tx('Renk'), icon: 'tag', submenu: () => COLORS.map(([col, n]) => ({ label: n, checked: !multi && (f.color || '') === col, action: () => this.bulkFolderStyle(folders, { color: col }) })) },
      { label: tx('Yeniden adlandır…'), icon: 'edit', disabled: multi, action: () => this.renameFolder(f) },
      { label: multi ? `${tx("Taşı (")}${this.sel.size}${tx(" öğe)…")}` : tx('Başka klasöre taşı…'), icon: 'folder-open', action: () => this.moveSelected() },
      '-',
      { label: multi ? `${tx("Seçilenleri sil (")}${this.sel.size})` : tx('Klasörü sil'), icon: 'trash', danger: true, action: () => this.sideAction('delete-selected') },
    ]);
  }

  backgroundMenu(e) {
    showMenu(e.clientX, e.clientY, [
      { label: tx('Yeni bağlantı…'), icon: 'plus', action: () => this.newConnection() },
      { label: tx('Yeni klasör…'), icon: 'folder-plus', action: () => this.newFolder(null) },
      { label: tx('Yeni kimlik bilgisi…'), icon: 'key', action: () => credentialForm(this) },
      '-',
      ...(state.tree.connections.length > 1 ? [{ label: `${tx("Tüm bağlantıları toplu düzenle (")}${state.tree.connections.length})…`,
        icon: 'layers', action: () => this.bulkEdit(true) }] : []),
      { label: tx('Tümünü genişlet'), icon: 'chev-d', action: () => this.setBranch(null, true) },
      { label: tx('Tümünü daralt'), icon: 'chev-r', action: () => this.setBranch(null, false) },
      '-',
      { label: tx('Dışa aktar (CSV)…'), icon: 'export', action: () => openTransferManager(this, { format: 'csv' }) },
    ]);
  }

  // ---------------------------------------------------------------- işlemler
  async sideAction(action) {
    const sel = this.selectedConnections();
    switch (action) {
      case 'new-connection': return this.newConnection(this.selectedFolderId());
      case 'new-folder': return this.newFolder(this.selectedFolderId());
      case 'new-credential': return credentialForm(this);
      case 'credentials': return credentialManager(this);
      case 'focus-address': return this.focusAddress();
      case 'manage-connections': return this.manageConnections();
      case 'move-selected': return this.moveSelected();
      case 'style-selected': return this.styleSelected();
      case 'expand-all': return this.setBranch(null, true);
      case 'collapse-all': return this.setBranch(null, false);
      case 'properties': {
        if (!this.sel.size) { toast(tx('Bir bağlantı veya klasör seçin.'), 'warn'); return null; }
        const folders = this.selectedFolders();
        if (this.sel.size === 1 && folders.length === 1) return this.folderProps(folders[0]);
        if (this.sel.size === 1) return this.editConnection([...this.sel][0].slice(2));
        return this.bulkEdit();
      }
      case 'delete-selected': {
        const scope = this.selectionScope();
        if (!scope.ids.length && !scope.folder_ids.length) { toast(tx('Silinecek öğe seçin.'), 'warn'); return null; }
        const inFolders = scope.folder_ids.length ? sel.length - scope.ids.length : 0;
        const msg = `${scope.ids.length ? `${scope.ids.length}${tx(" bağlantı")}` : ''}${scope.ids.length && scope.folder_ids.length ? tx(' ve ') : ''}${scope.folder_ids.length ? `${scope.folder_ids.length}${tx(" klasör (alt klasörleri ve içindeki ")}${Math.max(0, inFolders)}${tx(" bağlantıyla birlikte)")}` : ''}${tx(" kalıcı olarak silinsin mi?")}`;
        if (!(await confirmDialog(msg, { danger: true, okLabel: tx('Sil'), title: tx('Silme onayı') }))) return null;
        if (scope.ids.length) await post('/api/connections/bulk', { ids: scope.ids, action: 'delete' });
        if (scope.folder_ids.length) await post('/api/folders/bulk', { ids: scope.folder_ids, action: 'delete' });
        this.sel.clear();
        await this.reloadTree();
        toast('Silindi.', 'ok');
        return null;
      }
      case 'open-selected': {
        if (!sel.length) { toast(tx('Bağlanılacak bağlantıyı seçin.'), 'warn'); return null; }
        if (sel.length > 10 && !(await confirmDialog(`${sel.length}${tx(" oturum açılacak. Devam edilsin mi?")}`))) return null;
        for (const c of sel) await this.connect(c.id);
        return null;
      }
      default: return null;
    }
  }

  newConnection(folderId = null, preset = null) { return newUnifiedConnection(this, folderId, preset); }

  editConnection(id) {
    const c = state.tree.connections.find((x) => x.id === id);
    if (c) editUnifiedConnection(this,c);
  }

  bulkEdit(all = false) {
    const conns = all ? state.tree.connections : this.selectedConnections();
    if (conns.length < 2) return;
    const folders = this.selectedFolders();
    const label = all ? tx('Tüm Bağlantılar') : folders.length === 1 && this.sel.size === 1 ? folders[0].name : tx('Seçili Bağlantılar');
    return this.editMany(conns,{label});
  }

  async editMany(conns, { label = tx('Seçili Bağlantılar') } = {}) {
    if (!conns.length) return;
    if (conns.length === 1) return this.editConnection(conns[0].id);
    const ids = conns.map((c) => c.id);
    if (conns.every((c) => (c.protocol ?? 'rdp') === 'rdp')) {
      return connectionDialog(this, null, { bulk: { ids, scope: { ids }, label } });
    }
    if (conns.every((c) => c.protocol === 'ssh')) {
      return sessionDialog(this, null, { bulkIds: ids, folderName: label });
    }
    const nav = el('nav', { class: 'props-nav', 'aria-label': tx('Toplu bağlantı ayarları') });
    const panel = el('div', { class: 'props-panel' });
    const fields = [];
    const field = (grid, name, title, choices) => {
      const id = `mixed-bulk-${name}-${crypto.randomUUID()}`;
      const apply = el('input', { type: 'checkbox', 'aria-label': `${title}${tx(" alanını uygula")}` });
      const input = el('select', { id }, ...choices.map(({ value, label }) => el('option', { value }, label)));
      input.addEventListener('change', () => { apply.checked = true; });
      fields.push({ name, apply, input });
      grid.append(el('div', { class: 'property-label' }, apply, el('label', { for: id }, title)), input);
    };
    const addPage = (title, glyph, node) => {
      const tab = el('button', { type: 'button', onclick: show }, icon(glyph), title);
      function show() {
        for (const button of nav.children) {
          button.classList.toggle('active', button === tab);
          button.setAttribute('aria-current', button === tab ? 'page' : 'false');
        }
        panel.replaceChildren(el('h3', {}, icon(glyph), title), node);
        panel.scrollTop = 0;
      }
      nav.append(tab);
      if (nav.children.length === 1) show();
    };
    const general = el('div', { class: 'form-grid' }, el('p', { class: 'hint full' },
      `${ids.length}${tx(" bağlantı seçili. Yalnızca işaretlediğiniz alanlar uygulanır.")}`));
    field(general, 'folder_id', tx('Klasöre taşı'), folderOptions());
    field(general, 'favorite', tx('Sık kullanılan'), [{ value: 'yes', label: tx('Ekle') }, { value: 'no', label: tx('Çıkar') }]);
    addPage(tx('Bağlantı'), 'server', general);
    if (conns.every((c) => c.protocol !== 'serial')) {
      const credentials = el('div', { class: 'form-grid' });
      field(credentials, 'credential_id', tx('Kimlik bilgisi'), [{ value: '', label: tx('Atamayı kaldır') },
        ...state.credentials.filter((c) => !c.protocol || conns.every((item) => (item.protocol || 'rdp') === c.protocol))
          .map((c) => ({ value: c.id, label: c.name }))]);
      addPage(tx('Kimlik Bilgisi'), 'key', credentials);
    }
    if (conns.some((c) => c.protocol === 'ssh' || c.protocol === 'serial')) {
      const appearance = el('div', { class: 'form-grid' });
      field(appearance, 'color_scheme', tx('Terminal renk paleti'), [{ value: '', label: tx('Genel terminal paleti') },
        ...(state.terminalPalettes ?? DEFAULT_SCHEMES).map(({ id, name }) => ({ value: id, label: name }))]);
      addPage(tx('Görünüm'), 'palette', appearance);
    }
    for (const [protocol, glyph] of [['ssh', 'terminal'], ['rdp', 'monitor']]) {
      const group = conns.filter((c) => (c.protocol ?? 'rdp') === protocol);
      if (!group.length) continue;
      const title = protocol.toUpperCase();
      const open = el('button', { type: 'button', class: 'btn', onclick: () => this.editMany(group, { label: title }) },
        icon(glyph), `${title}${tx(" özelliklerini aç…")}`);
      addPage(`${title} (${group.length})`, glyph, open);
    }
    const dialog = openDialog({ title: `${label}${tx(" — Özellikler (")}${ids.length})`, icon: 'props', width: 1000,
      body: el('div', { class: 'props session-properties' }, nav, panel),
      buttons: [{ label: tx('İptal') }, { label: tx('Uygula'), primary: true, onClick: async () => {
        const patch = {};
        for (const { name, apply, input } of fields) {
          if (!apply.checked) continue;
          if (name === 'favorite') patch.favorite = input.value === 'yes';
          else if (name === 'color_scheme') patch.options = { color_scheme: input.value };
          else patch[name] = input.value || null;
        }
        if (!Object.keys(patch).length) { toast(tx('Henüz bir alan işaretlenmedi.'), 'info'); return false; }
        if (Object.hasOwn(patch, 'credential_id')) patch.set_credential = true;
        if (!(await confirmDialog(`${ids.length}${tx(" bağlantıya işaretlediğiniz ayarlar uygulansın mı?")}`, { okLabel: tx('Uygula') }))) return false;
        await this.bulkConn(conns, patch);
      } }] });
    dialog.body.style.padding = '0';
  }

  async bulkConn(conns, patch) {
    const r = await post('/api/connections/bulk', { ids: conns.map((c) => c.id), action: 'update', ...patch });
    await this.reloadTree();
    toast(`${r.count}${tx(" bağlantı güncellendi.")}`, 'ok', 1800);
  }

  async bulkFolderStyle(folders, patch) {
    await post('/api/folders/bulk', { ids: folders.map((f) => f.id), action: 'style', ...patch });
    await this.reloadTree();
  }

  async duplicate(c) {
    if (!c) return;
    const d = await post(`/api/connections/${c.id}/duplicate`);
    await this.reloadTree();
    this.selectOnly(`c:${d.id}`);
    toast(tx('Bağlantı çoğaltıldı.'), 'ok');
  }

  async renameConnection(c) {
    const v = await formDialog({ title: tx('Bağlantıyı yeniden adlandır'), icon: 'edit', fields: [{ name: 'name', label: tx('Ad'), value: c.name }] });
    if (!v?.name?.trim()) return;
    await put(`/api/connections/${c.id}`, { ...this.connBody(c), name: v.name.trim() });
    await this.reloadTree();
  }

  connBody(c) {
    return { protocol:c.protocol??'rdp', name: c.name, folder_id: c.folder_id, host: c.host, port: c.port, credential_id: c.credential_id, options: c.options, color: c.color, icon: c.icon, favorite: c.favorite };
  }

  async renameFolder(f) {
    const v = await formDialog({ title: tx('Klasörü yeniden adlandır'), icon: 'edit', fields: [{ name: 'name', label: tx('Ad'), value: f.name }] });
    if (!v?.name?.trim()) return;
    await put(`/api/folders/${f.id}`, { name: v.name.trim(), parent_id: f.parent_id, color: f.color, icon: f.icon, sort: f.sort });
    await this.reloadTree();
  }

  renameSelected() {
    const key = [...this.sel][0];
    if (!key) return;
    if (key.startsWith('f:')) this.renameFolder(state.tree.folders.find((f) => f.id === key.slice(2)));
    else this.renameConnection(state.tree.connections.find((c) => c.id === key.slice(2)));
  }

  /** Klasör oluştur / düzenle: ad, üst klasör, simge, renk */
  async folderDialog(folder = null, parentId = null) {
    const f = folder || { name: '', parent_id: parentId, icon: '', color: '' };
    let ic = f.icon || '';
    let color = f.color || '';
    const name = el('input', { type: 'text', maxlength: 200, value: f.name, placeholder: tx('ör. Sunucular') });
    const exclude = folder ? this.descendants([folder.id]) : new Set();
    const parent = el('select', {}, ...folderOptions(exclude).map((o) => el('option', { value: o.value, selected: (f.parent_id || '') === o.value }, o.label)));
    const styleBtn = el('button', { type: 'button', class: 'btn style-btn' });
    const paint = () => { const i = icon(ic || 'folder'); if (color) i.style.color = color; styleBtn.replaceChildren(i, el('span', {}, tx('Simge ve renk…'))); };
    paint();
    styleBtn.addEventListener('click', async () => {
      const r = await styleDialog({ title: name.value || tx('Klasör'), kind: 'folder', icon: ic, color });
      if (r) { ic = r.icon; color = r.color; paint(); }
    });
    const body = el('div', { class: 'form-grid' }, el('label', {}, tx('Ad')), name, el('label', {}, tx('Üst klasör')), parent, el('label', {}, tx('Görünüm')), styleBtn,
      folder ? el('span') : null, folder ? el('div', { class: 'hint' }, `${this.descendants([folder.id]).size - 1}${tx(" alt klasör, ")}${state.tree.connections.filter((c) => this.descendants([folder.id]).has(c.folder_id)).length}${tx(" bağlantı içerir. Alt klasörlere toplu simge/renk için sağ tık → Simge ve renk.")}`) : null);
    return new Promise((resolve) => {
      openDialog({
        title: folder ? `${folder.name}${tx(" — Klasör Özellikleri")}` : tx('Yeni Klasör'), icon: folder ? 'props' : 'folder-plus', width: 520, body,
        buttons: [{ label: tx('İptal'), onClick: () => resolve(null) }, { label: folder ? tx('Kaydet') : tx('Oluştur'), primary: true, onClick: async () => {
          if (!name.value.trim()) { toast(tx('Klasör adı zorunludur.'), 'warn'); return false; }
          const payload = { name: name.value.trim(), parent_id: parent.value || null, icon: ic, color, sort: f.sort || 0 };
          const saved = folder ? await put(`/api/folders/${folder.id}`, payload) : await post('/api/folders', payload);
          if (payload.parent_id) this.expanded.add(payload.parent_id);
          this.expanded.add(saved.id);
          await this.reloadTree();
          this.persistTree();
          resolve(saved);
          return true;
        } }],
        onClose: () => resolve(null),
      });
    });
  }

  newFolder(parentId) { return this.folderDialog(null, parentId); }

  folderProps(f) { return this.folderDialog(f); }

  async moveSelected() {
    const scope = this.selectionScope();
    if (!scope.ids.length && !scope.folder_ids.length) { toast(tx('Taşınacak öğe seçin.'), 'warn'); return; }
    const exclude = this.descendants(scope.folder_ids);
    const target = el('select', { size: 12, class: 'folder-picker' }, ...folderOptions(exclude).map((o) => el('option', { value: o.value }, o.label)));
    target.value = '';
    const newSub = el('input', { type: 'text', placeholder: tx('İsteğe bağlı: hedefin altında yeni klasör oluştur'), maxlength: 200 });
    openDialog({
      title: `${tx("Klasöre taşı — ")}${scope.ids.length}${tx(" bağlantı, ")}${scope.folder_ids.length}${tx(" klasör")}`, icon: 'folder-open', width: 520,
      body: el('div', { class: 'form-grid' }, el('label', {}, tx('Hedef klasör')), target, el('label', {}, tx('Yeni alt klasör')), newSub,
        el('span'), el('div', { class: 'hint' }, tx('Klasörler alt klasörleri ve içerikleriyle birlikte taşınır. Sürükle-bırak ile de taşıyabilirsiniz.'))),
      buttons: [{ label: tx('İptal') }, { label: tx('Taşı'), primary: true, onClick: async () => {
        let dest = target.value || null;
        if (newSub.value.trim()) dest = (await post('/api/folders', { name: newSub.value.trim(), parent_id: dest })).id;
        if (scope.ids.length) await post('/api/connections/bulk', { ids: scope.ids, action: 'move', folder_id: dest });
        if (scope.folder_ids.length) await post('/api/folders/bulk', { ids: scope.folder_ids, action: 'move', parent_id: dest });
        if (dest) this.expanded.add(dest);
        await this.reloadTree();
        this.persistTree();
        toast(tx('Taşındı.'), 'ok');
      } }],
    });
  }

  async styleSelected() {
    const folders = this.selectedFolders();
    const conns = state.tree.connections.filter((c) => this.sel.has(`c:${c.id}`));
    if (folders.length) await styleFolders(this, folders);
    else if (conns.length) await styleConnections(this, conns);
    else toast(tx('Simge/renk için bir klasör veya bağlantı seçin.'), 'warn');
  }

  async resetCert(c) {
    if (!(await confirmDialog(`"${c.name}${tx("\" için onaylı sertifika parmak izi silinsin mi?")}`, { okLabel: tx('Sıfırla') }))) return;
    await del(`/api/connections/${c.id}/certificate`);
    await this.reloadTree();
    toast(tx('Sertifika onayı sıfırlandı.'), 'ok');
  }

  revealInTree(id, kind = 'c') {
    const item = (kind === 'f' ? state.tree.folders : state.tree.connections).find((x) => x.id === id);
    if (!item) return;
    $('treeSearch').value = '';
    let fid = kind === 'f' ? item.parent_id : item.folder_id;
    while (fid) { this.expanded.add(fid); fid = state.tree.folders.find((f) => f.id === fid)?.parent_id; }
    this.expanded.delete('__rootc');
    document.querySelector('.side-tab[data-pane="connections"]').click();
    this.toggleSidebar(true);
    const key = kind + ':' + id;
    this.selectOnly(key);
    $('tree').querySelector('[data-key="' + key + '"]')?.scrollIntoView({ block: 'center' });
  }

  // ---------------------------------------------------------------- kimlik bilgileri paneli
  renderCredentials() {
    const box = $('credList');
    const q = $('credSearch').value.trim().toLocaleLowerCase(language);
    renderCredentialSidebar(this, box, q);
    const sel = $('addrCred');
    const cur = sel.value;
    sel.replaceChildren(el('option', { value: '' }, tx('Kimlik bilgisi: sor / yok')), ...state.credentials.map((c) => el('option', { value: c.id }, `🔑 ${c.name}`)));
    sel.value = state.credentials.some((c) => c.id === cur) ? cur : '';
  }

  renderWelcome() {
    const recent = state.tree.connections.filter((c) => c.last_connected_at || c.favorite)
      .sort((a, b) => (b.favorite - a.favorite) || (b.last_connected_at || '').localeCompare(a.last_connected_at || '')).slice(0, 8);
    $('welcomeRecent').replaceChildren(...(recent.length ? [el('div', { class: 'hint' }, tx('Sık kullanılan ve son bağlantılar')),
      el('div', { class: 'recent-grid' }, ...recent.map((c) => {
        const ic = icon(c.icon || 'monitor');
        if (c.color) ic.style.color = c.color;
        return el('button', { class: 'recent-card', title: `${c.host}:${c.port}`, onclick: () => this.connect(c.id) }, ic, el('b', {}, c.name), el('span', {}, c.host));
      }))] : []));
  }

  // ================================================================ bağlantı & sekmeler
  focusAddress() { $('addressbar').hidden = false; $('address').focus(); $('address').select(); }

  async connectAddress(raw) {
    const v = (raw || '').trim();
    if (!v) { this.focusAddress(); return; }
    if (this.lockMode) { toast(tx('Kasa kilitli. Önce kasayı açın.'), 'warn'); return; }
    const remember = () => {
      this.addrHistory = [v, ...this.addrHistory.filter((item) => item !== v)].slice(0, 15);
      $('address').value = '';
    };
    const connect = (conn) => {
      remember();
      return this.connect(conn.id);
    };
    const choose = (matches) => {
      if (matches.length === 1) return connect(matches[0]);
      return showDropdown($('addrGo'), matches.map((conn) => ({
        label: [conn.name, connectionProtocol(conn), this.folderPath(conn.folder_id)].filter(Boolean).join(' · '),
        icon: symbols(conn), action: () => connect(conn),
      })));
    };
    const address = parseAddress(v);
    if (address?.protocol !== 'ssh') {
      const name = v.toLocaleLowerCase(language);
      const named = state.tree.connections.filter((c) => c.name.toLocaleLowerCase(language) === name);
      if (named.length) return choose(named);
    }
    if (!address) {
      toast(tx('Geçersiz sunucu adresi.'), 'warn');
      return;
    }
    const { protocol, host, port, username } = address;
    const matches = state.tree.connections.filter((c) => c.protocol !== 'serial'
      && c.host.toLowerCase() === host.toLowerCase() && (port === null || c.port === port));
    if (protocol === 'ssh') {
      const profiles = credentialsFor('ssh');
      const credential = profiles.find((c) => c.id === $('addrCred').value && (!username || c.username === username));
      const saved = matches.filter((c) => {
        if (c.protocol !== 'ssh' || (credential && c.credential_id !== credential.id)) return false;
        if (!username) return true;
        if (c.options?.ask_auth_profile) return false;
        const account = c.credential_id ? profiles.find((p) => p.id === c.credential_id) : c;
        return account?.username === username;
      });
      if (saved.length) return choose(saved);
      const quick = { host, port: port ?? 22, username, credential_id: credential?.id ?? null };
      const name = username ? `${username}@${host}` : host;
      remember();
      return this.openTab({ protocol, name, host, port: quick.port, options: {}, quick });
    }
    if (matches.length) return choose(matches);
    return this.newConnection(null, { name: host, host, ...(port !== null ? { port } : {}), credential_id: $('addrCred').value || null });
  }

  async connect(id) {
    const conn = state.tree.connections.find((c) => c.id === id);
    if (!conn) return;
    if (this.lockMode) { toast(tx('Kasa kilitli. Önce kasayı açın.'), 'warn'); return; }
    this.openTab(conn);
  }

  openTab(conn) {
    const t = (conn.protocol==='ssh'||conn.protocol==='serial')?new TermTab(this,conn):new RdpTab(this, conn);
    this.panes.assign(t);
    this.tabs.push(t);
    this.sessionsEl.append(t.wrap);
    this.activate(t);
    t.connect();
    this.renderTree();
    return t;
  }

  activate(t) {
    this.active = t;
    this.refreshPalette();
    this.tabs.forEach((x) => x.wrap.classList.toggle('active', x === t));
    if(t&&this.layout!=='tabs')this.panes.activeTabs.set(t.groupId,t.id);
    $('welcome').hidden = !!t;
    this.renderTabs();
    this.updateStatus();
    this.refitAll();
    if (t) requestAnimationFrame(() => t.focus());
  }

  async closeTab(t, { force = false,discard=false } = {}) {
    if (!force && t.status === 'connected' && state.prefs.confirm_close !== false
      && !(await confirmDialog(`"${t.title}${tx("\" oturumu kapatılsın mı?")}`, { okLabel: tx('Kapat') }))) return;
    if(t.isLogging&&!discard){await t.stopLog();if(t.isLogging)return;}
    const i = this.tabs.indexOf(t);
    t.destroy();
    this.tabs.splice(i, 1);
    if (this.active === t) this.activate(this.tabs[Math.min(i, this.tabs.length - 1)] || null);
    else this.renderTabs();
    this.renderTree();
    this.updateStatus();
  }

  closeOthers(t) { this.tabs.filter((x) => x !== t).forEach((x) => this.closeTab(x, { force: true })); }

  closeRight(t) { this.tabs.slice(this.tabs.indexOf(t) + 1).forEach((x) => this.closeTab(x, { force: true })); }

  closeAll(force = false) {
    if (!force && this.tabs.some((x) => x.status === 'connected')) {
      confirmDialog(`${this.tabs.length}${tx(" sekme kapatılsın mı?")}`, { okLabel: tx('Tümünü kapat') }).then((ok) => { if (ok) this.closeAll(true); });
      return;
    }
    [...this.tabs].forEach((x) => this.closeTab(x, { force: true }));
  }

  async renameTab(t) {
    const v = await formDialog({ title: tx('Sekmeyi yeniden adlandır'), icon: 'edit', fields: [{ name: 'title', label: tx('Başlık'), value: t.title }] });
    if (v?.title?.trim()) { t.title = v.title.trim(); this.renderTabs(); }
  }

  cycleTab(d) {
    if (!this.tabs.length) return;
    const i = this.tabs.indexOf(this.active);
    this.activate(this.tabs[(i + d + this.tabs.length) % this.tabs.length]);
  }

  renderTabs() {
    const box = $('tabs');
    const scroll = box.scrollLeft;
    box.replaceChildren(...this.tabs.map((t, i) => {
      const close = el('button', { class: 'close', title: tx('Kapat') }, icon('close', 'sm'));
      close.addEventListener('click', (e) => { e.stopPropagation(); this.closeTab(t); });
      const ic = icon(symbols(t.conn), 'sm');
      const node = el('div', { class: `tab ${t === this.active ? 'active' : ''}`, draggable: 'true', dataset: { id: t.id }, title: `${t.title}\n${t.conn.host}:${t.conn.port}` },
        el('span', { class: `dot ${t.status}` }), ic, el('span', { class: 'num' }, i < 9 ? String(i + 1) : ''), el('span', { class: 'title' }, t.title), close);
      if (t.color) { node.style.setProperty('--tab-color', t.color); ic.style.color = t.color; }
      node.addEventListener('mousedown', (e) => { if (e.button === 1) { e.preventDefault(); this.closeTab(t); } });
      node.addEventListener('click', () => this.activate(t));
      node.addEventListener('dblclick', () => this.renameTab(t));
      node.addEventListener('contextmenu', (e) => { e.preventDefault(); this.activate(t); showMenu(e.clientX, e.clientY, this.tabMenu(t, { header: true })); });
      node.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-rsm-tab', t.id); e.dataTransfer.effectAllowed = 'move'; });
      node.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-rsm-tab')) { e.preventDefault(); node.classList.add('drag-over'); } });
      node.addEventListener('dragleave', () => node.classList.remove('drag-over'));
      node.addEventListener('drop', (e) => {
        node.classList.remove('drag-over');
        const from = this.tabs.findIndex((x) => x.id === e.dataTransfer.getData('text/x-rsm-tab'));
        const to = this.tabs.indexOf(t);
        if (from < 0 || from === to) return;
        const [m] = this.tabs.splice(from, 1);
        this.tabs.splice(to, 0, m);
        this.renderTabs();
      });
      return node;
    }));
    box.scrollLeft = scroll;
    scrollTabIntoView(box, box.querySelector('.tab.active'));
    $('openCount').textContent = this.tabs.length;
    this.renderOpenList();
    this.panes.render();
  }

  renderOpenList() {
    const box = $('openList');
    box.replaceChildren(...this.tabs.map((t) => el('div', { class: `open-item ${t === this.active ? 'active' : ''}`, onclick: () => this.activate(t),
      oncontextmenu: (e) => { e.preventDefault(); showMenu(e.clientX, e.clientY, this.tabMenu(t)); } },
    el('span', { class: `dot ${t.status}` }), el('span', { class: 'title' }, t.title), el('span', { class: 'hint' }, t.conn.host))));
    if (!this.tabs.length) box.append(el('div', { class: 'tree-empty' }, tx('Açık oturum yok.')));
  }

  onTabStatus(t) {
    this.renderTabs();
    this.renderTree();
    if (t === this.active) this.updateStatus();
  }

  async pasteText(t) {
    if (!t) return;
    if(t.term){await t.paste();return;}
    const text = await unwrap(window.desktop.clipboard()).catch(() => '');
    if (this.lockMode || this.active !== t || t.status !== 'connected') return;
    const value = await formDialog({ title: tx('Uzak panoya metin gönder'), icon: 'paste', okLabel: tx('Gönder'), fields: [{ name: 'text', label: tx('Metin'), type: 'textarea', rows: 8, value: text }],
      intro: tx('Metin uzak oturumun panosuna gönderilir. Uzak masaüstünde Ctrl+V ile yapıştırabilirsiniz.') });
    if (value?.text) requestAnimationFrame(() => {
      if (this.lockMode || this.active !== t || t.status !== 'connected') return;
      t.focus();
      t.sendClipboard(value.text);
    });
  }

  statusMsg(msg) { const s = $('stConn').querySelector('span'); if (msg) s.textContent = msg; else this.updateStatus(); }

  updateStatus() {
    const t = this.active;
    const conn = $('stConn').querySelector('span');
    if (t) {
      conn.textContent = t.status === 'connected' ? `rdp://${t.conn.host}:${t.conn.port}` : t.status === 'connecting' ? `${t.conn.host}${tx(" — bağlanıyor…")}` : `${t.conn.host}${tx(" — bağlı değil")}`;
      $('stProto').textContent = t.security ? `RDP · ${t.security}${t.microphone?.node ? tx(' · Mikrofon açık') : ''}` : 'RDP';
      const info = t.displayInfo;
      $('stPerf').textContent = (info?.status === 'unavailable' ? DISPLAY_CHANNEL_STATUS[info.channel] : null)
        ?? DISPLAY_STATUS[info?.status] ?? '';
      $('stSize').textContent = t.remoteSize ? `${t.remoteSize[0]}×${t.remoteSize[1]}` : '—';
      const depth = info?.remoteColorDepth;
      if (depth && depth < 24) $('stSize').textContent += ` · ${depth} bit`;
      $('stSize').title = depth ? `${tx("İstenen renk derinliği ")}${info.requestedColorDepth}${tx(" bit. Sunucudan gelen görüntü ")}${depth} bit.` : '';
      $('stUser').textContent = t.conn.username ? `${t.conn.domain ? t.conn.domain + '\\' : ''}${t.conn.username}` : (state.credentials.find((c) => c.id === t.conn.credential_id)?.name || '—');
    } else {
      conn.textContent = tx('Bağlı değil');
      ['stProto', 'stSize', 'stUser', 'stPerf'].forEach((id) => { $(id).textContent = '—'; });
      $('stSize').title = '';
    }
    const live = this.tabs.filter((x) => x.status === 'connected').length;
    const activeMedia = [t?.recording ? tx('● Kayıt') : '', t?.sharing ? tx('İzlemeye açık') : ''].filter(Boolean);
    $('stMedia').textContent = activeMedia.join(' · ');
    $('stMedia').hidden = !activeMedia.length;
    $('stCount').textContent = `${live}/${this.tabs.length}${tx(" oturum")}`;
    if (t?.term) {
      conn.textContent = t.status==='connected' ? t.conn.host : t.conn.host+' — '+(t.status==='connecting'?tx('bağlanıyor…'):tx('bağlı değil'));
      $('stProto').textContent = connectionProtocol(t.conn);
      $('stSize').textContent = t.term.cols+'×'+t.term.rows;
      $('stSize').title = tx('Terminal sütun ve satırları');
      $('stPerf').textContent = t.conn.protocol==='serial' ? t.conn.options.baud_rate+' baud' : t.conn.jump_session_id ? tx('Atlama sunucusu') : '';
      $('stMedia').textContent = t.isLogging ? tx('● Terminal kaydı') : '';
      $('stMedia').hidden = !t.isLogging;
    }
    const on = t?.status === 'connected';
    ['tbDisconnect', 'tbCad'].forEach((id) => { const n = $(id); if (n) n.disabled = !on; });
    ['tbPaste', 'tbCopy'].forEach((id) => { const n = $(id); if (n) n.disabled = !on || !t?.conn.options.clipboard; });
    if($('tbCad'))$('tbCad').disabled=!on||Boolean(t?.term);
    if(t?.term)for(const id of ['tbPaste','tbCopy'])if($(id))$(id).disabled=!on;
    if ($('tbReconnect')) $('tbReconnect').disabled = !t;
  }

  syncFullscreen({ fullscreen }) {
    document.body.classList.toggle('fullscreen', fullscreen);
    $('exitFullscreen').hidden = !fullscreen;
    this.refitAll();
  }

  async fullscreen() {
    try {
      this.syncFullscreen(await unwrap(window.desktop.windowState('fullscreen')));
    } catch { toast(tx('Tam ekran açılamadı.'), 'warn'); }
  }

  shortcutsDialog() {
    const rows = [['Alt+N', tx('Yeni bağlantı')], ['Ctrl+Shift+T', tx('Hızlı bağlan')], ['F9', tx('Bağlantı yöneticisini göster/gizle')], ['F2', tx('Özellikler')],
      ['Del', tx('Seçilenleri sil')], ['Enter', tx('Seçilenlere bağlan')], ['Ctrl+A', tx('Tüm bağlantıları seç')], [tx('Ctrl/Shift+tık'), tx('Çoklu seçim')],
      ['Ctrl+Alt+End', tx('Uzak oturuma Ctrl+Alt+Del')], ['Ctrl+Alt+← / →', tx('Önceki / sonraki sekme')], ['Ctrl+Alt+Enter', tx('Tam ekran')], ['Ctrl+Alt+L', tx('Kasayı kilitle')],
      [tx('Orta tık (sekme)'), tx('Sekmeyi kapat')], [tx('Sürükle-bırak'), tx('Bağlantı veya klasörü taşı')]];
    openDialog({ title: tx('Klavye Kısayolları'), icon: 'keyboard', width: 560,
      body: el('table', { class: 'grid' }, el('tbody', {}, ...rows.map(([k, d]) => el('tr', {}, el('td', {}, ...k.split(' / ').flatMap((x, i) => [i ? ' / ' : '', el('kbd', {}, x)])), el('td', {}, d))))),
      buttons: [{ label: tx('Kapat'), primary: true }] });
  }

  aboutDialog() {
    openDialog({ title: tx('Remote Session Manager hakkında'), icon: 'info', width: 520,
      body: el('div', { class: 'about' },
        el('img', { src: '/static/img/logo.png', alt: '', class: 'about-logo' }),
        el('h2', {}, 'Remote Session Manager'), el('p', {}, 'Windows x64 · Electron'),
        el('p', {}, el('b', {}, `${tx("Sürüm ")}${this.version || '?'}`)),
        el('p', { class: 'hint' }, tx('JavaScript RDP motoru doğrudan uzak bilgisayara bağlanır. Yerel veriler AES-256-GCM, ChaCha20-Poly1305 ve XSalsa20-Poly1305 ile şifrelenir.')),
        el('p', { class: 'hint' }, tx('Kayıtlı kimlik bilgileri yalnız kullanıcıya özel kasa PIN’iyle açılır.'))),
      buttons: [{ label: tx('Kapat'), primary: true }] });
  }
}

const app = new App();
window.addEventListener('DOMContentLoaded', () => app.init());
export default app;
