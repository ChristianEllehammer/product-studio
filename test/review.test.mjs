// One test per finding of the first independent review. All shops and products are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import * as model from '../public/lib/model.js';
import { fromHtml, fromText } from '../server/extract.mjs';
import { robotsAllows, createFetcher, publicLookup } from '../server/safefetch.mjs';
import { createServer } from '../server/server.mjs';

const URL_ = 'https://shop.example.com/p', DAY = '2026-01-02';
const page = (data, body = '') => `<script type="application/ld+json">${JSON.stringify(data)}</script><body>${body}</body>`;
const simple = (body = '', data = {}) => fromHtml(page({ '@type': 'Product', name: 'Ridge Pant', offers: { price: 600, priceCurrency: 'DKK' }, ...data }, body), URL_, DAY);
const term = (p, key) => p.terms.find((t) => t.key === key);
const pasted = (text) => fromText(text, { name: 'Pant', date: DAY });
const facts = (text) => pasted(text).facts;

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
    const started = Date.now();
    assert.equal((await post(port, [JSON.stringify({ url: URL_ })])).status, 200, junk);
    assert.ok(Date.now() - started < 3000, `${junk}: ${Date.now() - started} ms`);
  }
});

test('2: a reading that does not finish is stopped', async () => {
  const { runExtract } = await import('../server/run-extract.mjs');
  const script = new URL('data:text/javascript,' + encodeURIComponent("/^(a+)+$/.test('a'.repeat(40) + '!')"));
  const started = Date.now();
  await assert.rejects(runExtract('fromHtml', [], { timeoutMs: 500, script }), /too long/);
  assert.ok(Date.now() - started < 3000);
});

test('3: a re-imported copy gets its own identity, and a merge can be undone', () => {
  const original = pasted('100% nylon 500 kr');
  const file = model.exportComparison({ products: [original], size: '' });
  const [copy] = model.importComparison(JSON.parse(JSON.stringify(file))).products;
  assert.notEqual(copy.id, original.id);
  assert.equal(model.addProduct([original], structuredClone(original), DAY).products.length, 1, 'the identical record is not added twice');
  const other = { ...pasted('100% nylon 450 kr'), id: original.id };
  const both = model.addProduct([original], other, DAY).products;
  assert.equal(new Set(both.map((p) => p.id)).size, 2);
  const merged = model.mergePair(both, both[0].id, both[1].id, DAY);
  assert.equal(merged.products.length, 1);
  assert.deepEqual(model.undoMerge(merged.products, merged.undo), both);
});

test('4: conditional free delivery keeps its condition or stays unknown', () => {
  for (const [body, over] of [['Fri fragt på ordrer over 499 kr', 499], ['Free shipping for orders over 500', 500], ['Fri fragt over 1.000 kr', 1000]])
    assert.equal(term(simple(body), 'delivery')?.over, over, body);
  for (const body of ['Fri fragt til pakkeshop ved køb over 499 kr', 'Fri fragt for medlemmer', 'Free shipping over €50', 'Køb for over 499 kr og få fri fragt', 'Ingen fri fragt', 'Fri fragt*'])
    assert.equal(term(simple(body), 'delivery'), undefined, body);
  assert.equal(term(simple('Fri fragt og gratis retur'), 'delivery').value, 0);
  const at = (price) => model.deliveryFor(simple('Fri fragt over 499 kr'), 'shop.example.com', price);
  assert.deepEqual([at(600), at(400), at(499)], [0, null, null]);
});

test('5: Danish and English numbers; a delivery threshold is not a price', () => {
  const price = (text) => pasted(text).offers[0]?.price;
  for (const [text, value] of [['1 299 kr', 1299], ['1\u00a0299 kr', 1299], ['12\u00a0999 kr', 12999], ['DKK 12,999', 12999], ['1.299,95 kr', 1299.95], ['DKK 1,299.95', 1299.95], ['899,- ', 899], ['Fri fragt over 499 kr. Pris 899 kr', 899]])
    assert.equal(price(text), value, text);
  for (const text of ['Fri fragt over 499 kr', 'Fragt 39 kr', 'Str. 50 299 kr', 'Fra 299 kr', 'Spar 100 kr'])
    assert.equal(price(text), undefined, text);
});

