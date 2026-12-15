import { tx } from '../renderer/static/js/language.js';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import tls from 'node:tls';
import selfsigned from 'selfsigned';
import { requireValue, UserError } from './errors.mjs';

const LABEL = 'rsm-peer';
const TLS_VERSION = 'TLSv1.3';
const TOKEN_BYTES = 32;
const MAX_FRAME = 1024 * 1024;
const LIFETIME = 10 * 60_000;

function privateAddress(ip) {
  if (isIP(ip) !== 4) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 169 && b === 254) || a === 127;
}

export function localEndpoints() {
  return [...new Set(Object.values(networkInterfaces()).flat()
    .filter((item) => item && !item.internal && privateAddress(item.address)).map((item) => item.address))];
}

export async function servePeer(address, hooks = {}) {
  requireValue(privateAddress(address) && (address === '127.0.0.1' || localEndpoints().includes(address)),
    tx('Bir yerel ağ adresi seçin.'));
  const expires = Date.now() + LIFETIME;
  const pem = await selfsigned.generate([{ name: 'commonName', value: LABEL }], {
    notBeforeDate: new Date(Date.now() - 60_000), notAfterDate: new Date(expires + 60_000),
    keySize: 2048, algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: true },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, keyCertSign: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [{ type: 2, value: LABEL }] },
    ],
  });
  const key = randomBytes(TOKEN_BYTES);
  let accepted = false;
  let viewer = null;
  let terminated = false;
  const sockets = new Set();
  const server = tls.createServer({ key: pem.private, cert: pem.cert, minVersion: TLS_VERSION, handshakeTimeout: 8000 }, (socket) => {
    sockets.add(socket);
    socket.setTimeout(6000, () => socket.destroy());
    let received = Buffer.alloc(0);
    const verify = (chunk) => {
      if (received.length + chunk.length > TOKEN_BYTES) { socket.destroy(); return; }
      received = Buffer.concat([received, chunk]);
      if (received.length !== TOKEN_BYTES) return;
      if (accepted || Date.now() > expires || !timingSafeEqual(received, key)) { socket.destroy(); return; }
      received.fill(0);
      key.fill(0);
      accepted = true;
      viewer = socket;
      socket.removeListener('data', verify);
      socket.on('data', () => socket.destroy());
      socket.setTimeout(0);
      socket.write(Buffer.from([1]));
      hooks.join?.();
    };
    socket.on('data', verify);
    socket.on('error', () => {});
    socket.on('close', () => {
      sockets.delete(socket);
      if (viewer === socket) {
        viewer = null;
        close();
      }
    });
  });
  server.maxConnections = 4;
  server.on('tlsClientError', () => {});
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: address, port: 0 }, () => {
      server.removeListener('error', reject);
      resolve();
    });
  }).catch(() => { throw new UserError(502, tx('Yerel izleme bağlantısı açılamadı.')); });
  server.on('error', () => close());
  const expiry = setTimeout(() => { if (!accepted) close(); }, LIFETIME);
  expiry.unref();
  const code = Buffer.from(JSON.stringify({ v: 1, address, port: server.address().port, token: key.toString('base64url'),
    cert: pem.cert, expires }), 'utf8').toString('base64url');
  function close() {
    if (terminated) return;
    terminated = true;
    clearTimeout(expiry);
    key.fill(0);
    for (const socket of sockets) socket.destroy();
    server.close();
    hooks.end?.();
  }
  return {
    code, address, expires, close,
    push(jpeg) {
      if (!viewer || viewer.writableLength > MAX_FRAME || jpeg.length > MAX_FRAME) return;
      const head = Buffer.alloc(4);
      head.writeUInt32BE(jpeg.length);
      viewer.cork();
      viewer.write(head);
      viewer.write(jpeg);
      viewer.uncork();
    },
  };
}

export async function viewPeer(code, hooks = {}) {
  requireValue(typeof code === 'string' && code.length < 6000 && /^[A-Za-z0-9_-]+$/.test(code), tx('İzleme daveti geçersiz.'));
  let details;
  try { details = JSON.parse(Buffer.from(code, 'base64url').toString('utf8')); }
  catch { throw new UserError(400, tx('İzleme daveti geçersiz.')); }
  requireValue(details && details.v === 1 && privateAddress(details.address) && Number.isInteger(details.port)
    && details.port > 1023 && details.port <= 65535 && typeof details.token === 'string'
    && /^[A-Za-z0-9_-]{43}$/.test(details.token) && typeof details.cert === 'string'
    && details.cert.startsWith('-----BEGIN CERTIFICATE-----') && Number.isSafeInteger(details.expires)
    && details.expires > Date.now(), tx('İzleme daveti geçersiz veya süresi dolmuş.'));

  return new Promise((resolve, reject) => {
    let accepted = false;
    let ended = false;
    let buffer = Buffer.alloc(0);
    const socket = tls.connect({ host: details.address, port: details.port, ca: details.cert, servername: LABEL,
      rejectUnauthorized: true, minVersion: TLS_VERSION });
    const fail = () => {
      if (ended) return;
      ended = true;
      socket.destroy();
      if (accepted) hooks.end?.();
      else reject(new UserError(502, tx('İzleme oturumuna bağlanılamadı. Daveti ve ağ erişimini kontrol edin.')));
    };
    socket.setTimeout(10000, fail);
    socket.once('secureConnect', () => {
      const token = Buffer.from(details.token, 'base64url');
      details.token = '';
      socket.write(token, () => token.fill(0));
    });
    socket.on('error', fail);
    socket.on('close', fail);
    socket.on('data', (chunk) => {
      if (buffer.length + chunk.length > MAX_FRAME + 65536) { fail(); return; }
      buffer = Buffer.concat([buffer, chunk]);
      if (!accepted) {
        if (buffer[0] !== 1) { fail(); return; }
        buffer = buffer.subarray(1);
        accepted = true;
        socket.setTimeout(0);
        resolve({ close: fail });
      }
      while (buffer.length >= 4) {
        const length = buffer.readUInt32BE();
        if (length < 4 || length > MAX_FRAME) { fail(); return; }
        if (buffer.length < 4 + length) break;
        const jpeg = buffer.subarray(4, 4 + length);
        if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) { fail(); return; }
        hooks.frame?.(jpeg);
        buffer = buffer.subarray(4 + length);
      }
    });
  });
}
