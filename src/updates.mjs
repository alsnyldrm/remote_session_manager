import { tx } from '../renderer/static/js/language.js';
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { requireValue, UserError } from './errors.mjs';
import { UpdateAccess } from './update-access.mjs';
import { UPDATE_CHANNEL } from './update-channel.mjs';

const GITHUB = 'https://github.com';
const GITHUB_API = 'https://api.github.com';
const GITHUB_API_VERSION = '2026-03-10';
const ASSET_HOSTS = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com']);
const RELEASE_LIMIT = 2 * 1024 * 1024;
const MANIFEST_LIMIT = 128 * 1024;
const INSTALLER_LIMIT = 512 * 1024 * 1024;
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const NSIS_HEADER = Buffer.concat([Buffer.from('efbeadde', 'hex'), Buffer.from('NullsoftInst')]);
const PRODUCT_NAME = 'Remote Session Manager';

export function githubRepository(value) {
  requireValue(typeof value === 'string' && value.length < 240, tx('GitHub deposunu SAHİP/DEPO olarak girin.'));
  const repo = value.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '');
  const [owner, name] = repo.split('/');
  requireValue(/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9._-]{1,100}$/i.test(repo)
    && name !== '.' && name !== '..', tx('GitHub deposunu SAHİP/DEPO olarak girin.'));
  return owner + '/' + name;
}

function updateChannel(input) {
  const repository = githubRepository(input?.repository);
  const pem = input.publicKey;
  requireValue(typeof pem === 'string' && pem.length < 1024
    && /^-----BEGIN PUBLIC KEY-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/.test(pem.trim()),
  tx('Ed25519 ortak anahtarını PUBLIC KEY satırlarıyla birlikte girin.'));
  let key;
  try { key = createPublicKey(pem.trim()); }
  catch { throw new UserError(400, tx('Ed25519 ortak anahtarı okunamadı.')); }
  requireValue(key.asymmetricKeyType === 'ed25519', tx('Ed25519 ortak anahtarı gerekli.'));
  return { repository, key, private: input.private === true };
}

function json(bytes, message) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new UserError(400, message); }
}

export const installerName = (version) => 'Remote-Session-Manager-' + version + '-win-x64.exe';

export function releaseInfo(release, repository) {
  requireValue(release?.format === 1 && typeof release.version === 'string' && VERSION.test(release.version)
    && release.platform === 'win32' && release.arch === 'x64'
    && typeof release.repository === 'string' && release.repository.toLowerCase() === repository.toLowerCase(),
  tx('Güncelleme bildiriminin sürümü, hedefi veya GitHub deposu geçersiz.'));
  const filename = installerName(release.version);
  const asset = release.installer;
  requireValue(asset?.name === filename && typeof asset.sha256 === 'string' && /^[a-f0-9]{64}$/.test(asset.sha256)
    && Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= INSTALLER_LIMIT,
  tx('Kurulum dosyasının adı, boyutu veya özeti geçersiz.'));
  const changes = release.changes ?? [];
  requireValue(Array.isArray(changes) && changes.length <= 10
    && changes.every((line) => typeof line === 'string' && line.trim() && line.length <= 300 && !/[\x00-\x1f\x7f]/.test(line)),
  tx('İmzalı sürüm notları geçersiz.'));
  return { version: release.version, size: asset.size, sha256: asset.sha256, changes,
    url: new URL(repository + '/releases/download/v' + release.version + '/' + filename, GITHUB + '/') };
}

function base64(value) {
  requireValue(typeof value === 'string' && value.length > 0 && value.length % 4 === 0
    && /^[a-z0-9+/]+={0,2}$/i.test(value), tx('Güncelleme imza biçimi geçersiz.'));
  return Buffer.from(value, 'base64');
}

function verifiedRelease(bytes, { key, repository }) {
  const envelope = json(bytes, tx('Güncelleme bildirimi okunamadı.'));
  const payload = base64(envelope?.payload);
  const signature = base64(envelope?.signature);
  requireValue(signature.length === 64 && verify(null, payload, key, signature), tx('Güncelleme bildiriminin imzası doğrulanamadı.'));
  return releaseInfo(json(payload, tx('İmzalı güncelleme bildirimi okunamadı.')), repository);
}

function newerVersion(version, current) {
  requireValue(VERSION.test(current), tx('Kurulu sürüm bilgisi geçersiz.'));
  const next = version.split('.').map(Number), existing = current.split('.').map(Number);
  for (const [index, part] of next.entries()) if (part !== existing[index]) return part > existing[index];
  return false;
}

