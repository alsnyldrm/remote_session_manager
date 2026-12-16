import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import selfsigned from 'selfsigned';
import { Updates, requestGithub, installerName } from '../src/updates.mjs';
import { UpdateAccess } from '../src/update-access.mjs';
import { UserError } from '../src/errors.mjs';
import { openText, sealText } from '../src/crypto.mjs';

function setupFixture(version) {
  const header = Buffer.alloc(128);
  header.writeUInt16LE(0x5a4d);
  header.writeUInt32LE(64,60);
  header.writeUInt32LE(0x4550,64);
  header.writeUInt16LE(0x014c,68);
  const fields = [['ProductName','Remote Session Manager'],['ProductVersion',version]].map(([label,text]) => {
    const key = Buffer.from(label+'\0','utf16le'), value = Buffer.from(text+'\0','utf16le');
    const start = (6+key.length+3)&~3;
    const field = Buffer.alloc((start+value.length+3)&~3);
    field.writeUInt16LE(field.length,0);
    field.writeUInt16LE(value.length/2,2);
    field.writeUInt16LE(1,4);
    key.copy(field,6); value.copy(field,start);
    return field;
  });
  return Buffer.concat([header,...fields,Buffer.from('efbeadde','hex'),Buffer.from('NullsoftInst')]);
}

async function localGithub(t, respond) {
  const certificate = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
    keySize: 2048, extensions: [
      { name: 'basicConstraints', cA: true },
      { name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] },
    ],
  });
  const server = createServer({ key: certificate.private, cert: certificate.cert, minVersion: 'TLSv1.3' }, respond);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = 'https://127.0.0.1:' + server.address().port;
  return (url, options) => requestGithub(url, options, (target, { signal, headers }) => new Promise((resolve, reject) => {
    const req = request(new URL(target.pathname + target.search, origin), { signal, headers, ca: certificate.cert, minVersion: 'TLSv1.3' }, resolve);
    req.on('error', reject);
    req.end();
  }));
}

test('güncelleme yetkisi Chromium oturumu değişince açılır, boş eski kayıt yetki hatası vermez', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'rsm-device-credential-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = 'fixture/private-rsm';
  const channel = { repository, private: true };
  const deviceFile = path.join(directory, 'installation.json');
  const guard = () => {};
  const accessToken = 'test-fixture-release-credential';
  const deviceKey = randomBytes(32);
  const windowsKey = randomBytes(32);
  const chromiumKey = randomBytes(32);
  const protector = {
    seal: (value) => Buffer.from(sealText(windowsKey, 'test-windows-user', value.toString('base64'))),
    open: (value) => Buffer.from(openText(windowsKey, 'test-windows-user', value.toString()), 'base64'),
  };
  const record = {
    format: 1, repository,
    wrappedKey: Buffer.from(sealText(chromiumKey, 'test-chromium-session', deviceKey.toString('base64'))).toString('base64'),
  };
  const openLegacy = (value) => Buffer.from(openText(chromiumKey, 'test-chromium-session', value.toString()), 'base64');
  await writeFile(deviceFile, JSON.stringify(record));
  const restarted = new UpdateAccess(directory, channel, { protector });
  assert.equal((await restarted.token(guard)).unreadable, undefined);

  const legacyRecord = JSON.stringify({ ...record,
    sealedToken: sealText(deviceKey, 'github-updates-device/v1/' + repository, accessToken),
  });
  await writeFile(deviceFile, legacyRecord);
  assert.equal((await restarted.token(guard)).unreadable, true);
  assert.equal(await readFile(deviceFile, 'utf8'), legacyRecord);
  const original = new UpdateAccess(directory, channel, { protector, openLegacy });
  assert.equal((await original.token(guard)).accessToken, accessToken);
  const migrated = JSON.parse(await readFile(deviceFile, 'utf8'));
  assert.equal(migrated.format, 2);
  assert.notEqual(migrated.wrappedKey, record.wrappedKey);
  assert.equal((await restarted.token(guard)).accessToken, accessToken);
});

