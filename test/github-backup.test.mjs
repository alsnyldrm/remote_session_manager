import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GitHubBackup } from '../src/github-backup.mjs';
import { LocalService } from '../src/service.mjs';
import { FileStore } from '../src/store.mjs';

const access = 'github_pat_' + 'fixture'.repeat(5);
const password = 'Örnek kasa şifresi';
const connectionPassword = 'Örnek RDP parolası';
const user = { type: 'User', id: 42, login: 'fixture' };
const repo = {
  id: 61, name: 'backup', owner: user, private: true, visibility: 'private', archived: false, disabled: false,
  permissions: { push: true }, default_branch: 'vault',
};
const priorSha = 'a'.repeat(40);
const avatar = Buffer.from('fixture avatar');

async function testArea(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'rsm-github-'));
  const services = [];
  t.after(async () => {
    for (const service of services) {
      service.lock('manual');
      await service.store.auditQueue;
    }
    await rm(directory, { recursive: true, force: true });
  });
  return async (name) => {
    const service = new LocalService(await FileStore.initialize(path.join(directory, name)), 'test');
    services.push(service);
    return service;
  };
}

test('GitHub yedeği şifreleri, profil resmini ve ayarları geri yükler; GitHub anahtarını taşımaz', async (t) => {
  const vault = await testArea(t);
  const service = await vault('source');
  await service.request('POST', '/api/vault/setup', { password });
  const connection = await service.request('POST', '/api/connections', {
    name: 'Test', host: 'fixture.example.test', password: connectionPassword,
  });
  await service.request('PUT', '/api/profile/preferences', { prefs: { theme: 'light', vault_timeout: 0 } });
  const snapshots = [];
  const client = new GitHubBackup(async (url, options) => {
    assert.equal(options.redirect, 'error');
    const target = new URL(url);
    if (target.hostname === 'avatars.githubusercontent.com') {
      assert.equal(options.headers, undefined);
      assert.equal(target.pathname, '/u/42');
      return new Response(avatar);
    }
    assert.equal(target.hostname, 'api.github.com');
    assert.equal(options.headers.Authorization, 'Bearer ' + access);
    if (target.pathname === '/user') return Response.json(user);
    if (target.pathname === '/repos/fixture/backup') return Response.json(repo);
    assert.equal(target.pathname, '/repos/fixture/backup/contents/workspace.rsmcfg');
    if (options.method === 'GET') {
      assert.equal(target.searchParams.get('ref'), 'vault');
      return snapshots.length ? Response.json({ type: 'file', sha: priorSha }) : new Response(null, { status: 404 });
    }
    const body = JSON.parse(options.body);
    assert.equal(body.sha, snapshots.length ? priorSha : undefined);
    assert.equal(body.branch, 'vault');
    snapshots.push(Buffer.from(body.content, 'base64'));
    return new Response(null, { status: 201 });
  });
  const convertPhoto = (bytes) => bytes.toString('base64');
  const connected = await service.github('connect', { access, repository: repo.name }, client, convertPhoto);
  assert.equal(connected.avatar, convertPhoto(avatar));
  assert.deepEqual(connected.link, { login: user.login, repository: repo.name, lastBackup: null });
  const custom = Buffer.from('custom portrait').toString('base64');
  await service.setAvatar(service.acquire(), custom);
  service.lock('manual');
  await assert.rejects(service.github('backup', {}, client, convertPhoto), { status: 423 });
  await service.request('POST', '/api/vault/unlock', { password });
  assert.equal(service.profile.avatar, custom);
  assert.equal((await service.github('backup', {}, client, convertPhoto)).name, 'workspace.rsmcfg');
  await service.github('backup', {}, client, convertPhoto);
  assert.notDeepEqual(snapshots[1], snapshots[0]);
  for (const value of [access, password, connectionPassword, 'fixture.example.test']) assert.ok(!snapshots[0].includes(value));
  await assert.rejects(service.store.unlock('Yanlış kasa şifresi', snapshots[0]), { status: 403 });
  const restored = await vault('restored');
  await restored.request('POST', '/api/vault/import', { bytes: new Uint8Array(snapshots[0]), password });
  assert.equal(restored.connection(restored.acquire(), connection.id, true).credentials.password, connectionPassword);
  assert.deepEqual(restored.profile.prefs, service.profile.prefs);
  assert.equal(restored.profile.avatar, custom);
  assert.equal(restored.doc.githubBackup, undefined);
  assert.equal((await service.github('avatar', {}, client, convertPhoto)).avatar, convertPhoto(avatar));
  await service.github('disconnect', {}, client, convertPhoto);
  assert.equal(await service.github('status', {}, client, convertPhoto), null);
  assert.ok(!(await readFile(service.store.auditPath, 'utf8')).includes(access));
});

test('GitHub istemcisi herkese açık veya sahibi değişmiş depoya yedek yazmaz', async () => {
  const signal = new AbortController().signal;
  for (const unsafeRepo of [{ ...repo, private: false, visibility: 'public' }, { ...repo, owner: { ...user, id: 99 } }, { ...repo, id: 62 }]) {
    const client = new GitHubBackup(async (url, { method }) => {
      assert.equal(method, 'GET');
      assert.equal(url, 'https://api.github.com/repos/fixture/backup');
      return Response.json(unsafeRepo);
    });
    await assert.rejects(client.upload({ login: 'fixture', accountId: 42, repository: 'backup', repositoryId: 61 },
      access, () => assert.fail('Yedek hazırlanmamalı'), signal, () => {}), { status: unsafeRepo.id === 62 ? 409 : 403 });
  }
});

test('Kasa kilidi bekleyen GitHub bağlantısını iptal eder', async (t) => {
  const vault = await testArea(t);
  const service = await vault('source');
  await service.request('POST', '/api/vault/setup', { password });
  const client = { connect: (_, __, signal) => new Promise((resolve, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })) };
  const pending = service.github('connect', { access, repository: 'backup' }, client);
  service.lock('manual');
  await assert.rejects(pending, { status: 423 });
  await service.request('POST', '/api/vault/unlock', { password });
  assert.equal(await service.github('status', {}, client), null);
});
