// One test per finding of the first independent review. All shops and products are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import * as model from '../public/lib/model.js';
import { stateWith, only, tick } from './helpers.mjs';
import { fromHtml, fromText } from '../server/extract.mjs';
import { robotsAllows, createFetcher, publicLookup } from '../server/safefetch.mjs';
import { createServer } from '../server/server.mjs';

const URL_ = 'https://shop.example.com/p', DAY = '2026-01-02';
const page = (data, body = '') => `<script type="application/ld+json">${JSON.stringify(data)}</script><body>${body}</body>`;
const simple = (body = '', data = {}) => fromHtml(page({ '@type': 'Product', name: 'Ridge Pant', offers: { price: 600, priceCurrency: 'DKK', availability: 'https://schema.org/InStock' }, ...data }, body), URL_, DAY);
const pasted = (text) => fromText(text, { name: 'Pant', date: DAY });

async function serve(t, options) {
  const server = createServer({ today: () => DAY, ...options });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return server.address().port;
}
const post = (port, chunks) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: '/api/import', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
    const out = [];
    res.on('data', (c) => out.push(c));
    res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(out).toString()) }));
  });
  req.on('error', reject);
  (async () => { for (const c of chunks) { req.write(c); await new Promise((r) => setTimeout(r, 30)); } req.end(); })();
});

test('1: hostile robots.txt wildcards are matched without backtracking', { timeout: 60_000 }, () => {
  const started = Date.now();
  assert.equal(robotsAllows('User-agent: *\nDisallow: /*a*a*a*a*b$', '/' + 'a'.repeat(200)), true);
  assert.equal(robotsAllows(`User-agent: *\nDisallow:${' '.repeat(200_000)}x`, '/y'), true);
  assert.ok(Date.now() - started < 1000);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /a*c$', '/abc'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /a*c$', '/abcd'), true);
  // Rules too long or too many to evaluate mean "do not fetch".
  assert.equal(robotsAllows(`User-agent: *\nDisallow: /${'a'.repeat(3000)}`, '/y'), false);
  assert.equal(robotsAllows('User-agent: *\n' + 'Disallow: /zz\n'.repeat(3000), '/y'), false);
});

test('2: unclosed tags and comments do not stall extraction', { timeout: 120_000 }, async (t) => {
  for (const junk of ['<a', '<!--', '<script>', '<script type="application/ld+json">']) {
    const html = page({ '@type': 'Product', name: 'Pant' }) + junk.repeat(Math.ceil(200_000 / junk.length));
    const port = await serve(t, { fetchPage: async () => ({ url: URL_, html }) });
    // CPU time of this process, reading thread included: a busy machine does not count as a stall.
    const started = process.cpuUsage();
    assert.equal((await post(port, [JSON.stringify({ url: URL_ })])).status, 200, junk);
    const { user, system } = process.cpuUsage(started);
    assert.ok(user + system < 3_000_000, `${junk}: ${Math.round((user + system) / 1000)} ms of CPU`);
  }
});

test('2: a reading that does not finish is stopped', async () => {
  const { runExtract } = await import('../server/run-extract.mjs');
  const script = new URL('data:text/javascript,' + encodeURIComponent("/^(a+)+$/.test('a'.repeat(40) + '!')"));
  const started = Date.now();
  await assert.rejects(runExtract('fromHtml', [], { timeoutMs: 500, script }), /too long/);
  assert.ok(Date.now() - started < 3000);
});

test('3: a re-imported copy never shares an identity, and a merge can be undone', () => {
  const state = stateWith(pasted('100% nylon 500 kr'));
  const file = JSON.parse(JSON.stringify(model.exportComparison(state)));
  model.importComparison(state, file, DAY);
  assert.equal(state.listings.length, 1, 'the identical record is not added twice');
  file.listings[0].hints = pasted('100% nylon 450 kr').hints;
  file.listings[0].name = 'Other pant';
  model.importComparison(state, file, DAY);
  assert.equal(new Set(state.listings.map((l) => l.lid)).size, 2);
  const [a, b] = model.views(state);
  model.merge(state, a.id, b.id, DAY);
  assert.equal(model.views(state).length, 1);
  model.undoMerge(state);
  assert.equal(model.views(state).length, 2);
});

