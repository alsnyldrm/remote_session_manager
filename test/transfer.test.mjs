import assert from 'node:assert/strict';
import { normalizeBurgundyPalette } from '../src/shell/palettes.mjs';
import { paletteOperation, palettesOf, validatePalettes } from '../src/palettes.mjs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readCsv } from '../src/csv.mjs';
import { readConnectionFile } from '../src/transfer.mjs';
import { LocalService } from '../src/service.mjs';
import { encodeConfig, FileStore } from '../src/store.mjs';

const sourcePassword = 'Örnek kaynak kasa şifresi';
const destinationPassword = 'Örnek hedef kasa şifresi';
const rdpSecret = 'Örnek-uzak-masaüstü-parolası';
const gatewaySecret = 'Örnek-gateway-parolası';
const avatar = Buffer.from('Test profil resmi').toString('base64');
const full = { folders: 'all', connections: 'all', credentials: 'all', settings: true, avatar: true, passwords: true };
const backupFiles = async (store) => (await readdir(store.archivesDirectory)).filter((name) => name.startsWith('workspace-backup-'));
const post = (service, route, body) => service.request('POST', '/api/' + route, body);

async function testArea(t) {
  const folder = await mkdtemp(path.join(tmpdir(), 'rsm-transfer-'));
  const vaults = [];
  t.after(async () => {
    for (const service of vaults) { service.lock('manual'); await service.store.auditQueue; }
    await rm(folder, { recursive: true, force: true });
  });
  return { folder, vaults };
}

async function createVault(area, name, password) {
  const store = await FileStore.initialize(path.join(area.folder, name));
  const service = new LocalService(store, 'test');
  area.vaults.push(service);
  await post(service, 'vault/setup', { password });
  return service;
}

test('eski bordo paletini ve bağlı tercihleri güncel kimliğe taşır', () => {
  const oldId = 'old-burgundy';
  const doc = {
    profile: { prefs: { color_scheme: oldId } },
    space: {
      terminal_palettes: [{ id: oldId, name: 'OLD Bordo' }],
      connections: [
        { options: { color_scheme: oldId } },
        { options: { color_scheme: 'xterm' } },
      ],
    },
  };
  normalizeBurgundyPalette(doc);
  normalizeBurgundyPalette(doc);
  assert.deepEqual(doc.space.terminal_palettes, [{ id: 'burgundy', name: 'Bordo' }]);
  assert.equal(doc.profile.prefs.color_scheme, 'burgundy');
  assert.deepEqual(doc.space.connections.map(({ options }) => options.color_scheme), ['burgundy', 'xterm']);

  const defaultPalettes = {
    profile: { prefs: { color_scheme: oldId } },
    space: { connections: [{ options: { color_scheme: oldId } }] },
  };
  normalizeBurgundyPalette(defaultPalettes);
  assert.equal(defaultPalettes.profile.prefs.color_scheme, 'burgundy');
  assert.equal(defaultPalettes.space.connections[0].options.color_scheme, 'burgundy');
});

