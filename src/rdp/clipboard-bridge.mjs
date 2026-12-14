import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILE_CHUNK, MAX_FILE_GROUP } from './file-clipboard.mjs';

export function startClipboardBridge(descriptors, read, ready, failure) {
  if (!(descriptors instanceof Uint8Array) || descriptors.length < 4 || descriptors.length > MAX_FILE_GROUP) return null;
  const exe = process.resourcesPath && fileURLToPath(import.meta.url).includes('app.asar')
    ? path.join(process.resourcesPath, 'clipboard', 'RsmClipboard.exe')
    : fileURLToPath(new URL('../../native/out/RsmClipboard.exe', import.meta.url));
  const child = spawn(exe, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let stopped = false;
  let started = false;
  let buffer = Buffer.alloc(0);
  let killTimer;
  const exited = new Promise((resolve) => child.once('close', resolve));
  const close = () => {
    if (!stopped) {
      stopped = true;
      child.stdin.end();
      killTimer = setTimeout(() => child.kill(), 1500);
      killTimer.unref();
      void exited.then(() => clearTimeout(killTimer));
    }
    return exited;
  };
  const failed = () => {
    if (stopped) return;
    void close();
    failure();
  };
  const reply = (id, data) => {
    if (stopped) return;
    const length = data instanceof Uint8Array && data.length <= FILE_CHUNK ? data.length : -1;
    const packet = Buffer.allocUnsafe(8 + Math.max(0, length));
    packet.writeUInt32LE(id, 0);
    packet.writeInt32LE(length, 4);
    if (length > 0) packet.set(data, 8);
    child.stdin.write(packet, () => packet.fill(0));
  };
  child.once('error', failed);
  child.once('exit', failed);
  child.stdin.on('error', failed);
  child.stdout.on('data', (data) => {
    if (stopped) return;
    buffer = Buffer.concat([buffer, data]);
    while (buffer.length >= 20 && !stopped) {
      const requestId = buffer.readUInt32LE(0);
      const index = buffer.readUInt32LE(4);
      const offset = Number(buffer.readBigInt64LE(8));
      const length = buffer.readInt32LE(16);
      buffer = buffer.subarray(20);
      if (!requestId && !started) {
        started = true;
        ready();
      } else if (started && requestId && Number.isSafeInteger(offset) && offset >= 0
          && (length === -1 || (length > 0 && length <= FILE_CHUNK))) {
        read({ requestId, index, offset, length });
      } else failed();
    }
  });
  const header = Buffer.alloc(4);
  header.writeUInt32LE(descriptors.length);
  child.stdin.write(header);
  child.stdin.write(descriptors);
  return { close, reply };
}
