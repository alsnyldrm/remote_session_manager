import { parentPort, workerData } from 'node:worker_threads';
import { RdpClient } from './client.mjs';
import { PcscClient } from './pcsc.mjs';

import { setLanguage } from '../../renderer/static/js/language.js';

setLanguage(workerData.language ?? 'tr');
let identity;
const post = (event, transfers) => parentPort.postMessage(event, transfers);
const client = new RdpClient(workerData, {
  trust: (fingerprint) => new Promise((resolve) => {
    identity = resolve;
    post({ type: 'identity', fingerprint });
  }),
  notify: post,
  pcsc: workerData.pcscPort ? new PcscClient(workerData.pcscPort) : null,
  printerBridge: workerData.printerPort ? new PcscClient(workerData.printerPort) : null,
  clipboardBridge: workerData.clipboardPort ? new PcscClient(workerData.clipboardPort) : null,
});
parentPort.on('message', (message) => {
  try {
    if (message.kind === 'identity') {
      const resolve = identity;
      identity = null;
      resolve?.(message.credentials);
    } else client.control(message);
  } catch (error) {
    post(client.failure(error));
    client.close();
  }
});
await client.open();
parentPort.close();
