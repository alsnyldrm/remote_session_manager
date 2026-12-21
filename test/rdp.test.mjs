import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import selfsigned from 'selfsigned';
import { RdpSessions } from '../src/rdp.mjs';
import { RdpClient } from '../src/rdp/client.mjs';
import { AudioChannel } from '../src/rdp/audio.mjs';
import { ClipboardChannel, DisplayChannel, VirtualChannels } from '../src/rdp/channels.mjs';
import { credssp, NtlmSeal, subjectKey } from '../src/rdp/credssp.mjs';
import { Desktop, FastPath, interleaved, planar } from '../src/rdp/graphics.mjs';
import { Licensing } from '../src/rdp/licensing.mjs';
import { RemoteInput } from '../src/rdp/input.mjs';
import { confirmActive, connectInitial, parseNegotiation, screenSize } from '../src/rdp/protocol.mjs';
import { Reader, SocketReader, asn, asnUInt, be16, bytes, concat, integer, le16, le32, perLength, tlv, tpkt, x224 } from '../src/rdp/wire.mjs';
import { emptySpace, endpointOf, OPTIONS, workspace } from '../src/workspace.mjs';
import { UserError } from '../src/errors.mjs';

const X224_CONFIRM = Buffer.from('0ed000000000000200080001000000', 'hex');
const BLOCK = (type, value) => concat(le16(type, value.length + 4), value);
const CHANNEL_ID = 1003;
const TEST_USER = 1004;

function sendShare(socket, type, body) {
  const pdu = concat(le16(body.length + 6, 0x10 | type, 1002), body);
  sendGlobal(socket, pdu);
}

function sendGlobal(socket, body, channel = CHANNEL_ID) {
  socket.write(x224(concat(bytes(0x68), be16(1, channel), bytes(0x70), perLength(body.length), body)));
}

function sendShareData(socket, type, body) {
  sendShare(socket, 7, concat(le32(0x103ea), bytes(0, 1), le16(body.length + 12), bytes(type, 0), le16(0), body));
}

async function until(read, message) {
  for (let i = 0; i < 160; i++) {
    const result = read();
    if (result) return result;
    await delay(10);
  }
  assert.fail(message);
}

let pem;
const legacyCipherOptions = process.versions.electron ? {} : { ciphers: tls.DEFAULT_CIPHERS + ':@SECLEVEL=0' };
async function endpoint(t, exchange, versions = {}, requested = 1, testCertificate = null, selected = 1) {
  pem ??= await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
    keySize: 2048, algorithm: 'sha256',
    notBeforeDate: new Date(Date.now() - 60_000), notAfterDate: new Date(Date.now() + 86400000),
  });
  const { cert, private: key } = testCertificate ?? pem;
  const secureContext = tls.createSecureContext({ cert, key, ...versions });
  const sockets = new Set();
  const failure = [];
  let attempts = 0;
  const server = net.createServer((tcp) => {
    attempts++;
    sockets.add(tcp);
    tcp.on('close', () => sockets.delete(tcp));
    void (async () => {
      const reader = new SocketReader(tcp);
      const { data } = await reader.frame();
      assert.equal(data[1], 0xe0);
      assert.equal(data.readUInt32LE(11), requested);
      reader.detach();
      const dataConfirm = Buffer.from(X224_CONFIRM);
      dataConfirm.writeUInt32LE(selected, 11);
      const confirm = tpkt(dataConfirm);
      tcp.write(confirm.subarray(0, 3));
      await delay(5);
      tcp.write(confirm.subarray(3));
      const socket = new tls.TLSSocket(tcp, { isServer: true, secureContext });
      const response = new SocketReader(socket);
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      try { await once(socket, 'secure'); }
      catch (error) {
        if (versions.maxVersion && error.code === 'ERR_SSL_UNSUPPORTED_PROTOCOL') return;
        if (testCertificate && error.code === 'ERR_SSL_SSLV3_ALERT_ILLEGAL_PARAMETER') return;
        throw error;
      }
      await exchange(socket, response);
    })().catch((error) => { failure.push(error); tcp.destroy(); });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    for (const socket of sockets) socket.destroy();
    server.close(resolve);
  }));
  const spki = new X509Certificate(cert).publicKey.export({ format: 'der', type: 'spki' });
  return {
    port: server.address().port, failure, get attempts() { return attempts; },
    fingerprint: createHash('sha256').update(spki).digest('hex').toUpperCase().match(/../g).join(':'),
  };
}

test('Electron, RSA şifrelemeye öncelik veren sunucuda imzalama sertifikasıyla RDP oturumu açar',
  { skip: !process.versions.electron && 'Anahtar kullanım denetimi Electron BoringSSL üzerinde uygulanıyor.', timeout: 10000 }, async (t) => {
    const certificate = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
      keySize: 2048, algorithm: 'sha256',
      extensions: [{ name: 'keyUsage', critical: true, digitalSignature: true }, { name: 'extKeyUsage', serverAuth: true }],
    });
    const remote = await endpoint(t, async (socket, reader) => {
      assert.equal(socket.getProtocol(), 'TLSv1.2');
      assert.equal(socket.getCipher().standardName, 'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256');
      await handshake(socket, reader, 11);
    }, { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', honorCipherOrder: true,
      ciphers: 'AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256' }, 11, certificate);
    const app = manager(t, remote, (calls) => { assert.equal(calls.secretReads, 0); return { response: 1 }; });
    app.config.options.security = 'any';
    await app.sessions.command('start', { ...app.body, connection: 'demo', geometry: { width: 640, height: 480, visible: true, selected: true } });
    const status = await until(() => app.calls.events.find((event) => ['connected', 'ended'].includes(event.type)), 'RDP oturumu yanıt vermedi');
    assert.equal(status.type, 'connected', status.message);
    assert.equal(remote.attempts, 3);
    assert.equal(app.calls.prompts, 1);
    assert.equal(app.calls.secretReads, 1);
    assert.equal(app.config.cert_fingerprint, remote.fingerprint);
    assert.deepEqual(remote.failure, []);
  });

async function handshake(socket, reader, requested = 1, refreshSupport = false, cardChannel = 0, displayChannel = 0, cardLogon = false, clipboardChannel = 0,
  { connect = null, audioChannel = 0, gfx = false } = {}) {
  connect ??= (await reader.frame()).data;
  assert.equal(connect.subarray(3, 5).toString('hex'), '7f65');
  if (cardChannel) assert.ok(connect.includes(concat(Buffer.from('rdpdr\0\0\0'), le32(0x80800000))));
  if (!displayChannel && connect.includes(Buffer.from('drdynvc\0'))) displayChannel = 1015;
  if (displayChannel) assert.ok(connect.includes(concat(Buffer.from('drdynvc\0'), le32(0xc0800000))));
  if (clipboardChannel) assert.ok(connect.includes(Buffer.from('cliprdr\0')));
  if (audioChannel) assert.ok(connect.includes(Buffer.from('rdpsnd\0')));
  const ids = [cardChannel, clipboardChannel, audioChannel, displayChannel].filter(Boolean);
  const channels = le16(CHANNEL_ID, ids.length, ...ids, ...(ids.length % 2 ? [0] : []));
  const fields = concat(BLOCK(0x0c01, le32(0x80004, requested)), BLOCK(0x0c02, le32(0, 0)), BLOCK(0x0c03, channels), gfx ? BLOCK(0x0c04, le16(1018)) : Buffer.alloc(0));
  const gcc = concat(Buffer.from('000500147c00012a14760a01010001c0004d63446e', 'hex'), bytes(fields.length), fields);
  socket.write(x224(tlv(bytes(0x7f, 0x66), bytes(0x0a, 1, 0, 2, 1, 0, 0x30, 0), tlv(4, gcc))));
  assert.equal((await reader.frame()).data[3], 4);
  assert.equal((await reader.frame()).data[3], 0x28);
  socket.write(x224(concat(bytes(0x2e, 0), be16(TEST_USER - 1001))));
  for (const id of [TEST_USER, CHANNEL_ID, ...(gfx ? [1018] : []), ...ids]) {
    const { data } = await reader.frame();
    assert.equal(data[3], 0x38);
    assert.equal(data.readUInt16BE(6), id);
    socket.write(x224(concat(bytes(0x3e, 0), be16(TEST_USER - 1001, id, id))));
  }
  const info = mcsPayload((await reader.frame()).data);
  assert.equal(info.readUInt32LE(), 0x40);
  assert.equal(info.includes(Buffer.from('test-user', 'utf16le')), !cardLogon);
  assert.equal(info.includes(Buffer.from('test-password', 'utf16le')), !cardLogon);
  if (cardLogon) {
    assert.equal(info.readUInt32LE(8) & 0x40008, 0x40008, 'Windows kartla otomatik oturum açmayı bekliyor');
    assert.deepEqual(info.subarray(12, 18), Buffer.alloc(6));
  }
  sendGlobal(socket, concat(le16(0x80, 0x1234), bytes(0xff, 3), le16(16), le32(7, 2), le16(4, 0)));
  if (gfx) {
    sendGlobal(socket, concat(le32(0x1000), bytes(6, 0), le16(42, 0x1001)), 1018);
    assert.deepEqual(mcsPayload((await reader.frame()).data, 1018), concat(le32(0x2000), bytes(6, 1), le16(42, 0)));
  }
  await activateDesktop(socket, reader, 640, 480, refreshSupport, false, gfx ? 16 : 24);
  if (!gfx) paintDesktop(socket);
}

async function activateDesktop(socket, reader, width, height, refreshSupport = false, fastPointer = false, depth = 24) {
  const caps = [BLOCK(2, le16(depth, 1, 1, 1, width, height))];
  if (fastPointer) caps.push(BLOCK(13, concat(le16(0x0125, 0), Buffer.alloc(80))));
  if (refreshSupport) caps.unshift(BLOCK(1, concat(le16(1, 3, 0x0200, 0, 0, 0x0401, 0, 0, 0), bytes(1, 0))));
  const combined = concat(le16(caps.length, 0), ...caps);
  sendShare(socket, 1, concat(le32(0x103ea), le16(4, combined.length), Buffer.from('SRV\0'), combined, le32(0)));
  const accepted = mcsPayload((await reader.frame()).data);
  assert.equal(accepted.readUInt16LE(2), 0x13);
  const capabilityReader = new Reader(accepted.subarray(20));
  const count = capabilityReader.u16();
  capabilityReader.u16();
  let orderLength;
  for (let i = 0; i < count; i++) {
    const id = capabilityReader.u16(), size = capabilityReader.u16();
    capabilityReader.take(size - 4);
    if (id === 3) orderLength = size;
  }
  assert.equal(orderLength, 88);
  assert.equal(capabilityReader.left, 0);
  for (const type of [0x1f, 0x14, 0x14, 0x27]) assert.equal(sharePayload((await reader.frame()).data).type, type);
  sendShareData(socket, 0x28, le16(0, 0, 3, 4));
}

function paintDesktop(socket) {
  const update = concat(le16(1, 1, 0, 0, 1, 0, 2, 1, 24, 0, 8), bytes(0, 0, 255, 0, 255, 0, 0, 0));
  const fastPath = concat(bytes(0, update.length + 5, 1), le16(update.length), update);
  socket.write(fastPath.subarray(0, 2));
  socket.write(fastPath.subarray(2));
}


test('eski TLS kart ayarı ilk bağlantıda NLA sunar ve TLS ile uzak oturum açma ekranına geçmez', { timeout: 5000 }, async (t) => {
  const offered = [];
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    void (async () => {
      const reader = new SocketReader(socket);
      const { data } = await reader.frame();
      offered.push(data.readUInt32LE(11));
      socket.end(tpkt(X224_CONFIRM));
    })().catch(() => socket.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    for (const socket of sockets) socket.destroy();
    server.close(resolve);
  }));
  const events = [];
  const client = new RdpClient({
    host: '127.0.0.1', port: server.address().port, options: { security: 'tls', authentication: 'smartcard' },
  }, { notify: (event) => events.push(event), trust: () => assert.fail('TLS anahtarı sunulmadı.') });
  await client.open();
  assert.deepEqual(offered, [11]);
  assert.match(events.at(-1).message, /uzak sunucunun NLA sunması gerekiyor/);
});

test('parolalı TLS oturumu RDPDR üzerinden akıllı kartı yönlendirir', { timeout: 10000 }, async (t) => {
  const channel = 1005;
  const core = (type, ...parts) => concat(le16(0x4472, type), ...parts);
  const ndr = (fields) => concat(le32(0x00081001, 0xcccccccc, fields.length, 0), fields,
    Buffer.alloc((-fields.length) & 7));
  const wide = (text) => {
    const data = Buffer.from(text + '\0', 'utf16le');
    return concat(le32(data.length / 2, 0, data.length / 2), data, Buffer.alloc((-data.length) & 3));
  };
  const handles = le32(4, 0x20000, 4, 0x20004);
  const references = le32(4, 42, 4, 44);
  const readers = Buffer.from('Örnek Kart Okuyucu\0\0', 'utf16le');
  const command = bytes(0x00, 0xa4, 0x04, 0x00, 0x00);
  const results = [];
  let finished = false, opened = false;

  const remote = await endpoint(t, async (socket, reader) => {
    await handshake(socket, reader, 1, false, channel);
    const send = (data) => {
      const payload = concat(le32(data.length, 0x13), data);
      socket.write(x224(concat(bytes(0x68), be16(1, channel), bytes(0x70), perLength(payload.length), payload)));
    };
    const receive = async (type) => {
      for (;;) {
        const frame = new Reader((await reader.frame()).data);
        frame.take(6);
        const id = frame.be16();
        frame.u8();
        const payload = new Reader(frame.take(frame.perLength()));
        if (id !== channel) continue;
        const size = payload.u32();
        assert.equal(payload.u32(), 3);
        assert.equal(size, payload.left);
        assert.equal(payload.u16(), 0x4472);
        assert.equal(payload.u16(), type);
        return payload;
      }
    };
    let completionId = 0;
    async function request(operation, fields, expectedStatus = 0) {
      const id = ++completionId;
      const data = ndr(fields);
      send(core(0x4952, le32(1, 0, id, 0x0e, 0, 2048, data.length, operation), Buffer.alloc(20), data));
      const response = await receive(0x4943);
      assert.equal(response.u32(), 1);
      assert.equal(response.u32(), id);
      assert.equal(response.u32(), expectedStatus);
      if (expectedStatus) return response;
      const size = response.u32();
      assert.equal(size, response.left);
      assert.deepEqual(response.take(8), le32(0x00081001, 0xcccccccc));
      const objectSize = response.u32();
      assert.equal(response.u32(), 0);
      assert.equal(response.left, objectSize);
      assert.equal(response.u32(), 0);
      return response;
    }

    send(core(0x496e, le16(1, 12), le32(12)));
    assert.deepEqual((await receive(0x4343)).take(8), le16(1, 12, 12, 0));
    await receive(0x434e);
    send(core(0x5350, le16(2, 0, 1, 44), le32(2), Buffer.alloc(36), le16(5, 8), le32(1)));
    assert.equal((await receive(0x4350)).u16(), 2);
    send(core(0x4343, le16(1, 12), le32(12)));
    const device = await receive(0x4441);
    assert.deepEqual(device.take(12), le32(1, 0x20, 1));
    assert.equal(device.take(8).toString('ascii'), 'SCARD\0\0\0');
    assert.equal(device.u32(), 0);

    const context = await request(0x90014, le32(0));
    assert.deepEqual(context.take(16), le32(4, 0x20000, 4, 42));
    const list = await request(0x9002c, le32(4, 0x20000, 0, 0, 0, 0xffffffff, 4, 42));
    assert.deepEqual(list.take(12), le32(readers.length, 0x20000, readers.length));
    assert.deepEqual(list.take(readers.length), readers);

    const connect = await request(0x900b0, concat(le32(0x20000, 4, 0x20004, 2, 3), wide('Örnek Kart Okuyucu'), le32(4, 42)));
    assert.deepEqual(connect.take(36), le32(4, 0x20000, 4, 0x20004, 2, 4, 42, 4, 44));
    const transmit = await request(0x900d0, concat(handles, le32(2, 0, 0, command.length, 0x20008, 0, 0, 258),
      references, le32(command.length), command, Buffer.alloc(3)));
    assert.deepEqual(transmit.take(16), le32(0, 2, 0x20000, 2));
    assert.deepEqual(transmit.take(2), bytes(0x90, 0x00));
    await request(0x900d0, handles, 0xc000000d);
    await request(0x900b8, concat(handles, le32(0), references));
    await request(0x90018, le32(4, 0x20000, 4, 42));
    finished = true;
  });

  const credentials = { username: 'test-user', domain: 'test-domain', password: 'test-password' };
  const permit = new Int32Array(new SharedArrayBuffer(4));
  Atomics.store(permit, 0, 1);
  const client = new RdpClient({
    host: '127.0.0.1', port: remote.port, permit: permit.buffer, machineId: 'fixture',
    options: { ...OPTIONS, clipboard: false, audio: false, security: 'tls', resize: 'none', smartcard: true },
  }, {
    trust: async (fingerprint) => { assert.equal(fingerprint, remote.fingerprint); return credentials; },
    notify: (event) => { if (event.type === 'connected') opened = true; },
    pcsc: {
      async call(operation, data) {
        results.push(operation);
        if (operation === 0x90014) return le32(0, 42);
        if (operation === 0x9002c) return concat(le32(0), readers);
        if (operation === 0x900b0) return le32(0, 2, 44);
        if (operation === 0x900d0) {
          assert.deepEqual(data.subarray(-command.length), command);
          return concat(le32(0, 0, 0), bytes(0x90, 0x00));
        }
        return le32(0);
      },
      finish() {},
    },
  });
  t.after(() => client.close());
  const run = client.open();
  await until(() => finished || remote.failure[0], 'Kart yönlendirme yanıtı gelmedi.');
  assert.deepEqual(remote.failure, []);
  assert.equal(opened, true);
  assert.deepEqual(results, [0x90014, 0x9002c, 0x900b0, 0x900d0, 0x900b8, 0x90018]);
  Atomics.store(permit, 0, 0);
  client.close();
  await run;
});

test('RDPDR, seçili klasörde iki yönde dosya kopyalar ve klasör dışındaki yolları reddeder', { timeout: 10000 }, async (t) => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'rsm-drive-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const folder = path.join(base, 'Aktarim');
  const outside = path.join(base, 'outside');
  await mkdir(folder);
  await mkdir(outside);
  if (process.platform !== 'win32') await symlink(outside, path.join(folder, 'outside-link'), 'dir');
  await writeFile(path.join(outside, 'guard.txt'), 'outside-fixture');
  const channel = 1005, device = 2;
  const core = (id, ...data) => concat(le16(0x4472, id), ...data);
  const filename = 'Görüntü.bin';
  const fixture = Buffer.from(Array.from({ length: 4987 }, (_, i) => (i * 113) & 255));
  let complete = false;
  const remote = await endpoint(t, async (socket, reader) => {
    await handshake(socket, reader, 1, false, channel);
    assert.equal(sharePayload((await reader.frame()).data).type, 0x1c);
    const virtual = new VirtualChannels((id, wire) => {
      socket.write(x224(concat(bytes(0x68), be16(1, id), bytes(0x70), perLength(wire.length), wire)));
    }, new Map([['rdpdr', channel]]));
    const send = (data) => virtual.push('rdpdr', data);
    const receive = async (type) => {
      for (;;) {
        const data = virtual.receive(channel, mcsPayload((await reader.frame()).data, channel));
        if (!data) continue;
        const message = new Reader(data);
        assert.equal(message.u16(), 0x4472);
        assert.equal(message.u16(), type);
        return message;
      }
    };
    const clientId = le32(1, 1234);
    send(core(0x496e, le16(1, 12), clientId.subarray(4)));
    await receive(0x4343);
    await receive(0x434e);
    const general = concat(le32(2, 0, 0), le16(1, 12), le32(0xffff, 0, 4, 0, 0, 0));
    send(core(0x5350, le16(2, 0), BLOCK(1, general), BLOCK(4, le32(2))));
    const caps = await receive(0x4350);
    assert.ok(caps.bytes.includes(BLOCK(4, le32(2))));
    send(core(0x4343, le16(1, 12), clientId.subarray(4)));
    // Confirm logon before requesting I/O, as a Windows RDPDR v2 server does.
    send(core(0x554c));
    const announcement = await receive(0x4441);
    assert.deepEqual(announcement.take(12), le32(1, 8, device));
    assert.equal(announcement.take(8).toString('ascii'), 'Aktarim\0');
    assert.equal(announcement.take(announcement.u32()).toString('utf16le'), 'Aktarim\0');
    send(core(0x6472, le32(device, 0)));

    let id = 0;
    async function request(file, major, data, status = 0, minor = 0) {
      const completion = ++id;
      send(core(0x4952, le32(device, file, completion, major, minor), data));
      const reply = await receive(0x4943);
      assert.deepEqual(reply.take(12), le32(device, completion, status));
      return reply;
    }
    const open = (name, disposition, options, status) => {
      const file = Buffer.from(name + '\0', 'utf16le');
      return request(0, 0, concat(le32(0xc0010000), Buffer.alloc(16), le32(disposition, options, file.length), file), status);
    };
    await open('\\..\\outside\\guard.txt', 1, 0, 0xc0000022);
    await open('\\rsm.txt:guard', 2, 0, 0xc0000022);
    await open('\\CON', 2, 0, 0xc0000022);
    if (process.platform !== 'win32') await open('\\outside-link\\guard.txt', 1, 0, 0xc0000022);
    const root = (await open('\\', 1, 1)).u32();
    const created = await open('\\' + filename, 2, 0x40);
    const file = created.u32();
    assert.equal(created.u8(), 2);
    assert.equal((await request(file, 4, concat(le32(fixture.length), Buffer.alloc(28), fixture))).u32(), fixture.length);
    const data = await request(file, 3, concat(le32(fixture.length), Buffer.alloc(28)));
    assert.deepEqual(data.take(data.u32()), fixture);
    await request(file, 2, Buffer.alloc(32));
    const pattern = Buffer.from('\\*.*\0', 'utf16le');
    const directory = await request(root, 12, concat(le32(3), bytes(1), le32(pattern.length), Buffer.alloc(23), pattern), 0, 1);
    assert.equal(directory.u32(), 93 + Buffer.byteLength(filename, 'utf16le'));
    assert.equal(directory.take(directory.left).subarray(93).toString('utf16le'), filename);
    await request(root, 12, concat(le32(3), Buffer.alloc(28)), 0x80000006, 1);
    await request(root, 2, Buffer.alloc(32));
    complete = true;
  });
  const app = manager(t, remote, () => ({ response: 1 }));
  const { config, sessions, body, calls } = app;
  config.options.drive = true;
  sessions.service.store = { directory: path.join(await realpath(base), 'profile', 'secure') };
  sessions.recordings = path.join(sessions.service.store.directory, 'Logs', 'Recordings');
  await mkdir(sessions.recordings, { recursive: true });
  sessions.dialog.showOpenDialog = async () => {
    assert.equal(config.cert_fingerprint, remote.fingerprint);
    assert.equal(calls.secretReads, 0);
    return { canceled: false, filePaths: [folder] };
  };
  await sessions.command('start', { ...body, connection: 'demo', geometry: { width: 640, height: 480, visible: true, selected: true } });
  const outcome = await until(() => complete || remote.failure[0] || calls.events.find(({ type }) => type === 'ended'),
    'Dosya aktarımı tamamlanmadı.');
  assert.equal(outcome, true, outcome.message);
  assert.deepEqual(remote.failure, []);
  assert.deepEqual(await readFile(path.join(folder, filename)), fixture);
  assert.equal(await readFile(path.join(outside, 'guard.txt'), 'utf8'), 'outside-fixture');
  app.lock();
});

test('Win ve Win+R donanım tarama kodları RDP akışında uzatılmış Windows tuşunu korur', () => {
  const events = [];
  const input = new RemoteInput((data) => events.push(data.subarray(10, 16)));
  input.scan(0x15b, true);
  input.scan(0x13, true);
  input.scan(0x13, false);
  input.scan(0x15b, false);
  assert.deepEqual(events, [le16(0x100, 0x5b, 0), le16(0, 0x13, 0), le16(0xc000, 0x13, 0), le16(0xc100, 0x5b, 0)]);
});

test('eski 16 bit profili ilk RDP isteğinde ve etkinleşmede tam renk ister', () => {
  const options = { ...OPTIONS, color_depth: 16 };
  const size = { width: 640, height: 480, bpp: 16, shareId: 0x103ea, desktopScale: 100 };
  const initialize = connectInitial(options, size, 1, []);
  const core = initialize.indexOf(Buffer.from('01c0ea00', 'hex'));
  assert.ok(core >= 0);
  assert.equal(initialize.readUInt16LE(core + 140), 24);
  assert.equal(initialize.readUInt16LE(core + 132), 0xca01);
  assert.equal(initialize.readUInt16LE(core + 142), 0x000f);
  assert.ok(initialize.readUInt16LE(core + 144) & 2);
  const caps = new Reader(confirmActive(1004, options, size).subarray(20));
  const count = caps.u16();
  caps.u16();
  for (let i = 0; i < count; i++) {
    const type = caps.u16();
    const body = caps.take(caps.u16() - 4);
    if (type === 2) {
      assert.equal(body.readUInt16LE(0), 32);
      assert.equal(body[19] & 6, 0);
      return;
    }
  }
  assert.fail('Bitmap yeteneği bulunamadı');
});

test('akıllı kart NLA, onaylı TLS anahtarına bağlanır ve yalnız şifreli kart kimliğini gönderir',
  { timeout: 10000 }, async (t) => {
    const nativeCalls = [];
    const events = [];
    let approved = false;
    const clientToken = Buffer.from('kerberos-init-fixture');
    const serverToken = Buffer.from('kerberos-final-fixture');
    const sealedProof = Buffer.from('sealed-proof-fixture');
    const sealedReply = Buffer.from('sealed-reply-fixture');
    const sealedCard = Buffer.from('sealed-card-credential-fixture');
    const tokenField = (token) => tlv(0xa1, tlv(0x30, tlv(0x30, tlv(0xa0, tlv(4, token)))));
    const ts = (...fields) => tlv(0x30, tlv(0xa0, integer(6)), ...fields);
    const readTs = async (reader) => {
      const fields = asn(new Reader(await reader.der()), 0x30);
      assert.equal(asnUInt(asn(fields, 0xa0)), 6);
      return fields;
    };
    const binding = (direction, nonce, key) => createHash('sha256')
      .update('CredSSP ' + direction + ' Binding Hash\0').update(nonce).update(key).digest();
    for (const badProof of [false, true]) await t.test(badProof ? 'yanlış sunucu kanıtı' : 'NLA ve RDP devamı', async (child) => {
      let expectedClientProof, nonce, subject;
      let finished = false;
      approved = false;
      nativeCalls.length = events.length = 0;
      const endpointInfo = await endpoint(child, async (socket, reader) => {
        const first = await readTs(reader);
        const token = asn(asn(asn(asn(asn(first, 0xa1), 0x30), 0x30), 0xa0), 4);
        assert.deepEqual(token.take(token.left), clientToken);
        socket.write(ts(tokenField(serverToken)));

        const second = await readTs(reader);
        const proof = asn(asn(second, 0xa3), 4);
        assert.deepEqual(proof.take(proof.left), sealedProof);
        const nonceField = asn(asn(second, 0xa5), 4);
        nonce = nonceField.take(32);
        subject = subjectKey(new X509Certificate(socket.getCertificate().raw).publicKey.export({ format: 'der', type: 'spki' }));
        assert.deepEqual(expectedClientProof, binding('Client-To-Server', nonce, subject));
        socket.write(ts(tlv(0xa3, tlv(4, sealedReply))));
        if (!badProof) {
          const final = await readTs(reader);
          const auth = asn(asn(final, 0xa2), 4);
          assert.deepEqual(auth.take(auth.left), sealedCard);
          await handshake(socket, reader, 11, false, 1005, 0, true);
        }
        finished = true;
      }, {}, 11, null, 2);
      const client = new RdpClient({
        host: '127.0.0.1', port: endpointInfo.port, machineId: 'fixture', parentWindow: 123n,
        options: { ...OPTIONS, audio: false, clipboard: false, resize: 'none', authentication: 'smartcard' },
      }, {
        trust: async (fingerprint) => {
          assert.equal(fingerprint, endpointInfo.fingerprint);
          approved = true;
          return { username: 'test-user', domain: '', password: 'test-password' };
        },
        notify: (event) => events.push(event),
        pcsc: {
          async call(operation, data) {
            nativeCalls.push(operation);
            assert.ok(approved);
            if (operation === 0x10000) {
              assert.equal(data.readBigUInt64LE(), 123n);
              assert.equal(data.subarray(8).toString(), 'localhost');
              assert.equal(events.at(-1).stage, 'card-nla');
              return le32(0);
            }
            if (operation === 0x10006) {
              assert.equal(data.length, 0);
              assert.equal(events.at(-1).stage, 'card-touch');
              return concat(le32(0, 0), clientToken);
            }
            if (operation === 0x10001) {
              assert.deepEqual(data, serverToken);
              return le32(0, 1);
            }
            if (operation === 0x10002) {
              expectedClientProof = Buffer.from(data);
              return concat(le32(0), sealedProof);
            }
            if (operation === 0x10003) {
              assert.deepEqual(data, sealedReply);
              return concat(le32(0), badProof ? Buffer.alloc(32) : binding('Server-To-Client', nonce, subject));
            }
            if (operation === 0x10004) {
              assert.equal(data.length, 0);
              return concat(le32(0), sealedCard);
            }
            assert.equal(operation, 0x10005);
            return le32(0);
          },
          finish() {},
        },
      });
      child.after(() => client.close());
      const run = client.open();
      const outcome = await until(() => events.find(({ type }) => type === 'connected' || type === 'ended')
        || endpointInfo.failure[0], 'NLA eşlemesi tamamlanmadı.');
      assert.deepEqual(endpointInfo.failure, []);
      assert.ok(finished);
      assert.equal(outcome.type, badProof ? 'ended' : 'connected', outcome.message);
      if (badProof) assert.match(outcome.message, /TLS sunucu anahtarı eşleşmedi/);
      assert.deepEqual(nativeCalls, [0x10000, 0x10006, 0x10001, 0x10002, 0x10003, ...(badProof ? [] : [0x10004]), 0x10005]);
      client.close();
      await run;
    });
  });

function mcsPayload(data, channel = CHANNEL_ID) {
  const reader = new Reader(data);
  reader.take(6);
  assert.equal(reader.be16(), channel);
  reader.u8();
  return reader.take(reader.perLength());
}

function sharePayload(data) {
  const pdu = mcsPayload(data);
  return { type: pdu[14], body: pdu.subarray(18) };
}

function manager(t, endpoint, confirm, clipboard) {
  let unlocked = true;
  const token = { id: 'test-profile' };
  const calls = { secretReads: 0, audits: 0, prompts: 0, activity: 0, events: [] };
  const config = {
    id: 'demo', name: 'Demo', host: '127.0.0.1', port: endpoint.port, cert_fingerprint: '',
    options: { ...OPTIONS, clipboard: false, audio: false, security: 'tls', resize: 'none' },
  };
  const service = {
    acquire: () => {
      if (!unlocked) throw new UserError(423, 'Kasa kilitli.');
      return token;
    },
    same: () => unlocked,
    touch: () => { if (unlocked) calls.activity++; return unlocked; },
    connection: (_token, _id, secrets) => {
      if (secrets) calls.secretReads++;
      return { ...config, ...(secrets ? { credentials: { username: 'test-user', domain: '', password: 'test-password' } } : {}) };
    },
    rememberTrust: async (_token, _id, endpoint, fingerprint) => {
      assert.equal(endpoint, endpointOf(config));
      config.cert_fingerprint = fingerprint;
    },
    rdpAudit: async () => { calls.audits++; },
  };
  const window = { isDestroyed: () => false, isFocused: () => true, isMinimized: () => false };
  const dialog = { showMessageBox: async () => { calls.prompts++; return confirm(calls); } };
  const sessions = new RdpSessions(service, window, dialog, null, (event) => calls.events.push(event), undefined, clipboard);
  t.after(() => sessions.finish());
  const body = { id: 't1', generation: 1 };
  return { sessions, config, body, calls, lock: () => { unlocked = false; sessions.lock(); } };
}

test('RDP metni yerel sistem panosuna yazılır ve pano komutları yerel menü odağında çalışır', { timeout: 10000 }, async (t) => {
  const channel = 1005;
  const unicode = (value) => Buffer.from(value + '\0', 'utf16le');
  const pdu = (type, flags = 0, body = Buffer.alloc(0)) => concat(le16(type, flags), le32(body.length), body);
  let received = false;
  const remote = await endpoint(t, async (socket, reader) => {
    await handshake(socket, reader, 1, false, 0, 0, false, channel);
    const vc = new VirtualChannels((id, payload) => {
      socket.write(x224(concat(bytes(0x68), be16(1, id), bytes(0x70), perLength(payload.length), payload)));
    }, new Map([['cliprdr', channel]]));
    const send = (...args) => vc.push('cliprdr', pdu(...args));
    const read = async () => {
      for (;;) {
        const { data } = await reader.frame();
        if (data[3] !== 0x64 || data.readUInt16BE(6) !== channel) continue;
        const result = vc.receive(channel, mcsPayload(data, channel));
        if (result) return result;
      }
    };
    send(7, 0, concat(le16(1, 0, 1, 12), le32(2, 2)));
    send(1);
    assert.equal((await read()).readUInt16LE(0), 7);
    assert.deepEqual(await read(), pdu(2));
    send(3, 1);
    send(2, 0, concat(le32(13), le16(0)));
    assert.deepEqual(await read(), pdu(3, 1));
    assert.deepEqual(await read(), pdu(4, 0, le32(13)));
    send(5, 1, unicode('Uzak ölçüm'));
    assert.deepEqual(await read(), pdu(4, 0, le32(13)));
    send(5, 1, unicode('Uzak ölçüm'));
    assert.deepEqual(await read(), pdu(2, 0, concat(le32(13), le16(0))));
    send(3, 1);
    send(4, 0, le32(13));
    assert.deepEqual(await read(), pdu(5, 1, unicode('Yerel ölçüm')));
    received = true;
  });
  const writes = [];
  const app = manager(t, remote, () => ({ response: 1 }), { writeText: (value) => writes.push(value) });
  const { sessions, body, calls } = app;
  app.config.options.clipboard = true;
  const geometry = { width: 640, height: 480, visible: true, selected: true };
  await sessions.command('start', { ...body, connection: 'demo', geometry });
  await until(() => writes.length === 1 || remote.failure[0], 'Uzak kopya yerel panoya yazılmadı.');
  assert.deepEqual(remote.failure, []);
  assert.deepEqual(writes, ['Uzak ölçüm']);
  assert.equal(calls.events.some((event) => event.text === 'Uzak ölçüm'), false);
  await sessions.command('view', { ...body, geometry: { ...geometry, input: false } });
  await sessions.command('clipboard-read', body);
  await until(() => calls.events.find((event) => event.type === 'clipboard-text-ready'), 'Pano menüsü yerel panoya yazmadı.');
  assert.deepEqual(writes, ['Uzak ölçüm', 'Uzak ölçüm']);
  await assert.rejects(sessions.command('key', { ...body, code: 'KeyA', down: true }), { status: 409 });
  await sessions.command('clipboard', { ...body, text: 'Yerel ölçüm' });
  await until(() => received || remote.failure[0], 'Uzak pano yerel metni almadı.');
  assert.deepEqual(remote.failure, []);
  assert.equal(received, true);
});

test('16 bit uyumluluğu gerektiren sunucuya tam renk isteğiyle pano, ses ve görüntü kanalları açılır', { timeout: 10000 }, async (t) => {
  let colorRejected = false;
  const remote = await endpoint(t, async (socket, reader) => {
    const connect = (await reader.frame()).data;
    const core = connect.indexOf(Buffer.from('01c0ea00', 'hex'));
    assert.ok(core >= 0);
    assert.equal(connect.readUInt16LE(core + 140), 24);
    assert.ok(connect.readUInt16LE(core + 144) & 2);
    // An older RD Session Host policy can require an advertised 16 bpp mode.
    if (!(connect.readUInt16LE(core + 142) & 2)) {
      colorRejected = true;
      socket.end();
      return;
    }
    await handshake(socket, reader, 1, false, 0, 1007, false, 1005, { connect, audioChannel: 1006 });
  });
  const app = manager(t, remote, () => ({ response: 1 }));
  Object.assign(app.config.options, { color_depth: 32, clipboard: true, audio: true, resize: 'display-update' });
  await app.sessions.command('start', { ...app.body, connection: 'demo',
    geometry: { width: 640, height: 480, visible: true, selected: true } });
  const status = await until(() => app.calls.events.find((event) => ['connected', 'ended'].includes(event.type)), 'RDP sunucusu yanıt vermedi');
  assert.equal(status.type, 'connected', status.message);
  assert.equal(colorRejected, false);
  assert.equal(remote.attempts, 1);
  assert.equal(app.calls.secretReads, 1);
  assert.deepEqual(remote.failure, []);
});

test('MCS sunucu yanıtı sırasında kapanan bağlantı, hata ekranında ilgili alt aşamayı gösterir', { timeout: 10000 }, async (t) => {
  const remote = await endpoint(t, async (socket, reader) => {
    await reader.frame();
    socket.end();
  });
  const { sessions, body, calls } = manager(t, remote, () => ({ response: 1 }));
  await sessions.command('start', { ...body, connection: 'demo' });
  const status = await until(() => calls.events.find((event) => event.type === 'ended'), 'MCS bağlantı hatası bildirilmedi');
  assert.match(status.message, /MCS\/GCC sunucu yanıtı/);
  assert.equal(status.error, true);
  assert.equal(remote.attempts, 1);
  assert.equal(calls.secretReads, 1);
});

test('TLS oturumu açılışta Refresh Rect istemeden görüntü ve girdi taşır, kasa kilidinde kapanır', { timeout: 10000 }, async (t) => {
  const inputs = [];
  let closed = false;
  let rejectedRefresh = false;
  const remote = await endpoint(t, async (socket, reader) => {
    assert.equal(socket.getProtocol(), 'TLSv1.3');
    socket.on('close', () => { closed = true; });
    await handshake(socket, reader, 1, true);
    while (inputs.length < 4) {
      const { type, body } = sharePayload((await reader.frame()).data);
      if (type === 0x21) {
        rejectedRefresh = true;
        sendShareData(socket, 0x2f, le32(0x000010d1));
        return;
      }
      assert.equal(type, 0x1c);
      inputs.push(body);
    }
  });
  const app = manager(t, remote, (calls) => { assert.equal(calls.secretReads, 0); return { response: 1 }; });
  const { sessions, body, calls } = app;
  const geometry = { width: 640, height: 480, visible: true, selected: true };
  await sessions.command('start', { ...body, connection: 'demo', geometry, scaled: false });
  const connected = await until(() => calls.events.find((event) => event.type === 'connected'), 'RDP oturumu açılmadı');
  assert.equal(connected.security, 1);
  assert.equal(app.config.cert_fingerprint, remote.fingerprint);
  assert.equal(calls.prompts, 1);
  assert.equal(calls.secretReads, 1);
  const frame = await until(() => calls.events.find((event) => event.type === 'ended' || (event.type === 'frame' && !rejectedRefresh)), 'Görüntü karesi gelmedi');
  assert.equal(frame.type, 'frame', frame.message);
  assert.equal(frame.width, 640);
  assert.deepEqual([...new Uint8Array(frame.patches[0].buffer).subarray(0, 8)], [255, 0, 0, 255, 0, 255, 0, 255]);
  await sessions.command('ack', { ...body, serial: frame.serial });
  await sessions.command('pointer', { ...body, event: { kind: 'move', x: 123, y: 231 } });
  await sessions.command('key', { ...body, code: 'KeyA', down: true });
  await sessions.command('key', { ...body, code: 'KeyA', down: false });
  await until(() => inputs.length === 4 || rejectedRefresh, 'RDP girdisi sunucuya ulaşmadı');
  assert.equal(rejectedRefresh, false, 'Sunucu açılışta Refresh Rect isteğini 0x000010D1 ile reddetti.');
  assert.deepEqual([...inputs[1].subarray(8)], [...le16(0x8001, 0x0800, 123, 231)]);
  assert.deepEqual([...inputs[2].subarray(8)], [...le16(4, 0, 0x1e, 0)]);
  assert.deepEqual([...inputs[3].subarray(8)], [...le16(4, 0xc000, 0x1e, 0)]);
  assert.equal(calls.activity, 1);
  app.lock();
  assert.throws(() => sessions.pointer({ ...body, event: { kind: 'move', x: 125, y: 240 } }), { status: 423 });
  await assert.rejects(sessions.command('key', { ...body, code: 'KeyA', down: true }), { status: 423 });
  await assert.rejects(sessions.command('start', { ...body, generation: 2, connection: 'demo', geometry }), { status: 423 });
  await until(() => closed, 'Kasa kilidinden sonra RDP soketi açık kaldı');
  assert.deepEqual(remote.failure, []);
  assert.equal(remote.attempts, 1);
  assert.equal(sessions.connectedCount, 0);
});

test('sunucu hızlı fare yolunu ilan ettiğinde hareket, yan tuş ve tekerlek TLS üzerinden doğru sırayla iletilir', { timeout: 10000 }, async (t) => {
  const received = [];
  const remote = await endpoint(t, async (socket, reader) => {
    await handshake(socket, reader);
    assert.equal(sharePayload((await reader.frame()).data).type, 0x1c);
    await activateDesktop(socket, reader, 640, 480, false, true);
    paintDesktop(socket);
    assert.equal(sharePayload((await reader.frame()).data).type, 0x1c);
    for (let i = 0; i < 4; i++) {
      assert.deepEqual(await reader.take(2), bytes(4, 9));
      received.push(await reader.take(7));
    }
  });
  const { sessions, body, calls } = manager(t, remote, () => ({ response: 1 }));
  await sessions.command('start', { ...body, connection: 'demo', geometry: { width: 640, height: 480, visible: true, selected: true } });
  await until(() => calls.events.some((event) => event.type === 'display-info' && event.info.pointerTransport === 'fast-path'),
    'Hızlı fare yolu açılmadı');
  for (const event of [{ kind: 'move' }, { kind: 'button', button: 3, down: true },
    { kind: 'button', button: 3, down: false }, { kind: 'wheel', horizontal: true, delta: -120 }]) {
    sessions.pointer({ ...body, event: { ...event, x: 301, y: 27 } });
  }
  await until(() => received.length === 4, 'Hızlı fare paketleri tamamlanmadı');
  assert.deepEqual(received, [[0x20, 0x0800], [0x40, 0x8001], [0x40, 1], [0x20, 0x0588]]
    .map(([header, flags]) => concat(bytes(header), le16(flags, 301, 27))));
  assert.deepEqual(remote.failure, []);
});

for (const version of ['TLSv1', 'TLSv1.1', 'TLSv1.2']) {
  test('Otomatik RDP bağlantısı yalnız ' + version + ' sunan hedefte masaüstünü açar', { timeout: 10000 }, async (t) => {
    const remote = await endpoint(t, async (socket, reader) => {
      assert.equal(socket.getProtocol(), version);
      await handshake(socket, reader, 11);
    }, { minVersion: version, maxVersion: version, ...legacyCipherOptions }, 11);
    const app = manager(t, remote, (calls) => { assert.equal(calls.secretReads, 0); return { response: 1 }; });
    app.config.options.security = 'any';
    await app.sessions.command('start', { ...app.body, connection: 'demo', geometry: { width: 640, height: 480, visible: true, selected: true } });
    const status = await until(() => app.calls.events.find((event) => ['connected', 'ended'].includes(event.type)), 'RDP oturumu yanıt vermedi');
    assert.equal(status.type, 'connected', status.message);
    assert.equal(remote.attempts, version === 'TLSv1.2' ? 1 : 2);
    assert.equal(app.calls.secretReads, 1);
    assert.equal(app.config.cert_fingerprint, remote.fingerprint);
    assert.deepEqual(remote.failure, []);
  });
}

test('eski TLS sürümünde değişen sunucu anahtarı reddedilirse parola çözülmez', { timeout: 10000 }, async (t) => {
  let leaked = false;
  let closed = false;
  const remote = await endpoint(t, async (socket) => {
    socket.on('data', () => { leaked = true; });
    socket.on('close', () => { closed = true; });
    await once(socket, 'close');
  }, { minVersion: 'TLSv1', maxVersion: 'TLSv1', ...legacyCipherOptions });
  const { sessions, body, config, calls } = manager(t, remote, () => ({ response: 0 }));
  const oldPin = Array(32).fill('AB').join(':');
  config.cert_fingerprint = oldPin;
  delete config.options.cert_policy;
  await sessions.command('start', { ...body, connection: 'demo' });
  const end = await until(() => calls.events.find((event) => event.type === 'ended'), 'Bağlantı kapanmadı');
  await until(() => closed, 'TLS soketi kapatılmadı');
  assert.match(end.message, /sertifikası onaylanmadı/);
  assert.equal(calls.prompts, 1);
  assert.equal(remote.attempts, 2);
  assert.equal(calls.secretReads, 0);
  assert.equal(leaked, false);
  assert.equal(config.cert_fingerprint, oldPin);
});

test('RDP sertifika ilkesi varsayılan, tekli ve toplu ayarlarda doğrulanır', () => {
  const space = emptySpace();
  const request = (method, route, body) => workspace(space, Buffer.alloc(32), 'test-profile', method, route, body);
  const first = request('POST', ['connections'], { name: 'RDP 1', host: 'localhost' });
  const second = request('POST', ['connections'], { name: 'RDP 2', host: 'localhost' });
  assert.equal(first.options.cert_policy, 'ask');
  assert.equal(request('PUT', ['connections', first.id], { options: { cert_policy: 'reject' } }).options.cert_policy, 'reject');
  request('POST', ['connections', 'bulk'], { action: 'update', ids: [first.id], options: { cert_policy: 'accept' } });
  assert.deepEqual(request('GET', ['connections']).map((row) => [row.id, row.options.cert_policy]), [[first.id, 'accept'], [second.id, 'ask']]);
  assert.throws(() => request('PUT', ['connections', first.id], { options: { cert_policy: 'unknown' } }), { status: 400 });
});

test('RDP sertifika reddi bilinmeyen ve değişen parmak izlerinde kimlik bilgilerini korur', { timeout: 10000 }, async (t) => {
  const receivedBytes = [];
  const remote = await endpoint(t, async (socket) => {
    let size = 0;
    socket.on('data', (chunk) => { size += chunk.length; });
    await once(socket, 'close').catch((error) => {
      if (error.code !== 'ECONNRESET') throw error;
    });
    receivedBytes.push(size);
  });
  const { sessions, body, config, calls } = manager(t, remote, () => ({ response: 0 }));
  config.options.cert_policy = 'reject';
  for (const [pin, reason] of [['', /sertifikası henüz onaylanmadı/], [Array(32).fill('AB').join(':'), /sertifikasının parmak izi değişti/]]) {
    config.cert_fingerprint = pin;
    const generation = body.generation++;
    await sessions.command('start', { ...body, generation, connection: 'demo' });
    const ended = await until(() => calls.events.find((event) => event.generation === generation && event.type === 'ended'), 'RDP bağlantısı reddedilmedi');
    assert.match(ended.message, reason);
    assert.equal(config.cert_fingerprint, pin);
  }
  assert.equal(calls.prompts, 0);
  assert.equal(calls.secretReads, 0);
  await until(() => receivedBytes.length === 2, 'Reddedilen iki bağlantı kapanmadı');
  assert.deepEqual(receivedBytes, [0, 0]);
  assert.deepEqual(remote.failure, []);
});

test('RDP uyarısız sertifika ilkesi bağlanır ve kayıtlı parmak izini korur', { timeout: 10000 }, async (t) => {
  const remote = await endpoint(t, (socket, reader) => handshake(socket, reader));
  const { sessions, body, config, calls } = manager(t, remote, () => ({ response: 0 }));
  const oldPin = Array(32).fill('AB').join(':');
  const cases = [['accept', ''], ['accept', oldPin], ['reject', remote.fingerprint]];
  for (const [policy, pin] of cases) {
    config.options.cert_policy = policy;
    config.cert_fingerprint = pin;
    const generation = body.generation++;
    await sessions.command('start', { ...body, generation, connection: 'demo' });
    const event = await until(() => calls.events.find((event) => event.generation === generation && ['ended', 'connected'].includes(event.type)), 'RDP oturumu yanıt vermedi');
    assert.equal(event.type, 'connected', event.message);
    assert.equal(config.cert_fingerprint, pin);
  }
  assert.equal(calls.prompts, 0);
  assert.equal(calls.secretReads, cases.length);
  assert.ok(!calls.events.some((event) => event.type === 'trusted'));
  assert.deepEqual(remote.failure, []);
});

for (const [version, attempts, versions] of [['TLSv1.2', 2, {}], ['TLSv1', 3, { minVersion: 'TLSv1', maxVersion: 'TLSv1' }]]) {
  test('Electron, RSA anahtar şifreleme sertifikasıyla ' + version + ' RDP oturumu açar',
    { skip: !process.versions.electron && 'Anahtar kullanım denetimi Electron BoringSSL üzerinde uygulanıyor.', timeout: 10000 }, async (t) => {
      const certificate = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
        keySize: 2048, algorithm: 'sha256',
        extensions: [{ name: 'keyUsage', critical: true, keyEncipherment: true }, { name: 'extKeyUsage', serverAuth: true }],
      });
      const remote = await endpoint(t, async (socket, reader) => {
        assert.equal(socket.getProtocol(), version);
        assert.match(socket.getCipher().standardName, /^TLS_RSA_WITH_AES_/);
        await handshake(socket, reader, 11);
      }, versions, 11, certificate);
      const app = manager(t, remote, (calls) => { assert.equal(calls.secretReads, 0); return { response: 1 }; });
      app.config.options.security = 'any';
      await app.sessions.command('start', { ...app.body, connection: 'demo', geometry: { width: 640, height: 480, visible: true, selected: true } });
      const status = await until(() => app.calls.events.find((event) => ['connected', 'ended'].includes(event.type)), 'RDP oturumu yanıt vermedi');
      assert.equal(status.type, 'connected', status.message);
      assert.equal(remote.attempts, attempts);
      assert.equal(app.calls.prompts, 1);
      assert.equal(app.calls.secretReads, 1);
      assert.equal(app.config.cert_fingerprint, remote.fingerprint);
      assert.deepEqual(remote.failure, []);
    });
}

test('güvenlik müzakeresi düşük moda inmez, ekran boyutu sınırlanır', () => {
  assert.equal(parseNegotiation(X224_CONFIRM, [1]), 1);
  assert.throws(() => parseNegotiation(X224_CONFIRM, [2, 8]), /uyumlu değil/);
  assert.throws(() => parseNegotiation(Buffer.from('06d00000000000', 'hex'), [1]), /standart RDP/);
  assert.deepEqual(screenSize(659, 9470), { width: 656, height: 4096 });
});

test('NTLMv2 oturum mühürleme Microsoft örnek vektörü ile eşleşir ve değiştirilmiş imzayı reddeder', () => {
  const key = Buffer.alloc(16, 0x55);
  const input = Buffer.from('Plaintext', 'utf16le');
  const seal = new NtlmSeal(key, 'client-to-server', true);
  const signed = seal.wrap(input);
  assert.equal(signed.toString('hex'), '010000007fb38ec5c55d49760000000054e50165bf1936dc996020c1811b0f06fb5f');
  const receive = new NtlmSeal(key, 'client-to-server', true);
  assert.deepEqual(receive.unwrap(signed), input);
  const second = seal.wrap(input);
  second[8] ^= 0x01;
  assert.throws(() => receive.unwrap(second), /imzası doğrulanamadı/);
});

test('bitmap kod çözücü arka plan koşusu, planar delta ve eksik paketleri işler', () => {
  assert.deepEqual([...interleaved(bytes(0x62, 0xe0, 0x07, 0x02), 2, 2, 16)], [0x07e0, 0x07e0, 0x07e0, 0x07e0]);
  assert.deepEqual(planar(bytes(0x30, 0x10, 100, 0x10, 9, 0x10, 23, 0x10, 6, 0x10, 196, 0x10, 0), 1, 2)
    .map((plane) => [...plane]), [[100, 95], [23, 26], [196, 196]]);
  assert.throws(() => interleaved(bytes(0xf4, 0xff, 0xff), 2, 2, 16), /geçersiz RDP paketi/);
  const desktop = new Desktop();
  desktop.resize(200, 200);
  const fast = new FastPath();
  fast.consume(bytes(0x21, 1, 0, 1), () => assert.fail('Erken grafik güncellemesi'));
  fast.consume(bytes(0x11, 1, 0, 0), (type, update) => {
    assert.equal(type, 1);
    assert.equal(update.readUInt16LE(), 1);
  });
});

test('uzak masaüstündeki ayrı bölgeler aradaki pikselleri kopyalamadan ve renk kaybı olmadan çizilir', () => {
  const desktop = new Desktop();
  desktop.resize(3840, 2160);
  desktop.patch(); // The renderer already has the initial framebuffer.
  desktop.paint(bytes(47, 31, 17, 0), 2, 4, 1, 1, 1, 1, 32, false);
  desktop.paint(bytes(48, 31, 18, 0), 3800, 2100, 1, 1, 1, 1, 32, false);
  const image = desktop.patch();
  assert.deepEqual(image.patches.map(({ x, y, w, h }) => [x, y, w, h]), [[2, 4, 1, 1], [3800, 2100, 1, 1]]);
  assert.deepEqual(image.patches.flatMap(({ buffer }) => [...new Uint8Array(buffer)]), [17, 31, 47, 255, 18, 31, 48, 255]);
});

test('4K masaüstündeki çok sayıda küçük değişiklik, tam ekran kareye dönüşmeden özgün renkleri korur', () => {
  const desktop = new Desktop();
  desktop.resize(3840, 2160);
  desktop.patch();
  for (let index = 0; index < 80; index++) {
    desktop.paint(bytes(67 + index, 17 + index, 3, 0), 20 + index % 10 * 370, 10 + Math.floor(index / 10) * 260,
      1, 1, 1, 1, 32, false);
  }
  const { patches } = desktop.patch();
  assert.ok(patches.reduce((sum, patch) => sum + patch.buffer.byteLength, 0) < 32 * 1024);
  for (let index = 0; index < 80; index++) {
    const x = 20 + index % 10 * 370, y = 10 + Math.floor(index / 10) * 260;
    const patch = patches.find((area) => x >= area.x && y >= area.y && x < area.x + area.w && y < area.y + area.h);
    const offset = ((y - patch.y) * patch.w + x - patch.x) * 4;
    assert.deepEqual([...new Uint8Array(patch.buffer, offset, 4)], [3, 17 + index, 67 + index, 255]);
  }
});

test('metin panosu bölünen kanal iletilerini alır ve dosya biçimlerini ilan etmez', () => {
  const wires = [];
  const channels = new VirtualChannels((id, wire) => wires.push([id, wire]), new Map([['cliprdr', 1005]]));
  const sent = [];
  const events = [];
  const clipboard = new ClipboardChannel((pdu) => sent.push(pdu), (event) => events.push(event));
  clipboard.receive(concat(le16(7, 0), le32(16), le16(1, 0, 1, 12), le32(2, 2)));
  clipboard.receive(concat(le16(1, 0), le32(0)));
  clipboard.receive(concat(le16(3, 1), le32(0)));
  assert.ok(clipboard.offer('ç'.repeat(2000)));
  assert.deepEqual(sent.at(-1).subarray(8), concat(le32(13), le16(0)));
  clipboard.receive(concat(le16(3, 1), le32(0)));
  clipboard.receive(concat(le16(4, 0), le32(4, 13)));
  channels.push('cliprdr', sent.at(-1));
  assert.equal(wires.length, 3);
  assert.equal(channels.receive(...wires[0]), null);
  assert.equal(channels.receive(...wires[1]), null);
  assert.deepEqual(channels.receive(...wires[2]), sent.at(-1));
  clipboard.receive(concat(le16(2, 0), le32(6, 13), le16(0)));
  assert.ok(clipboard.request());
  const text = Buffer.from('Uzak pano\0', 'utf16le');
  clipboard.receive(concat(le16(5, 1), le32(text.length), text));
  assert.deepEqual(events.at(-1), { type: 'clipboard-text', text: 'Uzak pano', manual: true });
});

test('aynı TLS oturumunda iki yönlü dosya panosu, başarısız okuma ve sonrasında uzak masaüstü', { timeout: 10000 }, async (t) => {
  const channel = 1005;
  const unicodeName = 'Örnek\\ölçüm.txt';
  const local = Buffer.from('yerel örnek');
  const remote = Buffer.from('uzak örnek');
  const names = (id, text) => concat(le32(id), Buffer.from(text + '\0', 'utf16le'));
  const pdu = (type, flags = 0, body = Buffer.alloc(0)) => concat(le16(type, flags), le32(body.length), body);
  const entries = (size) => {
    const group = Buffer.alloc(4 + 2 * 592);
    group.writeUInt32LE(2);
    group.writeUInt32LE(4, 4);
    group.writeUInt32LE(0x10, 40);
    group.write('Örnek', 76, 'utf16le');
    group.writeUInt32LE(0x44, 596);
    group.writeUInt32LE(0x80, 632);
    group.writeUInt32LE(size, 664);
    group.write(unicodeName, 668, 'utf16le');
    return group;
  };
  let advertised = false, uploaded = false, downloaded = false, snapshotReady = false;
  const server = await endpoint(t, async (socket, reader) => {
    await handshake(socket, reader, 1, false, 0, 0, false, channel);
    const vc = new VirtualChannels((id, payload) => {
      socket.write(x224(concat(bytes(0x68), be16(1, id), bytes(0x70), perLength(payload.length), payload)));
    }, new Map([['cliprdr', channel]]));
    const send = (...args) => vc.push('cliprdr', pdu(...args));
    const read = async () => {
      for (;;) {
        const { data } = await reader.frame();
        if (data[3] !== 0x64 || data.readUInt16BE(6) !== channel) continue;
        const result = vc.receive(channel, mcsPayload(data, channel));
        if (result) return result;
      }
    };
    send(7, 0, concat(le16(1, 0, 1, 12), le32(2, 0x3e)));
    send(1);
    assert.equal((await read()).readUInt16LE(0), 7);
    assert.deepEqual(await read(), pdu(2));
    send(3, 1);
    snapshotReady = true;
    assert.deepEqual(await read(), pdu(2, 0, concat(names(0xc001, 'FileGroupDescriptorW'), names(0xc002, 'FileContents'))));
    send(3, 1);
    send(10, 0, le32(90));
    send(4, 0, le32(0xc001));
    const group = await read();
    assert.equal(group.readUInt16LE(0), 5);
    assert.equal(group.readUInt32LE(8), 2);
    assert.equal(group.toString('utf16le', 8 + 668).split('\0')[0], unicodeName);
    send(8, 0, le32(10, 1, 1, 0, 0, 8, 90));
    assert.deepEqual(await read(), pdu(9, 1, le32(10, local.length, 0)));
    send(8, 0, le32(11, 1, 2, 0, 0, local.length, 90));
    assert.deepEqual(await read(), pdu(9, 1, concat(le32(11), local)));
    send(11, 0, le32(90));
    uploaded = true;
    send(2, 0, names(0xc010, 'FileGroupDescriptorW'));
    assert.deepEqual(await read(), pdu(3, 1));
    assert.equal((await read()).readUInt16LE(0), 10);
    assert.deepEqual(await read(), pdu(4, 0, le32(0xc010)));
    send(5, 1, entries(remote.length));
    advertised = true;
    assert.equal((await read()).readUInt16LE(0), 8);
    send(9, 2); // This empty failure response used to terminate the RDP session.
    const request = await read();
    assert.equal(request.readUInt16LE(0), 8);
    send(9, 1, concat(request.subarray(8, 12), remote));
    send(2, 0, le32(0xc010)); // Incomplete long format name affects the clipboard only.
    paintDesktop(socket);
    downloaded = true;
  });
  let surfaced = false;
  const bridge = { async call(op, data) {
    if (op === 0 && snapshotReady && !surfaced) {
      surfaced = true;
      return concat(le32(0, 2), entries(local.length));
    }
    if (op === 1) {
      assert.deepEqual(data, le32(2, 1, 0, 0, local.length));
      return concat(le32(0), local);
    }
    return le32(1);
  }, finish() {} };
  const events = [];
  const client = new RdpClient({ host: '127.0.0.1', port: server.port, clipboardFiles: true, machineId: 'clipboard-test',
    options: { ...OPTIONS, audio: false, resize: 'none', security: 'tls' } }, {
    trust: async () => ({ username: 'test-user', password: 'test-password', domain: '' }),
    notify: (event) => events.push(event), clipboardBridge: bridge,
  });
  t.after(() => client.close());
  client.view({ visible: true, input: true, width: 640, height: 480 });
  void client.open();
  const offer = await until(() => {
    if (server.failure.length) throw server.failure[0];
    const ended = events.find((event) => event.type === 'ended');
    if (ended) assert.fail(ended.message);
    return advertised && events.find((event) => event.type === 'clipboard-files');
  }, 'Uzak dosya ilan edilmedi.');
  assert.equal(uploaded, true);
  client.view({ visible: false, input: false, width: 640, height: 480 });
  const read = (requestId) => client.control({ kind: 'clipboard-file-read', offerId: offer.offerId,
    requestId, index: 1, offset: 0, length: remote.length });
  read(1);
  const failure = await until(() => events.find((event) => event.type === 'clipboard-file-data' && event.requestId === 1),
    'Okuma reddi panoya ulaşmadı.');
  assert.equal(failure.data, null);
  read(2);
  const copied = await until(() => downloaded && events.find((event) => event.type === 'clipboard-file-data' && event.requestId === 2),
    'İkinci uzak dosya okuması tamamlanmadı.');
  assert.deepEqual(copied.data, remote);
  const warning = await until(() => events.find((event) => event.type === 'resource-warning'), 'Pano uyarısı gelmedi.');
  assert.match(warning.message, /Uzak masaüstü açık kaldı/);
  assert.equal(events.filter((event) => event.type === 'connected').length, 1);
  assert.equal(events.some((event) => event.type === 'ended'), false);
  assert.deepEqual(server.failure, []);
});

test('NLA yerel hesap için hedef bilgisayar adını kullanır ve sunucu reddini korur', async () => {
  const machine = Buffer.from('REMOTE-PC', 'utf16le');
  const target = concat(le16(1, machine.length), machine, le32(0));
  const challenge = Buffer.alloc(56);
  challenge.write('NTLMSSP\0');
  challenge.writeUInt32LE(2, 8);
  challenge.writeUInt32LE(0xe2888235, 20);
  challenge.writeUInt16LE(target.length, 40);
  challenge.writeUInt16LE(target.length, 42);
  challenge.writeUInt32LE(56, 44);
  const token = tlv(0x30, tlv(0xa0, integer(6)), tlv(0xa1, tlv(0x30, tlv(0x30, tlv(0xa0, tlv(4, concat(challenge, target)))))));
  const rejection = tlv(0x30, tlv(0xa0, integer(6)), tlv(0xa4, integer(0xc000006d)));
  const replies = [token, rejection];
  const writes = [];
  const certificate = await selfsigned.generate([{ name: 'commonName', value: 'local-test' }], { keySize: 2048 });
  const spki = new X509Certificate(certificate.cert).publicKey.export({ format: 'der', type: 'spki' });
  await assert.rejects(credssp({ write: (packet) => writes.push(Buffer.from(packet)) }, { der: async () => replies.shift() },
    { username: '.\\example', domain: '', password: 'test-password' }, spki, 'remote.test', () => true),
  { code: 0xc000006d, message: /Uzak sunucu NLA oturum açma isteğini reddetti/ });
  const index = writes[1].indexOf(Buffer.from('NTLMSSP\0'));
  assert.ok(index >= 0);
  const authenticate = writes[1].subarray(index);
  const offset = authenticate.readUInt32LE(32);
  assert.deepEqual(authenticate.subarray(offset, offset + authenticate.readUInt16LE(28)), machine);
  assert.equal(writes.length, 2);
});

test('TLS içindeki RDP lisans isteğinin 64 baytlık eski RSA alanı işlenir', () => {
  const modulus = Buffer.alloc(64, 0x43);
  const certificate = concat(le32(1, 1, 1), le16(6, 92), Buffer.from('RSA1'), le32(72, 512, 63, 65537),
    modulus, Buffer.alloc(8));
  const licenseBlob = (type, data) => concat(le16(type, data.length), data);
  const body = concat(Buffer.alloc(32), le32(0x40000, 0, 0), licenseBlob(13, le32(1)), licenseBlob(3, certificate), le32(0));
  const messages = [];
  const licensing = new Licensing((message) => messages.push(message), null, 'fixture-test', 'fixture-client');
  try {
    licensing.receive(concat(le16(0x80, 0x1234), bytes(1, 2), le16(body.length + 4), body));
    assert.equal(messages.length, 1);
    const reply = messages[0];
    assert.equal(reply[4], 0x13);
    assert.deepEqual(reply.subarray(48, 52), le16(2, 72));
    assert.ok(reply.subarray(52, 116).some(Boolean));
    assert.deepEqual(reply.subarray(116, 124), Buffer.alloc(8));
  } finally { licensing.clear(); }
});

test('4K istemci piksel boyutunu ve uzak metin ölçeğini bağlantı başlangıcında bildirir', () => {
  const packet = connectInitial(OPTIONS, { width: 3840, height: 2160, desktopScale: 125 }, 1, ['drdynvc']);
  const start = packet.indexOf(bytes(1, 0xc0), packet.indexOf('Duca'));
  const core = packet.subarray(start, start + packet.readUInt16LE(start + 2));
  assert.equal(core.readUInt16LE(8), 3840);
  assert.equal(core.readUInt16LE(10), 2160);
  assert.equal(core.readUInt16LE(144) & 0x0040, 0x0040);
  assert.equal(core.readUInt32LE(226), 125);
  assert.equal(core.readUInt32LE(230), 100);
});

test('dinamik görüntü kanalı son pencere boyutunu ve DPI ölçeğini sunucu sınırı içinde gönderir', () => {
  const wire = [];
  const display = new DisplayChannel((data) => wire.push(data));
  display.resize({ width: 1280, height: 800, desktopScale: 100 });
  assert.equal(wire.length, 0);
  display.receive(concat(bytes(0x50, 0, 3, 0), Buffer.alloc(8)));
  display.receive(concat(bytes(0x10, 7), Buffer.from('Microsoft::Windows::RDS::DisplayControl\0')));
  display.receive(concat(bytes(0x30, 7), le32(5, 20, 1, 1920, 1080)));
  display.resize({ width: 2400, height: 1300, desktopScale: 125 });
  display.resize({ width: 3000, height: 1500, desktopScale: 150 });
  assert.equal(wire.length, 2, 'Kanal hazırlanırken aradaki boyutlar gönderilmemeli');
  const afterCaps = performance.now() + 600;
  display.flush(afterCaps);
  const layout = wire.at(-1);
  assert.equal(wire.length, 3);
  assert.equal(layout[0], 0x30);
  assert.equal(layout[1], 7);
  const width = layout.readUInt32LE(30), height = layout.readUInt32LE(34);
  assert.ok(width * height <= 1920 * 1080 && width > 1800);
  assert.ok(Math.abs(width - 2 * height) <= 4);
  assert.equal(layout.readUInt32LE(50), 150);
  assert.equal(layout.readUInt32LE(54), 140);
  display.flush(afterCaps + 500, { width, height });
  assert.equal(wire.length, 3, 'Sunucu kabul ettikten sonra aynı düzen yeniden gönderilmemeli');
  display.flush(afterCaps + 1600, { width: 1280, height: 800 });
  assert.deepEqual(wire.at(-1), layout, 'Sunucu ilk isteği yok sayarsa bir kez daha gönderilmeli');
  display.flush(afterCaps + 2600, { width: 1280, height: 800 });
  assert.equal(wire.length, 4, 'Desteklemeyen sunucuya sürekli istek gönderilmemeli');
});

