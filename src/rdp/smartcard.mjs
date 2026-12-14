import { Reader, concat, le16, le32, packetCheck } from './wire.mjs';
import { DRIVE_ID } from './drive.mjs';

const CORE = 0x4472;
const DEVICE = 1;
const LIMIT = 66560;
const UNSUPPORTED = 0x80100022;
const INVALID_HANDLE = 0x80100003;
const BUSY = 0x80100031;
const IOCTL = {
  establish: 0x90014, release: 0x90018, valid: 0x9001c, groupsA: 0x90020, groupsW: 0x90024,
  readersA: 0x90028, readersW: 0x9002c, changeA: 0x900a0, changeW: 0x900a4, cancel: 0x900a8,
  connectA: 0x900ac, connectW: 0x900b0, reconnect: 0x900b4, disconnect: 0x900b8,
  begin: 0x900bc, end: 0x900c0, state: 0x900c4, statusA: 0x900c8, statusW: 0x900cc,
  transmit: 0x900d0, control: 0x900d4, attribute: 0x900d8, started: 0x900e0,
  locateA: 0x900e8, locateW: 0x900ec, readCacheA: 0x900f0, readCacheW: 0x900f4,
  writeCacheA: 0x900f8, writeCacheW: 0x900fc, count: 0x90100,
};

const COMMON = le32(0x00081001, 0xcccccccc);
const EMPTY = Buffer.alloc(0);
const padding = (size, alignment) => Buffer.alloc((-size) & (alignment - 1));
const blob = (data) => concat(le32(data.length), data);
const alignedBlob = (data) => concat(blob(data), padding(data.length, 4));
const array = (data) => data.length ? concat(le32(data.length, 0x20000), alignedBlob(data)) : le32(0, 0);

// NDR encodes a handle descriptor in the fixed fields and its bytes in the deferred fields.
function handleSize(reader) {
  const size = reader.u32();
  const pointer = reader.u32();
  packetCheck((size === 0 && pointer === 0) || ((size === 4 || size === 8) && pointer !== 0));
  return size;
}

function handle(reader, size) {
  if (!size) return 0;
  packetCheck(reader.u32() === size);
  const value = reader.u32();
  if (size === 8) packetCheck(reader.u32() === 0);
  return value;
}

function ndrArray(reader, size, pointer, max = LIMIT) {
  if (!pointer) {
    packetCheck(size === 0);
    return EMPTY;
  }
  packetCheck(size <= max && reader.u32() === size);
  const data = reader.take(size);
  reader.take((-size) & 3);
  return data;
}

function ndrString(reader, wide) {
  const capacity = reader.u32(), start = reader.u32(), count = reader.u32();
  packetCheck(capacity <= 1024 && start === 0 && count > 0 && count <= capacity);
  const size = count * (wide ? 2 : 1);
  const text = reader.take(size);
  packetCheck(wide ? text.readUInt16LE(size - 2) === 0 : text[size - 1] === 0);
  reader.take((-size) & 3);
  return text;
}

class CardStatus extends Error {
  constructor(status) { super(); this.status = status; }
}