test('GitHub güncellemeleri doğru depoyu, imzayı ve kurucu özetini doğrular', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'rsm-updater-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keys = generateKeyPairSync('ed25519');
  const repository = 'fixture/rsm';
  const publicKey = keys.publicKey.export({ format: 'pem', type: 'spki' });
  const installer = setupFixture('1.4.7');
  const release = {
    format: 1, repository, version: '1.4.7', platform: 'win32', arch: 'x64',
    changes: ['İmzalı test değişikliği'],
    installer: { name: installerName('1.4.7'), size: installer.length, sha256: createHash('sha256').update(installer).digest('hex') },
  };
  const signed = (info) => {
    const payload = Buffer.from(JSON.stringify(info));
    return { payload: payload.toString('base64'), signature: sign(null, payload, keys.privateKey).toString('base64') };
  };
  const old = { ...release, version: '1.4.6', installer: { ...release.installer, name: installerName('1.4.6') } };
  let manifest = signed(release), bytes = installer, locked = false;
  let downloads = 0, launches = 0;
  const transport = await localGithub(t, (req, res) => {
    if (req.url === '/fixture/rsm/releases/latest/download/manifest.json' && manifest) {
      res.end(JSON.stringify(manifest));
    } else if (req.url === '/fixture/rsm/releases/download/v1.4.7/' + installerName('1.4.7')) {
      downloads++;
      res.writeHead(302, { Location: 'https://release-assets.githubusercontent.com/example?token=fixture' });
      res.end();
    } else if (req.url === '/example?token=fixture') {
      res.setHeader('Content-Length', bytes.length);
      res.end(bytes);
    } else { res.writeHead(404); res.end(); }
  });
  const guard = () => { if (locked) throw new UserError(423, 'Kasa kilitli.'); };
  const launch = async (file) => { assert.deepEqual(await readFile(file), installer); launches++; };
  const updates = new Updates(directory, '1.4.6', launch, { channel: { repository, publicKey }, transport });
  assert.throws(() => new Updates(directory, '1.4.6', launch, {
    channel: { repository: 'https://example.com/fixture/rsm', publicKey }, transport,
  }), { status: 400 });
  let offer = await updates.check(guard);
  assert.equal(offer.state, 'available');
  assert.equal(offer.version, '1.4.7');
  assert.deepEqual(offer.changes, release.changes);
  await assert.rejects(updates.approve('invalid', guard), { status: 409 });
  updates.decline(offer.id);
  await assert.rejects(updates.approve(offer.id, guard), { status: 409 });
  assert.equal(downloads, 0);
  offer = await updates.check(guard);
  const progress = [];
  assert.deepEqual(await updates.approve(offer.id, guard, event => progress.push(event)), { state: 'installing' });
  const downloadsReported = progress.filter(e => e.phase === 'download');
  assert.deepEqual(downloadsReported[0], { phase: 'download', percent: 0, received: 0, total: installer.length });
  assert.equal(downloadsReported.at(-1).percent, 100);
  assert.equal(downloadsReported.at(-1).received, installer.length);
  for (const event of downloadsReported) assert.equal(event.percent, Math.floor(event.received * 100 / installer.length));
  assert.deepEqual(progress.slice(-2), [{ phase: 'verify' }, { phase: 'install' }]);
  assert.equal(launches, 1);
  await assert.rejects(updates.approve(offer.id, guard), { status: 409 });

  manifest = signed(old);
  assert.deepEqual(await updates.check(guard), { state: 'current' });
  manifest = null;
  assert.deepEqual(await updates.check(guard), { state: 'missing' });
  manifest = release;
  await assert.rejects(updates.check(guard), /imza biçimi/);
  manifest = { ...signed(release), signature: Buffer.alloc(64).toString('base64') };
  await assert.rejects(updates.check(guard), /imzası doğrulanamadı/);
  manifest = signed({ ...release, repository: 'fixture/other' });
  await assert.rejects(updates.check(guard), /GitHub deposu geçersiz/);
  assert.equal(downloads, 1);

  manifest = signed(release);
  bytes = Buffer.alloc(installer.length, 88);
  offer = await updates.check(guard);
  await assert.rejects(updates.approve(offer.id, guard), /bütünlüğü/);
  assert.equal((await readdir(directory)).filter((name) => name.startsWith('install-')).length, 1);
  bytes = installer;
  offer = await updates.check(guard);
  await assert.rejects(updates.approve(offer.id, guard, (event) => {
    if (event.percent === 100) locked = true;
  }), { status: 423 });
  assert.equal(launches, 1);
  locked = false;
  await assert.rejects(requestGithub(new URL('https://github.com/fixture/rsm/releases/latest/download/manifest.json'),
    { repository }, async () => ({ statusCode: 302, destroy() {}, headers: { location: 'https://other.example.org/download' } })),
    /GitHub yayın kanalıyla eşleşmiyor/);
});

