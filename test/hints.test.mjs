// Second review: running text is never a fact, merges lose nothing, reading is queued.
// All shops and products are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../public/lib/model.js';
import { fromHtml, fromText } from '../server/extract.mjs';
import { runExtract } from '../server/run-extract.mjs';

const URL_ = 'https://shop.example.com/p', DAY = '2026-01-02';
const html = (body, description = '', data = {}) => fromHtml(`<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'Ridge Pant', description, offers: { price: 600, priceCurrency: 'DKK' }, ...data })}</script><body><h2>Specifications</h2>${body}</body>`, URL_, DAY);
const pasted = (text, extra = {}) => fromText(text, { name: 'Pant', date: DAY, ...extra });

// Every sentence from both reviews, and more. None may become a fact, a price or a total.
const SENTENCES = [
  'Fri fragt på ordrer over 499', 'Free shipping for orders over 500', 'Fri fragt til pakkeshop ved køb over 499', 'Fri fragt over 499 kr', 'Fri fragt som medlem', 'Gratis fragt for medlemmer af klubben', 'Free shipping over €50', 'Ingen fri fragt på outletvarer', 'Køb for over 499 kr og få fri fragt', 'Levering koster 39 kr', 'Fragt fra 29 kr',
  'Gratis returnering tilbydes ikke', 'Gratis retur? Nej', 'Ingen gratis returnering', 'Ikke gratis retur', 'Gratis retur i butik', 'For at få gratis returfragt skal du bruge vores label', 'Gratis retur for medlemmer', 'Returns are free for members only', 'Free returns are not offered', 'Returgebyr 39 kr', 'Return fee: 49 DKK',
  '365 dages bytte', 'Ingen 30 dages returret', '30 days returns, except sale items', 'Vi giver ikke 100 dages retur',
  'Vandtætte er bukserne ikke', 'Far from waterproof', 'Waterproof: false', 'Vandtæt: Nej', 'Waterproof: No', 'They are not completely waterproof', 'ikke fuldstændigt vandtætte', 'Kombiner med vandtætte overtræksbukser', 'Non-waterproof shell', 'Vandsøjle: 10 000 mm på vores jakke, ikke bukserne',
  'No stretch', 'Uden stretchpaneler', 'Har ingen ventilationslynlåse', 'Ventilation zips: none', 'Not a slim fit', 'Uden lommer, kun to lommer på jakken',
  'Spar op til 500 kr', 'SEK 1299 kr', '1 299 kr', '1\u00a0299 kr', 'DKK 12,999', 'Fri fragt over 499 kr. Pris 899 kr', 'Fra 299 kr', 'Str. 50 299 kr', 'Before 900 kr, now 700 kr',
];

const assertNothingCounts = (p, label) => {
  assert.deepEqual([p.facts, p.terms, p.offers.filter((o) => label.startsWith('pasted'))], [{}, [], []], label);
  for (const [key] of model.FACTS) assert.equal(model.factOf(p, key).best, null, label);
  for (const shop of model.shops(p)) for (const [key] of model.TERMS) assert.equal(model.termOf(p, shop, key), null, label);
  const swap = model.cheapestSwap(p, '', { refund: 500, returnCost: 0 });
  if (label.startsWith('pasted')) assert.equal(swap, null, label);
  else assert.deepEqual([swap.cost.total, swap.cost.missing.length, /^delivery \((unknown|to confirm)\)$/.test(swap.cost.missing[0])], [100, 1, true], label);
};

test('A–D: no sentence becomes a fact, a price or a total by itself', () => {
  assert.ok(SENTENCES.length >= 40);
  for (const s of SENTENCES) {
    assertNothingCounts(pasted(s), `pasted: ${s}`);
    assertNothingCounts(html(`<p>${s}</p>`), `page: ${s}`);
    assertNothingCounts(html('', s), `description: ${s}`);
    for (const h of pasted(s).hints) assert.ok(h.sentence.length < 200 && h.confirmed === null, s);
  }
});

test('B: the sentence shown is the whole statement, and long ones are cut under 200 characters', () => {
  assert.equal(pasted('Gratis retur? Nej').hints.find((h) => h.key === 'returnCost').sentence, 'Gratis retur? Nej');
  const long = pasted(`${'meget '.repeat(80)}vandtæt ${'og '.repeat(80)}`).hints[0];
  assert.ok(long.sentence.length < 200 && long.sentence.includes('vandtæt'));
});

test('B: confirming records who and when, counts, survives a file, and can be taken back', () => {
  const products = [html('<p>Fri fragt over 500 kr</p><p>Vægt: 505 g</p>', '', { weight: { value: '600 g' } })];
  const [p] = products, delivery = p.hints.find((h) => h.key === 'delivery'), weight = p.hints.find((h) => h.key === 'weight');
  assert.equal(model.cheapestSwap(p, '', {}).cost.missing[0], 'delivery (to confirm)');
  assert.ok(model.confirmHint(products, p.id, delivery.id, DAY));
  assert.ok(model.confirmHint(products, p.id, weight.id, DAY));
  const [now] = products;
  assert.deepEqual(now.hints.find((h) => h.id === delivery.id).confirmed, { by: 'you', date: DAY });
  assert.ok(!model.cheapestSwap(now, '', {}).cost.missing.some((m) => m.startsWith('delivery')));
  assert.deepEqual([model.factOf(now, 'weight').best.value, model.factOf(now, 'weight').best.via, model.factOf(now, 'weight').differs], ['505 g', 'confirmed by you', true]);
  const [back] = model.importComparison(JSON.parse(JSON.stringify(model.exportComparison({ products, size: '' })))).products;
  assert.equal(model.factOf(back, 'weight').best.value, '505 g');
  model.confirmHint(products, now.id, weight.id, null);
  assert.equal(model.factOf(products[0], 'weight').best.value, '600 g');
});