function sendRequest(url, { signal, headers }) {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, { minVersion: 'TLSv1.3', rejectUnauthorized: true, signal, agent: false, headers }, resolve);
    req.once('error', reject);
    req.end();
  });
}

export async function requestGithub(url, { repository, accessToken, accept = 'application/octet-stream', canBeMissing = false, signal }, send = sendRequest) {
  const releases = '/' + repository.toLowerCase() + '/releases/';
  const apiReleases = '/repos' + releases;
  for (let n = 0; n < 5; n++) {
    const pathname = url.pathname.toLowerCase();
    const list = url.origin === GITHUB_API && !url.search && pathname === apiReleases.slice(0, -1);
    const api = list || url.origin === GITHUB_API && !url.search && pathname.startsWith(apiReleases)
      && /^(?:latest|assets\/[1-9]\d{0,15})$/.test(pathname.slice(apiReleases.length));
    requireValue(url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.port
      && ((list || (api && accessToken)) || (url.origin === GITHUB && pathname.startsWith(releases) && !url.search)
        || ASSET_HOSTS.has(url.hostname)), tx('Güncelleme adresi GitHub yayın kanalıyla eşleşmiyor.'));
    const headers = { accept, 'user-agent': PRODUCT_NAME };
    if (api) {
      if (accessToken) headers.authorization = 'Bearer ' + accessToken;
      headers['x-github-api-version'] = GITHUB_API_VERSION;
    }
    const response = await send(url, { signal, headers });
    const code = response.statusCode;
    if (code === 200) return response;
    response.destroy();
    if (canBeMissing && (code === 404 || code === 204)) return null;
    if ([301, 302, 303, 307, 308].includes(code) && typeof response.headers.location === 'string') {
      url = new URL(response.headers.location, url);
      continue;
    }
    if (api && code === 401) throw new UserError(401, tx('GitHub erişim anahtarı geçersiz veya süresi dolmuş.'));
    if (api && code === 403) throw new UserError(403, tx('GitHub yayına erişimi reddetti. Anahtarın depo erişimini ve Contents okuma yetkisini kontrol edin.'));
    throw new UserError(502, tx('GitHub yayın kanalı HTTP ') + code + tx(' yanıtı verdi.'));
  }
  throw new UserError(502, tx('Güncelleme adresi çok fazla yönlendirildi.'));
}

async function readBody(response, limit, tooLarge) {
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response) {
      size += chunk.length;
      requireValue(size <= limit, tooLarge);
      chunks.push(chunk);
    }
  } finally { response.destroy(); }
  return Buffer.concat(chunks);
}

function releaseAsset(repository, assets, name) {
  const asset = assets.find((entry) => entry?.name === name && entry.state === 'uploaded');
  if (!asset) return null;
  requireValue(Number.isSafeInteger(asset.id) && asset.id > 0, tx('GitHub yayın eki geçersiz.'));
  return new URL(`/repos/${repository}/releases/assets/${asset.id}`, GITHUB_API);
}

function hasVersionField(bytes, key, value) {
  const suffix = Buffer.from(key+'\0', 'utf16le');
  const expected = Buffer.from(value+'\0', 'utf16le');
  for (let index = bytes.indexOf(suffix); index >= 0; index = bytes.indexOf(suffix, index + suffix.length)) {
    if (index < 6 || bytes.readUInt16LE(index - 2) !== 1 || bytes.readUInt16LE(index - 4) !== expected.length / 2) continue;
    const start = (index + suffix.length + 3) & ~3;
    if (bytes.subarray(start, start + expected.length).equals(expected)) return true;
  }
  return false;
}

export async function validateInstaller(file, version) {
  const handle = await open(file, 'r');
  try {
    const header = Buffer.alloc(1024 * 1024);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const bytes = header.subarray(0, bytesRead);
    const headerOffset = bytes.length >= 64 ? bytes.readUInt32LE(60) : 0;
    requireValue(headerOffset >= 64 && headerOffset + 24 <= bytes.length && bytes.readUInt16LE(0) === 0x5a4d
      && bytes.readUInt32LE(headerOffset) === 0x4550
      // The NSIS launcher can be x86 even when its packaged application is x64.
      && [0x014c, 0x8664].includes(bytes.readUInt16LE(headerOffset + 4)) && bytes.includes(NSIS_HEADER)
      && hasVersionField(bytes, 'ProductName', PRODUCT_NAME) && hasVersionField(bytes, 'ProductVersion', version),
    tx('İndirilen dosya beklenen Remote Session Manager kurucusu değil.'));
  } finally { await handle.close(); }
}