test('seçilen şifreli çalışma alanı başka bir kasaya taşınır ve işlem öncesi yedek alınır', async (t) => {
  const area = await testArea(t);
  const source = await createVault(area, 'kaynak', sourcePassword);
  const token = source.acquire();
  const parent = await post(source, 'folders', { name: 'Kök' });
  const folder = await post(source, 'folders', { name: 'Laboratuvar', parent_id: parent.id, color: '#4a3347' });
  await post(source, 'folders', { name: 'Seçilmemiş' });
  const credential = await post(source, 'credentials', { name: 'Aktarılacak hesap', username: 'deneme', domain: 'LAB', password: rdpSecret });
  await post(source, 'credentials', { name: 'Seçilmemiş hesap', password: 'OtherFixtureSecret' });
  const connection = await post(source, 'connections', { name: 'Aktarılacak', host: 'selected.example.test', folder_id: folder.id,
    credential_id: credential.id, gateway_password: gatewaySecret, options: { security: 'nla', drive: true }, favorite: true });
  await post(source, 'connections', { name: 'Seçilmemiş', host: 'other.example.test' });
  const preference = { theme: 'light', ui_font: 'Ubuntu Mono', sidebar_width: 480, vault_timeout: 0, tree_expanded: [parent.id, folder.id] };
  await source.request('PUT', '/api/profile/preferences', { prefs: preference });
  await source.setAvatar(token, avatar);
  Object.assign(preference, { timezone: 'Europe/Istanbul', time_format: '12' });
  await source.save({ ...source.doc, profile: { ...source.profile, prefs: preference } });
  assert.equal(source.transferInfo(token).path, source.store.workspace);

  const file = path.join(area.folder, 'seçilen.rsmcfg');
  const selection = { ...full, folders: 'related', connections: [connection.id], credentials: [credential.id] };
  await assert.rejects(source.exportTransfer(token, file, 'rsmcfg', { selection, password: 'Geçersiz kasa şifresi' }), { status: 403 });
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  await source.exportTransfer(token, file, 'rsmcfg', { selection, password: sourcePassword });
  const bytes = await readFile(file);
  assert.ok(bytes.subarray(0, 6).equals(Buffer.from('RSMCFG')));
  for (const value of [sourcePassword, rdpSecret, gatewaySecret, 'selected.example.test', avatar]) assert.ok(!bytes.includes(value));

  const transferred = await source.store.unlock(sourcePassword, bytes);
  assert.notEqual(transferred.doc.profile.id, source.profile.id);
  assert.notDeepEqual(transferred.key, source.key);
  assert.notDeepEqual(transferred.salt, source.session.salt);
  assert.deepEqual(transferred.doc.profile.prefs, preference);
  assert.equal(transferred.doc.profile.avatar, avatar);
  assert.deepEqual(transferred.doc.space.connections.map((row) => row.id), [connection.id]);
  assert.deepEqual(transferred.doc.space.folders.map((row) => row.id), [parent.id, folder.id]);
  assert.notDeepEqual(transferred.doc.space.connections[0].secrets, source.doc.space.connections[0].secrets);
  transferred.key.fill(0);
  transferred.fileKey.fill(0);

  const exactBackup = path.join(area.folder, 'tam.rsmcfg');
  await source.exportTransfer(token, exactBackup, 'backup', {});
  assert.deepEqual(await readFile(exactBackup), await source.store.readConfig());
  await assert.rejects(source.exportTransfer(token, source.store.workspace, 'backup', {}), { status: 400 });

  const destination = await createVault(area, 'hedef', destinationPassword);
  const existing = await post(destination, 'connections', { name: 'Mevcut', host: 'keep.example.test' });
  const current = await destination.store.readConfig();
  const destToken = destination.acquire();
  const chosen = destination.selectTransferFile(destToken, file);
  await assert.rejects(destination.applyTransfer(destToken, chosen.id, full), { status: 409 });
  await assert.rejects(destination.previewTransfer(destToken, chosen.id, destinationPassword), { status: 403 });
  assert.deepEqual(await destination.store.readConfig(), current);
  assert.deepEqual(await backupFiles(destination.store), []);
  const preview = await destination.previewTransfer(destToken, chosen.id, sourcePassword);
  assert.equal(preview.connections.length, 1);
  assert.equal(preview.credentials.length, 1);
  assert.equal(preview.passwords, true);
  assert.ok(!JSON.stringify(preview).includes(rdpSecret));
  const pendingKey = destination.pendingTransfer.preview.key;
  assert.deepEqual(await destination.applyTransfer(destToken, chosen.id, full), { folders_created: 2, connections_created: 1,
    credentials_created: 1, duplicates: 0, settings: true, avatar: true, backup: true });
  assert.ok(pendingKey.every((byte) => byte === 0));
  const [backup] = await backupFiles(destination.store);
  assert.deepEqual(await readFile(path.join(destination.store.archivesDirectory, backup)), current);
  assert.ok(destination.doc.space.connections.some((row) => row.id === existing.id));
  const imported = destination.connection(destToken, connection.id, true);
  assert.equal(imported.credentials.password, rdpSecret);
  assert.equal(imported.credentials.gateway_password, gatewaySecret);
  assert.equal(imported.options.drive, true);
  assert.equal(imported.favorite, true);
  assert.equal(destination.profile.avatar, avatar);

  const retry = destination.selectTransferFile(destToken, file);
  await destination.previewTransfer(destToken, retry.id, sourcePassword);
  const repeated = await destination.applyTransfer(destToken, retry.id, full);
  assert.equal(repeated.duplicates, 4);
  assert.equal(repeated.backup, false);
  assert.equal((await backupFiles(destination.store)).length, 1);

  destination.lock('manual');
  await post(destination, 'vault/unlock', { password: destinationPassword });
  const reopened = destination.acquire();
  assert.deepEqual(destination.profile.prefs, preference);
  assert.equal(destination.connection(reopened, connection.id, true).credentials.password, rdpSecret);
  const audit = await readFile(destination.store.auditPath, 'utf8');
  assert.match(audit, /transfer\.imported\.rsmcfg/);
  for (const value of [rdpSecret, gatewaySecret, sourcePassword, destinationPassword, 'seçilen.rsmcfg', 'selected.example.test']) {
    assert.ok(!audit.includes(value));
  }
});

