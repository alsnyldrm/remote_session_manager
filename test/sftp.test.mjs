import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ssh2 from 'ssh2';
import { sshFixture } from './shell-fixture.mjs';
import { TerminalSessions } from '../src/shell/sessions.mjs';
import { removeSelection, sftpError } from '../src/shell/sftp-files.mjs';

const target = { id: 'shell-1', generation: 1 };
const enable = { ...target, enabled: true, confirmed: true };
async function setup(t, exec, confirmRemoval) {
  const fixture = await sshFixture(t, { exec });
  const client = new ssh2.Client();
  const audit = [], events = [];
  const runtime = new TerminalSessions({
    tick() {}, acquire: () => true, same: () => true,
    store: { audit: async event => audit.push(event) },
  }, { dialogs: { confirmRemoval }, send: e => events.push(e) });
  const entry = { ...target, client, status: 'connected', conn: { protocol: 'ssh' },
    controller: new AbortController(), requests: new Map(), servers: [], sockets: [], clients: [client] };
  runtime.sessions.set(entry.id, entry);
  t.after(() => runtime.lock());
  client.connect({ host: '127.0.0.1', port: fixture.port, username: 'tester', password: 'fixture-only-password',
    hostVerifier: key => key.equals(fixture.publicKey.getPublicSSH()) });
  await once(client, 'ready');
  return { runtime, audit, events, entry, files: fixture.files };
}

test('SFTP silme onayı, ad denetimi, bağlantı değişimi ve kısmi hata', async () => {
  const operations = [];
  const attrs = dir => ({ isDirectory: () => dir, isSymbolicLink: () => false });
  const options = {
    directory: '/tmp', items: [{ name: 'dir', dir: true }], guard() {},
    confirm: async () => false,
    call: async (method, file) => {
      if (method === 'realpath') return file;
      if (method === 'lstat') return attrs(file === '/tmp/dir');
      if (method === 'readdir') return ['a', 'b'].map(filename => ({ filename, attrs: attrs(false) }));
      if (file.endsWith('/b')) throw Object.assign(new Error('private'), { code: 3 });
      operations.push([method, file]);
    },
  };
  assert.deepEqual(await removeSelection(options), { cancelled: true });
  options.confirm = async () => true;
  for (const name of ['..', '.', '/', '', '../other', 'sub/file', 'bad\0name']) {
    await assert.rejects(removeSelection({ ...options, items: [{ name, dir: true }] }), { status: 400 });
  }
  await assert.rejects(removeSelection({ ...options, call: (method, file) =>
    method === 'realpath' && file === '/tmp/dir' ? '/other' : options.call(method, file) }), { status: 409 });
  assert.deepEqual(operations, []);
  await assert.rejects(removeSelection(options), error =>
    error.status === 403 && error.message.includes('/tmp/dir/b') && error.message.includes('· 1') && !error.message.includes('private'));
  assert.deepEqual(operations, [['unlink', '/tmp/dir/a']]);
  for (const code of [2, 3, 4, 7, 8, 11, 12, 14, 18]) assert.ok(!sftpError({ code, message: 'private' }).message.includes('private'));
});

test('Normal SFTP kanalında çoklu silme durdurulabilir ve onay sırasında kasa kilidi silmeyi engeller', async t => {
  const { runtime, files, events } = await setup(t, undefined, () => true);
  files.set('/folder', { mode: 0o40750 });
  files.set('/folder/.file', { mode: 0o100600 });
  const remove = () => runtime.command('sftp', { ...target, operation: 'remove', path: '/',
    items: [{ name: 'folder', dir: true }, { name: 'note.txt', dir: false }] });
  runtime.send = event => {
    events.push(event);
    if (event.t === 'sftp-removal') {
      void runtime.command('cancel-transfer', { ...target, transfer_id: event.transfer_id });
    }
  };
  await assert.rejects(remove(), /Silme durduruldu.*[\s\S]*· 1/);
  assert.ok(files.has('/folder') && files.has('/note.txt') && !files.has('/folder/.file'));
  runtime.send = () => {};
  assert.deepEqual(await remove(), { removed: 2 });
  assert.equal(files.size, 0);
  files.set('/folder', { mode: 0o40750 });
  runtime.dialogs.confirmRemoval = () => { runtime.lock(); return true; };
  await assert.rejects(remove(), { status: 423 });
  assert.ok(files.has('/folder'));
});

