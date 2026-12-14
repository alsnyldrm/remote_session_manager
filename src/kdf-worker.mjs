import { workerData, parentPort } from 'node:worker_threads';
import { argon2id } from 'hash-wasm';

const { password, salt, params } = workerData;
try {
  const result = await argon2id({ password, salt, ...params, outputType: 'binary' });
  parentPort.postMessage(result);
  result.fill(0);
} catch {
  parentPort.postMessage(null);
} finally {
  password.fill(0);
}