test('parolasız .rsmcfg kapsamı, CSV, doğrulama ve kasa kilidi seçilen aktarımı korur', async (t) => {
  const area = await testArea(t);
  const vault = await createVault(area, 'kasa', sourcePassword);
  const token = vault.acquire();
  const folder = await post(vault, 'folders', { name: '@Türkiye' });
  await post(vault, 'folders', { name: 'Boş klasör' });
  const connection = await post(vault, 'connections', { name: '=Ekran', host: 'csv.example.test', folder_id: folder.id,
    username: 'SecretUserName', password: rdpSecret, gateway_password: gatewaySecret, options: { description: "'Alıntı", console: true } });
  await vault.setAvatar(token, avatar);
  const file = path.join(area.folder, 'parolasız.rsmcfg');
  const selection = { ...full, folders: 'none', settings: false, avatar: false, passwords: false };
  await vault.exportTransfer(token, file, 'rsmcfg', { selection, password: sourcePassword });
  const opened = await vault.store.unlock(sourcePassword, await readFile(file));
  assert.deepEqual(opened.transfer, { settings: false, avatar: false });
  assert.deepEqual(opened.doc.profile.prefs, {});
  assert.equal(opened.doc.profile.avatar, null);
  assert.equal(opened.doc.space.connections[0].folder_id, null);
  assert.deepEqual(Object.keys(opened.doc.space.connections[0].secrets), ['username']);
  opened.key.fill(0);
  opened.fileKey.fill(0);

  const csvFile = path.join(area.folder, 'list.csv');
  await vault.exportTransfer(token, csvFile, 'csv', { selection: full });
  const csv = await readFile(csvFile);
  assert.match(csv.toString(), /"'=Ekran"/);
  for (const value of [rdpSecret, gatewaySecret, 'SecretUserName', 'CredentialPassword', avatar]) assert.ok(!csv.includes(value));
  const { entries } = readCsv(csv);
  assert.equal(entries.length, 3);
  assert.deepEqual(entries[2].path, ['@Türkiye']);
  assert.equal(entries[2].connection.name, '=Ekran');
  assert.equal(entries[2].connection.options.description, "'Alıntı");
  assert.equal(entries[2].connection.options.console, true);
  const csvSource = vault.selectTransferFile(token, csvFile);
  assert.deepEqual(await vault.previewTransfer(token, csvSource.id), { rows: 3, skipped: 0 });
  const csvResult = await vault.applyTransfer(token, csvSource.id);
  assert.equal(csvResult.duplicates, 1);
  assert.equal(csvResult.backup, false);

  const damaged = path.join(area.folder, 'bozuk.rsmcfg');
  const doc = structuredClone(vault.doc);
  doc.space.folders[0].parent_id = folder.id;
  await writeFile(damaged, encodeConfig(doc, vault.session.fileKey, vault.session.salt, vault.key));
  const bad = vault.selectTransferFile(token, damaged);
  await assert.rejects(vault.previewTransfer(token, bad.id, sourcePassword), { status: 400 });
  assert.deepEqual(await backupFiles(vault.store), []);
  const inspected = vault.selectTransferFile(token, file);
  const preview = await vault.previewTransfer(token, inspected.id, sourcePassword);
  assert.equal(preview.settings, false);
  assert.equal(preview.passwords, false);
  const key = vault.pendingTransfer.preview.key;
  vault.lock('manual');
  assert.ok(key.every((byte) => byte === 0));
  await assert.rejects(vault.applyTransfer(token, inspected.id, full), { status: 423 });
  await assert.rejects(vault.exportTransfer(token, csvFile, 'csv', { selection: full }), { status: 423 });
  await post(vault, 'vault/unlock', { password: sourcePassword });
  assert.equal(vault.connection(vault.acquire(), connection.id, true).credentials.password, rdpSecret);
});

