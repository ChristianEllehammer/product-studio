// A hard time and memory limit on reading a page, whatever the page does to the rules.
import { Worker } from 'node:worker_threads';
import { ExtractError } from './extract.mjs';

export function runExtract(job, args, { timeoutMs = 5000, script = new URL('./extract-worker.mjs', import.meta.url) } = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(script, { workerData: { job, args }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const done = (error, result) => {
      clearTimeout(timer);
      worker.terminate();
      error ? reject(new ExtractError(error)) : resolve(result);
    };
    const timer = setTimeout(() => done('Reading the page took too long. Paste the product text instead.'), timeoutMs);
    worker.once('message', (m) => done(m.error, m.result));
    worker.once('error', () => done('The page could not be read.'));
    worker.once('exit', () => done('The page could not be read.'));
  });
}