test('özel GitHub yetkisi mühürlenir, indirme onayında yeniden alınır ve yönlendirmede gönderilmez', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'rsm-private-updater-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = 'fixture/private-rsm';
  const accessToken = 'github_pat_example_only_for_fixture';
  const vaultKey = randomBytes(32);
  const wrappingKey = randomBytes(32);
  let deviceKeyReads = 0;
  const protector = {
    seal: (value) => Buffer.from(sealText(wrappingKey, 'test-device', value.toString('base64'))),
    open: (value) => {
      deviceKeyReads++;
      return Buffer.from(openText(wrappingKey, 'test-device', value.toString()), 'base64');
    },
  };
  const keys = generateKeyPairSync('ed25519');
  const publicKey = keys.publicKey.export({ format: 'pem', type: 'spki' });
  const version = '1.4.9';
  const installer = setupFixture(version);
  const filename = installerName(version);
  const payload = Buffer.from(JSON.stringify({ format: 1, repository, version, platform: 'win32', arch: 'x64',
    installer: { name: filename, size: installer.length, sha256: createHash('sha256').update(installer).digest('hex') } }));
  const manifest = { payload: payload.toString('base64'), signature: sign(null, payload, keys.privateKey).toString('base64') };
  const assets = [{ id: 7, name: 'manifest.json', state: 'uploaded' }, { id: 8, name: filename, state: 'uploaded' }];
  const requests = [];
  let launches = 0, latestStatus = 200, tag = 'v' + version;
  const transport = await localGithub(t, (req, res) => {
    requests.push({ path: req.url, accept: req.headers.accept, authenticated: req.headers.authorization === 'Bearer ' + accessToken,
      sentHeader: req.headers.authorization !== undefined, apiVersion: req.headers['x-github-api-version'] });
    if (req.url === `/repos/${repository}/releases/latest`) {
      res.writeHead(latestStatus);
      res.end(latestStatus === 200 ? JSON.stringify({ tag_name: tag, draft: false, prerelease: false, assets }) : undefined);
    } else if (req.url === `/repos/${repository}/releases/assets/7`) {
      res.end(JSON.stringify(manifest));
    } else if (req.url === `/repos/${repository}/releases/assets/8`) {
      res.writeHead(302, { Location: 'https://release-assets.githubusercontent.com/fixture?signature=download-only' });
      res.end();
    } else if (req.url === '/fixture?signature=download-only') {
      res.end(installer);
    } else { res.writeHead(404); res.end(); }
  });
  const guard = () => {};
  const launch = async (file) => { assert.deepEqual(await readFile(file), installer); launches++; };
  const channel = { repository, publicKey, private: true };
  const options = { channel, protector, transport };
  const updates = new Updates(directory, '1.4.8', launch, options);
  assert.deepEqual(await updates.check(guard), { state: 'managed-access' });
  await assert.rejects(readFile(path.join(directory, 'installation.json'), 'utf8'), { code: 'ENOENT' });
  assert.equal(requests.length, 0);
  await writeFile(path.join(directory, 'channel.json'), JSON.stringify({
    repository, publicKey: 'Eski güven anahtarı',
    sealedAccessToken: sealText(vaultKey, 'github-releases-access/v1/' + repository, accessToken),
  }));
  assert.deepEqual(await updates.check(guard), { state: 'locked' });
  await assert.rejects(updates.check(guard, Buffer.alloc(32)), /bu kasayla açılamadı/);
  assert.equal(requests.length, 0);
  assert.equal((await updates.check(guard, vaultKey)).state, 'available');
  const stored = await readFile(path.join(directory, 'installation.json'), 'utf8');
  assert.equal(stored.includes(accessToken), false);
  assert.equal(JSON.parse(stored).format, 2);
  assert.ok(JSON.parse(stored).sealedToken);

  requests.length = 0;
  const reopened = new Updates(directory, '1.4.8', launch, options);
  const offer = await reopened.check(guard);
  assert.equal(Object.hasOwn(reopened.offer, 'accessToken'), false);
  const readsBeforeApproval = deviceKeyReads;
  assert.equal(await readFile(path.join(directory, 'installation.json'), 'utf8'), stored);
  assert.deepEqual(await reopened.approve(offer.id, guard), { state: 'installing' });
  assert.equal(deviceKeyReads, readsBeforeApproval + 1);
  assert.equal(launches, 1);
  assert.deepEqual(requests.map(({ path, accept, authenticated, sentHeader, apiVersion }) =>
    [path, accept, authenticated, sentHeader, apiVersion]), [
    [`/repos/${repository}/releases/latest`, 'application/vnd.github+json', true, true, '2026-03-10'],
    [`/repos/${repository}/releases/assets/7`, 'application/octet-stream', true, true, '2026-03-10'],
    [`/repos/${repository}/releases/assets/8`, 'application/octet-stream', true, true, '2026-03-10'],
    ['/fixture?signature=download-only', 'application/octet-stream', false, false, undefined],
  ]);

  latestStatus = 404;
  assert.deepEqual(await reopened.check(guard), { state: 'private-missing' });
  latestStatus = 401;
  await assert.rejects(reopened.check(guard), { status: 401 });
  latestStatus = 200;
  tag = 'v1.4.8';
  await assert.rejects(reopened.check(guard), /etiketi imzalı sürümle eşleşmiyor/);
  assert.equal(launches, 1);

  let redirects = 0;
  await assert.rejects(requestGithub(new URL(`/repos/${repository}/releases/assets/8`, 'https://api.github.com'),
    { repository, accessToken }, async () => {
      redirects++;
      return { statusCode: 302, destroy() {}, headers: { location: 'https://api.github.com/repos/fixture/other/releases/assets/8' } };
    }), /GitHub yayın kanalıyla eşleşmiyor/);
  assert.equal(redirects, 1);

  const newDevice = await mkdtemp(path.join(os.tmpdir(), 'rsm-managed-update-'));
  t.after(() => rm(newDevice, { recursive: true, force: true }));
  tag = 'v' + version;
  const managed = new Updates(newDevice, '1.4.8', launch, { ...options, managedToken: accessToken });
  const managedOffer = await managed.check(guard);
  assert.equal(managedOffer.state, 'available');
  assert.equal(managed.access.managedToken, undefined);
  assert.equal((await new Updates(newDevice, '1.4.8', launch, options).check(guard)).state, 'available');
  assert.equal((await readFile(path.join(newDevice, 'installation.json'), 'utf8')).includes(accessToken), false);

  const deviceFile = path.join(directory, 'installation.json');
  const unreadable = JSON.stringify({ ...JSON.parse(stored), wrappedKey: 'AA==' });
  await writeFile(deviceFile, unreadable);
  requests.length = 0;
  assert.deepEqual(await reopened.check(guard), { state: 'locked' });
  assert.equal(requests.length, 0);
  assert.equal(await readFile(deviceFile, 'utf8'), unreadable);
  assert.equal((await reopened.check(guard, vaultKey)).state, 'available');
  const repaired = await readFile(deviceFile, 'utf8');
  assert.notEqual(repaired, unreadable);
  assert.equal(repaired.includes(accessToken), false);
  assert.equal((await new Updates(directory, '1.4.8', launch, options).check(guard)).state, 'available');

  const fileWithoutBackup = path.join(newDevice, 'installation.json');
  await writeFile(fileWithoutBackup, unreadable);
  requests.length = 0;
  await assert.rejects(managed.approve(managedOffer.id, guard), { status: 409 });
  assert.deepEqual(await new Updates(newDevice, '1.4.8', launch, options).check(guard, vaultKey), { state: 'access-unreadable' });
  assert.equal(requests.length, 0);
  assert.equal(await readFile(fileWithoutBackup, 'utf8'), unreadable);
  await writeFile(fileWithoutBackup, '{');
  assert.deepEqual(await new Updates(newDevice, '1.4.8', launch, options).check(guard), { state: 'access-unreadable' });
  assert.equal(await readFile(fileWithoutBackup, 'utf8'), '{');
  const reprovisioned = new Updates(newDevice, '1.4.8', launch, { ...options, managedToken: accessToken });
  assert.equal((await reprovisioned.check(guard)).state, 'available');
});