test('RDP ve SSH klasörleri kasa açılırken ve şifreli dosya aktarılırken korunur', async (t) => {
  const area = await testArea(t);
  const vault = await createVault(area, 'eski', sourcePassword);
  const rdp = await post(vault, 'folders', { name: 'RDP' });
  const ssh = await post(vault, 'folders', { name: 'SSH' });
  const lab = await post(vault, 'folders', { name: 'Laboratuvar', parent_id: rdp.id });
  const sshLab = await post(vault, 'folders', { name: 'Laboratuvar', parent_id: ssh.id });
  const child = await post(vault, 'folders', { name: 'Ağ', parent_id: sshLab.id, icon: 'server' });
  const credential = await post(vault, 'credentials', { name: 'Laboratuvar hesabı', username: 'deneme', password: rdpSecret });
  const desktop = await post(vault, 'connections', { name: 'Masaüstü', host: 'desktop.example.test', folder_id: lab.id, credential_id: credential.id });
  const terminal = await post(vault, 'connections', { name: 'Terminal', protocol: 'ssh', host: 'terminal.example.test', folder_id: sshLab.id, password: 'Örnek SSH şifresi' });
  const serial = await post(vault, 'connections', { name: 'Konsol', protocol: 'serial', host: 'COM3', folder_id: ssh.id });
  await vault.request('PUT', '/api/profile/preferences', { prefs: { tree_expanded: [rdp.id, sshLab.id, child.id], session_browser_folder: sshLab.id } });
  const before = await vault.store.readConfig();
  const legacy = path.join(area.folder, 'eski.rsmcfg');
  await writeFile(legacy, before);

  vault.lock('manual');
  await post(vault, 'vault/unlock', { password: sourcePassword });
  const token = vault.acquire();
  const folderTree = [[rdp.id, null], [ssh.id, null], [lab.id, rdp.id], [sshLab.id, ssh.id], [child.id, sshLab.id]];
  const connectionFolders = [[desktop.id, lab.id], [terminal.id, sshLab.id], [serial.id, ssh.id]];
  assert.deepEqual(await vault.store.readConfig(), before);
  assert.deepEqual(vault.doc.space.folders.map((folder) => [folder.id, folder.parent_id]), folderTree);
  assert.deepEqual(vault.doc.space.connections.map((conn) => [conn.id, conn.folder_id]), connectionFolders);
  assert.deepEqual(vault.profile.prefs.tree_expanded, [rdp.id, sshLab.id, child.id]);
  assert.equal(vault.profile.prefs.session_browser_folder, sshLab.id);
  assert.equal(vault.connection(token, desktop.id, true).credentials.password, rdpSecret);
  assert.equal(vault.connection(token, terminal.id, true).credentials.password, 'Örnek SSH şifresi');

  const selected = vault.selectTransferFile(token, legacy);
  assert.equal((await vault.previewTransfer(token, selected.id, sourcePassword)).folders, 5);
  assert.equal((await vault.applyTransfer(token, selected.id, full)).backup, false);
  assert.deepEqual(await backupFiles(vault.store), []);

  const destination = await createVault(area, 'hedef', destinationPassword);
  const destinationToken = destination.acquire();
  const incoming = destination.selectTransferFile(destinationToken, legacy);
  assert.equal((await destination.previewTransfer(destinationToken, incoming.id, sourcePassword)).folders, 5);
  assert.equal((await destination.applyTransfer(destinationToken, incoming.id, full)).folders_created, 5);
  assert.deepEqual(destination.doc.space.folders.map((folder) => [folder.id, folder.parent_id]), folderTree);
  assert.deepEqual(destination.doc.space.connections.map((conn) => [conn.id, conn.folder_id]), connectionFolders);
});

