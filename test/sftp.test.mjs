import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ssh2 from 'ssh2';
import { sshFixture, until } from './shell-fixture.mjs';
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

test('SFTP silme yalnız doğru oturumdaki tek kullanımlık açık onayla başlar', async t => {
  const { runtime, files, events } = await setup(t);
  const remove = () => runtime.command('sftp', { ...target, operation: 'remove', path: '/',
    promptId: 'dialog', items: [{ name: 'note.txt', dir: false }] });
  for (const confirmed of [false, true]) {
    events.length = 0;
    const pending = remove();
    const prompt = await until(() => events.find(e => e.t === 'sftp-confirm-removal'));
    assert.equal(prompt.count, 1);
    assert.equal(prompt.paths, '"/note.txt"');
    assert.equal(prompt.promptId, 'dialog');
    const reply = { ...target, request_id: prompt.request_id, confirmed };
    await assert.rejects(runtime.command('reply', { ...reply, generation: 2 }), { status: 404 });
    assert.ok(files.has('/note.txt'));
    await runtime.command('reply', reply);
    assert.deepEqual(await pending, confirmed ? { removed: 1 } : { cancelled: true });
    await assert.rejects(runtime.command('reply', reply), { status: 409 });
    assert.equal(files.has('/note.txt'), !confirmed);
  }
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
    const local = await mkdtemp(path.join(os.tmpdir(), 'rsm-upload-local-'));
    t.after(() => rm(local, { recursive: true, force: true }));
    const source = path.join(local, 'folder');
    await mkdir(path.join(source, 'empty'), { recursive: true });
    await writeFile(path.join(source, 'zero'), '');
    const data = Buffer.alloc(2 * 1024 * 1024 + 1, 42);
    await writeFile(path.join(source, '.large'), data);
    await symlink(local, path.join(source, 'link'));
    const uploaded = await runtime.uploadDropped({ ...target, sudoId, path: cwd }, [source]);
    assert.deepEqual(uploaded, { files: 2, folders: 2, skipped: 1 });
    assert.deepEqual(await readFile(cwd + '/folder/.large'), data);
    assert.equal((await stat(cwd + '/folder/zero')).size, 0);
    assert.ok(!existsSync(cwd + '/folder/link'));
    const original = (await stat(cwd + '/keep')).mode;
    await symlink(cwd + '/keep', cwd + '/folder/remote-link');
    const permissions = await request('op', { body: { op: 'chmod', path: cwd + '/folder', scope: 'all', mode: '750' } });
    assert.deepEqual(permissions, { changed: 4 });
    assert.equal((await stat(cwd + '/folder/empty')).mode & 0o777, 0o750);
    assert.equal((await stat(cwd + '/folder/.large')).mode & 0o777, 0o750);
    assert.equal((await stat(cwd + '/keep')).mode, original);
    const remove = () => request('remove', { path: cwd, items: [{ name: 'dir', dir: true }] });
    assert.deepEqual(await remove(), { cancelled: true });
    assert.ok(existsSync(cwd + '/dir/sub/.hidden'));
    allow = true;
    assert.deepEqual(await remove(), { removed: 4 });
    assert.equal(await readFile(cwd + '/keep', 'utf8'), 'keep');
    assert.ok(!existsSync(cwd + '/dir'));
    await runtime.command('sftp-sudo', { ...target, enabled: false, sudoId });
    await assert.rejects(request('list'), { status: 409 });
    assert.deepEqual(audit, ['sftp.sudo_opened', 'sftp.uploaded', 'sftp.permissions_changed', 'sftp.removed', 'sftp.sudo_closed']);
    await runtime.command('sftp-sudo', { ...enable });
    runtime.lock();
    assert.equal(entry.sudo, undefined);
  });

