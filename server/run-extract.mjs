// A hard time and memory limit on reading a page, whatever the page does to the rules.
// At most two pages are read at a time, and the limit counts from when the work starts.
import { Worker } from 'node:worker_threads';
import { ExtractError } from './extract.mjs';

const AT_ONCE = 2;
let running = 0;
const waiting = [];
const turn = () => (running < AT_ONCE ? (running++, Promise.resolve()) : new Promise((r) => waiting.push(r)));
const leave = () => (waiting.length ? waiting.shift()() : running--);

export async function runExtract(job, args, { timeoutMs = 5000, script = new URL('./extract-worker.mjs', import.meta.url) } = {}) {
  await turn();
  return new Promise((resolve, reject) => {
    const worker = new Worker(script, { workerData: { job, args }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    let finished = false;
    const done = (error, result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      worker.terminate();
      leave();
      error ? reject(new ExtractError(error)) : resolve(result);
    };
    const timer = setTimeout(() => done('Reading the page took too long. Paste the product text instead.'), timeoutMs);
    worker.once('message', (m) => done(m.error, m.result));
    worker.once('error', () => done('The page could not be read.'));
    worker.once('exit', () => done('The page could not be read.'));
  });
}
