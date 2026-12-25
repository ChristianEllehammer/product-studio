import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { emptyProduct, variantKey, validGtin, matchProducts, shopOffers, replacementCost, cheapestSwap, factOf, views, merge, emptyState, exportComparison, importComparison, safeUrl } from '../public/lib/model.js';
import { DAY, stateWith, only } from './helpers.mjs';

function product(shop, { gtin = '4006381333931', price = 900, name = 'Ridge Trousers', weight = '480 g' } = {}) {
  const p = emptyProduct(name, 'Northpeak');
  p.page = `https://${shop}/p`;
  p.via = 'page';
  const v = { size: '48', colour: null, gtin };
  v.key = variantKey(v);
  p.variants.push(v);
  p.offers.push({ shop, url: `https://${shop}/p`, date: '2026-01-02', variant: v.key, price, currency: 'DKK', availability: 'in stock' });
  p.facts.weight = [{ value: weight, shop, url: `https://${shop}/p`, date: '2026-01-02', via: 'structured data', found: 'weight' }];
  return p;
}

test('the same product number from two shops is one product with two offers', () => {
  const a = product('a.example.com'), b = product('b.example.com', { price: 800, name: 'Mens Ridge Trouser', weight: '500 g' });
  assert.equal(matchProducts(a, b), 'exact');
  const state = stateWith(a, b);
  const merged = only(state);
  assert.equal(merged.variants.length, 1);
  assert.deepEqual(shopOffers(merged, '48').map((o) => [o.shop, o.price]), [['b.example.com', 800], ['a.example.com', 900]]);
  assert.equal(factOf(merged, 'weight').differs, true);
  assert.equal(merged.matches[0].note, 'shared product number (GTIN) 4006381333931');
  stateWith(a);
  const again = stateWith(a, b, product('b.example.com', { price: 750, name: 'Mens Ridge Trouser' }));
  assert.equal(shopOffers(only(again), '48')[0].price, 750, 'the same page read again replaces what it said');
  assert.equal(only(again).offers.length, 2);
});

test('a match by hand keeps the reason there is no product number', () => {
  const state = stateWith(product('a.example.com'), product('b.example.com', { gtin: null }));
  const [a, b] = views(state);
  merge(state, a.id, b.id, DAY);
  assert.equal(only(state).matches[0].by, 'you');
  assert.match(only(state).matches[0].note, /no shared product number: a\.example\.com lists 1 \(4006381333931\); b\.example\.com gives none/);
  const other = emptyState();
  importComparison(other, exportComparison(state), DAY);
  assert.deepEqual(only(other).matches.map((m) => m.note), only(state).matches.map((m) => m.note));
});

test('two pages of one shop keep both sets of offers', () => {
  const second = product('a.example.com', { gtin: null, price: 650 });
  second.page = second.offers[0].url = second.facts.weight[0].url = 'https://a.example.com/other-colour';
  const state = stateWith(product('a.example.com'), second);
  const [a, b] = views(state);
  merge(state, a.id, b.id, DAY);
  assert.deepEqual(only(state).offers.map((o) => o.price), [900, 650]);
});

test('the shipped example imports whole and holds nothing of yours', () => {
  const data = JSON.parse(readFileSync(new URL('../public/example.json', import.meta.url), 'utf8'));
  const state = emptyState();
  importComparison(state, data, DAY);
  assert.deepEqual([data.owned, data.entries], [undefined, []]);
  // No copied descriptions in the public repository.
  assert.ok(data.listings.every((p) => p.hints.every((h) => h.sentence.length <= 80)));
  assert.ok(state.listings.length >= 5 && new Set(state.listings.map((p) => p.brand)).size >= 3);
  assert.deepEqual(state.listings.map((p) => p.offers.length), data.listings.map((p) => p.offers.length));
  for (const p of state.listings) for (const o of [...p.offers, ...p.terms, ...Object.values(p.facts).flat()]) assert.ok(o.url && o.date, p.name);
});

test('names alone never merge', () => {
  assert.equal(matchProducts(product('a.example.com'), product('b.example.com', { gtin: null })), 'possible');
  assert.equal(matchProducts(product('a.example.com'), product('b.example.com', { gtin: null, name: 'Ridge Trousers Long' })), 'none');
  assert.equal(validGtin('4006381333932'), false);
});

test('swap cost adds what is known and names what is not', () => {
  const offer = { price: 900, currency: 'DKK' };
  assert.deepEqual(replacementCost(offer, { delivery: 39, owned: { returnCost: 49, refund: 700 } }), { parts: [{ key: 'price', label: 'New pair', amount: 900 }, { key: 'delivery', label: 'Delivery', amount: 39, why: 'unknown' }, { key: 'returnCost', label: 'Send old pair back', amount: 49, why: 'not entered' }, { key: 'refund', label: 'Refund for old pair', amount: -700, why: 'not entered' }], total: 288, missing: [] });
  const open = replacementCost(offer, { delivery: undefined, owned: { refund: null, returnCost: 0 } });
  assert.deepEqual([open.total, open.missing], [900, ['delivery (unknown)', 'refund for old pair (not entered)']]);
  assert.equal(replacementCost({ price: 100, currency: 'EUR' }, { owned: {} }), null);
});

test('free delivery over an amount applies only to prices that reach it', () => {
  const l = product('a.example.com', { price: 400 });
  l.terms.push({ key: 'delivery', value: 0, over: 500, shop: 'a.example.com' });
  assert.ok(cheapestSwap(only(stateWith(l)), '', {}).cost.missing.includes('delivery (unknown)'));
  l.offers[0].price = 600;
  assert.ok(!cheapestSwap(only(stateWith(l)), '', {}).cost.missing.includes('delivery (unknown)'));
});

test('export leaves your own pair out unless asked, and import rebuilds safely', () => {
  const owned = { name: 'Old pair', refund: 500, returnCost: 0, facts: {} };
  const state = stateWith(product('a.example.com'));
  assert.equal('owned' in exportComparison(state, { owned }), false);
  const back = emptyState();
  assert.deepEqual(importComparison(back, JSON.parse(JSON.stringify(exportComparison(state, { owned, includeOwned: true }))), DAY).owned, owned);
  assert.equal(only(back).offers[0].price, 900);
  const hostile = emptyState();
  importComparison(hostile, { format: 'product-studio/comparison', version: 4, listings: [{ name: 'x', offers: [{ price: '1', url: 'javascript:alert(1)' }, { price: 5, url: 'javascript:alert(1)' }], facts: { weight: [{ value: { a: 1 } }] }, extra: 1 }, null, { name: 3 }], entries: [{ type: 'typed', key: 'price', value: 5 }] }, DAY);
  assert.equal(hostile.listings.length, 1);
  assert.deepEqual([only(hostile).offers.map((o) => o.url), only(hostile).facts, hostile.entries], [[null], {}, []]);
  assert.equal(safeUrl('http://a.example.com'), null);
  assert.throws(() => importComparison(emptyState(), { products: [] }, DAY), /not a Product Studio/);
  assert.throws(() => importComparison(emptyState(), { format: 'product-studio/comparison', version: 2 }, DAY), /earlier version/);
});
