import { bytes, concat, le16, le32 } from './wire.mjs';

const SCANCODES = new Map(Object.entries({
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07,
  Digit7: 0x08, Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b, Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e, Tab: 0x0f,
  KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16, KeyI: 0x17, KeyO: 0x18,
  KeyP: 0x19, BracketLeft: 0x1a, BracketRight: 0x1b, Enter: 0x1c, ControlLeft: 0x1d, KeyA: 0x1e, KeyS: 0x1f,
  KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23, KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26, Semicolon: 0x27,
  Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2a, Backslash: 0x2b, KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e,
  KeyV: 0x2f, KeyB: 0x30, KeyN: 0x31, KeyM: 0x32, Comma: 0x33, Period: 0x34, Slash: 0x35,
  ShiftRight: 0x36, NumpadMultiply: 0x37, AltLeft: 0x38, Space: 0x39, CapsLock: 0x3a,
  F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e, F5: 0x3f, F6: 0x40, F7: 0x41, F8: 0x42, F9: 0x43,
  F10: 0x44, NumLock: 0x45, ScrollLock: 0x46, Numpad7: 0x47, Numpad8: 0x48, Numpad9: 0x49,
  NumpadSubtract: 0x4a, Numpad4: 0x4b, Numpad5: 0x4c, Numpad6: 0x4d, NumpadAdd: 0x4e,
  Numpad1: 0x4f, Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53,
  IntlBackslash: 0x56, F11: 0x57, F12: 0x58, IntlRo: 0x73, IntlYen: 0x7d,
  ControlRight: 0x11d, AltRight: 0x138, MetaLeft: 0x15b, MetaRight: 0x15c, ContextMenu: 0x15d,
  NumpadEnter: 0x11c, NumpadDivide: 0x135, PrintScreen: 0x137, Insert: 0x152, Delete: 0x153,
  Home: 0x147, End: 0x14f, PageUp: 0x149, PageDown: 0x151, ArrowUp: 0x148, ArrowDown: 0x150,
  ArrowLeft: 0x14b, ArrowRight: 0x14d,
}));
const SHORTCUTS = new Map([
  [0xffe3, 'ControlLeft'], [0xffe9, 'AltLeft'], [0xffff, 'Delete'], [0xff57, 'End'], [0xffe1, 'ShiftLeft'],
  [0xffeb, 'MetaLeft'], [0xff1b, 'Escape'], [0xff09, 'Tab'], [0x72, 'KeyR'], [0x65, 'KeyE'],
  [0x6c, 'KeyL'], [0xffc1, 'F4'], [0xff61, 'PrintScreen'],
]);
const BUTTONS = [0x1000, 0x4000, 0x2000, 1, 2];
const event = (type, flags, first = 0, second = 0) => concat(le32(0), le16(type, flags, first, second));
const keyboard = (scan, down, held) => event(4, (scan & 0x300) | (down ? 0 : 0x8000) | (held ? 0x4000 : 0), scan & 255);
const mouse = (type, flags, x, y) => event(type, flags, x, y);

export function fastPointerPacket(type, flags, x, y) {
  return concat(bytes(0x04, 9, type === 0x8002 ? 0x40 : 0x20), le16(flags, x, y));
}

export function keyboardCode(code) { return code === 'Pause' || SCANCODES.has(code); }
export function shortcutKeys(keys) { return keys.every((key) => SHORTCUTS.has(key)); }

export class RemoteInput {
  constructor(send, sendPointer) {
    this.send = send;
    this.sendPointer = sendPointer;
    this.keys = new Set();
    this.buttons = new Set();
    this.x = this.y = 0;
  }

  write(events) {
    if (events.length) this.send(concat(le16(events.length, 0), ...events));
  }

  key(code, down) {
    const scan = code === 'Pause' ? 0x200 : SCANCODES.get(code);
    if (scan !== undefined) this.scan(scan, down);
  }

  scan(scan, down) {
    if (scan === 0x200) {
      if (down) this.write([keyboard(0x21d, true, false), keyboard(0x45, true, false),
        keyboard(0x21d, false, true), keyboard(0x45, false, true)]);
      return;
    }
    const held = this.keys.has(scan);
    if (!down && !held) return;
    // Windows reserves the local secure-attention sequence. Ctrl+Alt+End
    // requests it on the remote desktop using the RDP input stream.
    if (down && scan === 0x14f && (this.keys.has(0x1d) || this.keys.has(0x11d)) && this.keys.has(0x38)) {
      this.shortcut([0xffe3, 0xffe9, 0xffff]);
      return;
    }
    if (down) this.keys.add(scan);
    else this.keys.delete(scan);
    this.write([keyboard(scan, down, held)]);
  }

  shortcut(keys) {
    this.release();
    const scans = keys.map((key) => SCANCODES.get(SHORTCUTS.get(key)));
    this.write([...scans.map((scan) => keyboard(scan, true, false)), ...scans.reverse().map((scan) => keyboard(scan, false, true))]);
  }

  pointer(input, size) {
    const { kind, x, y, button, down } = input;
    this.x = Math.max(0, Math.min(size.width - 1, x));
    this.y = Math.max(0, Math.min(size.height - 1, y));
    if (kind === 'move') this.sendMouse(0x8001, 0x0800);
    else if (kind === 'wheel') {
      const rotation = input.delta & 0x1ff;
      this.sendMouse(0x8001, (input.horizontal ? 0x0400 : 0x0200) | rotation);
    } else {
      if (!down && !this.buttons.has(button)) return;
      if (down) this.buttons.add(button);
      else this.buttons.delete(button);
      this.sendMouse(button >= 3 ? 0x8002 : 0x8001, BUTTONS[button] | (down ? 0x8000 : 0));
    }
  }

  sendMouse(type, flags) {
    if (!this.sendPointer?.(type, flags, this.x, this.y)) this.write([mouse(type, flags, this.x, this.y)]);
  }

  sync(flags) { this.write([event(0, 0, flags)]); }

  release() {
    this.write([
      ...Array.from(this.keys, (scan) => keyboard(scan, false, true)),
      ...Array.from(this.buttons, (button) => mouse(button >= 3 ? 0x8002 : 0x8001, BUTTONS[button], this.x, this.y)),
    ]);
    this.keys.clear();
    this.buttons.clear();
  }

  reset() { this.keys.clear(); this.buttons.clear(); }
}
