import { tx } from './language.js';
import { rdp } from './api.js';
import { copyText, el, toast } from './ui.js';

let sequence = 0;
const MOVE_INTERVAL = 8;

export class RdpTab {
  constructor(app, connection) {
    this.app = app;
    this.id = 't' + (++sequence);
    this.generation = 0;
    this.conn = connection;
    this.title = connection.name;
    this.color = connection.color || '';
    this.status = 'connecting';
    this.display = el('div', { class: 'rdp-display', tabindex: '0', 'aria-label': this.title + tx(' uzak masaüstü') });
    this.canvas = el('canvas', { width: '1', height: '1', 'aria-hidden': 'true' });
    this.cursorCanvas = document.createElement('canvas');
    this.context = this.canvas.getContext('2d', { alpha: false });
    this.display.append(this.canvas);
    this.overlay = el('div', { class: 'rdp-overlay' });
    this.wrap = el('div', { class: 'term-wrap rdp-wrap', dataset: { id: this.id } }, this.display, this.overlay);
    this.display.addEventListener('focus', () => this.focus(false));
    this.bindInput();
    this.display.addEventListener('contextmenu', (event) => event.preventDefault());
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(this.display);
  }

  send(action, detail = {}) {
    return rdp(action, { ...detail, id: this.id, generation: this.generation });
  }

  perform(action, detail) {
    return this.send(action, detail).catch((error) => {
      if (error.status !== 404 && error.status !== 423) toast(error.message, 'err');
      return null;
    });
  }

  setStatus(next) {
    this.status = next;
    this.app.onTabStatus(this);
  }

  message(title, detail, buttons = [], busy = false) {
    this.overlay.replaceChildren(el('div', { class: 'rdp-msg' },
      busy ? el('div', { class: 'spinner', 'aria-hidden': 'true' }) : null,
      el('b', {}, title), el('span', {}, detail),
      buttons.length ? el('div', { class: 'row-actions' }, ...buttons) : null));
    this.overlay.hidden = false;
  }

  geometry() {
    const rect = this.display.getBoundingClientRect();
    const scale = window.devicePixelRatio || 1;
    const selected = this.app.active === this;
    const visible = this.status === 'connected' && selected && !document.hidden && rect.width > 8 && rect.height > 8;
    const input = visible && document.hasFocus() && !this.app.modalOpen();
    return {
      desktopScale: Math.max(100, Math.round(scale * 100)),
      width: Math.round(rect.width * scale), height: Math.round(rect.height * scale), selected, visible,
      input, keyboard: input && document.activeElement === this.display,
    };
  }

  canInput() {
    return !this.dead && !this.app.lockMode && this.geometry().input && this.remoteSize && !this.canvas.hidden;
  }

  emitInput(action, detail = {}) {
    void this.send(action, detail).catch(() => {});
  }

  bindInput() {
    this.display.addEventListener('keydown', (event) => this.key(event, true));
    this.display.addEventListener('keyup', (event) => this.key(event, false));
    this.display.addEventListener('blur', () => {
      this.releaseInput();
      queueMicrotask(() => this.fit());
    });
    this.canvas.addEventListener('pointerdown', (event) => {
      if (!this.canInput()) return;
      this.display.focus({ preventScroll: true });
      this.canvas.setPointerCapture(event.pointerId);
      this.pointer(event, 'button', { button: event.button, down: true });
    });
    this.canvas.addEventListener('pointerup', (event) => this.pointer(event, 'button', { button: event.button, down: false }));
    const moveEvent = 'onpointerrawupdate' in this.canvas ? 'pointerrawupdate' : 'pointermove';
    this.canvas.addEventListener(moveEvent, (event) => this.queueMove(event));
    this.canvas.addEventListener('pointercancel', () => this.releaseInput());
    this.canvas.addEventListener('wheel', (event) => {
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      const delta = horizontal ? event.deltaX : -event.deltaY;
      if (delta === 0) return;
      this.pointer(event, 'wheel', { delta: Math.sign(delta) * 120, horizontal });
    }, { passive: false });
  }

  queueMove(event) {
    if (!this.pointerReady()) return;
    const wait = (this.lastMoveAt ?? -Infinity) + MOVE_INTERVAL - performance.now();
    if (wait <= 0 && !this.moveTimer) {
      this.pointer(event, 'move');
      return;
    }
    this.move = event;
    if (this.moveTimer) return;
    this.moveTimer = setTimeout(() => {
      this.moveTimer = 0;
      const next = this.move;
      this.move = null;
      if (next) this.pointer(next, 'move');
    }, Math.max(0, wait));
  }