test('tek aktarım akışı dosya türünü tanır ve karma listeyi tekrar içe aktarmada çoğaltmaz', async (t) => {
  const area = await testArea(t);
  const vault = await createVault(area, 'hedef', sourcePassword);
  const token = vault.acquire();
  const list = path.join(area.folder, 'karışık.CSV');
  await writeFile(list, 'name;host;folder;protocol;description\nEkran;rdp.example.test;RDP/Laboratuvar;rdp;Test RDP\nTerminal;ssh.example.test;SSH/Laboratuvar;ssh;Test SSH\n');
  const xsh = path.join(area.folder, 'Ağ Erişimi.XSH');
  await writeFile(xsh, Buffer.from('\uFEFF[CONNECTION]\nProtocol=SSH\nHost=xshell.example.test\nPort=2222\n[USERAUTH]\nUserName=fixture\n', 'utf16le'));
  const config = path.join(area.folder, 'ssh_config');
  await writeFile(config, 'Host hedef\n HostName target.example.test\n ProxyJump atlama\nHost atlama\n HostName jump.example.test\n');
  const apply = async (file, format, options) => {
    const selected = vault.selectTransferFile(token, file);
    assert.equal(selected.format, format);
    assert.ok((await vault.previewTransfer(token, selected.id)).rows > 0);
    return vault.applyTransfer(token, selected.id, options);
  };

  assert.throws(() => vault.selectTransferFile(token, 'komutlar.qbl'), { status: 400 });
  const imported = await apply(list, 'csv');
  assert.equal(imported.connections_created, 2);
  assert.equal(imported.folders_created, 4);
  const repeated = await apply(list, 'csv');
  assert.equal(repeated.duplicates, 2);
  assert.equal(repeated.backup, false);
  const [rdp, rdpLab, ssh, sshLab] = vault.doc.space.folders;
  assert.deepEqual(vault.doc.space.folders.map(({ name, parent_id }) => [name, parent_id]),
    [['RDP', null], ['Laboratuvar', rdp.id], ['SSH', null], ['Laboratuvar', ssh.id]]);
  assert.deepEqual(vault.doc.space.connections.map(({ protocol, folder_id }) => [protocol, folder_id]), [['rdp', rdpLab.id], ['ssh', sshLab.id]]);

  await apply(xsh, 'xsh', { folder_id: sshLab.id });
  await apply(config, 'ssh_config');
  const sessions = vault.doc.space.connections;
  assert.equal(sessions.find((conn) => conn.name === 'Ağ Erişimi').folder_id, sshLab.id);
  assert.equal(sessions.find((conn) => conn.name === 'Ağ Erişimi').port, 2222);
  assert.equal(sessions.find((conn) => conn.name === 'hedef').jump_session_id, sessions.find((conn) => conn.name === 'atlama').id);

  await post(vault, 'connections/bulk', { action: 'update', ids: sessions.slice(0, 2).map((conn) => conn.id), folder_id: null, favorite: true });
  assert.deepEqual(vault.doc.space.connections.slice(0, 2).map(({ folder_id, favorite }) => [folder_id, favorite]), [[null, true], [null, true]]);
  await post(vault, 'sessions/bulk', { action: 'update', ids: [sessions[1].id, sessions[2].id], folder_id: ssh.id });
  assert.deepEqual(vault.doc.space.connections.slice(0, 3).map(({ folder_id }) => folder_id), [null, ssh.id, ssh.id]);
});

test('cam paletleri eski özel görünüm kataloğuna eklenir ve silme kalıcıdır', () => {
  const original = { id: 'e48f5f42-37f6-4866-b266-edb54d501585', name: 'Özel palet', style: 'solid', a: '#102038', b: '#123456', c: '#042345', dark: '#88aaff', light: '#112255' };
  const doc = { space: { palettes: [original], connections: [] }, profile: { prefs: { ui_palette: original.id } } };
  validatePalettes(doc.space);
  assert.deepEqual(palettesOf(doc.space)[0], original);
  const glass = palettesOf(doc.space).filter(({ style }) => style === 'glass');
  assert.equal(new Set(glass.map(({ id }) => id)).size, 10);
  paletteOperation(doc, 'DELETE', glass[0].id);
  const reopened = JSON.parse(JSON.stringify(doc));
  validatePalettes(reopened.space);
  assert.deepEqual(palettesOf(reopened.space), [original, ...glass.slice(1)]);
  assert.equal(reopened.profile.prefs.ui_palette, original.id);
});