test('Sudo hata ayrımı, açık onay, gizli istem, başarısız parola ve kapanış', async t => {
  const secret = randomUUID();
  let reason = 'sudo: a password is required', commands = 0;
  const { runtime, audit, events } = await setup(t, (stream, command) => {
    commands++;
    assert.ok(!command.includes(secret));
    stream.on('error', () => {});
    if (command.includes(' -n ')) {
      stream.stderr.write(reason);
      stream.exit(1);
      stream.end();
    } else {
      stream.stderr.write('RSM_SUDO_');
      stream.stderr.write('PASSWORD>');
      stream.once('data', data => {
        assert.ok(data.toString().startsWith(secret + '\n'));
        stream.stderr.write('Sorry, try again.\nRSM_SUDO_PASSWORD>');
      });
    }
  });
  const start = fields => runtime.command('sftp-sudo', { ...enable, ...fields });
  await assert.rejects(start({ confirmed: false }), { status: 400 });
  await assert.rejects(start({ password: 'a\nb' }), { status: 400 });
  assert.equal(commands, 0);
  await assert.rejects(start(), { status: 401 });
  reason = 'sudo: user is not in the sudoers file';
  await assert.rejects(start(), { status: 403 });
  await assert.rejects(start({ password: secret }), { status: 403 });
  assert.equal(commands, 3);
  assert.ok(!JSON.stringify([audit, events]).includes(secret));
  await assert.rejects(runtime.command('sftp', { ...target, operation: 'list', sudoId: 'stale' }), { status: 409 });
});

const server = '/usr/lib/openssh/sftp-server';
test('SSH exec üzerinden OpenSSH ile klasör, gizli öğe, sembolik bağ ve sudo kanalının yalıtımı',
  { skip: !existsSync(server) }, async t => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'rsm-sftp-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await mkdir(path.join(cwd, 'dir/sub'), { recursive: true });
    await writeFile(path.join(cwd, 'dir/sub/.hidden'), 'fixture');
    await writeFile(path.join(cwd, 'keep'), 'keep');
    await symlink(cwd, path.join(cwd, 'dir/link'));
    const secret = randomUUID();
    let allow = false;
    const { runtime, audit, entry } = await setup(t, (stream, command) => {
      assert.ok(!command.includes(secret));
      // Only simulate the sudo prompt. Never run sudo on the test machine.
      const start = () => {
        const child = spawn(server, [], { cwd });
        stream.pipe(child.stdin);
        child.stdout.pipe(stream);
        stream.once('close', () => child.kill());
        child.stdin.on('error', () => {});
      };
      if (command.includes(' -n ')) return start();
      stream.stderr.write('RSM_SUDO_PASSWORD>');
      stream.once('data', data => {
        const end = data.indexOf(10);
        assert.ok(data.subarray(0, end).toString() === secret);
        if (end < data.length - 1) stream.unshift(data.subarray(end + 1));
        start();
      });
    }, (message, detail) => {
      assert.match(message, /root.*alt klasörler/);
      assert.ok(detail.includes(cwd + '/dir'));
      return allow;
    });
    const { sudoId } = await runtime.command('sftp-sudo', { ...enable, password: secret });
    const request = (operation, fields) => runtime.command('sftp', { ...target, sudoId, operation, ...fields });
    assert.equal((await request('list')).path, cwd);
    assert.equal((await runtime.command('sftp', { ...target, operation: 'list' })).path, '/');
    assert.equal((await request('text', { method: 'GET', path: cwd + '/keep' })).content, 'keep');
    const remove = () => request('remove', { path: cwd, items: [{ name: 'dir', dir: true }] });
    assert.deepEqual(await remove(), { cancelled: true });
    assert.ok(existsSync(cwd + '/dir/sub/.hidden'));
    allow = true;
    assert.deepEqual(await remove(), { removed: 4 });
    assert.equal(await readFile(cwd + '/keep', 'utf8'), 'keep');
    assert.ok(!existsSync(cwd + '/dir'));
    await runtime.command('sftp-sudo', { ...target, enabled: false, sudoId });
    await assert.rejects(request('list'), { status: 409 });
    assert.deepEqual(audit, ['sftp.sudo_opened', 'sftp.removed', 'sftp.sudo_closed']);
    await runtime.command('sftp-sudo', { ...enable });
    runtime.lock();
    assert.equal(entry.sudo, undefined);
  });
