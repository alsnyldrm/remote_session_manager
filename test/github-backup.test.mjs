import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEVICE_URL, GitHubBackup } from '../src/github-backup.mjs';
import { LocalService } from '../src/service.mjs';
import { FileStore } from '../src/store.mjs';

const secret = 'fixture_token_' + 'a'.repeat(24);
const refreshToken = 'fixture_refresh_' + 'a'.repeat(24);
const password = 'Örnek kasa şifresi';
const connectionPassword = 'Örnek RDP parolası';
const user = { type: 'User', id: 42, login: 'fixture' };
const avatar = Buffer.from('fixture portrait');
const device = { device_code: 'a'.repeat(40), user_code: 'ABCD-EFGH', verification_uri: DEVICE_URL, interval: 5, expires_in: 900 };
const grant = { access_token: secret, refresh_token: refreshToken, expires_in: 3600, token_type: 'bearer', scope: 'gist' };
const gistId = 'b'.repeat(32);

async function testArea(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'rsm-github-'));
  const services = [];
  t.after(async () => {
    for (const service of services) { service.lock('manual'); await service.store.auditQueue; }
    await rm(directory, { recursive: true, force: true });
  });
  return async (name) => {
    const service = new LocalService(await FileStore.initialize(path.join(directory, name)), 'test');
    services.push(service);
    return service;
  };
}

test('GitHub cihaz akışı yalnız Gist izni ister, bekleme aralığına uyar ve erişimi yeniler', async () => {
  const waits = [];
  const grants = [{ error: 'authorization_pending' }, { error: 'slow_down' }, grant];
  const signal = new AbortController().signal;
  const client = new GitHubBackup(async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (url === DEVICE_URL + '/code') {
      assert.equal(options.body.get('scope'), 'gist');
      assert.equal(options.body.has('client_secret'), false);
      return Response.json(device);
    }
    if (url === 'https://github.com/login/oauth/access_token') {
      assert.equal(options.body.has('client_secret'), false);
      if (options.body.get('grant_type') === 'refresh_token') {
        assert.equal(options.body.get('refresh_token'), refreshToken);
        return Response.json(grant);
      }
      assert.equal(options.body.get('device_code'), device.device_code);
      return Response.json(grants.shift());
    }
    assert.equal(url, 'https://api.github.com/user');
    assert.equal(options.headers.Authorization, 'Bearer ' + secret);
    return Response.json(user);
  }, async (ms) => { waits.push(ms); });
  const connected = await client.connect(signal, (code) => assert.equal(code, device.user_code));
  assert.equal(connected.login, user.login);
  assert.deepEqual(waits, [5000, 5000, 10000]);
  const refreshed = await client.refresh({ ...connected.credentials, expiresAt: 1 }, signal);
  assert.equal(refreshed.refresh, refreshToken);
  assert.ok(refreshed.expiresAt > Date.now());
});

