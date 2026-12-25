// Local server: the app's files and one import endpoint. Listens on this computer only.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFetcher, checkUrl, FetchError } from './safefetch.mjs';
import { shopName, ExtractError } from './extract.mjs';
import { runExtract } from './run-extract.mjs';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const FILES = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'], '/lib/model.js': ['lib/model.js', 'text/javascript'], '/lib/numbers.js': ['lib/numbers.js', 'text/javascript'], '/example.json': ['example.json', 'application/json'] };
const HEADERS = { 'content-security-policy': "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

export function createServer({ fetchPage = createFetcher(), today = () => new Date().toISOString().slice(0, 10) } = {}) {
  return http.createServer(async (req, res) => {
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { ...HEADERS, 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    // Refuse other host names (DNS rebinding) and other sites' pages (cross-site requests).
    const host = req.headers.host || '';
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return send(403, { error: 'Unknown host.' });
    const path = req.url.split('?')[0];
    try {
      if (req.method === 'GET' && FILES[path]) return send(200, await readFile(root + FILES[path][0]), FILES[path][1]);
      if (req.method !== 'POST' || path !== '/api/import') return send(404, { error: 'Not found.' });
      if (req.headers.origin && req.headers.origin !== `http://${host}`) return send(403, { error: 'Unknown origin.' });
      if (!/^application\/json/.test(req.headers['content-type'] || '')) return send(415, { error: 'Send JSON.' });
      // Join the bytes before decoding: a letter may be split between two chunks.
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1_500_000) return send(413, { error: 'The pasted text is too long.' });
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!body || typeof body !== 'object') return send(400, { error: 'Send a JSON object.' });
      const str = (v) => (typeof v === 'string' ? v.trim() : '');
      if (str(body.text)) {
        const url = str(body.url) ? checkUrl(str(body.url)).href : null;
        return send(200, { product: await runExtract('fromText', [str(body.text), { name: str(body.name), brand: str(body.brand), shop: str(body.shop), url, date: today() }]) });
      }
      const page = await fetchPage(str(body.url));
      if (str(body.shop)) {
        if (shopName(page.url) !== str(body.shop)) throw new ExtractError(`That page is not on ${str(body.shop)}.`);
        return send(200, { hints: await runExtract('termsFromHtml', [page.html, page.url, today()]) });
      }
      return send(200, { product: await runExtract('fromHtml', [page.html, page.url, today()]) });
    } catch (error) {
      if (error instanceof FetchError) return send(422, { error: error.message, code: error.code });
      if (error instanceof ExtractError) return send(422, { error: error.message, code: 'extract' });
      if (error instanceof SyntaxError) return send(400, { error: 'Send JSON.' });
      console.error(error.message);
      return send(500, { error: 'The import failed.' });
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.env.PORT) || 8000;
  createServer().listen(port, '127.0.0.1', () => console.log(`Product Studio: http://127.0.0.1:${port}`));
}
