import { parentPort, workerData } from 'node:worker_threads';
import { decodePpk } from './ppk.mjs';
try { parentPort.postMessage({ok:true,key:await decodePpk(workerData.source,workerData.passphrase||'')}); }
catch { parentPort.postMessage({ok:false}); }