test('özel palet RDP ve SSH bağlantılarıyla taşınır ve silinince atamalar temizlenir', async (t) => {
  const area = await testArea(t);
  const source = await createVault(area, 'palet-kaynak', sourcePassword);
  const token = source.acquire();
  const definition = { name: 'Test paleti', style: 'solid', a: '#102038', b: '#123456', c: '#042345', dark: '#88aaff', light: '#112255' };
  const { palettes } = await post(source, 'palettes', definition);
  const palette = palettes.find((row) => row.name === definition.name);
  assert.ok(palette);
  const rdp = await post(source, 'connections', { name: 'Ekran', host: 'rdp.example.test', palette_id: palette.id });
  const ssh = await post(source, 'connections', { name: 'Kabuk', host: 'ssh.example.test', protocol: 'ssh' });
  await post(source, 'connections/bulk', { action: 'update', ids: [rdp.id, ssh.id], palette_id: palette.id });
  await source.request('PUT', '/api/profile/preferences', { prefs: { ui_palette: palette.id } });
  assert.deepEqual(source.doc.space.connections.map((row) => row.palette_id), [palette.id, palette.id]);
  const file = path.join(area.folder, 'palet.rsmcfg');
  await source.exportTransfer(token, file, 'rsmcfg', { selection: { ...full, settings: false }, password: sourcePassword });
  const dest = await createVault(area, 'palet-hedef', destinationPassword);
  const destToken = dest.acquire();
  const selected = dest.selectTransferFile(destToken, file);
  await dest.previewTransfer(destToken, selected.id, sourcePassword);
  await dest.applyTransfer(destToken, selected.id, full);
  const copied = await dest.request('GET', '/api/palettes');
  assert.deepEqual(copied.find((row) => row.id === palette.id), palette);
  assert.deepEqual(dest.doc.space.connections.map((row) => row.palette_id), [palette.id, palette.id]);
  await source.request('DELETE', '/api/palettes/' + palette.id);
  assert.equal(source.profile.prefs.ui_palette, undefined);
  assert.ok(source.doc.space.connections.every((row) => row.palette_id == null));
  await assert.rejects(post(source, 'palettes', { ...definition, a: 'url(https://example.test)' }), { status: 400 });
});

test('terminal paletleri SSH bağlantısıyla taşınır ve silme profil paletini etkilemez', async (t) => {
  const area = await testArea(t);
  const source = await createVault(area, 'terminal-palet-kaynak', sourcePassword);
  const defaults = await source.request('GET', '/api/terminal-palettes');
  assert.deepEqual(defaults.map((row) => row.id),
    ['xshell-black', 'burgundy', 'xterm', 'solarized-dark', 'solarized-light', 'monokai', 'tomorrow-night', 'paper']);
  const theme = { ...defaults[0].theme, background: '#112233', green: '#22aa66' };
  const { palettes } = await post(source, 'terminal-palettes', { name: 'Terminal Test Paleti', theme });
  const id = palettes.find((palette) => palette.name === 'Terminal Test Paleti').id;
  const definition = { name: 'Güncel Terminal Paleti', theme: { ...theme, background: '#224466' } };
  const { palettes: updated } = await source.request('PUT', '/api/terminal-palettes/' + id, definition);
  assert.deepEqual(updated.find((palette) => palette.id === id), { id, ...definition });
  const rdp = await post(source, 'connections', { name: 'Masaüstü', host: 'rdp.example.test' });
  const ssh = await post(source, 'connections', { name: 'Terminal', host: 'ssh.example.test', protocol: 'ssh' });
  await post(source, 'connections/bulk', { action: 'update', ids: [rdp.id, ssh.id], options: { color_scheme: id } });
  assert.equal(source.doc.space.connections.find((row) => row.id === rdp.id).options.color_scheme, undefined);
  assert.equal(source.doc.space.connections.find((row) => row.id === ssh.id).options.color_scheme, id);
  await source.request('PUT', '/api/prefs', { prefs: { color_scheme: id, ui_palette: 'gradient-forest' } });

  const file = path.join(area.folder, 'terminal-palet.rsmcfg');
  await source.exportTransfer(source.acquire(), file, 'rsmcfg', { selection: { ...full, settings: false }, password: sourcePassword });
  const target = await createVault(area, 'terminal-palet-hedef', destinationPassword);
  const token = target.acquire();
  const selected = target.selectTransferFile(token, file);
  await target.previewTransfer(token, selected.id, sourcePassword);
  await target.applyTransfer(token, selected.id, full);
  assert.deepEqual((await target.request('GET', '/api/terminal-palettes')).find((palette) => palette.id === id), { id, ...definition });
  assert.equal(target.doc.space.connections.find((row) => row.id === ssh.id).options.color_scheme, id);

  await source.request('DELETE', '/api/terminal-palettes/' + id);
  assert.equal(source.doc.space.connections.find((row) => row.id === ssh.id).options.color_scheme, '');
  assert.equal(source.profile.prefs.color_scheme, undefined);
  assert.equal(source.profile.prefs.ui_palette, 'gradient-forest');
  await assert.rejects(post(source, 'terminal-palettes', { ...definition, theme: { ...theme, background: 'url(https://example.test)' } }), { status: 400 });
});

