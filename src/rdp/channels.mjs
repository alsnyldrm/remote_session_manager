import { CHANNEL_OPTION_SHOW_PROTOCOL, channelOptions, monitorMetrics } from './protocol.mjs';
import { Rdp8Lite } from './rdp8-lite.mjs';
import { clipboardText, fileGroup, FILE_CHUNK, MAX_UPLOAD_CHUNK } from './file-clipboard.mjs';
import { Reader, bytes, concat, le16, le32, packetCheck } from './wire.mjs';

const MAX_CHANNEL = 1100000;
const DISPLAY_INTERVAL = 500;
const DISPLAY_REPLY_TIMEOUT = 1500;
const DISPLAY_NAME = 'Microsoft::Windows::RDS::DisplayControl';
const MICROPHONE_NAME = 'AUDIO_INPUT';
const FORMAT_UNICODE = 13;
const FILE_CAPS = 4 | 8 | 0x10 | 0x20;
const GROUP_FORMAT = 0xc001;
const CONTENT_FORMAT = 0xc002;

function formatEntry(id, name, longNames) {
  if (longNames) return concat(le32(id), Buffer.from(name + '\0', 'utf16le'));
  const field = Buffer.alloc(32);
  field.write(name, 'ascii');
  return concat(le32(id), field);
}

export class VirtualChannels {
  constructor(send, channels) {
    this.send = send;
    this.channels = channels;
    this.incoming = new Map();
    this.chunkSize = 1600;
  }

  push(name, message, sensitive = false) {
    const id = this.channels.get(name);
    if (id === undefined) return;
    // RDPDR and DRDYNVC expect raw payload at the server endpoint.
    const showHeader = channelOptions(name) & CHANNEL_OPTION_SHOW_PROTOCOL ? 0x10 : 0;
    for (let offset = 0; offset < message.length; offset += this.chunkSize) {
      const start = offset === 0;
      const end = offset + this.chunkSize >= message.length;
      const flags = (start ? 1 : 0) | (end ? 2 : 0) | showHeader;
      const chunk = concat(le32(message.length, flags), message.subarray(offset, offset + this.chunkSize));
      try { this.send(id, chunk, sensitive); }
      finally { if (sensitive) chunk.fill(0); }
    }
  }

  receive(id, data) {
    const reader = new Reader(data);
    const total = reader.u32(), flags = reader.u32();
    if (flags & 0x60) return null; // Suspend / resume notifications.
    packetCheck(!(flags & 0x00200000) && total <= MAX_CHANNEL && reader.left <= total);
    const chunk = reader.take(reader.left);
    if ((flags & 3) === 3) {
      packetCheck(!this.incoming.has(id) && chunk.length === total);
      return chunk;
    }
    packetCheck(chunk.length > 0);
    if (flags & 1) {
      packetCheck(!this.incoming.has(id));
      this.incoming.set(id, { total, size: 0, parts: [] });
    }
    const packet = this.incoming.get(id);
    packetCheck(packet?.total === total && packet.size + chunk.length <= total);
    packet.size += chunk.length;
    packet.parts.push(chunk);
    if (!(flags & 2)) return null;
    this.incoming.delete(id);
    packetCheck(packet.size === total);
    return Buffer.concat(packet.parts, total);
  }
}

export class ClipboardChannel {
  constructor(send, notify, { files = false, autoText = false, source = null, canOffer = () => true, canUpload = canOffer } = {}) {
    Object.assign(this, { send, notify, files, autoText, source, canOffer, canUpload });
    this.offerId = 0;
    this.streamId = 0;
    this.streams = new Map();
    this.uploadLocks = new Map();
    this.uploadStreams = new Map();
  }

  pdu(type, flags, body = Buffer.alloc(0)) {
    this.send(concat(le16(type, flags), le32(body.length), body));
  }

  ready() {
    this.offering = 'initial';
    this.pdu(7, 0, concat(le16(1, 0, 1, 12), le32(2, 2 | (this.files ? FILE_CAPS : 0))));
    this.pdu(2, 0);
  }

  offer(text) {
    if (!this.initialized) return false;
    this.pendingLocal = { text, manual: true };
    this.offerLocal();
    return true;
  }

  sync() {
    this.offerLocal();
    this.requestRemote();
  }

  async pollSource(visible) {
    if (!visible || !this.initialized || !this.source || this.polling || this.closed) return;
    this.polling = true;
    const revision = this.offerId;
    try {
      const update = await this.source.poll();
      if (this.closed || revision !== this.offerId || this.pendingLocal?.manual) return;
      if (update?.text && update.text === this.lastRemoteText) {
        this.lastRemoteText = '';
        return;
      }
      if (update !== undefined) {
        this.lastRemoteText = '';
        this.pendingLocal = update && (!update.files || this.remoteCaps & 4) ? update : {};
      }
      this.offerLocal();
    } finally { this.polling = false; }
  }

  offerLocal() {
    const pending = this.pendingLocal;
    if (!pending || this.offering || (!pending.manual && !this.canUpload())) return;
    this.pendingLocal = null;
    if (!pending.text && !pending.files && !this.localOffer && !this.text) return;
    this.clearFiles();
    this.offerId++;
    this.fileFormat = undefined;
    this.remoteText = this.remoteTextPending = false;
    this.localOffer = pending.files ? pending : null;
    this.text = pending.text || '';
    this.offered = false;
    this.offering = pending.manual ? 'manual' : pending.text ? 'text' : 'files';
    const formats = this.localOffer
      ? concat(formatEntry(GROUP_FORMAT, 'FileGroupDescriptorW', this.longNames),
        formatEntry(CONTENT_FORMAT, 'FileContents', this.longNames))
      : this.text ? formatEntry(FORMAT_UNICODE, '', this.longNames) : Buffer.alloc(0);
    this.pdu(2, this.longNames ? 0 : 4, formats);
  }

  sendLocalFile(data) {
    if (data.left < 4) return;
    const id = data.u32();
    const fail = () => this.pdu(9, 2, le32(id));
    if (!this.source || (data.left !== 20 && data.left !== 24)
        || this.uploadStreams.size >= 16 || this.uploadStreams.has(id)) { fail(); return; }
    const index = data.u32(), flags = data.u32(), low = data.u32(), high = data.u32(), length = data.u32();
    const offer = data.left ? this.uploadLocks.get(data.u32()) : this.localOffer;
    const file = offer?.files[index];
    const offset = low + high * 0x100000000;
    if (!file || file.directory || file.size === null) { fail(); return; }
    if (flags === 1 && offset === 0 && length === 8) {
      this.pdu(9, 1, le32(id, file.size >>> 0, Math.floor(file.size / 0x100000000)));
      return;
    }
    if (flags !== 2 || !length || length > MAX_UPLOAD_CHUNK || !Number.isSafeInteger(offset) || offset > file.size) {
      fail();
      return;
    }
    const requested = Math.min(length, file.size - offset);
    if (!requested) { this.pdu(9, 1, le32(id)); return; }
    const read = this.source.read(offer.id, index, offset, requested);
    this.uploadStreams.set(id, read);
    void read.then((part) => {
      if (this.closed) return;
      if (part?.length !== requested) fail();
      else this.pdu(9, 1, concat(le32(id), part));
    }, () => { if (!this.closed) fail(); }).finally(() => this.uploadStreams.delete(id));
  }

  request(manual = true) {
    if (!this.initialized || !this.remoteText) return false;
    if (this.requesting) {
      if (this.requesting.type !== 'text' || this.requesting.id !== this.offerId) return false;
      if (manual) this.requesting.manual = true;
      return true;
    }
    this.remoteTextPending = false;
    this.requesting = { type: 'text', id: this.offerId, manual };
    this.pdu(4, 0, le32(FORMAT_UNICODE));
    return true;
  }

  clearFiles(unlock = true) {
    if (this.group) this.notify({ type: 'clipboard-files-clear', offerId: this.group.id });
    if (unlock && this.lockId) this.pdu(11, 0, le32(this.lockId));
    for (const { timer } of this.streams.values()) clearTimeout(timer);
    this.streams.clear();
    this.group = null;
    this.lockId = 0;
  }

  close() {
    this.closed = true;
    this.clearFiles(false);
    this.uploadLocks.clear();
    this.uploadStreams.clear();
    this.localOffer = this.pendingLocal = this.requesting = null;
    this.text = this.lastRemoteText = '';
  }

  formats(data, flags) {
    const offered = new Reader(data);
    let text = false;
    let fileFormat;
    while (offered.left) {
      const format = offered.u32();
      if (format === FORMAT_UNICODE) text = true;
      let name;
      if (this.longNames) {
        const start = offered.left;
        while (offered.u16() !== 0) { /* Scan to the end of the format name. */ }
        name = data.toString('utf16le', data.length - start, data.length - offered.left - 2);
      } else {
        name = offered.take(32).toString(flags & 4 ? 'ascii' : 'utf16le').split('\0', 1)[0];
        if (name.toLowerCase() === 'filegroupdescrip') name = 'FileGroupDescriptorW';
      }
      if (name.toLowerCase() === 'filegroupdescriptorw') fileFormat = format;
    }
    this.clearFiles();
    this.offerId++;
    this.remoteText = text;
    this.remoteTextPending = this.autoText && text;
    this.text = '';
    this.offered = false;
    this.localOffer = null;
    if (!this.pendingLocal?.manual) this.pendingLocal = null;
    this.fileFormat = this.files && (this.remoteCaps & 4) ? fileFormat : undefined;
    this.pdu(3, 1);
    this.requestRemote();
  }

  requestRemote() {
    if (this.requesting || !this.canOffer()) return;
    const format = this.fileFormat;
    if (!format) {
      if (this.remoteTextPending) this.request(false);
      return;
    }
    this.fileFormat = undefined;
    this.requesting = { type: 'files', id: this.offerId, format };
    if (this.remoteCaps & 0x10) {
      this.lockId = this.offerId >>> 0;
      this.pdu(10, 0, le32(this.lockId));
    }
    this.pdu(4, 0, le32(format));
  }

  readFile({ offerId, requestId, index, offset, length }) {
    const file = this.group?.id === offerId && this.group.files[index];
    const sizeRequest = length === -1;
    const result = (data) => this.notify({ type: 'clipboard-file-data', offerId, requestId, data });
    if (!file || file.directory || this.streams.size >= 16 || !Number.isSafeInteger(offset) || offset < 0
        || (!sizeRequest && (!Number.isInteger(length) || length < 1 || length > FILE_CHUNK
          || (file.size !== null && offset + length > file.size)))) {
      result(null);
      return;
    }
    const id = ++this.streamId >>> 0;
    const bytes = sizeRequest ? 8 : length;
    const timer = setTimeout(() => {
      this.streams.delete(id);
      result(null);
    }, 18_000);
    timer.unref();
    this.streams.set(id, { timer, result, bytes, sizeRequest });
    this.pdu(8, 0, concat(le32(id, index, sizeRequest ? 1 : 2, offset >>> 0, Math.floor(offset / 0x100000000), bytes),
      this.lockId ? le32(this.lockId) : Buffer.alloc(0)));
  }

  receive(bytes) {
    const reader = new Reader(bytes);
    const type = reader.u16(), flags = reader.u16();
    const length = reader.u32();
    const failedResponse = Boolean((flags & 2) && [3, 5, 9].includes(type));
    const data = new Reader(reader.take(failedResponse ? Math.min(length, reader.left) : length));
    packetCheck(reader.left === 0 || reader.left <= 4 && reader.take(reader.left).every((octet) => octet === 0));
    if (type === 7) {
      const count = data.u16();
      data.u16();
      for (let i = 0; i < count; i++) {
        const kind = data.u16();
        const caps = new Reader(data.take(data.u16() - 4));
        if (kind === 1) {
          caps.u32();
          this.remoteCaps = caps.u32();
          this.longNames = Boolean(this.remoteCaps & 2);
        }
      }
    } else if (type === 1) {
      this.initialized = true;
      this.ready();
    } else if (type === 2) this.formats(data.bytes, flags);
    else if (type === 3 && this.offering) {
      const offer = this.offering;
      this.offering = false;
      if (offer === 'files') {
        if (!(flags & 1)) this.localOffer = null;
      } else if (offer !== 'initial') {
        this.offered = Boolean(flags & 1) && Boolean(this.text);
        if (offer === 'manual') this.notify({ type: this.offered ? 'operation-ok' : 'operation', operation: 'clipboard' });
      }
      this.offerLocal();
    } else if (type === 4) {
      const format = data.u32();
      if (this.offered && format === FORMAT_UNICODE) this.pdu(5, 1, Buffer.from(this.text + '\0', 'utf16le'));
      else if (this.localOffer && format === GROUP_FORMAT) this.pdu(5, 1, this.localOffer.descriptors);
      else this.pdu(5, 2);
    } else if (type === 5 && this.requesting) {
      const { type, id, manual, format } = this.requesting;
      this.requesting = null;
      if (type === 'text') {
        const text = id === this.offerId && (flags & 1) ? clipboardText(data.bytes) : '';
        if (text && (manual || this.canOffer())) {
          this.lastRemoteText = text;
          this.notify({ type: 'clipboard-text', text, manual });
        } else if (manual) this.notify({ type: 'operation', operation: 'clipboard-read' });
        else if (text) this.remoteTextPending = true;
      } else if (id === this.offerId) {
        const group = flags & 1 ? fileGroup(data.bytes) : null;
        if (group && this.canOffer()) {
          this.remoteTextPending = false;
          this.group = { id, files: group.files };
          this.notify({ type: 'clipboard-files', offerId: id, descriptors: group.descriptors });
        } else {
          this.clearFiles();
          if (group) this.fileFormat = format;
        }
      }
      this.requestRemote();
    } else if (type === 8) {
      this.sendLocalFile(data);
    } else if (type === 9) {
      if (failedResponse && data.left < 4) {
        for (const stream of this.streams.values()) {
          clearTimeout(stream.timer);
          stream.result(null);
        }
        this.streams.clear();
        return;
      }
      const id = data.u32();
      const stream = this.streams.get(id);
      if (!stream) return;
      clearTimeout(stream.timer);
      this.streams.delete(id);
      const valid = flags & 1 && (stream.sizeRequest ? data.left === 8 : data.left <= stream.bytes);
      stream.result(valid ? data.take(data.left) : null);
    } else if (type === 10 && this.localOffer && data.left === 4 && this.uploadLocks.size < 8) {
      this.uploadLocks.set(data.u32(), this.localOffer);
    } else if (type === 11 && data.left === 4) {
      this.uploadLocks.delete(data.u32());
    }
  }
}

function dynamicId(reader, encoding) {
  packetCheck(encoding < 3);
  return reader.take(1 << encoding);
}

// MS-RDPEDYC over TCP, with the single-monitor MS-RDPEDISP channel.
export class DisplayChannel {
  constructor(send, { display = true, microphone = null, graphics = null } = {}) {
    Object.assign(this, { send, display, microphone, graphics });
  }

  resize(size) { this.size = size; }

  flush(now, current = null, initialScale = 100) {
    if (!this.size || !this.channel || !(this.area >= 200 * 200) || now < this.nextLayoutAt) return;
    let { width, height, desktopScale } = this.size;
    if (width * height > this.area) {
      const ratio = Math.sqrt(this.area / (width * height));
      width = Math.max(200, Math.floor(width * ratio / 4) * 4);
      height = Math.max(200, Math.floor(height * ratio));
      if (width * height > this.area) {
        if (width === 200) height = Math.floor(this.area / width);
        else width = Math.floor(this.area / height / 4) * 4;
      }
    }
    const monitor = monitorMetrics(width, height, desktopScale);
    const key = [width, height, monitor.desktopScale].join(':');
    const currentSize = current?.width === width && current.height === height;
    if (this.last?.key === key) {
      if (currentSize || this.last.attempts >= 2 || now < this.last.sentAt + DISPLAY_REPLY_TIMEOUT) return;
      this.last.attempts++;
      this.last.sentAt = now;
    } else {
      if (!this.last && currentSize && monitor.desktopScale === initialScale) return;
      this.last = { key, width, height, source: this.size, sentAt: now, attempts: 1 };
    }
    this.nextLayoutAt = now + DISPLAY_INTERVAL;
    const display = le32(2, 56, 40, 1, 1, 0, 0, width, height,
      monitor.physicalWidth, monitor.physicalHeight, 0, monitor.desktopScale, monitor.deviceScale);
    this.send(concat(bytes(0x30 | this.channel.encoding), this.channel.wireId, display));
  }

  details(now, current, connectedAt) {
    const channel = this.closed ? 'closed' : this.area != null ? 'ready'
      : this.channel ? 'waiting-caps' : this.version ? 'waiting-open' : 'waiting-dvc';
    const last = this.last;
    const sameRequest = last && this.size?.width === last.source.width && this.size.height === last.source.height
      && this.size.desktopScale === last.source.desktopScale;
    const applied = sameRequest && current.width === last.width && current.height === last.height;
    const rejected = sameRequest && !applied && last.attempts >= 2 && now >= last.sentAt + DISPLAY_REPLY_TIMEOUT;
    const unavailable = (channel !== 'ready' || this.area < 200 * 200) && now - connectedAt >= 4000;
    return {
      channel, serverVersion: this.serverVersion ?? null, version: this.version ?? null, area: this.area ?? null,
      requested: this.size ?? null, sent: last ? [last.width, last.height] : null, attempts: last?.attempts ?? 0,
      status: !this.size || (current.width === this.size.width && current.height === this.size.height) ? 'matched'
        : applied ? 'limited' : rejected ? 'rejected' : unavailable ? 'unavailable' : 'pending',
    };
  }

  sendAudio(channel, payload, sensitive) {
    const { encoding, wireId } = channel;
    for (let offset = 0; offset < payload.length;) {
      const first = offset === 0 && payload.length > 1600 - 1 - wireId.length;
      const header = first ? concat(bytes(0x24 | encoding), wireId, le16(payload.length))
        : concat(bytes(0x30 | encoding), wireId);
      const size = Math.min(payload.length - offset, 1600 - header.length);
      const packet = concat(header, payload.subarray(offset, offset + size));
      try { this.send(packet, sensitive); }
      finally { if (sensitive) packet.fill(0); }
      offset += size;
    }
  }

  receive(data) {
    const reader = new Reader(data);
    const header = reader.u8();
    const command = header >>> 4;
    const encoding = header & 3;
    if (command === 5) {
      reader.u8();
      const version = reader.u16();
      packetCheck(version >= 1);
      if (version >= 2) reader.take(8);
      this.serverVersion = version;
      this.version = Math.min(version, 3);
      this.send(bytes(0x50, 0, this.version, 0));
      return;
    }
    if (![1, 2, 3, 4, 6, 7].includes(command)) return;
    const wireId = dynamicId(reader, encoding);
    const id = wireId.readUIntLE(0, wireId.length);
    if (command === 1) {
      const requested = reader.take(reader.left);
      const name = requested.subarray(0, requested.indexOf(0) < 0 ? requested.length : requested.indexOf(0)).toString('ascii');
      const forDisplay = name === DISPLAY_NAME && this.display && !this.channel;
      const forAudio = name === MICROPHONE_NAME && this.microphone && !this.audioChannel;
      const forGraphics = name === 'Microsoft::Windows::RDS::Graphics' && this.graphics && !this.gfxChannel;
      const accept = (forDisplay || forAudio || forGraphics) && id !== this.gfxChannel?.id && id !== this.channel?.id && id !== this.audioChannel?.id;
      this.send(concat(bytes(0x10 | encoding), wireId, le32(accept ? 0 : 0x80070490)));
      if (accept) {
        const channel = { id, encoding, wireId: Buffer.from(wireId) };
        if (forGraphics) {
          this.gfxChannel = channel;
          this.graphics.attach(payload => this.send(concat(bytes(0x30 | encoding), channel.wireId, payload)));
        } else if (forDisplay) {
          this.channel = channel;
          this.closed = false;
        } else {
          this.audioChannel = channel;
          this.microphone.attach((payload, sensitive) => this.sendAudio(channel, payload, sensitive));
        }
      }
      return;
    }
    const isAudio = this.audioChannel?.id === id;
    const isGraphics = this.gfxChannel?.id === id;
    const channel = isGraphics ? this.gfxChannel : isAudio ? this.audioChannel : this.channel;
    if (channel?.id !== id) return;
    if (command === 4) {
      this.send(concat(bytes(0x40 | encoding), wireId));
      if (isGraphics) {
        this.gfxChannel = null;
        this.graphics.close();
      } else if (isAudio) {
        this.audioChannel = null;
        this.microphone.close();
      } else {
        this.channel = this.area = this.last = null;
        this.closed = true;
      }
      return;
    }
    const first = command === 2 || command === 6;
    if (first) {
      const encodedLength = dynamicId(reader, (header >>> 2) & 3);
      const total = encodedLength.readUIntLE(0, encodedLength.length);
      packetCheck(total > 0 && total <= (isGraphics ? 72 * 1024 * 1024 : isAudio ? 65535 : 4096) && !channel.pending);
      channel.pending = { total, data: Buffer.allocUnsafe(total), offset: 0 };
    }
    const payload = reader.take(reader.left);
    let part = payload;
    if (command === 6 || command === 7) {
      packetCheck(this.version === 3);
      channel.decoder ??= new Rdp8Lite();
      part = channel.decoder.decode(payload);
    }
    if (channel.pending) {
      packetCheck(part.length > 0 && channel.pending.offset + part.length <= channel.pending.total);
      channel.pending.offset += part.copy(channel.pending.data, channel.pending.offset);
      if (channel.pending.offset < channel.pending.total) return;
      part = channel.pending.data;
      channel.pending = null;
    }
    if (isGraphics) this.graphics.receive(part);
    else if (isAudio) this.microphone.receive(part);
    else this.control(part);
  }

  control(data) {
    const reader = new Reader(data);
    const type = reader.u32();
    packetCheck(reader.u32() === data.length);
    if (type !== 5) return;
    const count = reader.u32(), a = reader.u32(), b = reader.u32();
    packetCheck(reader.left === 0);
    this.area = Math.min(8192 ** 2, count * a * b);
    // Windows can ignore layouts sent immediately after the capabilities PDU.
    this.nextLayoutAt = performance.now() + DISPLAY_INTERVAL;
  }
}
