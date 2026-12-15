import { language } from '../../renderer/static/js/language.js';
import { spawn } from 'node:child_process';
import { MessageChannel } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { concat, le32 } from './wire.mjs';

const MAX_MESSAGE = 66560 + 4096;
const MAX_PENDING = 32;

export function startWindowsBridge(resource, name, allowed, onFailure, maxMessage = MAX_MESSAGE, graceful = false, args = []) {
  const executable = process.resourcesPath && !process.defaultApp
    ? path.join(process.resourcesPath, resource, name)
    : fileURLToPath(new URL('../../native/out/' + name, import.meta.url));
  const child = spawn(executable, args, { env: { ...process.env, RSM_UI_LANGUAGE: language }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const { port1, port2 } = new MessageChannel();
  let pending = Buffer.alloc(0);
  let closed = false;
  const done = new Promise((resolve) => child.once('close', resolve));
  function close() {
    if (closed) return done;
    closed = true;
    port1.close();
    child.stdout.destroy();
    if (graceful) {
      child.stdin.end();
      const deadline = setTimeout(() => child.kill(), 1500);
      deadline.unref();
      void done.then(() => clearTimeout(deadline));
    } else {
      child.stdin.destroy();
      child.kill();
    }
    pending.fill(0);
    return done;
  }
  function fail() {
    if (!closed && allowed()) onFailure();
    close();
  }
  child.once('error', fail);
  child.once('exit', fail);
  child.stdin.on('error', fail);
  child.stdout.on('error', fail);
  port1.on('close', close);
  port1.on('message', ({ id, operation, data }) => {
    if (closed || !allowed()) { close(); return; }
    if (!Number.isInteger(id) || !Number.isInteger(operation) || !(data instanceof Uint8Array)
        || data.length > maxMessage - 8 || child.stdin.writableLength > MAX_PENDING * maxMessage) {
      fail();
      return;
    }
    const frame = concat(le32(data.length + 8, id, operation), data);
    data.fill(0);
    child.stdin.write(frame, () => frame.fill(0));
  });
  child.stdout.on('data', (chunk) => {
    if (closed || !allowed()) { chunk.fill(0); close(); return; }
    const bytes = concat(pending, chunk);
    pending.fill(0);
    chunk.fill(0);
    let offset = 0;
    try {
      while (bytes.length - offset >= 4) {
        const length = bytes.readUInt32LE(offset);
        if (length < 8 || length > maxMessage) { fail(); return; }
        if (bytes.length - offset - 4 < length) break;
        const id = bytes.readUInt32LE(offset + 4);
        const data = Uint8Array.from(bytes.subarray(offset + 8, offset + 4 + length));
        port1.postMessage({ id, data }, [data.buffer]);
        offset += length + 4;
      }
      pending = Buffer.from(bytes.subarray(offset));
    } finally { bytes.fill(0); }
  });
  return { port: port2, close };
}

export function startPcscBridge(allowed, onFailure) {
  return startWindowsBridge('smartcard', 'RsmSmartcard.exe', allowed, onFailure);
}

export class PcscClient {
  constructor(port) {
    this.port = port;
    this.nextId = 0;
    this.pending = new Map();
    port.on('message', ({ id, data }) => {
      const resolve = this.pending.get(id);
      if (resolve) {
        this.pending.delete(id);
        resolve(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
      } else data.fill(0);
    });
    port.on('close', () => this.finish());
  }

  call(operation, payload) {
    try {
      if (this.closed || this.pending.size >= MAX_PENDING) return Promise.resolve(le32(0x80100031));
      const id = ++this.nextId;
      const data = Uint8Array.from(payload);
      const result = new Promise((resolve) => this.pending.set(id, resolve));
      this.port.postMessage({ id, operation, data }, [data.buffer]);
      return result;
    } finally { payload.fill(0); }
  }

  finish() {
    this.closed = true;
    for (const resolve of this.pending.values()) resolve(le32(0x8010001d));
    this.pending.clear();
    this.port.close();
  }
}