test('klasör ayarları ve şablonlar protokolü, kasa sınırını ve seçili alanları korur', async t => {
  const area = await testArea(t);
  const vault = await createVault(area, 'kaynak', sourcePassword);
  const root = await post(vault, 'folders', { name: 'Merkez' });
  const child = await post(vault, 'folders', { name: 'Ağ', parent_id: root.id });
  const save = (id, protocol, patch, count) => vault.request('PUT', '/api/folders/' + id + '/settings', { protocol, patch, count });
  const tree = () => vault.request('GET', '/api/tree');
  const credential = await post(vault, 'credentials', { name: 'SSH', protocol: 'ssh' });
  const patch = { port: 2222, options: { keepalive: 45, auto_reconnect: false, auth_profile_id: credential.id } };
  const template = await post(vault, 'folder-templates', { name: 'Uzak ağ', protocol: 'ssh', patch });
  await save(root.id, 'ssh', template.patch, 0);
  await vault.request('PUT', '/api/folders/' + root.id, { name: 'Yeni merkez' });
  const session = (protocol, folder_id) => post(vault, 'connections', { name: protocol, host: 'host.example.test', protocol, folder_id });
  assert.equal((await session('ssh', root.id)).port, 2222);
  assert.equal((await session('ssh', child.id)).port, 22);
  assert.equal((await session('rdp', child.id)).port, 3389);
  const source = (await tree()).folders.find(f => f.id === root.id);
  await save(child.id, 'ssh', source.settings.ssh, 1);
  await save(root.id, 'rdp', { options: { wallpaper: true } }, 1);
  await assert.rejects(save(child.id, 'ssh', { port: 3333 }, 0), { status: 409 });
  for (const bad of [{ password: 'x' }, { host: 'bad' }, { options: { login_script_enabled: true } }, { options: { keepalive: -10 } }]) {
    await assert.rejects(save(child.id, 'ssh', bad, 1), { status: 400 });
  }
  await vault.request('PUT', '/api/folder-templates/' + template.id, { protocol: 'ssh', name: 'Yeni', patch: { port: 3333 } });
  vault.lock('manual');
  await assert.rejects(tree(), { status: 423 });
  await post(vault, 'vault/unlock', { password: sourcePassword });
  const saved = await tree();
  assert.equal(saved.connections.find(c => c.protocol === 'rdp').options.wallpaper, true);
  assert.ok(saved.sessions.every(c => c.port === 2222 && c.options.keepalive === 45 && c.credential_id === credential.id));
  assert.deepEqual(saved.folders.find(f => f.id === child.id).settings.ssh, patch);
  const file = path.join(area.folder, 'ayarlar.rsmcfg');
  await vault.exportTransfer(vault.acquire(), file, 'rsmcfg', { selection: { ...full, credentials: [] }, password: sourcePassword });
  const dest = await createVault(area, 'hedef', destinationPassword);
  const token = dest.acquire();
  const incoming = dest.selectTransferFile(token, file);
  await dest.previewTransfer(token, incoming.id, sourcePassword);
  await dest.applyTransfer(token, incoming.id, full);
  const imported = await dest.request('GET', '/api/tree');
  assert.equal(imported.folder_templates[0].patch.port, 3333);
  assert.equal(imported.folders.find(f => f.id === child.id).settings.ssh.options.auth_profile_id, '');
  await vault.request('DELETE', '/api/folder-templates/' + template.id);
  await vault.request('DELETE', '/api/folders/' + root.id + '/settings', { protocol: 'ssh' });
  assert.equal((await tree()).folder_templates.length, 0);
  assert.equal((await session('ssh', root.id)).port, 22);
  assert.equal((await session('ssh', child.id)).port, 2222);
});

