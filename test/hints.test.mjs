// Second review: running text is never a fact, merges lose nothing, reading is queued.
// All shops and products are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../public/lib/model.js';
import { stateWith, only, reload, tick } from './helpers.mjs';
import { fromHtml, fromText } from '../server/extract.mjs';
import { runExtract } from '../server/run-extract.mjs';

const URL_ = 'https://shop.example.com/p', DAY = '2026-01-02';
const html = (body, description = '', data = {}) => fromHtml(`<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'Ridge Pant', description, offers: { price: 600, priceCurrency: 'DKK', availability: 'https://schema.org/InStock' }, ...data })}</script><body><h2>Specifications</h2>${body}</body>`, URL_, DAY);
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

const assertNothingCounts = (listing, label) => {
  assert.deepEqual([listing.facts, listing.terms, listing.offers.filter(() => label.startsWith('pasted'))], [{}, [], []], label);
  const p = only(stateWith(listing));
  for (const [key] of model.FACTS) assert.equal(model.factOf(p, key).best, null, label);
  for (const at of p.listings) for (const [key] of model.TERMS) assert.equal(model.termOf(p, at, key), null, label);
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
    for (const h of pasted(s).hints) assert.ok(h.sentence.length < 200, s);
  }
});

test('B: the sentence shown is the whole statement, and long ones are cut under 200 characters', () => {
  assert.equal(pasted('Gratis retur? Nej').hints.find((h) => h.key === 'returnCost').sentence, 'Gratis retur? Nej');
  const long = pasted(`${'meget '.repeat(80)}vandtæt ${'og '.repeat(80)}`).hints[0];
  assert.ok(long.sentence.length < 200 && long.sentence.includes('vandtæt'));
});

const hintOf = (p, key) => p.hints.find((h) => h.key === key);
const say = (state, p, hint, currency) => model.confirm(state, p.id, hint, DAY, tick(), currency);

test('B: confirming records who and when, counts, survives a file, and can be taken back', () => {
  const state = stateWith(html('<p>Vægt: 505 g.</p><p>Fri fragt over 500 kr.</p>', '', { weight: { value: '600 g' } }));
  let p = only(state);
  assert.equal(model.cheapestSwap(p, '', {}).cost.missing[0], 'delivery (to confirm)');
  say(state, p, hintOf(p, 'delivery'));
  const weight = say(state, p, hintOf(p, 'weight'));
  p = only(state);
  assert.deepEqual([model.termOf(p, p.listings[0], 'delivery').via, model.termOf(p, p.listings[0], 'delivery').date], ['confirmed by you', DAY]);
  assert.ok(!model.cheapestSwap(p, '', {}).cost.missing.some((m) => m.startsWith('delivery')));
  assert.deepEqual([model.factOf(p, 'weight').best.value, model.factOf(p, 'weight').differs], ['505 g', true]);
  const other = model.emptyState();
  model.importComparison(other, JSON.parse(JSON.stringify(model.exportComparison(state))), DAY);
  assert.equal(model.factOf(only(other), 'weight').best.value, '505 g');
  model.withdraw(state, weight, tick());
  assert.equal(model.factOf(only(state), 'weight').best.value, '600 g');
});

test('C: no currency is assumed; the picked price carries the picked currency', () => {
  const state = stateWith(pasted('SEK 1299 kr. Spar op til 500 kr'));
  const [sek, plain] = only(state).hints.filter((h) => h.key === 'price');
  assert.deepEqual([[sek.value, sek.currency], [plain.value, plain.currency]], [[1299, 'SEK'], [500, null]]);
  assert.equal(say(state, only(state), plain), null, 'no currency, no price');
  say(state, only(state), sek, 'DKK');
  assert.deepEqual(model.shopOffers(only(state)).map((o) => [o.price, o.currency]), [[1299, 'SEK']]);
  say(state, only(state), plain, 'DKK');
  assert.deepEqual(model.shopOffers(only(state)).map((o) => [o.price, o.currency]), [[500, 'DKK']], 'your newest price for the listing');
});

const priced = (price, extra) => pasted(`${price} kr. 100% nylon`, extra);
const pick = (state, p) => say(state, p, hintOf(p, 'price'), 'DKK');
const prices = (p) => model.allOffers(p).map((o) => o.price).sort();

test('E: two pasted listings without address or shop keep both prices; undo gives both back', () => {
  const state = stateWith(priced(500), priced(450));
  for (const p of model.views(state)) pick(state, p);
  const [a, b] = model.views(state);
  model.merge(state, a.id, b.id, DAY);
  // Each confirmed price stays with its own page.
  assert.deepEqual(prices(only(state)), [450, 500]);
  model.enter(state, only(state).id, { type: 'typed', key: 'fit', shop: 'you', value: 'Loose', date: DAY }, tick());
  const after = reload(state);
  model.undoMerge(after);
  assert.deepEqual(model.views(after).map(prices), [[500], [450]]);
  assert.equal(model.factOf(model.views(after)[0], 'fit').best.value, 'Loose');
});

test('E: terms are never carried to another product as a fact, only suggested', () => {
  const a = priced(500, { shop: 'Cabin', url: 'https://cabin.example.com/a' }), b = priced(450, { shop: 'Cabin', url: 'https://cabin.example.com/b' });
  const state = stateWith(a);
  model.enter(state, only(state).id, { type: 'typed', key: 'delivery', shop: 'Cabin', value: 39, date: DAY }, tick());
  model.addListing(state, b, DAY);
  const [first, second] = model.views(state);
  assert.equal(model.termOf(second, second.listings[0], 'delivery'), null);
  assert.deepEqual(model.sameShop([first, second], second, second.listings[0], 'delivery').map((h) => [h.value, h.sentence]), [[39, 'Same shop said this for Pant']]);
  pick(state, second);
  assert.equal(model.cheapestSwap(model.views(state)[1], '', {}, model.views(state)).cost.missing[0], 'delivery (to confirm)');
});

test('F: a shared part number does not join men’s and women’s models', () => {
  const make = (name) => html('', '', { name, brand: 'Northpeak', mpn: 'NP-1' });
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
