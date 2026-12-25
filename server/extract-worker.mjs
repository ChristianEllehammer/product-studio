// Extraction runs here, in its own thread, so the server can stop it.
import { parentPort, workerData } from 'node:worker_threads';
import { fromHtml, fromText, termsFromHtml, ExtractError } from './extract.mjs';

const jobs = { fromHtml, fromText, termsFromHtml };
try {
  parentPort.postMessage({ result: jobs[workerData.job](...workerData.args) });
} catch (error) {
  parentPort.postMessage({ error: error instanceof ExtractError ? error.message : 'The page could not be read.' });
}
