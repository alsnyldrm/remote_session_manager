import test from 'node:test';
import assert from 'node:assert/strict';
import { Desktop } from '../src/rdp/graphics.mjs';
import { GraphicsChannel } from '../src/rdp/gfx.mjs';
import { Zgfx } from '../src/rdp/rdp8-lite.mjs';
import { remoteFx } from '../src/rdp/remotefx.mjs';
import { bytes, concat, le16, le32 } from '../src/rdp/wire.mjs';

test('ZGFX uzun mesafeli eşleşme, parçalı veri ve eksik paket', () => {
  const decoder = new Zgfx();
  const prefix = Buffer.alloc(22176, 55);
  prefix.set([11, 22, 33]);
  const first = concat(bytes(4), prefix);
  // 101101, 15 sıfır bit ve 3 baytlık eşleşme için bir sıfır bit.
  const last = bytes(0x24, 0xb4, 0, 0, 2);
  const data = concat(bytes(0xe1), le16(2), le32(22179, first.length), first, le32(last.length), last);
  assert.deepEqual(decoder.decode(data), concat(prefix, bytes(11, 22, 33)));
  assert.throws(() => decoder.decode(data.subarray(0, -1)));
  assert.throws(() => new Zgfx().decode(concat(bytes(0xe0), last)));
  assert.throws(() => decoder.decode(concat(bytes(0xe1), le16(1), le32(0xffffffff))));
});

test('RDPEGFX ClearCodec, yüzey kopyası, ham renk, önbellek ve kanalın yeniden açılması', () => {
  const d = new Desktop();
  d.resize(5, 1);
  const gfx = new GraphicsChannel(d, () => {});
  const send = (type, ...fields) => {
    const body = concat(...fields);
    gfx.receive(concat(bytes(0xe0, 4), le16(type, 0), le32(body.length + 8), body));
  };
  gfx.attach(() => {});
  send(19, le32(0x80004, 4, 1));
  send(9, le16(4, 5, 1), bytes(32));
  send(15, le16(4, 0), le32(0, 0));
  const write = (x, codec, data) => send(1, le16(4, codec), bytes(32), le16(x, 0, x + 1, 1), le32(data.length), data);
  write(0, 8, concat(bytes(1, 0), le16(1), le32(4, 0, 0), bytes(35, 33, 31, 1)));
  write(1, 8, concat(bytes(3, 1), le16(1)));
  send(6, le16(4), le32(0, 0), le16(5, 0, 0, 2, 1));
  send(4, le16(4), bytes(0, 0, 0, 0), le16(1, 0, 0, 2, 1));
  send(7, le16(5, 4, 1, 2, 0));
  send(5, le16(4, 4, 2, 0, 4, 1, 1, 1, 0));
  write(4, 0, bytes(3, 2, 1, 0));
  assert.deepEqual(d.pixels, bytes(0, 0, 0, 255, 31, 33, 35, 255, 31, 33, 35, 255, 31, 33, 35, 255, 1, 2, 3, 255));
  send(8, le16(5));
  assert.throws(() => send(7, le16(5, 4, 1, 2, 0)));
  assert.throws(() => write(5, 0, bytes(1, 2, 3, 4)));
  gfx.close();
  gfx.attach(() => {});
  assert.throws(() => send(10, le16(4)));
  assert.equal(gfx.surfaces.size, 0);
});

test('RemoteFX sıfır katsayılı RLGR1 ve RLGR3 karoları güncelleme alanı dışına taşmaz', () => {
  const block = (id, ...data) => {
    const body = concat(...data);
    return concat(le16(id), le32(body.length + 6), body);
  };
  for (const mode of [1, 4]) {
    const tile = block(0xcac3, bytes(0, 0, 0), le16(0, 0, 4, 4, 4), Buffer.alloc(12));
    const region = block(0xccc6, bytes(1, 0, 1), le16(1, 1, 0, 1, 1, 0xcac1, 1));
    const data = block(0xccc7, bytes(1, 0), le16(0xcac2, 0, mode << 10), bytes(1, 64),
      le16(1), le32(tile.length), Buffer.alloc(5, 0x66), tile);
    const pixels = new Uint32Array(64 * 64);
    remoteFx(concat(region, data), pixels, 64, 64);
    assert.deepEqual([...pixels.slice(0, 3)], [0, 0xff808080, 0]);
    assert.throws(() => remoteFx(data.subarray(0, -1), pixels, 64, 64));
  }
});
