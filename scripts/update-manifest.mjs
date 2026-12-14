
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import path from 'node:path';
import pkg from '../package.json' with { type: 'json' };
import { atomicWrite, readBounded } from '../src/store.mjs';
import { githubRepository, installerName, releaseInfo } from '../src/updates.mjs';
import { UPDATE_CHANNEL } from '../src/update-channel.mjs';

function passphrase() {
  if (!process.stdin.isTTY) throw new Error('Parolalı özel anahtarı bir terminalden açın.');
  process.stderr.write('Yayın özel anahtarının şifresi: ');
  const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const prompt = createInterface({ input: process.stdin, output: silent, terminal: true });
  return new Promise((resolve, reject) => {
    prompt.once('close', () => reject(new Error('İmzalama iptal edildi.')));
    prompt.once('SIGINT', () => prompt.close());
    prompt.question('', (answer) => {
      resolve(answer);
      prompt.close();
    });
  }).finally(() => process.stderr.write('\n'));
}

async function main() {
  const [installer, repo, keyFile, notesFile] = process.argv.slice(2);
  const filename = installerName(pkg.version);
  if (!installer || path.basename(installer) !== filename || !repo || !keyFile) {
    throw new Error('Kullanım: npm run update:manifest -- <kurucu> <SAHİP/DEPO> <özel anahtar dosyası veya -> [sürüm notları JSON]');
  }
  const repository = githubRepository(repo);
  const info = await stat(installer);
  if (!info.isFile()) throw new Error('Kurucu dosyası bulunamadı.');
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(installer)) { size += chunk.length; hash.update(chunk); }
  if (size !== info.size) throw new Error('Kurucu okunurken değişti.');
  const release = { format: 1, repository, version: pkg.version, platform: 'win32', arch: 'x64',
    installer: { name: filename, size, sha256: hash.digest('hex') } };
  if (notesFile) release.changes = JSON.parse((await readBounded(notesFile, 16 * 1024)).toString('utf8'));
  releaseInfo(release, repository);
  const payload = Buffer.from(JSON.stringify(release));
  let key;
  if (keyFile === '-') {
    const encoded = process.env.RSM_UPDATE_SIGNING_KEY;
    if (!encoded) throw new Error('GitHub Actions yayın imzalama anahtarı bulunamadı.');
    delete process.env.RSM_UPDATE_SIGNING_KEY;
    const bytes = Buffer.from(encoded, 'base64');
    try {
      key = createPrivateKey({ key: bytes, format: 'der', type: 'pkcs8' });
    } finally { bytes.fill(0); }
    const publicKey = createPublicKey(key).export({ type: 'spki', format: 'pem' });
    if (publicKey !== UPDATE_CHANNEL.publicKey || repository !== UPDATE_CHANNEL.repository) {
      throw new Error('Yayın anahtarı veya depo uygulamanın güncelleme kanalıyla eşleşmiyor.');
    }
  } else {
    const bytes = await readBounded(keyFile, 32 * 1024);
    try {
      const phrase = bytes.includes(Buffer.from('BEGIN ENCRYPTED PRIVATE KEY')) ? await passphrase() : undefined;
      key = createPrivateKey({ key: bytes, passphrase: phrase });
    } finally { bytes.fill(0); }
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('İmza için Ed25519 özel anahtarı gerekli.');
  const manifest = { payload: payload.toString('base64'), signature: sign(null, payload, key).toString('base64') };
  const file = path.join(path.dirname(installer), 'manifest.json');
  await atomicWrite(file, JSON.stringify(manifest, null, 2) + '\n');
  process.stdout.write(file + '\n');
}

main().catch((error) => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });

