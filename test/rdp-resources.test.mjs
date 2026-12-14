import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { ClipboardChannel, DisplayChannel } from '../src/rdp/channels.mjs';
import { fileGroup, LocalClipboardSource } from '../src/rdp/file-clipboard.mjs';
import { MicrophoneChannel } from '../src/rdp/microphone.mjs';
import { PrinterDevices } from '../src/rdp/printer.mjs';
import { DeviceChannel } from '../src/rdp/smartcard.mjs';
import { bytes, concat, le16, le32 } from '../src/rdp/wire.mjs';

const clip = (type, flags = 0, data = Buffer.alloc(0)) => concat(le16(type, flags), le32(data.length), data);
const wide = (name) => Buffer.from(name + '\0', 'utf16le');

function descriptor(name, directory, size) {
  const value = Buffer.alloc(592);
  value.writeUInt32LE(directory ? 4 : 0x44);
  value.writeUInt32LE(directory ? 0x10 : 0x80, 36);
  value.writeUInt32LE(Math.floor(size / 0x100000000), 64);
  value.writeUInt32LE(size >>> 0, 68);
  value.write(name, 72, 'utf16le');
  return value;
}

test('uzak dosya panosu klasörü saklar, odak değiştikten sonra dosyanın istenen aralığını okur', () => {
  const sent = [], events = [];
  let focused = true;
  const clipboard = new ClipboardChannel((packet) => sent.push(packet), (event) => events.push(event),
    { files: true, canOffer: () => focused });
  clipboard.receive(clip(7, 0, concat(le16(1, 0, 1, 12), le32(2, 0x3e))));
  clipboard.receive(clip(1));
  const formats = concat(le32(0xc001), wide('FileGroupDescriptorW'));
  clipboard.receive(clip(2, 0, formats));
  assert.deepEqual(sent.slice(-3), [clip(3, 1), clip(10, 0, le32(1)), clip(4, 0, le32(0xc001))]);
  clipboard.receive(clip(5, 1, concat(le32(2), descriptor('Örnek', true, 0), descriptor('Örnek\\veri.txt', false, 0x100000060))));
  const offer = events.at(-1);
  assert.equal(offer.type, 'clipboard-files');
  assert.equal(offer.descriptors.toString('utf16le', 4 + 592 + 72).split('\0')[0], 'Örnek\\veri.txt');
  focused = false;
  clipboard.readFile({ offerId: offer.offerId, requestId: 7, index: 1, offset: 0x100000020, length: 3 });
  assert.deepEqual(sent.at(-1), clip(8, 0, le32(1, 1, 2, 0x20, 1, 3, 1)));
  clipboard.receive(clip(9, 1, concat(le32(1), bytes(1, 2, 3))));
  assert.deepEqual(events.at(-1), { type: 'clipboard-file-data', offerId: 1, requestId: 7, data: bytes(1, 2, 3) });
  clipboard.receive(clip(2, 0, formats));
  assert.deepEqual(sent.slice(-2), [clip(11, 0, le32(1)), clip(3, 1)]);
  assert.deepEqual(events.at(-1), { type: 'clipboard-files-clear', offerId: 1 });
  clipboard.readFile({ offerId: 1, requestId: 8, index: 1, offset: 0, length: 3 });
  assert.equal(events.at(-1).data, null);
  focused = true;
  clipboard.sync();
  assert.deepEqual(sent.slice(-2), [clip(10, 0, le32(2)), clip(4, 0, le32(0xc001))]);
});

test('Windows panosuna yalnızca geçerli ve benzersiz dosya adları gider', () => {
  for (const name of ['..\\veri.txt', 'C:\\veri.txt', 'NUL.txt', 'dosya.txt:veri', 'klasör\\']) {
    assert.equal(fileGroup(concat(le32(1), descriptor(name, false, 3))), null);
  }
  assert.equal(fileGroup(concat(le32(2), descriptor('veri.txt', false, 3), descriptor('VERI.txt', false, 3))), null);
});

test('yerel Unicode panosu ilk onayı bekler ve uzak metin yerel kopya olarak geri gönderilmez', async () => {
  const sent = [], events = [];
  let next = 'Yerel öğe';
  const source = new LocalClipboardSource({ async call() {
    return concat(le32(0, 0xffffffff), wide(next));
  } }, assert.fail);
  const clipboard = new ClipboardChannel((packet) => sent.push(packet), (event) => events.push(event), { source, autoText: true });
  const formats = concat(le32(13), le16(0));
  clipboard.receive(clip(7, 0, concat(le16(1, 0, 1, 12), le32(2, 2))));
  clipboard.receive(clip(1));
  await clipboard.pollSource(true);
  assert.deepEqual(sent.at(-1), clip(2));
  clipboard.receive(clip(3, 1));
  assert.deepEqual(sent.at(-1), clip(2, 0, formats));
  clipboard.receive(clip(3, 1));
  clipboard.receive(clip(4, 0, le32(13)));
  assert.deepEqual(sent.at(-1), clip(5, 1, wide(next)));

  next = 'Uzak pano ğİ';
  clipboard.receive(clip(2, 0, formats));
  assert.deepEqual(sent.slice(-2), [clip(3, 1), clip(4, 0, le32(13))]);
  clipboard.receive(clip(5, 1, wide(next)));
  assert.deepEqual(events, [{ type: 'clipboard-text', text: next, manual: false }]);
  const packets = sent.length;
  await clipboard.pollSource(true);
  assert.equal(sent.length, packets);
});