test('DRDYNVC v3 ile pencere büyüyüp küçülürken aynı RDP bağlantısının çözünürlüğü değişir', { timeout: 10000 }, async (t) => {
  const channel = 1005;
  const dvcId = 7;
  let ready = false;
  const layouts = [];
  const remote = await endpoint(t, async (socket, reader) => {
    await handshake(socket, reader, 1, false, 0, channel);
    assert.equal(sharePayload((await reader.frame()).data).type, 0x1c); // Initial keyboard sync.
    const sendDvc = (data) => sendGlobal(socket, concat(le32(data.length, 3), data), channel);
    const readDvc = async () => {
      const payload = mcsPayload((await reader.frame()).data, channel);
      assert.equal(payload.readUInt32LE(4), 3);
      return payload.subarray(8);
    };
    sendDvc(concat(bytes(0x50, 0, 3, 0), Buffer.alloc(8)));
    assert.deepEqual(await readDvc(), bytes(0x50, 0, 3, 0));
    sendDvc(concat(bytes(0x10, dvcId), Buffer.from('Microsoft::Windows::RDS::DisplayControl\0')));
    assert.deepEqual(await readDvc(), concat(bytes(0x10, dvcId), le32(0)));
    // MS-RDPEDYC v3, RDP8-Lite encoded DISPLAYCONTROL_CAPS_PDU.
    sendDvc(concat(bytes(0x70, dvcId, 0xe0, 0x26), Buffer.from('df8c60291233123ef1c63f77630005', 'hex')));
    ready = true;
    for (const [expectedWidth, expectedHeight, scale] of [[1200, 800, 150], [800, 500, 125]]) {
      const layout = await readDvc();
      assert.deepEqual([...layout.subarray(0, 2)], [0x30, dvcId]);
      const width = layout.readUInt32LE(30), height = layout.readUInt32LE(34);
      assert.deepEqual([width, height, layout.readUInt32LE(50)], [expectedWidth, expectedHeight, scale]);
      layouts.push([width, height]);
      sendShare(socket, 6, Buffer.alloc(0));
      await activateDesktop(socket, reader, width, height);
      // Keep the previous frame visible until the first pixels of the new desktop arrive.
      await delay(80);
      paintDesktop(socket);
      assert.equal(sharePayload((await reader.frame()).data).type, 0x1c);
    }
  });
  const app = manager(t, remote, () => ({ response: 1 }));
  app.config.options.resize = 'display-update';
  const { sessions, body, calls } = app;
  const geometry = { width: 640, height: 480, visible: true, selected: true };
  await sessions.command('start', { ...body, connection: 'demo', geometry });
  const first = await until(() => calls.events.find((event) => event.type === 'frame'), 'İlk görüntü gelmedi');
  await sessions.command('ack', { ...body, serial: first.serial });
  await until(() => ready, 'Ekran kanalı açılmadı');
  for (const [width, height, desktopScale] of [[1200, 800, 150], [800, 500, 125]]) {
    await sessions.command('view', { ...body, geometry: { ...geometry, width, height, desktopScale } });
    const frame = await until(() => calls.events.find((event) => event.type === 'frame' && event.width === width
      && event.height === height), 'Yeni çözünürlükte görüntü gelmedi');
    assert.deepEqual([...new Uint8Array(frame.patches[0].buffer).subarray(0, 8)], [255, 0, 0, 255, 0, 255, 0, 255]);
    await sessions.command('ack', { ...body, serial: frame.serial });
  }
  assert.deepEqual(layouts, [[1200, 800], [800, 500]]);
  assert.deepEqual(remote.failure, []);
  assert.equal(remote.attempts, 1);
  assert.equal(sessions.connectedCount, 1);
  assert.equal(calls.events.filter((event) => event.type === 'connected').length, 1);
});

test('Display Control, Create ve Caps iletilerinde farklı uzunlukla kodlanan aynı kanal kimliğini tanır', () => {
  const wire = [];
  const display = new DisplayChannel((data) => wire.push(data));
  display.resize({ width: 3780, height: 1984, desktopScale: 150 });
  display.receive(concat(bytes(0x50, 0, 3, 0), Buffer.alloc(8)));
  display.receive(concat(bytes(0x12), le32(7), Buffer.from('Microsoft::Windows::RDS::DisplayControl\0')));
  assert.deepEqual(wire[1], concat(bytes(0x12), le32(7, 0)));
  display.flush(performance.now() + 600, { width: 2100, height: 1183 });
  assert.equal(wire.length, 2, 'Sunucunun Display Control Caps iletisi beklenmeli');
  display.receive(concat(bytes(0x30, 7), le32(5, 20, 4, 1920, 1080)));
  display.flush(performance.now() + 600, { width: 2100, height: 1183 });
  assert.equal(wire.length, 3, 'Kanal açıldıktan sonra boyut isteği sunucuya ulaşmalı');
  const layout = wire.at(-1), offset = 1 + (1 << (layout[0] & 3));
  assert.equal(layout.readUInt32LE(offset + 28), 3780);
  assert.equal(layout.readUInt32LE(offset + 32), 1984);
});

test('görüntü tanısı sunucunun hiç açmadığı kanalı ve uygulamadığı isteği ayırır', () => {
  const display = new DisplayChannel(() => {});
  const current = { width: 2100, height: 1183 };
  display.resize({ width: 3780, height: 1984, desktopScale: 150 });
  const start = performance.now();
  assert.equal(display.details(start, current, start).status, 'pending');
  assert.equal(display.details(start + 4100, current, start).status, 'unavailable');
  display.receive(concat(bytes(0x50, 0, 3, 0), Buffer.alloc(8)));
  display.receive(concat(bytes(0x10, 7), Buffer.from('Microsoft::Windows::RDS::DisplayControl\0')));
  display.receive(concat(bytes(0x30, 7), le32(5, 20, 4, 1920, 1080)));
  const requested = start + 600;
  display.flush(requested, current);
  display.flush(requested + 1600, current);
  const rejected = display.details(requested + 3200, current, start);
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.attempts, 2);
  assert.deepEqual(rejected.sent, [3780, 1984]);
  assert.equal(display.details(requested + 3200, { width: 3780, height: 1984 }, start).status, 'matched');
});

test('NLA ve sertifika onayı sırasında gelen güncel pencere boyutu ilk RDP bağlantısına taşınır', () => {
  const client = new RdpClient({ host: '127.0.0.1', port: 3389, options: OPTIONS, width: 2100, height: 1183 },
    { notify: () => {} });
  client.view({ selected: true, visible: false, width: 3780, height: 1984, desktopScale: 150 });
  const initial = connectInitial(OPTIONS, client.initial, 8, ['drdynvc']);
  const core = initial.indexOf(bytes(1, 0xc0), initial.indexOf('Duca'));
  assert.deepEqual([initial.readUInt16LE(core + 8), initial.readUInt16LE(core + 10)], [3780, 1984]);
});

test('RDP ses kanalı PCM biçimini seçer ve dalga verisinin alındığını doğrular', () => {
  const wires = [];
  const played = [];
  const audio = new AudioChannel((data) => wires.push(data), (event) => played.push(event));
  const pdu = (type, body) => concat(bytes(type, 0), le16(body.length), body);
  const format = concat(le16(1, 2), le32(44100, 176400), le16(4, 16, 0));
  audio.receive(pdu(7, concat(le32(0, 0, 0), le16(0, 1), bytes(0), le16(8), bytes(0), format)));
  assert.equal(wires[0][0], 7);
  assert.equal(wires[0].readUInt16LE(18), 1);
  assert.equal(wires[1][0], 0x0c);
  const pcm = le16(12, 34, 56, 78);
  audio.receive(pdu(0x0d, concat(le16(123, 0), bytes(42, 0, 0, 0), le32(7), pcm)));
  assert.equal(wires.at(-1)[0], 5);
  assert.equal(wires.at(-1)[6], 42);
  assert.deepEqual(played.at(-1), { type: 'audio', rate: 44100, channels: 2, bits: 16, data: pcm });
  audio.receive(concat(bytes(2, 0), le16(16, 124, 0), bytes(43, 0, 0, 0), pcm.subarray(0, 4)));
  audio.receive(concat(le32(0), pcm.subarray(4)));
  assert.deepEqual(played.at(-1).data, pcm);
});

test('RDPEGFX sabit boyutta 16 bit klasik oturumda bile 256 ayrı kırmızı tonunu korur', { timeout: 10000 }, async t => {
  const channel = 1007;
  let ack = false;
  const remote = await endpoint(t, async (socket, reader) => {
    const connect = (await reader.frame()).data;
    const core = connect.indexOf(Buffer.from('01c0ea00', 'hex'));
    assert.equal(connect.readUInt16LE(core + 144) & 0x1a2, 0x1a2);
    assert.equal(connect[core + 210], 7);
    assert.ok(connect.includes(BLOCK(0xc006, le32(0))));
    await handshake(socket, reader, 1, false, 0, channel, false, 0, { connect, gfx: true });
    assert.equal(sharePayload((await reader.frame()).data).type, 0x1c);
    const send = data => sendGlobal(socket, concat(le32(data.length, 3), data), channel);
    const receive = async () => mcsPayload((await reader.frame()).data, channel).subarray(8);
    send(concat(bytes(0x50, 0, 3, 0), Buffer.alloc(8)));
    assert.deepEqual(await receive(), bytes(0x50, 0, 3, 0));
    send(concat(bytes(0x10, 7), Buffer.from('Microsoft::Windows::RDS::Graphics\0')));
    assert.deepEqual(await receive(), concat(bytes(0x10, 7), le32(0)));
    const cmd = (id, ...parts) => {
      const body = concat(...parts);
      return concat(le16(id, 0), le32(body.length + 8), body);
    };
    assert.deepEqual(await receive(), concat(bytes(0x30, 7), cmd(18, le16(1), le32(0x80004, 4, 1))));
    const gradient = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    const image = concat(bytes(0x20), gradient, Buffer.alloc(256, 31), Buffer.alloc(256, 99));
    const payload = concat(bytes(0xe0, 4), cmd(19, le32(0x80004, 4, 1)),
      cmd(14, le32(640, 480, 1, 0, 0, 639, 479, 1), Buffer.alloc(300)),
      cmd(9, le16(1, 640, 480), bytes(32)), cmd(15, le16(1, 0), le32(0, 0)),
      cmd(11, le32(0, 123)), cmd(1, le16(1, 10), bytes(32), le16(0, 0, 256, 1), le32(image.length), image),
      cmd(12, le32(123)));
    send(concat(bytes(0x24, 7), le16(payload.length), payload.subarray(0, 400)));
    send(concat(bytes(0x30, 7), payload.subarray(400)));
    assert.deepEqual(await receive(), concat(bytes(0x30, 7), cmd(13, le32(0, 123, 1))));
    ack = true;
  });
  const { sessions, body, calls, config } = manager(t, remote, () => ({ response: 1 }));
  Object.assign(config.options, { color_depth: 32, resize: 'none', audio: false, clipboard: false });
  await sessions.command('start', { ...body, connection: 'demo', geometry: { width: 640, height: 480, visible: true, selected: true } });
  await until(() => ack || remote.failure.length, 'Grafik onayı gelmedi');
  assert.deepEqual(remote.failure, []);
  const info = await until(() => calls.events.find(e => e.info?.gfxFrames === 1)?.info, 'Görüntü tanısı gelmedi');
  assert.equal(info.negotiatedColorDepth, 16);
  assert.equal(info.remoteColorDepth, 32);
  assert.equal(info.graphicsCodec, 'rdpegfx-planar');
  const frame = calls.events.find(e => e.type === 'frame');
  const pixels = Buffer.from(frame.patches[0].buffer);
  for (let i = 0; i < 256; i++) assert.deepEqual(pixels.subarray(i * 4, i * 4 + 4), bytes(i, 31, 99, 255));
});