async function cardCall(code, reader, pcsc) {
  const call = async (...parts) => new Reader(await pcsc.call(code, concat(...parts)));

  if (code === IOCTL.establish) {
    const scope = reader.u32();
    packetCheck(scope <= 2);
    const result = await call(le32(scope));
    const status = result.u32();
    return [status, status ? le32(0, 0) : le32(4, 0x20000, 4, result.u32())];
  }
  if (!Object.values(IOCTL).includes(code)) return [UNSUPPORTED, EMPTY];

  const contextSize = handleSize(reader);
  const context = () => {
    const id = handle(reader, contextSize);
    if (!id) throw new CardStatus(INVALID_HANDLE);
    return le32(id);
  };

  if ([IOCTL.release, IOCTL.valid, IOCTL.cancel].includes(code)) return [(await call(context())).u32(), EMPTY];

  if ([IOCTL.groupsA, IOCTL.groupsW, IOCTL.readersA, IOCTL.readersW].includes(code)) {
    const listReaders = code === IOCTL.readersA || code === IOCTL.readersW;
    const groupSize = listReaders ? reader.u32() : 0;
    const groupPointer = listReaders ? reader.u32() : 0;
    const isNull = reader.u32(), capacity = reader.u32();
    const ctx = context();
    const groups = ndrArray(reader, groupSize, groupPointer, 65536);
    const result = await call(ctx, le32(isNull, capacity), blob(groups));
    const status = result.u32();
    return [status, status ? le32(0, 0) : array(result.take(result.left))];
  }
  if ([IOCTL.changeA, IOCTL.changeW, IOCTL.locateA, IOCTL.locateW].includes(code)) {
    const locate = code === IOCTL.locateA || code === IOCTL.locateW;
    const maskCount = locate ? reader.u32() : 0;
    const maskPointer = locate ? reader.u32() : 0;
    const timeout = locate ? 0 : reader.u32();
    const count = reader.u32(), states = reader.u32();
    const ctx = context();
    packetCheck(maskCount <= 800 && Boolean(maskCount) === Boolean(maskPointer));
    let masks = EMPTY;
    if (maskPointer) {
      packetCheck(reader.u32() === maskCount);
      masks = reader.take(76 * maskCount);
      for (let offset = 0; offset < masks.length; offset += 76) packetCheck(masks.readUInt32LE(offset) <= 36);
    }
    packetCheck(count <= 11 && (states !== 0 || count === 0));
    if (states) packetCheck(reader.u32() === count);
    const entries = Array.from({ length: count }, () => {
      const pointer = reader.u32(), current = reader.u32();
      reader.take(44);
      packetCheck(pointer !== 0);
      return current;
    });
    const stateData = entries.map((current) => concat(le32(current), blob(ndrString(reader, code === IOCTL.changeW || code === IOCTL.locateW))));
    const result = await call(ctx, le32(timeout, count, maskCount), masks, ...stateData);
    const status = result.u32();
    const data = result.take(result.left);
    return [status, data.length ? concat(le32(count, 0x20000, count), data) : le32(0, 0)];
  }

  const cardSize = handleSize(reader);
  const handles = () => {
    const ctx = context();
    const card = handle(reader, cardSize);
    if (!card) throw new CardStatus(INVALID_HANDLE);
    return concat(ctx, le32(card));
  };

  if (code === IOCTL.reconnect) {
    const parameters = reader.take(12);
    const result = await call(handles(), parameters);
    const status = result.u32();
    return [status, status ? le32(0) : result.take(4)];
  }
  if ([IOCTL.disconnect, IOCTL.begin, IOCTL.end].includes(code)) {
    const disposition = reader.u32();
    return [(await call(handles(), le32(disposition))).u32(), EMPTY];
  }
  if (code === IOCTL.count) {
    const result = await call(handles());
    const status = result.u32();
    return [status, status ? le32(0) : result.take(4)];
  }

  if ([IOCTL.state, IOCTL.statusA, IOCTL.statusW].includes(code)) {
    const stateOnly = code === IOCTL.state;
    const noNames = reader.u32(), nameCapacity = stateOnly ? 0 : reader.u32();
    const atrCapacity = reader.u32();
    const result = await call(handles(), le32(noNames, nameCapacity, atrCapacity));
    const status = result.u32();
    if (status) return [status, Buffer.alloc(stateOnly ? 16 : 52)];
    const state = result.u32(), protocol = result.u32(), atr = result.take(result.u32());
    packetCheck(atr.length <= 32);
    if (stateOnly) return [0, concat(le32(state, protocol), array(atr))];
    const names = result.take(result.left);
    return [0, concat(le32(names.length, names.length ? 0x20000 : 0, state, protocol),
      atr, Buffer.alloc(32 - atr.length), le32(atr.length), names.length ? alignedBlob(names) : EMPTY)];
  }

  if (code === IOCTL.attribute || code === IOCTL.control) {
    const attribute = reader.u32();
    const inputLength = code === IOCTL.control ? reader.u32() : 0;
    const pointer = code === IOCTL.control ? reader.u32() : 0;
    const noOutput = reader.u32(), capacity = reader.u32();
    const ids = handles();
    const input = ndrArray(reader, inputLength, pointer);
    const result = await call(ids, le32(attribute, noOutput, capacity), blob(input));
    const status = result.u32();
    if (!status && noOutput && code === IOCTL.attribute) return [0, le32(result.u32(), 0)];
    return [status, array(result.take(result.left))];
  }
  if (code === IOCTL.transmit) {
    const protocol = reader.u32(), extraLength = reader.u32(), extraPointer = reader.u32();
    const length = reader.u32(), pointer = reader.u32(), receivePci = reader.u32();
    const noOutput = reader.u32(), capacity = reader.u32();
    const ids = handles();
    const extra = ndrArray(reader, extraLength, extraPointer, 1024);
    const apdu = ndrArray(reader, length, pointer);
    let receiveCapacity = 0;
    if (receivePci) {
      reader.u32();
      receiveCapacity = reader.u32();
      ndrArray(reader, receiveCapacity, reader.u32(), 1024);
    }
    const result = await call(ids, le32(protocol, noOutput, capacity, receivePci ? 1 : 0, receiveCapacity), blob(extra), blob(apdu));
    const status = result.u32();
    if (status) return [status, le32(0, 0, 0)];
    const recvProtocol = result.u32(), recvExtra = result.take(result.u32()), output = result.take(result.left);
    const pciPointer = receivePci ? 0x20000 : 0;
    const dataPointer = output.length ? 0x20000 + (receivePci ? 4 : 0) : 0;
    const pci = receivePci ? concat(le32(recvProtocol, recvExtra.length,
      recvExtra.length ? 0x20000 + (output.length ? 8 : 4) : 0),
      recvExtra.length ? alignedBlob(recvExtra) : EMPTY) : EMPTY;
    return [0, concat(le32(pciPointer, output.length, dataPointer), pci, output.length ? alignedBlob(output) : EMPTY)];
  }
  return [UNSUPPORTED, EMPTY];
}

async function cacheCall(code, reader, pcsc, cache) {
  packetCheck(reader.u32() !== 0);
  const contextSize = handleSize(reader);
  packetCheck(reader.u32() !== 0);
  const freshness = reader.u32();
  const write = code === IOCTL.writeCacheA || code === IOCTL.writeCacheW;
  const capacity = reader.u32(), extra = reader.u32();
  const wide = code === IOCTL.readCacheW || code === IOCTL.writeCacheW;
  const name = ndrString(reader, wide);
  const context = handle(reader, contextSize);
  const key = reader.take(16).toString('hex') + ':' + (wide ? name.toString('utf16le') : name.toString('latin1'));
  const result = new Reader(await pcsc.call(IOCTL.valid, le32(context)));
  const status = result.u32();
  if (status) return [status, write ? EMPTY : le32(0, 0)];
  const entry = cache.get(key);
  if (write) {
    const data = ndrArray(reader, capacity, extra, 65536);
    if (cache.size >= 64 && !entry) {
      const oldest = cache.keys().next().value;
      cache.get(oldest).data.fill(0);
      cache.delete(oldest);
    }
    entry?.data.fill(0);
    cache.set(key, { freshness, data: Buffer.from(data) });
    return [0, EMPTY];
  }
  if (!entry) return [0x80100070, le32(0, 0)];
  if (entry.freshness < freshness) return [0x80100071, le32(0, 0)];
  if (!capacity && entry.data.length > extra) return [0x80100008, le32(0, 0)];
  return [0, array(entry.data)];
}

async function execute(code, input, pcsc, cache) {
  if (code === IOCTL.started) {
    // AccessStartedEvent uses a four-byte Long_Call outside the NDR headers.
    packetCheck(input.length === 4);
    return [new Reader(await pcsc.call(code, EMPTY)).u32(), EMPTY];
  }
  const frame = new Reader(input);
  packetCheck(frame.take(8).equals(COMMON));
  const size = frame.u32();
  packetCheck(frame.u32() === 0 && size <= frame.left && frame.left - size < 8);
  const reader = new Reader(frame.take(size));
  if (code === IOCTL.connectA || code === IOCTL.connectW) {
    packetCheck(reader.u32() !== 0);
    const length = handleSize(reader);
    const parameters = reader.take(8);
    const name = ndrString(reader, code === IOCTL.connectW);
    const context = handle(reader, length);
    if (!context) throw new CardStatus(INVALID_HANDLE);
    const result = new Reader(await pcsc.call(code, concat(le32(context), parameters, blob(name))));
    const status = result.u32();
    return [status, status ? Buffer.alloc(20) : le32(4, 0x20000, 4, 0x20004, result.u32(), 4, context, 4, result.u32())];
  }
  if ([IOCTL.readCacheA, IOCTL.readCacheW, IOCTL.writeCacheA, IOCTL.writeCacheW].includes(code)) {
    return cacheCall(code, reader, pcsc, cache);
  }
  return cardCall(code, reader, pcsc);
}

// The RDPDR handshake is shared by the smart card and the scoped drive.
export class DeviceChannel {
  constructor(send, { pcsc, drive, printers, onRejection }) {
    Object.assign(this, { send, pcsc, drive, printers, onRejection });
    this.pending = new Set();
    this.cache = new Map();
  }

  close() {
    this.closed = true;
    this.drive?.close();
    this.printers?.reset();
    for (const entry of this.cache.values()) entry.data.fill(0);
    this.cache.clear();
  }

  pdu(type, ...body) {
    const packet = concat(le16(CORE, type), ...body);
    try { if (!this.closed) this.send(packet); }
    finally { packet.fill(0); }
  }

  announce() {
    if (!this.confirmed || !this.capabilities) return;
    const devices = [];
    if (this.cardSupported && !this.announced) {
      this.announced = true;
      devices.push(concat(le32(0x20, DEVICE), Buffer.from('SCARD\0\0\0', 'ascii'), le32(0)));
    }
    if (this.driveVersion && !this.driveAnnounced && (!this.waitForLogon || this.loggedOn)) {
      this.driveAnnounced = true;
      devices.push(this.drive.announcement(this.driveVersion));
    }
    if (this.printerSupported && !this.printersAnnounced && (!this.waitForLogon || this.loggedOn)) {
      this.printersAnnounced = true;
      devices.push(...this.printers.devices.values());
    }
    if (devices.length) this.pdu(0x4441, le32(devices.length), ...devices);
  }

  receive(packet) {
    const reader = new Reader(packet);
    if (reader.u16() !== CORE) return;
    const type = reader.u16();
    if (type === 0x496e) {
      packetCheck(reader.u16() === 1);
      this.minor = Math.min(reader.u16(), 12);
      const id = reader.u32();
      this.confirmed = this.capabilities = this.announced = this.driveAnnounced = this.loggedOn = false;
      this.drive?.close();
      this.printersAnnounced = false;
      this.printers?.reset();
      const name = Buffer.from('RSM\0', 'utf16le');
      this.pdu(0x4343, le16(1, this.minor), le32(id));
      this.pdu(0x434e, le32(1, 0, name.length), name);
    } else if (type === 0x5350) {
      const count = reader.u16();
      reader.take(2);
      let generalVersion = 0, generalFlags = 0, smartcard = false, printer = false, driveVersion = 0;
      for (let i = 0; i < count; i++) {
        const kind = reader.u16(), length = reader.u16();
        const capability = new Reader(reader.take(length - 4));
        const version = capability.u32();
        if (kind === 1) {
          generalVersion = Math.min(2, version);
          if (capability.left >= 24) {
            capability.take(20);
            generalFlags = capability.u32();
          }
        }
        if (kind === 4) driveVersion = Math.min(2, version);
        if (kind === 5 && version >= 1) smartcard = true;
        if (kind === 2 && version >= 1) printer = true;
      }
      if (this.pcsc && !(generalVersion && smartcard)) this.onRejection('card');
      if (this.drive && !(generalVersion && driveVersion)) this.onRejection('drive');
      if (this.printers && !(generalVersion && printer)) this.onRejection('printer');
      if (!generalVersion) return;
      this.cardSupported = Boolean(this.pcsc && smartcard);
      this.driveVersion = this.drive ? driveVersion : 0;
      this.printerSupported = Boolean(this.printers && printer);
      this.waitForLogon = Boolean(generalFlags & 4);
      const general = concat(le32(generalVersion, 2, 0), le16(1, this.minor), le32(0x0000ffff, 0, 4, 0, 0),
        generalVersion === 2 ? le32(this.cardSupported ? 1 : 0) : EMPTY);
      const sets = [concat(le16(1, general.length + 4), general)];
      if (this.cardSupported) sets.push(concat(le16(5, 8), le32(1)));
      if (this.driveVersion) sets.push(concat(le16(4, 8), le32(this.driveVersion)));
      if (this.printerSupported) sets.push(concat(le16(2, 8), le32(1)));
      this.pdu(0x4350, le16(sets.length, 0), ...sets);
      this.capabilities = true;
      this.announce();
    } else if (type === 0x4343) {
      reader.take(8);
      this.confirmed = true;
      this.announce();
    } else if (type === 0x6472) {
      const device = reader.u32(), status = reader.u32();
      if (status && device === DEVICE && this.announced) {
        this.announced = false;
        this.cardSupported = false;
        this.onRejection('card');
      } else if (status && device === DRIVE_ID && this.driveAnnounced) {
        this.driveAnnounced = false;
        this.driveVersion = 0;
        this.drive.close();
        this.onRejection('drive');
      } else if (status && this.printersAnnounced && this.printers.devices.delete(device)) {
        this.onRejection('printer');
      }
    } else if (type === 0x554c) {
      this.loggedOn = true;
      this.announce();
    } else if (type === 0x4952) {
      this.request(reader);
    }
  }

  complete(id, status, body = le32(0)) {
    this.pdu(0x4943, le32(DEVICE, id, status), body);
  }

  request(reader) {
    const device = reader.u32();
    const file = reader.u32();
    const id = reader.u32(), major = reader.u32();
    const minor = reader.u32();
    if (device === DRIVE_ID && this.driveAnnounced) {
      const [status, body] = this.drive.request(file, major, minor, reader);
      this.pdu(0x4943, le32(device, id, status), body);
      return;
    }
    if (this.printersAnnounced && this.printers.devices.has(device)) {
      void this.printers.request(device, file, major, reader).then(([status, body]) => {
        this.pdu(0x4943, le32(device, id, status), body);
        if (status && status !== 0xc00000bb) this.onRejection('printer');
      }, () => {
        this.pdu(0x4943, le32(device, id, 0xc000000d), le32(0));
        this.onRejection('printer');
      });
      return;
    }
    if (device !== DEVICE || !this.announced || this.pending.has(id)) return;
    if (major !== 0x0e) { this.complete(id, 0xc00000bb); return; }
    const output = reader.u32(), size = reader.u32(), code = reader.u32();
    reader.take(20);
    packetCheck(size === reader.left && size <= LIMIT + 4096);
    const input = reader.take(size);
    if (this.pending.size >= (code === IOCTL.cancel || code === IOCTL.release ? 32 : 28)) {
      this.reply(id, output, BUSY, EMPTY);
      input.fill(0);
      return;
    }
    this.pending.add(id);
    const results = [];
    const pcsc = { call: async (operation, request) => {
      let data;
      try { data = await this.pcsc.call(operation, request); }
      finally { request.fill(0); }
      if (this.closed) {
        data.fill(0);
        throw new CardStatus(0x8010001d);
      }
      results.push(data);
      return data;
    } };
    void execute(code, input, pcsc, this.cache)
      .then(([status, body]) => this.reply(id, output, status, body, code !== IOCTL.started), (error) => {
        if (error instanceof CardStatus) this.reply(id, output, error.status, EMPTY);
        else this.complete(id, 0xc000000d);
      })
      .catch(() => this.onRejection('card'))
      .finally(() => {
        for (const data of results) data.fill(0);
        input.fill(0);
        this.pending.delete(id);
      });
  }

  reply(id, max, status, result, align = true) {
    const object = concat(le32(status), result, align ? padding(result.length + 4, 8) : EMPTY);
    const body = concat(COMMON, le32(object.length, 0), object);
    try {
      if (body.length > max) this.complete(id, 0xc0000023);
      else {
        const output = concat(le32(body.length), body);
        try { this.complete(id, 0, output); }
        finally { output.fill(0); }
      }
    } finally {
      object.fill(0);
      body.fill(0);
      result.fill(0);
    }
  }
}
