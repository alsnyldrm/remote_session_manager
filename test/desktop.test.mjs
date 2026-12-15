import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import test from 'node:test';
import tls from 'node:tls';
import { checkVaultPassword, lockDelay, open, seal } from '../src/crypto.mjs';
import { FileStore } from '../src/store.mjs';
import { LocalService } from '../src/service.mjs';
import { newRecording, playback, recordingIndex } from '../src/recordings.mjs';
import { servePeer, viewPeer } from '../src/peer.mjs';

async function temp(t) {
  const folder = await mkdtemp(path.join(tmpdir(), 'rsm-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

test('120 dakikalık kasa süresi kayıttan ve son etkinlikten itibaren işler', async (t) => {
  let now = 10_000;
  t.mock.method(performance, 'now', () => now);
  const store = await FileStore.initialize(await temp(t));
  const events = [];
  const service = new LocalService(store, 'test', { send: (event) => events.push(event) });
  const password = 'Zaman aşımı deneme şifresi';
  const timeout = 120 * 60_000;
  const prefs = (value) => service.request('PUT', '/api/profile/preferences', { prefs: value });
  await service.request('POST', '/api/vault/setup', { password });
  await prefs({ vault_timeout: 0 });
  now += 180 * 60_000;
  await prefs({ vault_timeout: 120, vault_lock_on_system: false });
  assert.equal(service.status().remaining_ms, timeout);
  assert.equal(service.status().unlocked, true);
  await assert.rejects(prefs({ vault_timeout: 120.5 }), { status: 400 });

  now += 5 * 60_000;
  service.lockForSystem('screen');
  service.lockForSystem('suspend');
  assert.equal(service.status().remaining_ms, timeout - 5 * 60_000);
  assert.equal(service.status().unlocked, true);
  service.touch();
  now += timeout - 1;
  assert.equal(service.status().remaining_ms, 1);
  assert.equal(service.status().unlocked, true);
  now++;
  assert.equal(service.status().unlocked, false);
  assert.equal(service.status().lock_reason, 'timeout');
  assert.deepEqual(events, [{ type: 'locked', reason: 'timeout' }]);

  await service.request('POST', '/api/vault/unlock', { password });
  assert.equal(service.profile.prefs.vault_timeout, 120);
  assert.equal(service.profile.prefs.vault_lock_on_system, false);
  assert.equal(service.status().lock_reason, null);
  await service.request('PUT', '/api/prefs', { prefs: { vault_lock_on_system: true } });
  service.lockForSystem('screen');
  assert.equal(service.status().lock_reason, 'screen');
  assert.deepEqual(events.map((event) => event.reason), ['timeout', 'screen']);
  assert.equal((await service.request('GET', '/api/state')).lock_reason, 'screen');
  await store.auditQueue;
});

test('üç katman bağlamı ve her yazımda yeni nonce kullanarak dosyayı doğrular', () => {
  const key = randomBytes(32);
  const clear = Buffer.from('yalnız bellek: Çalışma Alanı Sırrı');
  const first = seal(key, 'workspace/v1', clear);
  const second = seal(key, 'workspace/v1', clear);
  assert.notDeepEqual(first, second);
  assert.ok(!first.includes(clear));
  assert.deepEqual(open(key, 'workspace/v1', first), clear);
  assert.throws(() => open(key, 'other/profile', first));
  assert.throws(() => open(randomBytes(32), 'workspace/v1', first));
  const changed = Buffer.from(first);
  changed[changed.length - 20] ^= 1;
  assert.throws(() => open(key, 'workspace/v1', changed));
  assert.throws(() => open(key, 'workspace/v1', first.subarray(0, -1)));
  assert.equal(lockDelay(4), 0);
  assert.equal(lockDelay(5), 2 * 60_000);
  assert.equal(lockDelay(6), 4 * 60_000);
  assert.equal(lockDelay(40), 24 * 60 * 60_000);
  assert.equal(checkVaultPassword('123456', true), false);
  assert.equal(checkVaultPassword('            ', true), false);
  assert.equal(checkVaultPassword('Yerel kasa şifresi', true), true);
});

test('yerel kasa, CSV, maskeli sırlar, profil resmi, yeniden açma ve kasa sıfırlama', async (t) => {
  const directory = await temp(t);
  let store = await FileStore.initialize(directory);
  let service = new LocalService(store, '1.2.0');
  const password = 'Kilitlemek için örnek şifre';
  const rdpPass = 'Example-only-RDP-secret-123';
  const get = (route) => service.request('GET', route);
  const post = (route, body = {}) => service.request('POST', route, body);
  assert.equal((await get('/api/state')).has_vault, false);
  await assert.rejects(get('/api/credentials'), { status: 423 });
  await assert.rejects(post('/api/vault/setup', { password: '123456' }), { status: 400 });
  await post('/api/vault/setup', { password });
  const identity = service.profile.id;
  const cardConnection = await post('/api/connections', {
    name: 'Kart', host: 'card.example.test', password: rdpPass, gateway_password: 'gateway-demo',
    options: { authentication: 'smartcard' },
  });
  assert.deepEqual(service.connection(service.acquire(), cardConnection.id, true).credentials,
    { gateway_domain: '', gateway_username: '', gateway_password: 'gateway-demo' });
  await assert.rejects(post('/api/connections', { name: 'Kart', host: 'card.example.test',
    options: { authentication: 'smartcard', security: 'rdp' } }), { status: 400 });
  await service.request('DELETE', '/api/connections/' + cardConnection.id);
  const avatar = Buffer.from('fake PNG placed by the trusted native photo handler').toString('base64');
  await service.setAvatar(service.acquire(), avatar);
  assert.equal((await get('/api/profile')).avatar, avatar);
  const credential = await post('/api/credentials', { name: 'Windows hesabı', username: 'ÇAĞRI', domain: 'LAB', password: rdpPass });
  assert.equal(credential.password, '');
  assert.equal(credential.has_password, true);
  const folder = await post('/api/folders', { name: 'Üretim dışı' });
  const connection = await post('/api/connections', { name: 'Deneme masaüstü', host: 'rdp.example.test', credential_id: credential.id, folder_id: folder.id });
  const connectionCopy = await post('/api/connections/' + connection.id + '/duplicate');
  assert.equal(service.connection(service.acquire(), connectionCopy.id, true).credentials.password, rdpPass);

  const csv = Buffer.from('\ufeffConnectionType;Name;Group;Host;Port;CredentialPassword\r\n'
    + 'Folder;Boş;Lab\\Boş;;;\r\nRDP;Çağrı;Lab\\İstanbul;example.test;3390;Demo-parola\r\nSSH;Atla;Lab;ssh.example.test;22;\r\n', 'utf16le');
  const imported = await post('/api/connections/import/csv', { bytes: csv });
  assert.deepEqual(imported, { connections_created: 2, folders_created: 3, duplicates: 0, skipped: 0 });
  assert.equal((await post('/api/connections/import/csv', { bytes: csv })).duplicates, 2);
  const invalidCsv = Buffer.from('Ad;Klasör;Sunucu;Port\nA;Geçersiz;test.local;000\n');
  await assert.rejects(post('/api/connections/import/csv', { bytes: invalidCsv }), { status: 400 });
  assert.equal((await get('/api/tree')).folders.some((entry) => entry.name === 'Geçersiz'), false);

  const endpoint = JSON.stringify(['rdp.example.test', 3389, '', 443]);
  const pinning = Array(32).fill('A4').join(':');
  await service.rememberTrust(service.acquire(), connection.id, endpoint, pinning);
  assert.equal((await get('/api/tree')).connections[0].cert_fingerprint, pinning);
  assert.equal((await get('/api/tree')).connections[0].password, '');
  const audit = await readFile(store.auditPath, 'utf8');
  assert.match(audit, /"action":"rdp.certificate_trusted"/);
  for (const detail of [rdpPass, password, 'rdp.example.test', avatar]) assert.ok(!audit.includes(detail));

  const exported = Buffer.from(await get('/api/vault/export'));
  const heldKey = service.acquire().key;
  await post('/api/vault/lock');
  assert.throws(() => service.acquire(), { status: 423 });
  assert.ok(heldKey.every((byte) => byte === 0));
  assert.equal(service.doc, undefined);
  await assert.rejects(get('/api/profile'), { status: 423 });
  await store.auditQueue;
  assert.deepEqual((await readdir(directory)).sort(), ['Audit', 'Config', 'Config Archive', 'Logs']);
  assert.deepEqual(await readFile(store.workspace), exported);
  for (const value of [password, rdpPass, 'rdp.example.test', 'Çağrı', avatar]) assert.ok(!exported.includes(Buffer.from(value)));

  const destination = await temp(t);
  store = await FileStore.initialize(destination);
  service = new LocalService(store, '1.2.0');
  assert.equal((await get('/api/state')).unlocked, false);
  await assert.rejects(post('/api/vault/import', { password: 'Yanlış şifre', bytes: exported }), { status: 403 });
  assert.equal(store.hasWorkspace, false);
  await post('/api/vault/import', { password, bytes: exported });
  assert.equal(service.profile.id, identity);
  assert.equal((await get('/api/profile')).avatar, avatar);
  assert.equal((await get('/api/tree')).connections[0].cert_fingerprint, pinning);
  assert.equal(service.connection(service.acquire(), connection.id, true).credentials.password, rdpPass);
  assert.deepEqual(await readFile(store.workspace), exported);

  const nextPassword = 'Ayrı ve yeni kasa parolası';
  await post('/api/vault/change-password', { current: password, password: nextPassword });
  assert.notDeepEqual(await readFile(store.workspace), exported);
  await post('/api/vault/lock');
  await assert.rejects(post('/api/vault/unlock', { password }), { status: 403 });
  await post('/api/vault/unlock', { password: nextPassword });
  assert.equal(service.connection(service.acquire(), connection.id, true).credentials.password, rdpPass);
  const current = await readFile(store.workspace);
  await post('/api/vault/reset', { confirm: 'SIFIRLA' });
  assert.equal((await get('/api/state')).has_vault, false);
  const archive = (await readdir(store.archivesDirectory)).find((name) => name.startsWith('workspace-backup-'));
  assert.deepEqual(await readFile(path.join(store.archivesDirectory, archive)), current);
});

test('oturum görüntüsü üç katmanda yazılır, kasa anahtarıyla oynatılır ve bitişi doğrulanır', async (t) => {
  const folder = await temp(t);
  const uid = '00000000-0000-4000-8000-000000000001';
  const key = randomBytes(32);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from('TestFrameOnlyPrivate'), Buffer.from([0xff, 0xd9])]);
  const writer = await newRecording(folder, uid, key, 'Yerel deneme');
  assert.equal(writer.push(jpeg), true);
  const row = await writer.stop();
  assert.equal(row.frames, 1);
  const bytes = await readFile(path.join(folder, uid, row.id + '.rsmrec'));
  assert.ok(!bytes.includes(jpeg));
  const wrongReader = await playback(folder, uid, row.id, randomBytes(32));
  await assert.rejects(wrongReader.next());
  const reader = await playback(folder, uid, row.id, key);
  assert.deepEqual((await reader.next()).jpeg, jpeg);
  assert.deepEqual(await reader.next(), { ended: true });
});

test('uygulamalar arası izleme TLS 1.3 kullanır ve TLS 1.2 bağlantısını reddeder', async (t) => {
  let receive;
  const frames = new Promise((resolve) => { receive = resolve; });
  const server = await servePeer('127.0.0.1');
  t.after(server.close);
  const { port, cert } = JSON.parse(Buffer.from(server.code, 'base64url'));
  const legacy = tls.connect({ host: '127.0.0.1', port, ca: cert, servername: 'rsm-peer', maxVersion: 'TLSv1.2' });
  t.after(() => legacy.destroy());
  await assert.rejects(once(legacy, 'secureConnect'), { code: 'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION' });
  const viewer = await viewPeer(server.code, { frame: receive });
  t.after(viewer.close);
  const frame = Buffer.from([0xff, 0xd8, 0x55, 0x54, 0xff, 0xd9]);
  server.push(frame);
  assert.deepEqual(await frames, frame);
  await assert.rejects(viewPeer(server.code));
  await assert.rejects(viewPeer('xyz'), { status: 400 });
});

test('eski kasa dosyaları korunur ve geçersiz içe aktarma mevcut kasayı değiştirmez', async (t) => {
  const directory = await temp(t);
  const oldWorkspace = randomBytes(160);
  const oldKey = randomBytes(40);
  await writeFile(path.join(directory, 'workspace.rsm'), oldWorkspace);
  await writeFile(path.join(directory, 'device.rsm'), oldKey);
  const store = await FileStore.initialize(directory);
  const service = new LocalService(store, '1.2.0');
  const request = (action, body) => service.request('POST', '/api/vault/' + action, body);
  const password = 'Dosya denetimi için şifre';
  assert.equal(service.status().legacy_workspace, true);
  await request('setup', { password });
  const valid = await readFile(store.workspace);
  await request('lock');
  const damaged = Buffer.from(valid);
  damaged[damaged.length - 1] ^= 1;
  await assert.rejects(request('import', { bytes: valid, password }), { status: 409 });
  await assert.rejects(request('import', { bytes: damaged, password, confirm: true }), { status: 403 });
  assert.deepEqual(await readFile(store.workspace), valid);
  assert.equal((await readdir(store.archivesDirectory)).filter((file) => file.startsWith('workspace-backup-')).length, 0);
  await request('import', { bytes: valid, password, confirm: true });
  const backup = (await readdir(store.archivesDirectory)).find((file) => file.startsWith('workspace-backup-'));
  assert.deepEqual(await readFile(path.join(store.archivesDirectory, backup)), valid);
  assert.deepEqual(await readFile(path.join(store.archivesDirectory, 'workspace.rsm')), oldWorkspace);
  assert.deepEqual(await readFile(path.join(store.archivesDirectory, 'device.rsm')), oldKey);
  service.lock('manual');
  await store.auditQueue;
});

test('Belgeler kasasına geçiş şifreleri ve denetim günlüğünü korur, yeni kurulum eski kasayı açar', async (t) => {
  const base = await temp(t);
  const previous = await FileStore.initialize(path.join(base, 'AppData', 'secure'));
  const password = 'Belgeler geçişi örnek şifresi';
  const oldService = new LocalService(previous, 'test');
  await oldService.request('POST', '/api/vault/setup', { password });
  const connection = await oldService.request('POST', '/api/connections', {
    name: 'Belgeler bağlantısı', host: 'belgeler.example.test', password: 'Örnek cihaz parolası',
  });
  const oldId = oldService.profile.id;
  await oldService.request('PUT', '/api/profile/preferences', { prefs: { theme: 'light' } });
  const draft = structuredClone(oldService.doc);
  draft.githubBackup = { sealedAccess: 'eski yetkilendirme kaydı' };
  await oldService.save(draft);
  oldService.lock('manual');
  await previous.auditQueue;
  const original = await previous.readConfig();
  const originalAudit = await readFile(previous.auditPath);
  const oldAppData = path.join(base, 'AppData', 'eski-secure');
  await mkdir(oldAppData);
  await writeFile(path.join(oldAppData, 'workspace.rsmcfg'), original);
  await writeFile(path.join(oldAppData, 'audit.log'), originalAudit);
  const folder = path.join(base, 'Documents', 'Remote Session Manager');
  const documents = await FileStore.initialize(folder, oldAppData);
  assert.equal(documents.hasWorkspace, true);
  assert.deepEqual(await documents.readConfig(), original);
  assert.deepEqual(await readFile(documents.auditPath), originalAudit);

  const service = new LocalService(documents, 'test');
  await service.request('POST', '/api/vault/unlock', { password });
  assert.equal(service.profile.id, oldId);
  assert.equal(service.profile.prefs.theme, 'light');
  assert.equal(service.connection(service.acquire(), connection.id, true).credentials.password, 'Örnek cihaz parolası');
  assert.equal(service.doc.githubBackup, undefined);
  assert.deepEqual(await previous.readConfig(), original);

  const before = await documents.readConfig();
  service.lock('manual');
  await assert.rejects(service.request('POST', '/api/vault/new', { password }), { status: 409 });
  assert.deepEqual(await documents.readConfig(), before);
  await service.request('POST', '/api/vault/new', { password, confirm: true });
  assert.notEqual(service.profile.id, oldId);
  assert.deepEqual(service.doc.space.connections, []);
  assert.deepEqual(await readFile(documents.recovery), before);
  service.lock('manual');
  await documents.auditQueue;
  const next = await FileStore.initialize(folder, oldAppData);
  assert.deepEqual(await next.readConfig(), await documents.readConfig());
});

test('eski Belgeler dosyaları yeni klasörlere taşınır ve ikinci açılışta çoğalmaz', async (t) => {
  const directory = await temp(t);
  const archive = 'workspace-backup-12345678-0000-0000-0000-123456789abc.rsmcfg';
  await writeFile(path.join(directory, 'workspace.rsmcfg'), 'Etkin dosya örneği');
  await writeFile(path.join(directory, archive), Buffer.alloc(256, 0x30));
  await writeFile(path.join(directory, 'audit.log'), 'Denetim örneği');
  await mkdir(path.join(directory, 'logs', 'host'), { recursive: true });
  await writeFile(path.join(directory, 'logs', 'host', 'eski.rsmlog'), 'Terminal günlüğü örneği');
  await mkdir(path.join(directory, 'recordings'));
  await writeFile(path.join(directory, 'recordings', 'örnek.rsmrec'), 'Ekran kaydı örneği');
  for (let boot = 0; boot < 2; boot++) {
    const store = await FileStore.initialize(directory);
    assert.deepEqual((await readdir(directory)).sort(), ['Audit', 'Config', 'Config Archive', 'Logs']);
    assert.equal(await readFile(store.workspace, 'utf8'), 'Etkin dosya örneği');
    assert.equal(path.basename(store.recovery), archive);
    assert.equal(await readFile(store.auditPath, 'utf8'), 'Denetim örneği');
    assert.equal(await readFile(path.join(store.logsDirectory, 'host', 'eski.rsmlog'), 'utf8'), 'Terminal günlüğü örneği');
    assert.equal(await readFile(path.join(store.recordingsDirectory, 'örnek.rsmrec'), 'utf8'), 'Ekran kaydı örneği');
  }
});

test('Belgeler arşivi kasa yokken bulunur ve yalnız kasa şifresiyle etkinleştirilir', async (t) => {
  const directory = await temp(t);
  const password = 'Yerel arşivin örnek şifresi';
  const before = await FileStore.initialize(directory);
  const source = new LocalService(before, 'test');
  await source.request('POST', '/api/vault/setup', { password });
  const id = source.profile.id;
  source.lock('manual');
  await before.archive();
  await before.auditQueue;
  const store = await FileStore.initialize(directory);
  const restored = new LocalService(store, 'test');
  assert.equal(restored.status().has_vault, false);
  assert.equal(restored.status().has_local_backup, true);
  await assert.rejects(restored.request('POST', '/api/vault/restore', { password: 'Yanlış kasa şifresi' }), { status: 403 });
  assert.equal(store.hasWorkspace, false);
  await restored.request('POST', '/api/vault/restore', { password });
  assert.equal(restored.profile.id, id);
  assert.equal(store.hasWorkspace, true);
  assert.deepEqual(await store.readConfig(), await readFile(store.recovery));
  restored.lock('manual');
  await store.auditQueue;
});