test('liste dışı GitHub yedeği ayarları, resmi ve şifreleri geri getirir, OAuth yetkisini taşımaz', async (t) => {
  const vault = await testArea(t);
  const source = await vault('source');
  await source.request('POST', '/api/vault/setup', { password });
  const connection = await source.request('POST', '/api/connections', {
    name: 'Test', host: 'fixture.example.test', password: connectionPassword,
  });
  await source.request('PUT', '/api/profile/preferences', { prefs: { theme: 'light', vault_timeout: 0 } });

  let draft;
  const client = new GitHubBackup(async (url, options) => {
    if (url === DEVICE_URL + '/code') return Response.json(device);
    if (url === 'https://github.com/login/oauth/access_token') return Response.json(grant);
    if (url === 'https://avatars.githubusercontent.com/u/42?s=256') {
      assert.equal(options.headers, undefined);
      return new Response(avatar);
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + secret);
    if (url === 'https://api.github.com/user') return Response.json(user);
    if (url === 'https://api.github.com/gists' && options.method === 'POST') {
      const payload = JSON.parse(options.body);
      assert.equal(payload.public, false);
      assert.ok(payload.description.endsWith(' (pending)'));
      draft = { id: gistId, owner: user, public: false, description: payload.description, files: {} };
      return Response.json(draft, { status: 201 });
    }
    if (url === 'https://api.github.com/gists?per_page=30&page=1') return Response.json([draft]);
    assert.equal(url, 'https://api.github.com/gists/' + gistId);
    if (options.method === 'GET') return Response.json(draft);
    assert.equal(options.method, 'PATCH');
    const payload = JSON.parse(options.body);
    for (const [name, file] of Object.entries(payload.files)) draft.files[name] = { ...file, truncated: false };
    draft.description = payload.description ?? draft.description;
    return Response.json({});
  }, async () => {});
  const photo = (bytes) => bytes.toString('base64');
  const connected = await source.github('connect', client, photo, (code) => assert.equal(code, device.user_code));
  assert.deepEqual(connected.link, { login: user.login, gistId: null, lastBackup: null });
  assert.equal(connected.avatar, photo(avatar));
  const custom = Buffer.from('custom portrait').toString('base64');
  await source.setAvatar(source.acquire(), custom);
  const { name, link } = await source.github('backup', client, photo);
  assert.equal(name, 'workspace.rsmcfg');
  assert.equal(link.gistId, gistId);
  assert.ok(link.lastBackup);
  const bytes = await source.github('download', client, photo);
  for (const value of [secret, refreshToken, password, connectionPassword, 'fixture.example.test']) assert.ok(!bytes.includes(value));
  await assert.rejects(source.store.unlock('Yanlış kasa şifresi', bytes), { status: 403 });
  const restored = await vault('restored');
  await restored.request('POST', '/api/vault/import', { bytes, password });
  assert.equal(restored.connection(restored.acquire(), connection.id, true).credentials.password, connectionPassword);
  assert.deepEqual(restored.profile.prefs, source.profile.prefs);
  assert.equal(restored.profile.avatar, custom);
  assert.equal(restored.doc.githubBackup, undefined);
  const part = draft.files['workspace.rsmcfg.part-001.base64'];
  part.content = (part.content.startsWith('A') ? 'B' : 'A') + part.content.slice(1);
  await assert.rejects(source.github('download', client, photo), /bütünlüğü/);
  await source.github('disconnect', client, photo);
  assert.equal(await source.github('status', client, photo), null);
  assert.ok(!(await readFile(source.store.auditPath, 'utf8')).includes(secret));
});

test('büyük şifreli yedek parçalara ayrılır ve yalnız son güncelleme yedeği görünür yapar', async () => {
  const signal = new AbortController().signal;
  const bytes = Buffer.alloc(3 * 1024 * 1024);
  bytes.write('RSMCFG\x01');
  const patches = [];
  const client = new GitHubBackup(async (url, options) => {
    if (options.method === 'POST') return Response.json({ id: gistId, owner: user, public: false });
    assert.equal(url, 'https://api.github.com/gists/' + gistId);
    assert.equal(options.method, 'PATCH');
    patches.push(JSON.parse(options.body));
    return Response.json({});
  });
  await client.upload({ accountId: user.id }, secret, bytes, signal, () => {});
  assert.equal(patches.length, 2);
  assert.equal(patches[0].description, undefined);
  assert.equal(patches[0].files['workspace.rsmcfg.json'], undefined);
  assert.ok(patches[1].description);
  assert.equal(JSON.parse(patches[1].files['workspace.rsmcfg.json'].content).parts, 6);
});

test('GitHub herkese açık veya yanlış hesapta açılan Gist’e kasa yedeği yazmaz', async () => {
  const signal = new AbortController().signal;
  for (const unsafe of [{ id: gistId, public: true, owner: user }, { id: gistId, public: false, owner: { id: 99 } }]) {
    const client = new GitHubBackup(async (_, { method }) => {
      assert.equal(method, 'POST');
      return Response.json(unsafe);
    });
    await assert.rejects(client.upload({ accountId: user.id }, secret, Buffer.from('RSMCFG\x01'), signal, () => {}), { status: 403 });
  }
});

test('kullanıcının iptali ve kasa kilidi bekleyen GitHub bağlantısını durdurur', async (t) => {
  const vault = await testArea(t);
  const service = await vault('source');
  await service.request('POST', '/api/vault/setup', { password });
  const client = { connect: (signal) => new Promise((resolve, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })) };
  let pending = service.github('connect', client);
  await service.github('cancel', client);
  assert.equal(await pending, null);
  pending = service.github('connect', client);
  service.lock('manual');
  await assert.rejects(pending, { status: 423 });
  await service.request('POST', '/api/vault/unlock', { password });
  assert.equal(await service.github('status', client), null);
});