test('beta katılımı isteğe bağlıdır, yeni imzalı yayın seçilir ve ayrılınca kararlı kanal korunur', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'rsm-beta-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keys = generateKeyPairSync('ed25519');
  const repository = 'fixture/rsm';
  const channel = { repository, publicKey: keys.publicKey.export({ format: 'pem', type: 'spki' }) };
  const bytes = setupFixture('1.4.44');
  const manifest = version => {
    const payload = Buffer.from(JSON.stringify({ format: 1, repository, version, platform: 'win32', arch: 'x64',
      installer: { name: installerName(version), size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } }));
    return JSON.stringify({ payload: payload.toString('base64'), signature: sign(null, payload, keys.privateKey).toString('base64') });
  };
  let lists = 0, stable = '1.4.43', beta = '1.4.44', launched = false;
  const transport = await localGithub(t, (req, res) => {
    if (req.url.endsWith('/latest/download/manifest.json')) return res.end(manifest(stable));
    if (req.url === '/repos/fixture/rsm/releases') {
      lists++;
      assert.equal(req.headers.authorization, undefined);
      const entry = version => ({ tag_name: 'v' + version + '-beta.1', prerelease: true, draft: false,
        assets: ['manifest.json', installerName(version)].map(name => ({ name, state: 'uploaded' })) });
      return res.end(JSON.stringify([{ ...entry('1.4.99'), draft: true }, entry('1.4.44'), entry('1.4.41')]));
    }
    const base = '/fixture/rsm/releases/download/v1.4.44-beta.1/';
    if (req.url === base + 'manifest.json') return res.end(manifest(beta));
    if (req.url === base + installerName('1.4.44')) return res.end(bytes);
    res.writeHead(404); res.end();
  });
  const updates = new Updates(directory, '1.4.42', async () => { launched = true; }, { channel, transport });
  const guard = () => {};
  assert.equal((await updates.check(guard)).version, stable);
  assert.equal(lists, 0);
  const offer = await updates.check(guard, undefined, true);
  assert.equal(offer.beta, true);
  assert.equal(offer.version, beta);
  await updates.approve(offer.id, guard);
  assert.ok(launched);
  assert.equal((await updates.check(guard, undefined, false)).version, stable);
  assert.equal(lists, 1);
  stable = '1.4.45';
  assert.equal((await updates.check(guard, undefined, true)).version, stable);
  beta = '1.4.46';
  stable = '1.4.43';
  assert.equal((await updates.check(guard, undefined, true)).version, stable);
  stable = '1.4.42';
  await assert.rejects(updates.check(guard, undefined, true), { status: 400 });
});