test('RDPDR yazıcıyı tanıtır ve yazdırma işini doğru kuyruğa gönderir', async () => {
  const commands = [], sent = [];
  const driver = wide('Test RAW Sürücüsü'), name = wide('Test yazıcı');
  const printers = new PrinterDevices({ call: async (op, data) => {
    commands.push([op, Buffer.from(data)]);
    if (op === 0) return concat(le32(0, 1, 2, driver.length), driver, le32(name.length), name);
    if (op === 1) return le32(0, 19);
    if (op === 2) return le32(0, data.length - 8);
    return le32(0);
  } });
  assert.equal(await printers.list(), true);
  const rdpdr = (type, ...values) => concat(le16(0x4472, type), ...values);
  const devices = new DeviceChannel((packet) => sent.push(Buffer.from(packet)), { printers, onRejection: assert.fail });
  devices.receive(rdpdr(0x496e, le16(1, 12), le32(67)));
  devices.receive(rdpdr(0x5350, le16(2, 0, 1, 32), le32(2, 0, 0, 0, 0, 0, 4), le16(2, 8), le32(1)));
  devices.receive(rdpdr(0x4343, le16(1, 12), le32(67)));
  assert.equal(sent.at(-1).readUInt16LE(2), 0x4350);
  devices.receive(rdpdr(0x554c));
  const announce = sent.at(-1);
  assert.deepEqual(announce.subarray(0, 16), rdpdr(0x4441, le32(1, 4, 256)));
  assert.equal(announce.toString('utf16le', 52).includes('Test yazıcı'), true);
  devices.receive(rdpdr(0x4952, le32(256, 0, 1, 0, 0)));
  await setImmediate();
  assert.deepEqual(sent.at(-1), rdpdr(0x4943, le32(256, 1, 0, 19)));
  devices.receive(rdpdr(0x4952, le32(256, 19, 2, 4, 0, 3), Buffer.alloc(28), bytes(0x10, 0x20, 0x30)));
  await setImmediate();
  assert.deepEqual(commands.at(-1), [2, concat(le32(0, 19), bytes(0x10, 0x20, 0x30))]);
  assert.deepEqual(sent.at(-1), rdpdr(0x4943, le32(256, 2, 0, 3), bytes(0)));
  devices.receive(rdpdr(0x4952, le32(256, 19, 3, 2, 0)));
  await setImmediate();
  assert.deepEqual(commands.at(-1), [3, le32(0, 19)]);
  devices.receive(rdpdr(0x4952, le32(256, 0, 4, 0, 0)));
  await setImmediate();
  devices.close();
  assert.deepEqual(commands.at(-1), [4, Buffer.alloc(0)]);
});

test('mikrofon aynı dinamik kanalda PCM görüşür, sesi böler ve odak kaybında durur', () => {
  const sent = [], events = [];
  const microphone = new MicrophoneChannel((event) => events.push(event));
  const dvc = new DisplayChannel((packet) => sent.push(Buffer.from(packet)), { microphone });
  const audio = (...parts) => dvc.receive(concat(bytes(0x30, 8), ...parts));
  const pcm = concat(le16(1, 2), le32(48000, 192000), le16(4, 16, 0));
  dvc.receive(concat(bytes(0x50, 0, 3, 0), Buffer.alloc(8)));
  dvc.receive(concat(bytes(0x10, 7), Buffer.from('Microsoft::Windows::RDS::DisplayControl\0')));
  dvc.receive(concat(bytes(0x10, 8), Buffer.from('AUDIO_INPUT\0')));
  audio(bytes(1), le32(2));
  audio(bytes(2), le32(1, 0), pcm);
  assert.deepEqual(sent.at(-1), concat(bytes(0x30, 8, 2), le32(1, 27), pcm));
  audio(bytes(3), le32(500, 0), pcm);
  assert.equal(events.length, 0);
  microphone.sync(true);
  assert.deepEqual(events.at(-1), { type: 'microphone-start', captureId: 1, rate: 48000, channels: 2, frames: 500 });
  microphone.confirm(1, true);
  assert.deepEqual(sent.at(-1), concat(bytes(0x30, 8, 4), le32(0)));
  const samples = Buffer.alloc(2000, 0x51);
  microphone.capture(1, samples);
  assert.deepEqual(sent.at(-3), bytes(0x30, 8, 5));
  assert.deepEqual(sent.at(-2).subarray(0, 5), concat(bytes(0x24, 8), le16(2001), bytes(6)));
  assert.deepEqual(concat(sent.at(-2).subarray(5), sent.at(-1).subarray(2)), samples);
  microphone.sync(false);
  const count = sent.length;
  microphone.capture(1, samples);
  assert.equal(sent.length, count);
  assert.equal(events.at(-1).type, 'microphone-stop');
  assert.equal(dvc.channel.id, 7);
});