export class Updates {
  constructor(directory, version, launch, { channel = UPDATE_CHANNEL, transport = requestGithub, protector, openLegacy, managedToken } = {}) {
    this.directory = directory;
    this.version = version;
    this.launch = launch;
    this.transport = transport;
    this.channel = updateChannel(channel);
    this.access = new UpdateAccess(directory, this.channel, { protector, openLegacy, managedToken });
    this.active = null;
    this.offer = null;
  }

  invalidate() {
    this.offer = null;
    this.active?.abort();
  }

  async operation(guard, run) {
    requireValue(!this.active, tx('Güncelleme işlemi sürüyor.'), 409);
    const active = new AbortController();
    this.active = active;
    const check = () => {
      guard();
      active.signal.throwIfAborted();
    };
    try {
      check();
      return await run(check, active.signal);
    } catch (error) {
      if (error instanceof UserError) throw error;
      if (active.signal.aborted) throw new UserError(409, tx('Güncelleme işlemi durduruldu.'));
      if (error?.name === 'TimeoutError' || error?.cause?.name === 'TimeoutError') {
        throw new UserError(408, tx('GitHub yayın kanalı zamanında yanıt vermedi.'));
      }
      throw new UserError(502, tx('GitHub yayın kanalına veya yerel indirme alanına erişilemedi.'));
    } finally {
      this.active = null;
    }
  }

  check(guard, vaultKey, beta = false) {
    return this.operation(guard, async (check, active) => {
      this.offer = null;
      const { repository } = this.channel;
      const { accessToken, needsUnlock, unreadable } = await this.access.token(check, vaultKey);
      if (this.channel.private && !accessToken) {
        if (needsUnlock) return { state: 'locked' };
        return { state: unreadable ? 'access-unreadable' : 'managed-access' };
      }
      const signal = AbortSignal.any([active, AbortSignal.timeout(20000)]);
      const options = { repository, accessToken, signal };
      let metadata, manifest;
      if (accessToken) {
        const latest = await this.transport(new URL(`/repos/${repository}/releases/latest`, GITHUB_API),
          { ...options, accept: 'application/vnd.github+json', canBeMissing: true });
        check();
        if (!latest) return { state: 'private-missing' };
        metadata = json(await readBody(latest, RELEASE_LIMIT, tx('GitHub yayın bilgisi çok büyük.')), tx('GitHub yayın bilgisi okunamadı.'));
        check();
        requireValue(Array.isArray(metadata?.assets) && typeof metadata.tag_name === 'string' && !metadata.draft && !metadata.prerelease,
          tx('GitHub kararlı yayın bilgisi geçersiz.'));
        const url = releaseAsset(repository, metadata.assets, 'manifest.json');
        if (!url) return { state: 'missing' };
        manifest = await this.transport(url, options);
      } else {
        const url = new URL(repository + '/releases/latest/download/manifest.json', GITHUB + '/');
        manifest = await this.transport(url, { ...options, accept: 'application/json', canBeMissing: true });
      }
      let release = manifest
        ? verifiedRelease(await readBody(manifest, MANIFEST_LIMIT, tx('Güncelleme bildirimi çok büyük.')), this.channel) : null;
      check();
      if (metadata && release) {
        requireValue(metadata.tag_name === 'v' + release.version, tx('GitHub yayın etiketi imzalı sürümle eşleşmiyor.'));
      }
      let isBeta = false;
      if (beta && !this.channel.private) {
        try {
          const response = await this.transport(new URL('/repos/' + repository + '/releases', GITHUB_API),
            { ...options, accept: 'application/vnd.github+json' });
          const releases = json(await readBody(response, RELEASE_LIMIT, tx('GitHub yayın bilgisi çok büyük.')), tx('GitHub yayın bilgisi okunamadı.'));
          check();
          let best = release && newerVersion(release.version, this.version) ? release.version : this.version;
          let tag;
          for (const entry of releases) {
            if (entry?.draft || entry?.prerelease !== true || typeof entry.tag_name !== 'string') continue;
            const version = entry.tag_name.replace(/^v/, '').replace(/-beta(?:\.\d+)?$/, '');
            if (!entry.tag_name.startsWith('v') || !VERSION.test(version) || !newerVersion(version, best)) continue;
            if (!['manifest.json', installerName(version)].every(name =>
              entry.assets?.some(asset => asset.name === name && asset.state === 'uploaded'))) continue;
            best = version;
            tag = entry.tag_name;
          }
          if (tag) {
            const base = new URL(repository + '/releases/download/' + tag + '/', GITHUB + '/');
            const signed = await this.transport(new URL('manifest.json', base), options);
            const candidate = verifiedRelease(await readBody(signed, MANIFEST_LIMIT, tx('Güncelleme bildirimi çok büyük.')), this.channel);
            requireValue(candidate.version === best, tx('GitHub yayın etiketi imzalı sürümle eşleşmiyor.'));
            candidate.url = new URL(installerName(best), base);
            release = candidate;
            isBeta = true;
          }
        } catch (error) {
          check();
          // Keep a verified stable upgrade available during a beta feed outage.
          if (!release || !newerVersion(release.version, this.version)) throw error;
        }
      }
      check();
      if (!release) return { state: 'missing' };
      if (!newerVersion(release.version, this.version)) return { state: 'current' };
      if (metadata) {
        release.url = releaseAsset(repository, metadata.assets, installerName(release.version));
        requireValue(release.url, tx('İmzalı bildirimin belirttiği Windows kurucusu GitHub yayınında bulunamadı.'));
      }
      const id = randomUUID();
      this.offer = { id, release };
      return { state: 'available', id, ...(isBeta ? { beta: true } : {}), version: release.version, changes: release.changes, installable: Boolean(this.launch) };
    });
  }