test('C: no currency is assumed; the picked price carries the picked currency', () => {
  const products = [pasted('SEK 1299 kr. Spar op til 500 kr')];
  const [p] = products;
  assert.deepEqual(p.hints.filter((h) => h.key === 'price').map((h) => [h.value, h.currency]), [[1299, 'SEK'], [500, null]]);
  const [sek, plain] = p.hints.filter((h) => h.key === 'price');
  assert.equal(model.confirmHint(products, p.id, plain.id, DAY), false, 'no currency, no price');
  model.confirmHint(products, p.id, sek.id, DAY, 'DKK');
  assert.deepEqual(model.shopOffers(products[0]).map((o) => [o.price, o.currency]), [[1299, 'SEK']]);
  model.confirmHint(products, p.id, plain.id, DAY, 'DKK');
  assert.deepEqual(model.shopOffers(products[0]).map((o) => [o.price, o.currency]), [[500, 'DKK']], 'one picked price per source');
});

const priced = (price, extra) => {
  const list = [pasted(`${price} kr. 100% nylon`, extra)];
  model.confirmHint(list, list[0].id, list[0].hints[0].id, DAY, 'DKK');
  return list[0];
};
const prices = (p) => model.allOffers(p).map((o) => o.price).sort();

test('E: two pasted listings without address or shop keep both prices and facts', () => {
  const list = [priced(500), priced(450)];
  const merged = model.mergePair(list, list[0].id, list[1].id, DAY).products[0];
  assert.deepEqual(prices(merged), [450, 500]);
});

test('E: a listing that inherited another page’s terms does not replace that page', () => {
  const a = priced(500, { shop: 'Cabin', url: 'https://cabin.example.com/a' });
  let products = [a];
  model.addShopTerms(products, 'Cabin', [{ key: 'delivery', value: 39, shop: 'Cabin', url: a.offers[0]?.url ?? 'https://cabin.example.com/a', date: DAY, via: 'entered by you' }]);
  model.confirmHint(products, products[0].id, products[0].hints.find((h) => h.key === 'material').id, DAY);
  const b = priced(450, { shop: 'Cabin', url: 'https://cabin.example.com/b' });
  products = model.addProduct(products, b, DAY).products;
  assert.equal(products[1].terms[0].url, 'https://cabin.example.com/a', 'inherited terms keep their own address');
  const merged = model.mergePair(products, products[0].id, products[1].id, DAY).products[0];
  assert.deepEqual(prices(merged), [450, 500]);
  assert.equal(model.factOf(merged, 'material').best.url, 'https://cabin.example.com/a');
  assert.equal(merged.hints.filter((h) => h.key === 'material').length, 2);
});

test('E: undo survives a later edit and a reload, and keeps the edit', () => {
  const list = [priced(500), priced(450)];
  const result = model.mergePair(list, list[0].id, list[1].id, DAY);
  const edited = structuredClone(result.products);
  edited[0].facts.fit = [{ value: 'Loose', shop: 'you', url: null, date: DAY, via: 'entered by you', found: null }];
  // What a reload does: everything is rebuilt field by field.
  const reload = (x) => model.cleanProduct(JSON.parse(JSON.stringify(x)));
  const products = edited.map(reload), undo = { originals: result.undo.originals.map(reload), merged: reload(result.undo.merged) };
  assert.ok(model.canUndo(products, undo));
  const back = model.undoMerge(products, undo);
  assert.deepEqual(back.map(prices), [[500], [450]]);
  assert.equal(model.factOf(back[0], 'fit').best.value, 'Loose');
});

test('F: a shared part number does not join men’s and women’s models', () => {
  const make = (name) => ({ ...html('', '', { name, brand: 'Northpeak', mpn: 'NP-1' }) });
  assert.equal(model.matchProducts(make('Ridge Men'), make('Ridge Women')), 'none');
  assert.equal(model.matchProducts(make('Ridge Men'), make('Ridge Herrebukser')), 'exact');
});

test('H: reads wait their turn, and the time limit starts when the work does', async () => {
  const script = new URL('data:text/javascript,' + encodeURIComponent("import { parentPort } from 'node:worker_threads'; const end = Date.now() + 300; while (Date.now() < end); parentPort.postMessage({ result: 1 });"));
  const started = Date.now();
  const all = await Promise.all(Array.from({ length: 8 }, () => runExtract('fromHtml', [], { timeoutMs: 900, script })));
  assert.equal(all.length, 8);
  assert.ok(Date.now() - started >= 1200, 'at most two at a time');
});

test('H: eight large pages at once are all read', { timeout: 120_000 }, async () => {
  const page = `<script type="application/ld+json">{"@type":"Product","name":"Pant"}</script>${'<p>Fri fragt over 500 kr og 100% nylon.</p>'.repeat(65_000)}`;
  const all = await Promise.all(Array.from({ length: 8 }, () => runExtract('fromHtml', [page, URL_, DAY])));
  assert.equal(all.length, 8);
});