test('6: a denied claim is never shown as a claim', () => {
  for (const text of ['Bukserne er ikke fuldstændigt vandtætte.', 'They are not completely waterproof.', 'Waterproof: No', 'Vandtæt: Nej', 'Non-waterproof shell', 'Vandtætte er de ikke.'])
    assert.equal(facts(text).waterproof, undefined, text);
  for (const [text, key] of [['No stretch.', 'stretch'], ['Stretch: No', 'stretch'], ['Uden stretchpaneler.', 'stretch'], ['Non-stretch fabric', 'stretch'], ['Har ingen ventilationslynlåse.', 'ventilation'], ['Ventilation zips: none', 'ventilation'], ['Not a slim fit.', 'fit']])
    assert.equal(facts(text)[key], undefined, text);
  assert.equal(facts('Water-repellent, not waterproof.').waterproof[0].value, 'Water-repellent, not rated waterproof');
  assert.equal(facts('Vandtæt membran. 4-vejs stretch.').waterproof[0].value, 'Called waterproof, no rating');
});

test('6: a denial stays in its own sentence, heading or list item', () => {
  const vents = simple('<h2>Specifications</h2><h3>Ikke for varmt</h3><p>Ventilationslynlåse på lårene</p>');
  assert.equal(vents.facts.ventilation[0].value, 'Zip vents');
  assert.equal(term(simple('<p>Fri fragt og gratis retur</p> Er størrelsen ikke på lager?'), 'returnCost').value, 0);
  assert.equal(term(simple('Fri fragt og gratis retur Er størrelsen ikke på lager?'), 'returnCost').value, 0);
  assert.equal(simple('<h2>Specifications</h2><ul><li>Waterproof</li><li>No</li></ul>').facts.waterproof, undefined);
  assert.equal(simple('<h2>Specifications</h2><table><tr><td>Waterproof</td><td>No</td></tr></table>').facts.waterproof, undefined);
});

test('5: two different figures for one thing give none', () => {
  assert.equal(facts('Weight: 610 g. Softshell weight: 400 gram').weight, undefined);
  assert.equal(facts('Vægt: 610 g. Vægt: 610 g').weight[0].value, '610 g');
  assert.equal(facts('Water column: 10000 mm. Water column: 20000 mm on the seat').waterproof, undefined);
});

test('5: page text that contradicts the structured weight leaves it unknown', () => {
  const weigh = (text) => simple(`<h2>Specifications</h2><p>Weight: ${text}</p>`, { weight: { value: '600 g' } }).facts.weight;
  assert.equal(weigh('505 g'), undefined);
  assert.equal(weigh('597 g')[0].value, '600 g');
});

test('7: every offer is read, so the one in stock is not hidden', () => {
  const stock = (s) => `https://schema.org/${s}`;
  const p = simple('', { offers: [{ price: 1500, priceCurrency: 'DKK', availability: stock('OutOfStock') }, { price: 900, priceCurrency: 'DKK', availability: stock('InStock') }] });
  assert.deepEqual(model.shopOffers(p).map((o) => [o.price, o.stock]), [[900, 'in stock']]);
  const nested = simple('', { offers: { '@type': 'AggregateOffer', lowPrice: 700, highPrice: 900, offers: [{ price: 700, priceCurrency: 'DKK' }, { price: 900, priceCurrency: 'DKK' }] } });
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

test('9: denied or conditional free returns are unknown', () => {
  for (const body of ['Ingen gratis returnering', 'Ikke gratis retur', 'No free returns', 'Gratis retur i butik', 'For at få gratis returfragt skal du bruge vores label', 'Gratis retur for medlemmer'])
    assert.equal(term(simple(body), 'returnCost'), undefined, body);
  assert.equal(term(simple('Gratis retur'), 'returnCost').value, 0);
  assert.equal(term(simple('Ingen 30 dages returret'), 'returnWindow'), undefined);
  assert.equal(term(simple('365 dages bytte'), 'returnWindow'), undefined, 'exchange is not return');
});

test('10: an incomplete total never ranks ahead of a complete one', () => {
  const p = simple('Fri fragt over 100 kr');
  p.offers.push({ ...p.offers[0], shop: 'other.example.com', url: 'https://other.example.com/p', price: 300 });
  const best = model.cheapestSwap(p, '', { refund: 500, returnCost: 0 });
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
    assert.equal(model.importComparison({ format: 'product-studio/comparison', version: 2, products: [], owned }).owned, null);
});

test('13: letters split between chunks arrive whole', async (t) => {
  const port = await serve(t);
  const body = Buffer.from(JSON.stringify({ text: '500 kr', name: 'Blå bukser æø' }));
  const cut = body.indexOf(Buffer.from('å')) + 1;
  const { data } = await post(port, [body.subarray(0, cut), body.subarray(cut)]);
  assert.equal(data.product.name, 'Blå bukser æø');
});
