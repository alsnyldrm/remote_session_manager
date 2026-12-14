import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export class KeyboardCapture {
  constructor(window, deliver, unavailable) {
    Object.assign(this, { window, deliver, unavailable });
    this.sequence = 0;
  }

  activate(row) {
    if (this.row === row || this.failed) return;
    this.row = row;
    this.sequence = (this.sequence + 1) >>> 0;
    if (!this.child && !row) return;
    if (!this.child) this.start();
    const packet = Buffer.alloc(12);
    packet.writeUInt32LE(this.sequence);
    if (row) packet.writeBigUInt64LE(this.window.getNativeWindowHandle().readBigUInt64LE(), 4);
    this.child.stdin.write(packet);
  }

  start() {
    const executable = process.resourcesPath && !process.defaultApp
      ? path.join(process.resourcesPath, 'keyboard', 'RsmKeyboard.exe')
      : fileURLToPath(new URL('../../native/out/RsmKeyboard.exe', import.meta.url));
    const child = spawn(executable, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.child = child;
    const fail = () => {
      if (this.child !== child) return;
      this.failed = true;
      const row = this.row;
      this.close();
      if (row) this.unavailable(row);
    };
    child.on('error', fail);
    child.on('exit', fail);
    child.stdin.on('error', fail);
    let pending = Buffer.alloc(0);
    child.stdout.on('data', (chunk) => {
      const data = Buffer.concat([pending, chunk]);
      pending.fill(0);
      chunk.fill(0);
      let offset = 0;
      for (; offset + 8 <= data.length; offset += 8) {
        if (this.child !== child || !this.row || data.readUInt32LE(offset) !== this.sequence) continue;
        const scan = data.readUInt16LE(offset + 4);
        const down = data[offset + 6];
        const flags = data[offset + 7];
        if (scan === 0 && flags <= 7) this.deliver(this.row, { kind: 'keyboard-sync', flags });
        else if ((scan === 0x200 || ((scan & ~0x17f) === 0 && (scan & 0x7f) !== 0)) && down <= 1) {
          this.deliver(this.row, { kind: 'scan', scan, down: down === 1 });
        }
      }
      pending = Buffer.from(data.subarray(offset));
      data.fill(0);
    });
    child.stdout.on('close', () => pending.fill(0));
  }

  close() {
    const child = this.child;
    this.child = this.row = null;
    child?.stdin.destroy();
    child?.kill();
  }
}