test('SFTP klasör seçimi ve bırakma, dizin yapısını, gizli dosyaları ve boş klasörleri korur', async t => {
  const { runtime, files, events, audit } = await setup(t);
  const root = await mkdtemp(path.join(os.tmpdir(), 'rsm-upload-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const local = path.join(root, 'Çalışma 1');
  await mkdir(path.join(local, 'alt', 'boş'), { recursive: true });
  await writeFile(path.join(local, '.gizli'), 'gizli');
  await writeFile(path.join(local, 'alt', 'dosya'), 'yeni');
  await writeFile(path.join(root, 'tek'), 'ayrı');
  runtime.dialogs.openFolders = () => [local];
  const dest = { ...target, path: '/' };
  const result = await runtime.command('upload-local', { ...dest, folders: true });
  assert.deepEqual(result, { files: 2, folders: 3, skipped: 0 });
  assert.equal(files.get('/Çalışma 1/.gizli').data.toString(), 'gizli');
  assert.equal(files.get('/Çalışma 1/alt/dosya').data.toString(), 'yeni');
  assert.equal(files.get('/Çalışma 1/alt/boş').mode, 0o40755);
  assert.equal(new Set(events.filter(e => e.t === 'transfer').map(e => e.transfer_id)).size, 1);
  files.get('/Çalışma 1/alt/dosya').data = Buffer.from('eski');
  runtime.dialogs.confirm = message => message.includes('.gizli');
  assert.deepEqual(await runtime.uploadDropped(dest, [local, path.join(root, 'tek')]), { files: 2, folders: 3, skipped: 1 });
  assert.equal(files.get('/Çalışma 1/alt/dosya').data.toString(), 'eski');
  assert.equal(files.get('/tek').data.toString(), 'ayrı');
  assert.deepEqual(audit, ['sftp.uploaded', 'sftp.uploaded']);
  await assert.rejects(runtime.uploadDropped(dest, ['relative']), { status: 400 });
  await assert.rejects(runtime.uploadDropped({ ...dest, generation: 2 }, [local]), { status: 404 });
  files.set('/Çalışma 1', { mode: 0o120777 });
  await assert.rejects(runtime.uploadDropped(dest, [local]), /Sembolik bağlantı/);
  assert.equal(await runtime.command('upload-local', { ...dest, paths: [local] }), null);
});

test('SFTP klasör aktarımı durdurulunca sıradaki öğeye geçilmez', async t => {
  const { runtime, files } = await setup(t);
  const root = await mkdtemp(path.join(os.tmpdir(), 'rsm-stop-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'sub'));
  await writeFile(path.join(root, 'sub', 'file'), 'fixture');
  runtime.send = event => {
    if (event.t === 'transfer' && !event.done) {
      void runtime.command('cancel-transfer', { ...target, transfer_id: event.transfer_id });
    }
  };
  await assert.rejects(runtime.uploadDropped({ ...target, path: '/' }, [root]), { status: 409 });
  assert.deepEqual([...files.keys()], ['/note.txt']);
});

test('SFTP chmod kapsamını klasör için zorunlu tutar, yalnız klasörler ile tüm içerik seçeneklerini ayırır', async t => {
  const { runtime, files } = await setup(t);
  files.set('/data', { mode: 0o40750 });
  files.set('/data/sub', { mode: 0o40710 });
  files.set('/data/sub/.txt', { mode: 0o100640, data: Buffer.alloc(0) });
  files.set('/data/link', { mode: 0o120777 });
  const modes = () => [...files.values()].map(f => f.mode & 0o7777);
  const apply = (scope, mode = '755', file = '/data') => runtime.command('sftp', {
    ...target, operation: 'op', body: { op: 'chmod', path: file, mode, scope },
  });
  await assert.rejects(apply(), { status: 400 });
  await assert.rejects(apply('unknown'), { status: 400 });
  await assert.rejects(apply('all', '888'), { status: 400 });
  await assert.rejects(apply('self', '700', '/data/link'), /Sembolik bağlantı/);
  assert.deepEqual(await apply('self'), { changed: 1 });
  assert.deepEqual(modes(), [0o640, 0o755, 0o710, 0o640, 0o777]);
  assert.deepEqual(await apply('folders', '2750'), { changed: 2 });
  assert.deepEqual(modes(), [0o640, 0o2750, 0o2750, 0o640, 0o777]);
  assert.deepEqual(await apply('all', '700'), { changed: 3 });
  assert.deepEqual(modes(), [0o640, 0o700, 0o700, 0o700, 0o777]);
});
