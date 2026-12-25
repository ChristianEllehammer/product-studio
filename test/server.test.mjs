import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../server/server.mjs';
import { FetchError } from '../server/safefetch.mjs';

async function start(t, fetchPage) {
  const server = createServer({ fetchPage, today: () => '2026-01-02' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = server.address().port;
  return (path, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, data, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const json = { 'content-type': 'application/json' };

test('serves only its own files, to this computer', async (t) => {
  const call = await start(t);
  const home = await call('/');
  assert.equal(home.status, 200);
  assert.match(home.headers['content-security-policy'], /default-src 'self'/);
  for (const path of ['/../package.json', '/%2e%2e/server/server.mjs', '/server/server.mjs']) assert.equal((await call(path)).status, 404, path);
  assert.equal((await call('/', { headers: { host: 'evil.example.com' } })).status, 403);
});

test('import refuses other sites and reports fetch refusals', async (t) => {
  let asked = 0;
  const call = await start(t, async () => { asked++; throw new FetchError('refused', 'The shop refused.'); });
  const body = JSON.stringify({ url: 'https://shop.example.com/p' });
  assert.equal((await call('/api/import', { method: 'POST', headers: { ...json, origin: 'https://evil.example.com' }, body })).status, 403);
  assert.equal((await call('/api/import', { method: 'POST', headers: { 'content-type': 'text/plain' }, body })).status, 415);
  assert.equal(asked, 0);
  const refused = await call('/api/import', { method: 'POST', headers: json, body });
  assert.deepEqual([refused.status, JSON.parse(refused.data).code], [422, 'refused']);
  assert.equal((await call('/api/import', { method: 'POST', headers: json, body: '{' })).status, 400);
});

test('pasted text is read without any fetch', async (t) => {
  const call = await start(t, async () => assert.fail('no fetch expected'));
  const res = await call('/api/import', { method: 'POST', headers: json, body: JSON.stringify({ text: '100% nylon 500 kr', name: 'Pant', url: '' }) });
  assert.deepEqual([JSON.parse(res.data).product.offers, JSON.parse(res.data).product.hints.find((h) => h.key === 'price').value], [[], 500]);
  assert.equal((await call('/api/import', { method: 'POST', headers: json, body: JSON.stringify({ text: 'x', name: 'Pant', url: 'http://a.example.com' }) })).status, 422);
});
