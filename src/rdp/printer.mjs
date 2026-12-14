import { Reader, bytes, concat, le32, packetCheck } from './wire.mjs';

const FIRST_PRINTER = 256;
const MAX_WRITE = 1024 * 1024;
const EMPTY = Buffer.alloc(0);

export class PrinterDevices {
  constructor(bridge) {
    this.bridge = bridge;
    this.devices = new Map();
    this.jobs = new Map();
    this.pending = 0;
    this.epoch = 0;
  }

  async list() {
    const answer = new Reader(await this.bridge.call(0, EMPTY));
    if (answer.u32() !== 0) return false;
    const count = answer.u32();
    packetCheck(count <= 32);
    for (let index = 0; index < count; index++) {
      const flags = answer.u32();
      const driver = answer.take(answer.u32());
      const name = answer.take(answer.u32());
      const description = concat(le32(flags, 0, 0, driver.length, name.length, 0), driver, name);
      const port = Buffer.alloc(8);
      port.write('PRN' + (index + 1));
      const id = FIRST_PRINTER + index;
      this.devices.set(id, concat(le32(4, id), port, le32(description.length), description));
    }
    return this.devices.size > 0;
  }

  async request(device, file, operation, reader) {
    const printer = device - FIRST_PRINTER;
    const unsupported = [0xc00000bb, le32(0)];
    if (!this.devices.has(device) || this.pending >= 24) return unsupported;
    if (operation === 0x0e) return [0, le32(0)];
    const response = (length) => operation === 4 ? concat(le32(length), bytes(0)) : le32(length);
    let code, request;
    if (operation === 0) {
      code = 1;
      request = le32(printer);
    } else {
      if (this.jobs.get(file) !== device) return [0xc0000008, response(0)];
      if (operation === 4) {
        code = 2;
        const length = reader.u32();
        reader.take(28);
        packetCheck(length <= MAX_WRITE && reader.left === length);
        request = concat(le32(printer, file), reader.take(length));
      } else if (operation === 2) {
        code = 3;
        request = le32(printer, file);
        this.jobs.delete(file);
      } else return unsupported;
    }
    const epoch = this.epoch;
    this.pending++;
    try {
      const answer = new Reader(await this.bridge.call(code, request));
      const status = answer.u32();
      if (status) {
        if (operation === 4) this.jobs.delete(file);
        return [0xc0000001, response(0)];
      }
      if (this.epoch !== epoch) return [0xc0000008, response(0)];
      if (operation === 2) return [0, response(0)];
      const value = answer.u32();
      if (operation === 0) this.jobs.set(value, device);
      return [0, response(value)];
    } finally {
      request.fill(0);
      this.pending--;
    }
  }

  reset() {
    if (this.jobs.size || this.pending) void this.bridge.call(4, EMPTY).catch(() => {});
    this.epoch++;
    this.jobs.clear();
  }
}
