import assert from 'node:assert/strict';
import test from 'node:test';
import { Desktop, FastPath } from '../src/rdp/graphics.mjs';
import { confirmActive, demandActive } from '../src/rdp/protocol.mjs';
import { nsCodec, surfaceCommands } from '../src/rdp/surface.mjs';
import { Reader, bytes, concat, le16, le32 } from '../src/rdp/wire.mjs';

// Independently encoded and decoded with FreeRDP 2.11.7, RGBA32, 9 x 3 pixels.
// Odd dimensions exercise plane padding; each scan line has different colors.
const NSC = Buffer.from('GwAAABsAAAAbAAAABwAAAAEAAAB1dXV0c3NzcnF6eXl5eHd3d3Z/fn19fXx7e3s2OTw/QkVIS04bHiEkJyotMDMAAwYJDA8SFRgKBP338Orj3dZFPjgxKyQeFxF/eXJsZV9YUkv//xX/////', 'base64');
const RGBA = Buffer.from('AP4A/wj3Av8R7wX/GukI/yTiDP8s2w7/NdMR/z7NFP9Ixhj/UL8a/1m3Hf9isSD/bKok/3SjJv99myn/hpUs/5COMP+YhzL/oX81/6p5OP+0cjz/vGs+/8VjQf/OXUT/2FZI/+BPSv/pR03/', 'base64');
const SUBSAMPLED = Buffer.from('MAAAABAAAAAQAAAABwAAAAMBAAB1dXV0c3NzcnFxlEIIAAAAenl5eXh3d3d2dnV1dHNzc39+fX19fHt7e3t5eXl4d3cLDA4PEEkJCQACAwUGCAkLCYaDf31Fvn0fHBgVEg8LCP//Ff////8=', 'base64');
const SUBSAMPLED_RGBA = Buffer.from('A/sD/wL6Av8V7QX/Fe0F/yndEf8o3BD/O88T/zvPE/9Lwxv/gp4q/4GdKf+RkTH/kZEx/6SENP+jgzP/t3M//7dzP//CakL/fZkl/32ZJf+NjS3/jIws/59/L/+ffy//s287/7JuOv+9ZT3/', 'base64');
const GUID = Buffer.from('b91b8dca0f004f15589fae2d1a87e2d6', 'hex');
const cap = (type, body) => concat(le16(type, body.length + 4), body);
const initial = { width: 200, height: 200, bpp: 32 };

function demand(extra = []) {
  const caps = [cap(2, le16(16, 1, 1, 1, 200, 200)), ...extra];
  const combined = concat(le16(caps.length, 0), ...caps);
  return concat(le32(0x103ea), le16(0, combined.length), combined, le32(0));
}

function accepted(settings) {
  const reader = new Reader(confirmActive(1004, {}, settings).subarray(20));
  const count = reader.u16();
  reader.u16();
  const result = new Map();
  for (let i = 0; i < count; i++) {
    const type = reader.u16();
    result.set(type, reader.take(reader.u16() - 4));
  }
  assert.equal(reader.left, 0);
  return result;
}

function surface(bitmap, codec = 1, x = 0, y = 0, type = 1) {
  return concat(le16(type, x, y, x + 9, y + 3), bytes(32, 0, 0, codec), le16(9, 3), le32(bitmap.length), bitmap);
}

test('16 bit Windows bitmap yeteneğinin yanında tam renk NSCodec yüzeyleri müzakere edilir', () => {
  const settings = demandActive(demand([cap(28, le32(0x52, 0)), cap(29, concat(bytes(1), GUID, bytes(0), le16(3), bytes(1, 1, 3)))]), initial);
  assert.equal(settings.bpp, 16);
  assert.equal(settings.surfaceFlags, 0x42);
  assert.equal(settings.nsCodec, true);
  const caps = accepted(settings);
  assert.equal(caps.get(1).readUInt16LE(10) & 1, 1);
  assert.equal(caps.get(2).readUInt16LE(), 32);
  assert.deepEqual(caps.get(28), le32(0x42, 0));
  assert.deepEqual(caps.get(29), concat(bytes(1), GUID, bytes(1), le16(3), bytes(0, 0, 1)));
  const reactivated = demandActive(demand(), settings);
  assert.equal(reactivated.surfaceFlags, 0);
  assert.equal(reactivated.nsCodec, false);
  assert.equal(accepted(reactivated).has(29), false);
  assert.equal(accepted(reactivated).has(28), false);
});

