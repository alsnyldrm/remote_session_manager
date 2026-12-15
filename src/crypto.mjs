import { tx } from '../renderer/static/js/language.js';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import nacl from 'tweetnacl';

const MAGIC = Buffer.from('RSM\x01');
const EMPTY = Buffer.alloc(0);
export const ARGON = Object.freeze({ memorySize: 256 * 1024, iterations: 4, parallelism: 2, hashLength: 32 });
const CHACHA = 'chacha20-poly1305';
const AES = 'aes-256-gcm';

function subkey(root, label, context) {
  return Buffer.from(hkdfSync('sha512', root, EMPTY, Buffer.from(JSON.stringify(['rsm-v1', label, context])), 32));
}

function encryptAes(key, message, aad) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(AES, key, iv, { authTagLength: 16 });
  cipher.setAAD(aad);
  return Buffer.concat([iv, cipher.update(message), cipher.final(), cipher.getAuthTag()]);
}

function decryptAes(key, message, aad) {
  if (message.length < 28) throw new Error(tx('Şifreli veri eksik.'));
  const decipher = createDecipheriv(AES, key, message.subarray(0, 12), { authTagLength: 16 });
  decipher.setAuthTag(message.subarray(-16));
  decipher.setAAD(aad);
  const plain = decipher.update(message.subarray(12, -16));
  try { return Buffer.concat([plain, decipher.final()]); }
  finally { plain.fill(0); }
}

export function seal(root, context, message) {
  const aad = Buffer.concat([MAGIC, Buffer.from(context, 'utf8')]);
  const salsa = subkey(root, 'xsalsa20-poly1305', context);
  const chacha = subkey(root, CHACHA, context);
  const aes = subkey(root, AES, context);
  const nonce = randomBytes(nacl.secretbox.nonceLength);
  try {
    const inner = nacl.secretbox(message, nonce, salsa);
    const chachaNonce = randomBytes(12);
    const sealed = chacha20poly1305(chacha, chachaNonce, aad).encrypt(Buffer.concat([nonce, inner]));
    return Buffer.concat([MAGIC, encryptAes(aes, Buffer.concat([chachaNonce, sealed]), aad)]);
  } finally {
    salsa.fill(0);
    chacha.fill(0);
    aes.fill(0);
  }
}

export function open(root, context, envelope) {
  if (envelope.length < 100 || !envelope.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error(tx('Şifreli dosya biçimi geçersiz.'));
  }
  const aad = Buffer.concat([MAGIC, Buffer.from(context, 'utf8')]);
  const salsa = subkey(root, 'xsalsa20-poly1305', context);
  const chacha = subkey(root, CHACHA, context);
  const aes = subkey(root, AES, context);
  try {
    const middle = decryptAes(aes, envelope.subarray(MAGIC.length), aad);
    const inner = chacha20poly1305(chacha, middle.subarray(0, 12), aad).decrypt(middle.subarray(12));
    const nonceSize = nacl.secretbox.nonceLength;
    const clear = nacl.secretbox.open(inner.subarray(nonceSize), inner.subarray(0, nonceSize), salsa);
    if (clear === null) throw new Error(tx('Şifreli veri doğrulanamadı.'));
    const result = Buffer.from(clear);
    clear.fill(0);
    return result;
  } finally {
    salsa.fill(0);
    chacha.fill(0);
    aes.fill(0);
  }
}

export function sealText(key, context, value) {
  const bytes = Buffer.from(value, 'utf8');
  try { return seal(key, context, bytes).toString('base64'); }
  finally { bytes.fill(0); }
}

export function openText(key, context, value) {
  const bytes = open(key, context, Buffer.from(value, 'base64'));
  try { return bytes.toString('utf8'); }
  finally { bytes.fill(0); }
}

export function checkVaultPassword(password, setup = false) {
  return typeof password === 'string' && password.length <= 512
    && (setup ? password.trim().length >= 12 : password.length > 0);
}

export function lockDelay(failures) {
  return failures < 5 ? 0 : Math.min(24 * 60 * 60_000, 2 ** Math.min(20, failures - 4) * 60_000);
}

function argon2(bytes, salt) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./kdf-worker.mjs', import.meta.url), {
      workerData: { password: bytes, salt, params: ARGON },
    });
    worker.once('message', (result) => {
      if (result) {
        const digest = Buffer.from(result);
        result.fill(0);
        resolve(digest);
      } else reject(new Error(tx('Anahtar türetilemedi.')));
    });
    worker.once('error', () => reject(new Error(tx('Anahtar türetilemedi.'))));
    worker.once('exit', (code) => { if (code !== 0) reject(new Error(tx('Anahtar işlemi sonlandı.'))); });
  });
}

export async function configPasswordKey(password, salt) {
  const bytes = Buffer.from(password, 'utf8');
  try { return await argon2(bytes, salt); }
  finally { bytes.fill(0); }
}