  clearMove() {
    clearTimeout(this.moveTimer);
    this.moveTimer = 0;
    this.move = null;
    this.lastPointer = null;
  }

  pointerReady() {
    return !this.dead && !this.app.lockMode && this.app.active === this && this.status === 'connected'
      && !this.canvas.hidden && !document.hidden && document.hasFocus() && !this.app.modalOpen();
  }

  key(event, down) {
    if (!this.canInput() || event.isComposing || !event.code) return;
    event.preventDefault();
    event.stopPropagation();
    const { code } = event;
    if (down && !this.keyboardSynced && !['CapsLock', 'NumLock', 'ScrollLock'].includes(code)) {
      const flags = (event.getModifierState('ScrollLock') ? 1 : 0) | (event.getModifierState('NumLock') ? 2 : 0)
        | (event.getModifierState('CapsLock') ? 4 : 0);
      this.emitInput('keyboard-sync', { flags });
      this.keyboardSynced = true;
    }
    this.emitInput('key', { code, down });
  }

  pointer(event, kind, detail = {}) {
    if (!this.pointerReady()) return;
    if (kind !== 'move') this.clearMove();
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    if (kind !== 'move') event.preventDefault();
    const { width, height } = this.canvas;
    const x = Math.max(0, Math.min(width - 1, Math.floor((event.clientX - rect.left) * width / rect.width)));
    const y = Math.max(0, Math.min(height - 1, Math.floor((event.clientY - rect.top) * height / rect.height)));
    if (kind === 'move') {
      if (this.lastPointer?.x === x && this.lastPointer.y === y) return;
      this.lastMoveAt = performance.now();
      this.lastPointer = { x, y };
    }
    window.desktop.pointer({ id: this.id, generation: this.generation, event: { kind, x, y, ...detail } });
  }

  releaseInput() {
    this.keyboardSynced = false;
    this.clearMove();
    if (!this.dead && this.status === 'connected') this.emitInput('release');
  }

  clearCanvas() {
    this.clearMove();
    this.stopAudio();
    this.canvas.hidden = true;
    this.canvas.width = this.canvas.height = 1;
    this.display.style.cursor = '';
    this.cursorCanvas.width = this.cursorCanvas.height = 1;
    this.move = null;
    this.keyboardSynced = false;
  }

  sizeCanvas() {
    const scale = window.devicePixelRatio || 1;
    this.canvas.style.width = this.canvas.width / scale + 'px';
    this.canvas.style.height = this.canvas.height / scale + 'px';
  }

  frame(event) {
    try {
      if (this.status !== 'connected' || this.app.lockMode) return;
      const { width, height, patches } = event;
      const resized = this.canvas.width !== width || this.canvas.height !== height;
      if (resized) {
        this.canvas.width = width;
        this.canvas.height = height;
        this.remoteSize = [width, height];
      }
      for (const { x, y, w, h, buffer } of patches) {
        this.context.putImageData(new ImageData(new Uint8ClampedArray(buffer), w, h), x, y);
      }
      if (resized || this.canvas.hidden) {
        this.canvas.hidden = false;
        this.sizeCanvas();
      }
    } finally { this.emitInput('ack', { serial: event.serial }); }
  }