  decline(id) {
    if (this.offer?.id === id) this.offer = null;
  }

  approve(id, guard, progress = () => {}, vaultKey) {
    return this.operation(guard, async (check, active) => {
      const offer = this.offer;
      requireValue(offer && offer.id === id && this.launch, tx('Güncelleme onayı geçersiz veya süresi doldu.'), 409);
      this.offer = null;
      progress({ phase: 'download', percent: 0, received: 0, total: offer.release.size });
      await this.install(offer.release, {
        guard: check, progress, vaultKey,
        signal: AbortSignal.any([active, AbortSignal.timeout(15 * 60 * 1000)]),
      });
      return { state: 'installing' };
    });
  }

  async requestInstaller(url, { guard, signal, vaultKey }) {
    const { accessToken, needsUnlock, unreadable } = await this.access.token(guard, vaultKey);
    if (this.channel.private && !accessToken) {
      if (needsUnlock) throw new UserError(423, tx('Eski güncelleme yetkisini aktarmak için kasayı açıp yeniden denetleyin.'));
      throw new UserError(409, unreadable
        ? tx('Kayıtlı GitHub güncelleme yetkisi bu Windows hesabında açılamadı. Cihaz erişimini yeniden hazırlayın.')
        : tx('Bu cihaz için güncelleme erişimi hazırlanmalı. Kurulum yöneticisine başvurun.'));
    }
    signal.throwIfAborted();
    return this.transport(url, { repository: this.channel.repository, accessToken, signal });
  }

  async install(release, { guard, progress, signal, vaultKey }) {
    await mkdir(this.directory, { mode: 0o700, recursive: true });
    const directory = await mkdtemp(path.join(this.directory, 'install-'));
    const target = path.join(directory, installerName(release.version));
    let launched = false;
    try {
      guard();
      const response = await this.requestInstaller(release.url, { guard, signal, vaultKey });
      try {
        if (response.headers['content-length'] !== undefined) {
          requireValue(Number(response.headers['content-length']) === release.size, tx('Kurucu boyutu imzalı bildirimle eşleşmiyor.'));
        }
        let received = 0, lastPercent = 0;
        const hash = createHash('sha256');
        const verifyBytes = new Transform({ transform(chunk, _encoding, callback) {
          try {
            received += chunk.length;
            requireValue(received <= release.size, tx('Kurucu imzalı boyut sınırını aşıyor.'));
            hash.update(chunk);
            const percent = Math.floor(received * 100 / release.size);
            if (percent !== lastPercent) { lastPercent = percent; progress({ phase: 'download', percent, received, total: release.size }); }
            callback(null, chunk);
          } catch (error) { callback(error); }
        } });
        await pipeline(response, verifyBytes, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal });
        progress({ phase: 'verify' });
        requireValue(received === release.size && hash.digest('hex') === release.sha256, tx('Kurulum dosyasının bütünlüğü doğrulanamadı.'));
      } finally { response.destroy(); }
      await validateInstaller(target, release.version);
      signal.throwIfAborted();
      guard();
      progress({ phase: 'install' });
      await this.launch(target);
      launched = true;
    } finally {
      if (!launched) await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }
}

