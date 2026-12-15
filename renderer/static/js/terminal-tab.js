import { tx } from './language.js';
// Tek bir terminal sekmesi: xterm.js + /ws/terminal köprüsü.
import { state, terminal, external, unwrap } from './api.js';
import { schemeTheme } from './schemes.js';
import { el, icon, openDialog, toast, downloadBlob, confirmDialog } from './ui.js';

let seq = 0;
const ESC_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[@-Z\\-_]|[()*+][0-9A-Za-z])/g;

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export class TermTab {
  constructor(app, connection) {
    const session = connection;
    this.conn=connection;this.generation=0;this.pendingReplies=new Map();
    this.app = app;
    this.id = `shell-${++seq}`;
    this.session = session;
    this.title = connection.name;
    this.status = 'connecting';
    this.info = null;
    this.tid = null;
    this.color = session?.color || '';
    this.pending = [];
    this.isLogging = false;
    this.decoder = null;
    this.carry = '';
    this.hlRegex = null;
    this.hlStyles = [];
    this.everConnected = false;
    this.closedByUser = false;

    const opts = session?.options || {};
    this.encoding = opts.encoding || 'utf-8';
    this.schemeId = opts.color_scheme || state.prefs.color_scheme || 'xshell-black';
    this.fontSize = opts.font_size || state.prefs.font_size || 15;

    this.wrap = el('div', { class: 'term-wrap', dataset: { id: this.id } });
    this.headLabel = el('span', {}, this.title);
    this.head = el('div', { class: 'term-head' }, icon('terminal', 'sm'), this.headLabel);
    this.body = el('div', { class: 'term-body' });
    this.wrap.append(this.head, this.body);
    this.wrap.addEventListener('mousedown', () => app.activate(this));

    const p = state.prefs;
    this.term = new window.Terminal({
      fontFamily: `"${opts.font_family || p.font_family || 'Ubuntu Mono'}", "Ubuntu Mono", Consolas, monospace`,
      fontSize: this.fontSize,
      cursorStyle: opts.cursor_style || p.cursor_style || 'block',
      cursorBlink: opts.cursor_blink === 'on' || (opts.cursor_blink !== 'off' && p.cursor_blink !== false),
      scrollback: opts.scrollback || p.scrollback || 10000,
      lineHeight: opts.line_height || 1,
      letterSpacing: opts.letter_spacing || 0,
      allowProposedApi: true,
      macOptionIsMeta: true,
      rightClickSelectsWord: false,
      theme: this.theme(),
      drawBoldTextInBrightColors: true,
      minimumContrastRatio: 1,
    });
    this.applyTextStyle();
    this.body.style.setProperty('--terminal-padding', `${opts.padding ?? 5}px`);
    this.wrap.style.setProperty('--term-bg', this.theme().background);
    this.fitAddon = new window.FitAddon.FitAddon();
    this.search = new window.SearchAddon.SearchAddon();
    this.term.loadAddon(this.fitAddon);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new window.WebLinksAddon.WebLinksAddon((e, uri) => { if (e.ctrlKey || e.metaKey) external(uri); }));
    try {
      this.term.loadAddon(new window.Unicode11Addon.Unicode11Addon());
      this.term.unicode.activeVersion = '11';
    } catch { /* isteğe bağlı */ }
  }

  mount(container) {
    container.append(this.wrap);
    this.term.open(this.body);
    this.term.attachCustomKeyEventHandler((e) => this.app.handleTerminalKey(e, this));
    this.term.onData((d) => this.app.onTerminalInput(this, d));
    this.term.onBinary((d) => this.input(d));
    this.term.onResize(({ cols, rows }) => { this.sendCtl({ t: 'r', c: cols, r: rows }); this.app.updateStatus(); });
    this.term.onSelectionChange(() => {
      if (state.prefs.copy_on_select && this.term.hasSelection()) navigator.clipboard?.writeText(this.term.getSelection()).catch(() => {});
    });
    this.term.onBell(() => this.bell());
    this.body.addEventListener('contextmenu', (e) => this.app.terminalContextMenu(e, this));
    this.body.addEventListener('mousedown', (e) => {
      if (e.button === 1) { e.preventDefault(); this.paste(); }
    });
    this.ro = new ResizeObserver(() => this.refit());
    this.ro.observe(this.body);
    this.applyHighlightSet();
    this.mounted=true;this.refit();
  }

  refit() {
    if (!this.wrap.isConnected || this.body.clientWidth < 20 || this.body.clientHeight < 20) return;
    try { this.fitAddon.fit(); } catch { /* görünmüyor */ }
  }

  // ---------------------------------------------------------- bağlantı
  connect(automatic = false) {
    if(this.dead||this.app.lockMode)return;
    if(!this.mounted)this.mount(this.app.sessionsEl);
    this.generation++;state.terminalHandles.set(this.id,this);
    this.setStatus('connecting');this.decoder=new TextDecoder(this.encoding,{fatal:false});this.carry='';
    const target = this.conn.quick ? { quick: this.conn.quick } : { connection_id: this.conn.id };
    void terminal('open',{id:this.id,generation:this.generation,...target,cols:this.term.cols,rows:this.term.rows,automatic}).catch(error=>{if(!this.dead)this.onControl({t:'error',msg:error.message});});
  }
  event(m){
    if(this.dead||this.app.lockMode||m.generation!==this.generation)return;
    if(m.t==='data'){this.output(m.bytes,()=>{void terminal('ack',{id:this.id,generation:this.generation,sequence:m.sequence}).catch(()=>{});});return;}
    if(m.request_id)this.pendingReplies.set(m.t,m.request_id);
    this.onControl(m);
  }

  onControl(m) {
    switch (m.t) {
      case 'status':
        this.term.write(`\x1b[90m${m.msg}\x1b[0m\r\n`);
        break;
      case 'banner': {
        const text = m.text.replace(/\r\n?|\n/g, '\r\n');
        this.term.write(text.endsWith('\r\n') ? text : text + '\r\n');
        break;
      }
      case 'hostkey':
        this.hostKeyDialog(m);
        break;
      case 'prompt':
        this.promptDialog(m);
        break;
      case 'profile':
        this.profileDialog(m);
        break;
      case 'profile-selected':
        void this.app.reloadTree().catch(() => {});
        break;
      case 'connected':
        this.tid = m.tid;
        this.info = m;
        this.everConnected = true;
        this.reconnectStarted = null;
        clearTimeout(this.reconnectTimer);
        this.setStatus('connected');
        this.term.write('\x1b[2K\r');
        this.flushPending();
        this.isLogging = m.autoLog === true;
        this.app.updateStatus();
        break;
      case 'log-saved':
        this.logSaved(m.name);
        break;
      case 'error':
        this.term.write(`\r\n\x1b[1;31m✖ ${m.msg}\x1b[0m\r\n`);
        this.disconnected(m.msg);
        break;
      case 'exit':
        this.term.write(`\r\n\x1b[90m[${m.reason || tx('Bağlantı kapandı')}${m.code !== undefined && m.code !== null ? `${tx(" (çıkış kodu ")}${m.code})` : ''}]\x1b[0m\r\n`);
        this.disconnected(m.reason);
        break;
      default:
        break;
    }
  }

  disconnected(reason) {
    this.setStatus('disconnected');
    if (this.isLogging) void this.stopLog();
    this.tid = null;
    if (this.closedByUser) return;
    clearTimeout(this.reconnectTimer);
    this.showReconnectOverlay(reason);
    if (this.session?.options?.auto_reconnect && this.everConnected) {
      const o = this.session.options;
      this.reconnectStarted ??= Date.now();
      if (!o.reconnect_limit || Date.now() - this.reconnectStarted < o.reconnect_limit * 60000) {
        this.reconnectTimer = setTimeout(() => { if (this.status === 'disconnected' && !this.closedByUser && !this.app.lockMode) this.reconnect(true); }, (o.reconnect_interval || 3) * 1000);
      }
    }
  }

  showReconnectOverlay(reason) {
    this.hideOverlay();
    const btn = el('button', { class: 'btn primary sm' }, icon('reconnect'), tx('Yeniden bağlan'));
    btn.addEventListener('click', () => this.reconnect());
    this.overlay = el('div', { class: 'term-overlay' }, icon('disconnect'), el('span', {}, reason || tx('Bağlantı kesildi.')), btn);
    this.wrap.append(this.overlay);
  }

  hideOverlay() { if (this.overlay) { this.overlay.remove(); this.overlay = null; } }

  async reconnect(automatic = false) {
    if (this.isLogging) await this.stopLog();
    if (this.isLogging || this.app.lockMode || this.dead) return;
    clearTimeout(this.reconnectTimer);
    if (!automatic) this.reconnectStarted = null;
    this.hideOverlay();
    this.closedByUser = false;
    void terminal('close',{id:this.id,generation:this.generation}).catch(()=>{});
    this.term.write(tx('\r\n\x1b[90m— yeniden bağlanılıyor —\x1b[0m\r\n'));
    this.connect(automatic);
  }

  disconnect() {
    clearTimeout(this.reconnectTimer);
    this.closedByUser = true;
    this.sendCtl({ t: 'close' });
    
    this.setStatus('disconnected');
    this.showReconnectOverlay(tx('Bağlantı kullanıcı tarafından kesildi.'));
    if (this.isLogging) void this.stopLog();
  }

  setStatus(s) {
    this.status = s;
    this.app.onTabStatus(this);
  }

  sendCtl(obj) {
    const detail={id:this.id,generation:this.generation};let action;
    if(obj.t==='r'){action='resize';Object.assign(detail,{cols:obj.c,rows:obj.r});}
    else if(obj.t==='close')action='close';
    else if(obj.t==='hostkey_reply'||obj.t==='prompt_reply'){
      action='reply';Object.assign(detail,obj,{request_id:this.pendingReplies.get(obj.t==='hostkey_reply'?'hostkey':'prompt')});
    }else return;
    void terminal(action,detail).catch(error=>{if(![404,423,409].includes(error.status))toast(error.message,'err');});
  }
  input(data) {
    if(this.dead||this.status!=='connected'||this.app.lockMode)return false;
    if(this.shouldScroll('input'))this.term.scrollToBottom();
    void terminal('input',{id:this.id,generation:this.generation,data}).catch(error=>{if(![404,423].includes(error.status))toast(error.message,'err');});return true;
  }
  fit(){this.refit();}
  destroy(){this.dispose();}
  sendClipboard(text){return this.input(text);}
  readClipboard(){this.copy();}
  sendCtrlAltDel(){if(this.conn.protocol==='serial')return this.serialSignal('brk',true);return this.input('\x03');}
  releaseInput(){}
  async serialSignal(name,value){await terminal('signals',{id:this.id,generation:this.generation,[name]:value});}

  // Bağlanınca gönderilecek (toplu komut için).
  sendWhenReady(text) {
    if (this.status === 'connected') this.input(text);
    else this.pending.push(text);
  }

  flushPending() {
    const list = this.pending.splice(0);
    list.forEach((t, i) => setTimeout(() => this.input(t), 400 + i * 150));
  }

  // ---------------------------------------------------------- çıktı
  output(bytes, acknowledged=()=>{}) {
    let text = this.decoder.decode(bytes, { stream: true });
    if (this.hlRegex && this.term.buffer.active.type === 'normal') text = this.highlight(text);
    this.term.write(text, () => { if (this.shouldScroll('output')) this.term.scrollToBottom(); acknowledged(); });
  }

  applyHighlightSet() {
    const set = state.highlights.find((h) => h.id === (this.session?.options?.highlight_set || state.prefs.highlight_set));
    this.hlRegex = null;
    this.hlStyles = [];
    if (!set || !set.rules?.length) return;
    const parts = [];
    for (const r of set.rules) {
      try {
        const src = r.regex ? r.pattern : r.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        new RegExp(src);
        parts.push(`(${src.replace(/(?<!\\)\((?!\?)/g, '(?:')})`);
        let sgr = '';
        if (r.bold) sgr += '\x1b[1m';
        if (r.underline) sgr += '\x1b[4m';
        if (r.fg) { const [a, b, c] = hexToRgb(r.fg); sgr += `\x1b[38;2;${a};${b};${c}m`; }
        if (r.bg) { const [a, b, c] = hexToRgb(r.bg); sgr += `\x1b[48;2;${a};${b};${c}m`; }
        this.hlStyles.push({ sgr, ci: !r.case });
      } catch { /* geçersiz kuralı atla */ }
    }
    if (parts.length) {
      const anyCi = this.hlStyles.some((s) => s.ci);
      this.hlRegex = new RegExp(parts.join('|'), anyCi ? 'giu' : 'gu');
    }
  }

  highlight(text) {
    text = this.carry + text;
    this.carry = '';
    const lastEsc = text.lastIndexOf('\x1b');
    if (lastEsc >= 0 && text.length - lastEsc < 40) {
      const tail = text.slice(lastEsc);
      ESC_RE.lastIndex = 0;
      const m = ESC_RE.exec(tail);
      if (!m || m.index !== 0) { this.carry = tail; text = text.slice(0, lastEsc); }
    }
    let out = '';
    let last = 0;
    ESC_RE.lastIndex = 0;
    const apply = (seg) => seg.replace(this.hlRegex, (...args) => {
      const groups = args.slice(1, 1 + this.hlStyles.length);
      const gi = groups.findIndex((g) => g !== undefined);
      const st = this.hlStyles[gi];
      return st ? `${st.sgr}${args[0]}\x1b[22;24;39;49m` : args[0];
    });
    let m;
    while ((m = ESC_RE.exec(text))) {
      out += apply(text.slice(last, m.index)) + m[0];
      last = m.index + m[0].length;
    }
    return out + apply(text.slice(last));
  }

  bell() {
    const mode = this.session?.options?.bell || state.prefs.bell;
    if (mode === 'visual') {
      this.wrap.animate([{ filter: 'brightness(1.8)' }, { filter: 'none' }], { duration: 160 });
      if (this.app.active !== this) this.app.flashTab(this);
    } else if (mode === 'sound') {
      try {
        const ctx = new AudioContext();
        const o = ctx.createOscillator();
        o.frequency.value = 880; o.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.08); o.onended = () => ctx.close();
      } catch { /* */ }
    }
  }

  // ---------------------------------------------------------- diyaloglar
  profileDialog(message) {
    const choice = el('select', { 'aria-label': tx('SSH kimlik profili'), autofocus: true },
      el('option', { value: '' }, tx('Profil seçin')),
      ...message.profiles.map(({ id, name }) => el('option', { value: id }, name)));
    choice.value = message.profiles.some(({ id }) => id === message.credential_id) ? message.credential_id : '';
    const reply = (fields) => terminal('reply', {
      id: this.id, generation: message.generation, request_id: message.request_id, ...fields,
    });
    let answered = false;
    const dialog = openDialog({
      title: tx('SSH Kimlik Profili Seç'), icon: 'key', width: 455,
      body: el('div', { class: 'form-grid' },
        el('strong', { class: 'full' }, message.name),
        el('label', {}, tx('Ortak kimlik profili')), choice),
      buttons: [{ label: tx('İptal') }, { label: tx('Bağlan'), primary: true, onClick: async () => {
        if (!choice.value) return false;
        await reply({ credential_id: choice.value });
        answered = true;
      } }],
      onClose: () => { if (!answered) void reply({ cancel: true }).catch(() => {}); },
    });
    const sync = () => { dialog.buttons.Bağlan.disabled = !choice.value; };
    choice.addEventListener('change', sync);
    sync();
  }

  hostKeyDialog(m) {
    const body = el('div', {},
      el('div', { class: `warn-box ${m.changed ? 'danger' : ''}` }, icon('warning'),
        el('div', {}, m.changed
          ? el('span', {}, el('b', {}, tx('UYARI: Ana makine anahtarı DEĞİŞMİŞ! ')), tx('Bu bir ortadaki adam (MITM) saldırısı olabilir ya da sunucu yeniden kurulmuş olabilir. Emin değilseniz bağlanmayın.'))
          : el('span', {}, el('b', {}, `${m.host}:${m.port}`), tx(' ana makinesinin anahtarı kayıtlı değil. Parmak izini sistem yöneticinizden doğrulayın.')))),
      m.legacy ? el('p', { class: 'hint' }, tx('Bu cihaz eski ssh-rsa (RSA/SHA-1) imzası kullanıyor. Parmak izini doğruladıktan sonra bağlantıyı onaylayın.')) : null,
      el('div', { class: 'form-grid' },
        el('label', {}, tx('Ana makine')), el('div', { class: 'mono' }, `${m.host}:${m.port}`),
        el('label', {}, tx('Anahtar türü')), el('div', { class: 'mono' }, m.alg),
        el('label', {}, tx('Parmak izi')), el('div', { class: 'fp' }, m.fp)));
    let answered = false;
    openDialog({
      title: tx('SSH Güvenlik Uyarısı'), icon: 'shield', width: 560, body,
      buttons: [
        { label: tx('İptal'), onClick: () => { answered = true; this.sendCtl({ t: 'hostkey_reply', accept: false }); } },
        { label: tx('Yalnız bir kez kabul et'), onClick: () => { answered = true; this.sendCtl({ t: 'hostkey_reply', accept: true, save: false }); } },
        { label: tx('Kabul et ve kaydet'), primary: true, onClick: () => { answered = true; this.sendCtl({ t: 'hostkey_reply', accept: true, save: true }); } },
      ],
      onClose: () => { if (!answered) this.sendCtl({ t: 'hostkey_reply', accept: false }); },
    });
  }

  promptDialog(m) {
    const form = el('div', { class: 'form-grid' });
    if (m.instructions) form.append(el('div', { class: 'full hint' }, m.instructions));
    const inputs = m.prompts.map((p) => {
      const input = el('input', { type: p.echo ? 'text' : 'password', autocomplete: p.echo ? 'username' : 'current-password', spellcheck: 'false' });
      form.append(el('label', {}, p.text.replace(/:\s*$/, '')), input);
      return input;
    });
    let saveBox = null;
    if (m.can_save && this.session) {
      saveBox = el('input', { type: 'checkbox' });
      form.append(el('span'), el('label', { class: 'check-row' }, saveBox, tx('Parolayı kasaya kaydet (şifreli)')));
    }
    let answered = false;
    openDialog({
      title: m.title || tx('Kimlik doğrulama'), icon: 'key', width: 440, body: form,
      buttons: [
        { label: tx('İptal'), onClick: () => { answered = true; this.sendCtl({ t: 'prompt_reply', cancel: true }); } },
        { label: tx('Tamam'), primary: true, onClick: () => { answered = true; this.sendCtl({ t: 'prompt_reply', answers: inputs.map((i) => i.value), save: saveBox ? saveBox.checked : false });inputs.forEach(i=>{i.value='';}); } },
      ],
      onClose: () => { if (!answered) this.sendCtl({ t: 'prompt_reply', cancel: true }); },
    });
  }

  // ---------------------------------------------------------- araçlar
  focus() { this.term.focus(); }
  copy() {
    const sel = this.term.getSelection();
    if (sel) navigator.clipboard?.writeText(sel).then(() => toast(tx('Kopyalandı.'), 'ok', 1200)).catch(() => toast(tx('Panoya erişilemedi.'), 'warn'));
  }
  async paste() {
    try {
      const text = await unwrap(window.desktop.clipboard());
      if (text) this.term.paste(text);
    } catch {
      toast(tx('Panodan metin okunamadı.'), 'warn');
    }
  }
  shouldScroll(kind) {
    const v = this.session?.options?.[`scroll_on_${kind}`];
    return v === 'on' || (v !== 'off' && state.prefs[`scroll_on_${kind}`] !== false);
  }
  theme() {
    const o = this.session?.options || {};
    return { ...schemeTheme(this.schemeId, state.terminalPalettes ?? undefined),
      ...(o.foreground ? { foreground: o.foreground } : {}),
      ...(o.background ? { background: o.background } : {}), ...(o.cursor_color ? { cursor: o.cursor_color } : {}) };
  }
  selectAll() { this.term.selectAll(); }
  selectScreen() { this.term.selectLines(this.term.buffer.active.viewportY, this.term.buffer.active.viewportY + this.term.rows - 1); }
  clearScreen() { this.term.write('\x1b[2J\x1b[H'); }
  clearScrollback() { this.term.write('\x1b[3J'); }
  clearAll() { this.term.write('\x1b[2J\x1b[3J\x1b[H'); }
  resetCursor() { this.term.write('\x1b[0m\x1b[?25h'); }
  reset() { this.term.reset(); }
  setFontSize(px) { this.fontSize = Math.max(8, Math.min(40, px)); this.term.options.fontSize = this.fontSize; this.refit(); }
  zoom(delta) { this.setFontSize(this.fontSize + delta); }
  setScheme(id) {
    this.schemeId = id;
    const theme = this.theme();
    this.term.options.theme = theme;
    this.wrap.style.setProperty('--term-bg', theme.background);
  }
  applyTextStyle() {
    const style = this.session?.options?.font_style || 'normal';
    this.term.options.fontWeight = style.includes('bold') ? 'bold' : 'normal';
    this.body.classList.toggle('font-underline', style.includes('underline'));
  }
  applyPrefs(p) {
    const o = this.session?.options || {};
    this.term.options.fontFamily = `"${o.font_family || p.font_family || 'Ubuntu Mono'}", "Ubuntu Mono", Consolas, monospace`;
    this.term.options.cursorStyle = o.cursor_style || p.cursor_style;
    this.term.options.cursorBlink = o.cursor_blink === 'on' || (o.cursor_blink !== 'off' && p.cursor_blink);
    this.term.options.scrollback = o.scrollback || p.scrollback;
    this.setScheme(o.color_scheme || p.color_scheme || 'xshell-black');
    if (!o.font_size) this.setFontSize(p.font_size);
    this.applyTextStyle(); this.applyHighlightSet(); this.refit();
  }
  textEditor() {
    const text = this.term.getSelection();
    const editor = el('textarea', { class: 'field-input mono', rows: 16, 'aria-label': tx('Seçilen terminal metni') }); editor.value = text;
    openDialog({ title: tx('Metin Düzenleyici'), icon: 'edit', width: 850, body: editor,
      buttons: [{ label: tx('Kapat') }, { label: tx('Şifreli dosya olarak kaydet'), onClick: async () => { await this.saveEncryptedText(editor.value, true); return false; } },
        { label: tx('Komut alanına aktar'), primary: true, onClick: () => {
          document.getElementById('composeInput').value = editor.value;
          requestAnimationFrame(() => void this.app.focusCompose());
        } }] });
  }

  toggleFind() {
    if (this.findBox) { this.findBox.remove(); this.findBox = null; this.search.clearDecorations(); this.focus(); return; }
    const input = el('input', { class: 'term-find-query', 'aria-label': tx('Terminalde ara'), placeholder: tx('Terminalde ara…'), spellcheck: 'false', autocomplete: 'off' });
    const modes = { caseSensitive: false, regex: false };
    const opts = () => ({ ...modes, decorations: { matchOverviewRuler: '#f06f8d', activeMatchColorOverviewRuler: '#ffd38a', matchBackground: '#7a2a40', activeMatchBackground: '#f0c64e' } });
    const next = () => this.search.findNext(input.value, opts());
    const prev = () => this.search.findPrevious(input.value, opts());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.shiftKey ? prev() : next(); }
    });
    input.addEventListener('input', next);
    const button = (content, title, onclick) => el('button', { type: 'button', class: 'tb-btn', title, 'aria-label': title, onclick }, content);
    const toggle = (key, text, title) => {
      const control = button(text, title, () => {
        modes[key] = !modes[key];
        control.setAttribute('aria-pressed', String(modes[key]));
        next();
      });
      control.setAttribute('aria-pressed', 'false');
      return control;
    };
    const controls = el('div', { class: 'term-find-controls' }, toggle('caseSensitive', 'Aa', tx('Büyük/küçük harfi eşleştir')),
      toggle('regex', '.*', tx('Düzenli ifade')), button(icon('up'), tx('Önceki (Shift+Enter)'), prev),
      button(icon('chev-d'), tx('Sonraki (Enter)'), next), button(icon('close'), tx('Kapat'), () => this.toggleFind()));
    this.findBox = el('div', { class: 'term-find', role: 'search', 'aria-label': tx('Terminal araması'), onkeydown: (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.toggleFind(); }
    } }, input, controls);
    this.wrap.append(this.findBox);
    input.focus();
  }

  async startLog() {
    if (this.isLogging || this.logStarting || this.status !== 'connected') return;
    this.logStarting = true;
    try {
      await terminal('authorize-log', { id: this.id, generation: this.generation, confirm: true });
      if (this.dead || this.app.lockMode) return;
      this.isLogging = true;
      toast(tx('Terminal günlüğü başladı.'), 'ok');
      this.app.updateStatus();
    } catch (error) { toast(error.message, 'err'); }
    finally { this.logStarting = false; }
  }
  logSaved(name) {
    this.isLogging = false;
    toast(tx('Günlük kaydedildi · ') + name, 'ok');
    this.app.updateStatus();
  }
  stopLog() {
    if (this.logSaving) return this.logSaving;
    if (!this.isLogging) return;
    this.logSaving = terminal('save-log', { id: this.id, generation: this.generation }).then((result) => {
      if (this.isLogging) this.logSaved(result.name);
    }).catch((error) => toast(error.message, 'err')).finally(() => { this.logSaving = null; });
    return this.logSaving;
  }
  async saveBuffer() {
    if (!(await confirmDialog(tx('Görünür terminal geçmişi şifreli dosyaya kaydedilsin mi?'),
      { title: tx('Şifreli terminal kaydı'), okLabel: tx('Kaydet') }))) return;
    const buf = this.term.buffer.active, lines = [];
    for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? '');
    await this.saveEncryptedText(lines.join('\n'));
  }
  async saveEncryptedText(content, selection = false) {
    const target = { id: this.id, generation: this.generation };
    await terminal('authorize-log-buffer', { ...target, confirm: true });
    const result = await terminal('save-log-buffer', { ...target, content, selection });
    if (result) toast(tx('Şifreli kayıt kaydedildi.'), 'ok');
  }

  dispose() {
    clearTimeout(this.reconnectTimer);
    this.closedByUser = true;
    this.dead=true;this.isLogging=false;this.pending=[];state.terminalHandles.delete(this.id);void terminal('close',{id:this.id,generation:this.generation,discardLog:true}).catch(()=>{});
    this.ro?.disconnect();
    this.term.dispose();
    this.wrap.remove();
  }
}
