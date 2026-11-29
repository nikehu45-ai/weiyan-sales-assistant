import { parentPort, workerData } from 'node:worker_threads';
import { parseDocument } from './imports.mjs';
try { parentPort.postMessage({ text: await parseDocument(workerData.name, workerData.base64) }); }
catch (error) { parentPort.postMessage({ error: error.message || '解析失败' }); }