test('NSCodec çıktısı bağımsız çözümleyiciyle tüm piksel ve satırlarda eşleşir', () => {
  assert.deepEqual(nsCodec(NSC, 9, 3), { pixels: RGBA, colorLoss: 1, subsampling: 0 });
  assert.deepEqual(nsCodec(SUBSAMPLED, 9, 3), { pixels: SUBSAMPLED_RGBA, colorLoss: 3, subsampling: 1 });
  for (let end = 0; end < NSC.length; end++) assert.throws(() => nsCodec(NSC.subarray(0, end), 9, 3));
  const corrupt = Buffer.from(NSC);
  corrupt[corrupt.length - 5] = 250;
  assert.throws(() => nsCodec(corrupt, 9, 3));
  assert.throws(() => nsCodec(NSC, 4097, 1));
});

test('parçalı yüzey güncellemeleri 16 bit oturumda gerçek 32 bit görüntü çizer', () => {
  const desktop = new Desktop();
  desktop.resize(200, 200);
  desktop.patch();
  const settings = { surfaceFlags: 0x42, nsCodec: true };
  const stream = concat(le16(4, 0), le32(12), surface(NSC, 1, 4, 5), le16(4, 1), le32(12));
  const fast = new FastPath();
  const consume = (type, data) => {
    assert.equal(type, 4);
    surfaceCommands(data, desktop, settings);
  };
  fast.consume(concat(bytes(0x24), le16(31), stream.subarray(0, 31)), consume);
  fast.consume(concat(bytes(0x14), le16(stream.length - 31), stream.subarray(31)), consume);
  const frame = desktop.patch();
  assert.equal(frame.patches.length, 1);
  assert.deepEqual(Buffer.from(frame.patches[0].buffer), RGBA);
  assert.equal(desktop.bitmapDepth, 32);
  assert.equal(desktop.graphicsCodec, 'surface-nscodec');
  assert.equal(desktop.colorLoss, 1);
  assert.equal(desktop.chromaSubsampling, false);
  const raw = Buffer.alloc(RGBA.length);
  for (let y = 0; y < 3; y++) for (let x = 0; x < 9; x++) {
    const to = ((2 - y) * 9 + x) * 4, from = (y * 9 + x) * 4;
    raw[to] = RGBA[from + 2]; raw[to + 1] = RGBA[from + 1]; raw[to + 2] = RGBA[from];
  }
  surfaceCommands(surface(raw, 0, 20, 30, 6), desktop, settings);
  assert.deepEqual(Buffer.from(desktop.patch().patches[0].buffer), RGBA);
  assert.equal(desktop.graphicsCodec, 'surface-raw');
  assert.equal(desktop.colorLoss, 0);
  const raw24 = Buffer.alloc(9 * 3 * 3);
  for (let i = 0; i < 27; i++) raw.copy(raw24, i * 3, i * 4, i * 4 + 3);
  const rawCommand = surface(raw24, 0);
  rawCommand[10] = 24;
  surfaceCommands(rawCommand, desktop, settings);
  assert.deepEqual(Buffer.from(desktop.patch().patches[0].buffer), RGBA);
  assert.equal(desktop.bitmapDepth, 24);
  const raw16 = surface(Buffer.from('00f8'.repeat(27), 'hex'), 0);
  raw16[10] = 16;
  surfaceCommands(raw16, desktop, settings);
  assert.deepEqual(Buffer.from(desktop.patch().patches[0].buffer), Buffer.from('ff0000ff'.repeat(27), 'hex'));
  assert.equal(desktop.bitmapDepth, 16);
  assert.throws(() => surfaceCommands(stream, desktop, {}));
  assert.throws(() => surfaceCommands(surface(NSC, 2), desktop, settings));
  assert.throws(() => surfaceCommands(surface(NSC, 1, 195, 0), desktop, settings));
  assert.throws(() => surfaceCommands(surface(NSC).subarray(0, -1), desktop, settings));
  assert.throws(() => surfaceCommands(surface(NSC), desktop, { surfaceFlags: 0x42 }));
});