  cursor({ kind, width, height, x, y, bitmap }) {
    if (kind !== 'bitmap') {
      this.display.style.cursor = kind === 'hidden' ? 'none' : 'default';
      return;
    }
    this.cursorCanvas.width = width;
    this.cursorCanvas.height = height;
    this.cursorCanvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(bitmap), width, height), 0, 0);
    this.display.style.cursor = `url("${this.cursorCanvas.toDataURL('image/png')}") ${x} ${y}, default`;
  }

  playAudio({ data, channels, bits, rate }) {
    if (!this.canInput() || !window.AudioContext) return;
    if (!this.audio) {
      this.audio = new AudioContext();
      this.audioTime = 0;
      void this.audio.resume().catch(() => {});
    }
    const audio = this.audio;
    const stride = bits / 8;
    const length = data.byteLength / (stride * channels);
    if (audio.state !== 'running' || this.audioTime - audio.currentTime > 0.4 || !Number.isInteger(length)
      || length < 1 || length > rate) return;
    const input = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const output = audio.createBuffer(channels, length, rate);
    for (let channel = 0; channel < channels; channel++) {
      const samples = output.getChannelData(channel);
      for (let frame = 0; frame < length; frame++) {
        const offset = (frame * channels + channel) * stride;
        samples[frame] = bits === 16 ? input.getInt16(offset, true) / 32768 : (input.getUint8(offset) - 128) / 128;
      }
    }
    const source = audio.createBufferSource();
    source.buffer = output;
    source.connect(audio.destination);
    const at = Math.max(audio.currentTime + 0.025, this.audioTime);
    source.start(at);
    this.audioTime = at + output.duration;
  }

  stopAudio() {
    const audio = this.audio;
    this.audio = null;
    if (audio) void audio.close().catch(() => {});
  }

  async startMicrophone({ captureId, rate, channels, frames }) {
    this.stopMicrophone();
    const capture = { id: captureId };
    this.microphone = capture;
    const send = (ok) => this.send('microphone-result', { captureId, ok });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (this.microphone !== capture) { stream.getTracks().forEach((track) => track.stop()); return; }
      capture.stream = stream;
      const audio = new AudioContext({ sampleRate: rate });
      capture.audio = audio;
      await audio.audioWorklet.addModule(new URL('./microphone-worklet.js', import.meta.url));
      if (this.microphone !== capture) return;
      if (!this.geometry().input) { this.stopMicrophone(); return; }
      const node = new AudioWorkletNode(audio, 'remote-microphone', {
        channelCount: channels, channelCountMode: 'explicit', processorOptions: { frames, channels },
      });
      capture.node = node;
      const source = audio.createMediaStreamSource(stream);
      source.connect(node).connect(audio.destination);
      await audio.resume();
      if (this.microphone !== capture) return;
      await send(true);
      node.port.onmessage = ({ data }) => {
        if (this.microphone !== capture || !this.geometry().input || capture.sending) return;
        capture.sending = true;
        void this.send('microphone-data', { captureId, data }).catch(() => {})
          .finally(() => { capture.sending = false; });
      };
      this.app.updateStatus();
    } catch {
      if (this.microphone !== capture) return;
      this.stopMicrophone();
      await send(false).catch(() => {});
    }
  }

  stopMicrophone() {
    const capture = this.microphone;
    if (!capture) return;
    this.microphone = null;
    capture.node?.port.close();
    capture.stream?.getTracks().forEach((track) => track.stop());
    if (capture.audio) void capture.audio.close().catch(() => {});
    this.app.updateStatus();
  }

  async connect() {
    const last = ++this.generation;
    this.lastGeometry = '';
    this.remoteSize = null;
    this.displayInfo = null;
    this.security = null;
    this.stopMicrophone();
    this.clearCanvas();
    this.recording = this.sharing = false;
    this.setStatus('connecting');
    this.message(this.title, this.conn.host + ':' + this.conn.port + tx(' bağlanıyor…'),
      [el('button', { class: 'btn', onclick: () => this.app.closeTab(this) }, tx('Vazgeç'))], true);
    try { await this.send('start', { connection: this.conn.id, geometry: this.geometry() }); }
    catch (error) { if (!this.dead && this.generation === last) this.fail(error.message); }
  }

  event(event) {
    if (this.dead || event.generation !== this.generation) return;
    if (event.type === 'connected') {
      this.remoteSize = [event.width, event.height];
      this.security = { 1: 'TLS', 2: 'NLA', 8: tx('NLA genişletilmiş') }[event.security];
      this.setStatus('connected');
      this.overlay.hidden = true;
      this.fit();
      if (this.app.active === this) this.focus();
      void this.app.reloadTree().catch(() => {});
    } else if (event.type === 'progress' && event.message && this.status === 'connecting') {
      this.overlay.querySelector('.rdp-msg span').textContent = event.message;
    } else if (event.type === 'ended') this.fail(event.message, event.error);
    else if (event.type === 'frame') this.frame(event);
    else if (event.type === 'cursor') this.cursor(event.cursor);
    else if (event.type === 'audio') this.playAudio(event);
    else if (event.type === 'audio-stop') this.stopAudio();
    else if (event.type === 'microphone-start') void this.startMicrophone(event);
    else if (event.type === 'microphone-stop') this.stopMicrophone();
    else if (event.type === 'size') {
      this.remoteSize = [event.width, event.height];
      this.app.updateStatus();
    } else if (event.type === 'resource-warning' && event.message) {
      toast(event.message, 'warn');
    } else if (event.type === 'clipboard-files-ready') {
      toast(tx('Dosya panoda. Yerel Windows masaüstüne veya Dosya Gezgini’ne yapıştırın.'), 'ok');
    } else if (event.type === 'keyboard-unavailable') {
      toast(tx('Windows sistem kısayolları yakalanamadı. Oturum menüsünden kısayol gönderebilirsiniz.'), 'warn');
    } else if (event.type === 'display-info') {
      this.displayInfo = event.info;
      if (this.app.active === this) this.app.updateStatus();
    } else if (event.type === 'trusted') {
      this.conn.cert_fingerprint = event.fingerprint;
    } else if (event.type === 'recording') {
      this.recording = event.active;
      this.app.onTabStatus(this);
      if (!event.active) toast(event.saved ? tx('Şifreli oturum kaydı saklandı.') : tx('Oturum kaydında görüntü alınamadı.'), event.saved ? 'ok' : 'warn');
    } else if (event.type === 'sharing') {
      this.sharing = event.active;
      this.app.onTabStatus(this);
    } else if (event.type === 'share-joined') toast(tx('İzleyici oturuma katıldı.'), 'ok');
    else if (event.type === 'operation') {
      toast(event.operation === 'clipboard-read' ? tx('Uzak panoda okunabilir metin yok veya pano kanalı hazır değil.')
        : tx('Uzak pano metni kabul etmedi veya pano kanalı henüz hazır değil.'), 'warn');
    } else if (event.type === 'operation-ok') {
      toast(tx('Pano hazır. Uzak oturumda Ctrl+V ile yapıştırın.'), 'ok');
    } else if (event.type === 'clipboard-text-ready') toast(tx('Metin yerel panoya kopyalandı.'), 'ok');
  }

  fail(message, error = true) {
    this.recording = this.sharing = false;
    this.clearCanvas();
    this.remoteSize = null;
    this.displayInfo = null;
    this.stopMicrophone();
    this.security = null;
    this.setStatus('disconnected');
    this.message(error ? tx('Bağlantı kurulamadı') : tx('Oturum kapandı'), message, [
      el('button', { class: 'btn primary', onclick: () => this.reconnect() }, tx('Yeniden bağlan')),
      el('button', { class: 'btn', onclick: () => this.app.editConnection(this.conn.id) }, tx('Özellikler…')),
      el('button', { class: 'btn', onclick: () => this.app.closeTab(this) }, tx('Sekmeyi kapat')),
    ]);
  }

  fit() {
    if (this.dead || !this.generation || this.status === 'disconnected') return;
    this.sizeCanvas();
    const geometry = this.geometry();
    if (!geometry.input) this.clearMove();
    if (!geometry.visible) this.stopAudio();
    if (!geometry.input) this.stopMicrophone();
    const signature = JSON.stringify(geometry);
    if (signature === this.lastGeometry) return;
    this.lastGeometry = signature;
    void this.send('view', { geometry }).catch(() => {});
  }

  copyDisplayInfo() {
    if (!this.displayInfo) return;
    const view = this.geometry();
    void copyText(JSON.stringify({ appVersion: this.app.version, viewport: [view.width, view.height],
      dpi: view.desktopScale, ...this.displayInfo }, null, 2));
  }

  focus(mark = true) {
    if (this.app.active !== this || this.app.modalOpen()) return;
    if (mark && document.activeElement !== this.display) {
      this.display.focus({ preventScroll: true });
      return;
    }
    this.fit();
  }

  sendKeys(keys) { this.fit(); void this.perform('keys', { keys }); }
  sendCtrlAltDel() { this.sendKeys([0xffe3, 0xffe9, 0xffff]); }
  sendClipboard(text) { this.fit(); void this.perform('clipboard', { text }); }
  readClipboard() { this.fit(); void this.perform('clipboard-read'); }
  reconnect() { if (!this.app.lockMode) void this.connect(); }
  disconnect() { void this.perform('close'); }

  destroy() {
    this.dead = true;
    this.stopMicrophone();
    this.resize.disconnect();
    this.clearCanvas();
    this.disconnect();
    this.wrap.remove();
  }
}