test('7: every offer is read, so the one in stock is not hidden', () => {
  const stock = (s) => `https://schema.org/${s}`;
  const p = simple('', { offers: [{ price: 1500, priceCurrency: 'DKK', availability: stock('OutOfStock') }, { price: 900, priceCurrency: 'DKK', availability: stock('InStock') }] });
  assert.deepEqual(model.shopOffers(only(stateWith(p))).map((o) => [o.price, o.stock]), [[900, 'in stock']]);
  const nested = simple('', { offers: { '@type': 'AggregateOffer', lowPrice: 700, highPrice: 900, offers: [{ price: 700, priceCurrency: 'DKK', availability: stock('InStock') }, { price: 900, priceCurrency: 'DKK', availability: stock('InStock') }] } });
  assert.deepEqual(nested.offers.map((o) => o.price), [700, 900]);
  assert.equal(simple('', { offers: { '@type': 'AggregateOffer', lowPrice: 700, highPrice: 900, priceCurrency: 'DKK' } }).offers.length, 0, 'a "from" price is not a price');
});

test('8: men’s and women’s trousers are not one product', () => {
  const make = (name) => simple('', { name, brand: 'Northpeak' });
  const men = make('Ridge Herrebukser'), women = make('Ridge Damebukser');
  assert.notEqual(men.name, women.name);
  assert.equal(model.matchProducts(men, women), 'none');
  assert.equal(model.matchProducts(make('Ridge Men'), make('Ridge Women')), 'none');
  assert.equal(model.matchProducts(make('Ridge Men'), make('Ridge Herrebukser')), 'possible');
});

test('10: an incomplete total never ranks ahead of a complete one', () => {
  const p = simple();
  p.terms.push({ key: 'delivery', value: 0, over: 100, shop: 'shop.example.com', url: URL_, date: DAY });
  p.offers.push({ ...p.offers[0], shop: 'other.example.com', url: 'https://other.example.com/p', price: 300 });
  const best = model.cheapestSwap(only(stateWith(p)), '', { refund: 500, returnCost: 0 });
  assert.deepEqual([best.offer.shop, best.cost.missing], ['shop.example.com', []]);
  const complete = { offer: { stock: 'in stock' }, cost: { total: 900, missing: [] } }, open = { offer: { stock: 'in stock' }, cost: { total: 100, missing: ['delivery'] } };
  assert.ok(model.compareSwaps(complete, open) < 0);
});

test('11: the connection uses the checked DNS answer', async (t) => {
  let hits = 0;
  const server = http.createServer((req, res) => { hits++; res.writeHead(200, { 'content-type': 'text/html' }); res.end('internal'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  // Plain http stands in for https; Node itself resolves the name with whatever lookup it was given.
  t.mock.method(https, 'get', (url, options, onResponse) => http.get({ ...options, host: url.hostname, port: server.address().port, path: url.pathname }, onResponse));
  const lookup = publicLookup((host, opts, done) => done(null, [{ address: '127.0.0.1', family: 4 }]));
  await assert.rejects(createFetcher({ lookup, spacingMs: 0 })('https://rebind.example.test/p'), (e) => e.code === 'private');
  assert.equal(hits, 0);
});

test('12: an empty owned entry does not blank your pair', () => {
  for (const owned of [{}, { facts: {} }, { refund: -1 }])
    assert.equal(model.importComparison(model.emptyState(), { format: 'product-studio/comparison', version: 4, listings: [], owned }, DAY).owned, null);
});

test('13: letters split between chunks arrive whole', async (t) => {
  const port = await serve(t);
  const body = Buffer.from(JSON.stringify({ text: '500 kr', name: 'Blå bukser æø' }));
  const cut = body.indexOf(Buffer.from('å')) + 1;
  const { data } = await post(port, [body.subarray(0, cut), body.subarray(cut)]);
  assert.equal(data.product.name, 'Blå bukser æø');
});