test('mRemoteNG XML ve ters sıralı CSV aynı hedef ağacına güvenli ve tekrarsız aktarılır', async (t) => {
  const area = await testArea(t);
  const vault = await createVault(area, 'hedef', sourcePassword);
  const token = vault.acquire();
  const target = await post(vault, 'folders', { name: 'Hedef' });
  const xml = path.join(area.folder, 'mRemoteNG.XML');
  const csv = path.join(area.folder, 'mRemoteNG.CSV');
  await writeFile(xml, Buffer.from(`\uFEFF<?xml version="1.0"?>
    <mrng:Connections xmlns:mrng="http://mremoteng.org" FullFileEncryption="false">
      <Node Type="Container" Name="İş &amp; Ağ" Protocol="RDP" Port="3390" Username="örnek" Domain="LAB">
        <Node Type="Container" Name="Boş"/>
        <Node Type="Container" Name="Alt" InheritProtocol="true" InheritPort="true" InheritUsername="true" InheritDomain="true">
          <Node Type="Connection" Name="Masa" Hostname="win.test" InheritProtocol="true" InheritPort="true"
            InheritUsername="true" InheritDomain="true" Descr="Test" ConnectToConsole="true" Password="IGNORED" OpeningCommand="IGNORED"/>
          <Node Type="Connection" Name="Kabuk" Hostname="linux.test" Protocol="SSH2" Port="2222"><PluginData>IGNORED</PluginData></Node>
          <Node Type="Connection" Name="Web" Hostname="web.test" Protocol="HTTP"/>
        </Node>
      </Node>
    </mrng:Connections>`, 'utf16le'));
  await writeFile(csv, [
    'Name;Id;Parent;NodeType;Description;Hostname;Protocol;Port;InheritProtocol;InheritPort',
    'Masa;1;B;Connection;"Satır; bir";win.test;SSH2;22;True;True;',
    'Kabuk;2;b;Connection;;linux.test;SSH2;2222;False;False;',
    'Alt;b;a;Container;;;RDP;3390;False;False;',
    'Boş;c;a;Container;;;;;False;False;',
    'İş & Ağ;a;external;Container;;;;;False;False;',
  ].join('\r\n'));
  const selected = vault.selectTransferFile(token, xml);
  assert.equal(selected.format, 'xml');
  assert.deepEqual(await vault.previewTransfer(token, selected.id), { rows: 5, skipped: 1, mRemoteNG: true });
  assert.equal(JSON.stringify(vault.pendingTransfer.preview).includes('IGNORED'), false);
  const destination = { folder_id: target.id };
  const result = await vault.applyTransfer(token, selected.id, destination);
  assert.equal(result.backup, true);
  const [root, group, empty, sub] = vault.doc.space.folders;
  assert.equal(group.name, 'İş & Ağ');
  assert.equal(group.parent_id, root.id);
  assert.equal(empty.parent_id, group.id);
  assert.equal(sub.parent_id, group.id);
  const [rdp, ssh] = vault.doc.space.connections;
  assert.equal(rdp.folder_id, sub.id);
  assert.equal(ssh.folder_id, sub.id);
  assert.equal(rdp.port, 3390);
  assert.equal(rdp.options.description, 'Test');
  assert.equal(rdp.options.console, true);
  assert.equal(ssh.protocol, 'ssh');
  const again = vault.selectTransferFile(token, csv);
  assert.equal((await vault.previewTransfer(token, again.id)).rows, 5);
  const repeated = await vault.applyTransfer(token, again.id, destination);
  assert.equal(repeated.duplicates, 2);
  assert.equal(repeated.backup, false);
});

test('mRemoteNG bozuk ağaç, DTD, tam şifreleme ve fazla derinlikte aktarımı reddeder', () => {
  const xml = (text) => readConnectionFile(Buffer.from(text), 'xml');
  for (const text of [
    '<Connections FullFileEncryption="true">encoded</Connections>',
    '<!DOCTYPE Connections [<!ENTITY x "abc">]><Connections><Node Type="Container" Name="&x;"/></Connections>',
    '<Connections><Node Type="Container" Name="test"></Connections>',
    '<Connections>' + '<Node Type="Container" Name="d">'.repeat(31) + '</Node>'.repeat(31) + '</Connections>',
    '<Other><Node Name="test" Type="Container"/></Other>',
  ]) assert.throws(() => xml(text), { status: 400 });
  const csv = (text) => readCsv(Buffer.from('Name,Id,Parent,NodeType,Hostname,Protocol\n' + text));
  assert.throws(() => csv('A,a,b,Container,,\nB,b,a,Container,,'), { status: 400 });
  assert.throws(() => csv('A,a,,Container,,\nB,a,,Container,,'), { status: 400 });
  const data = csv('A,a,,Container,,\nB,b,a,Connection,linux.test,SSH2');
  assert.deepEqual(data.entries[1].path, ['A']);
  assert.equal(data.entries[1].connection.port, 22);
});
