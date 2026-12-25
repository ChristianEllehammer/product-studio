import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { emptyProduct, variantKey, validGtin, matchProducts, mergeProducts, addProduct, shopOffers, replacementCost, cheapestSwap, factOf, exportComparison, importComparison, safeUrl } from '../public/lib/model.js';

function product(shop, { gtin = '4006381333931', price = 900, name = 'Ridge Trousers', weight = '480 g' } = {}) {
  const p = emptyProduct(name, 'Northpeak');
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
  const merged = mergeProducts(a, b);
  assert.equal(merged.variants.length, 1);
  assert.deepEqual(shopOffers(merged, '48').map((o) => [o.shop, o.price]), [['b.example.com', 800], ['a.example.com', 900]]);
  assert.equal(factOf(merged, 'weight').differs, true);
  assert.equal(addProduct([merged], product('b.example.com', { price: 750 }), '2026-01-03').products[0].offers.length, 2, 'the same page read again replaces what it said');
});

test('a match keeps its product number, or the reason there is none', () => {
  const exact = mergeProducts(product('a.example.com'), product('b.example.com'), '2026-01-03');
  assert.deepEqual(exact.matches, [{ by: 'number', note: 'shared product number (GTIN) 4006381333931', date: '2026-01-03' }]);
  const byHand = mergeProducts(product('a.example.com'), product('b.example.com', { gtin: null }), '2026-01-03');
  assert.equal(byHand.matches[0].by, 'you');
  assert.match(byHand.matches[0].note, /no shared product number: a\.example\.com lists 1 \(4006381333931\); b\.example\.com gives none/);
  assert.deepEqual(mergeProducts(byHand, product('b.example.com', { gtin: null })).matches.length, 1);
  assert.deepEqual(importComparison(exportComparison({ products: [byHand], size: '' })).products[0].matches, byHand.matches);
});

test('two pages of one shop keep both sets of offers', () => {
  const second = product('a.example.com', { gtin: null, price: 650 });
  second.offers[0].url = second.facts.weight[0].url = 'https://a.example.com/other-colour';
  assert.deepEqual(mergeProducts(product('a.example.com'), second).offers.map((o) => o.price), [900, 650]);
});

test('the shipped example imports whole and holds no owned pair', () => {
  const data = JSON.parse(readFileSync(new URL('../public/example.json', import.meta.url), 'utf8'));
  const back = importComparison(data);
  assert.equal(data.owned, undefined);
  // No copied descriptions in the public repository.
  assert.ok(data.products.every((p) => p.hints.every((h) => h.sentence.length <= 80 && !h.confirmed)));
  assert.ok(back.products.length >= 5 && new Set(back.products.map((p) => p.brand)).size >= 3);
  assert.deepEqual(back.products.map((p) => p.offers.length), data.products.map((p) => p.offers.length));
  for (const p of back.products) for (const o of [...p.offers, ...p.terms, ...Object.values(p.facts).flat()]) assert.ok(o.url && o.date, p.name);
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
  const p = product('a.example.com', { price: 400 });
  p.terms.push({ key: 'delivery', value: 0, over: 500, shop: 'a.example.com' });
  assert.ok(cheapestSwap(p, '', {}).cost.missing.includes('delivery (unknown)'));
  p.offers[0].price = 600;
  assert.ok(!cheapestSwap(p, '', {}).cost.missing.includes('delivery (unknown)'));
});

test('export leaves your own pair out unless asked, and import rebuilds safely', () => {
  const owned = { name: 'Old pair', refund: 500, returnCost: 0, facts: {} };
  const state = { products: [product('a.example.com')], size: '48', owned };
  assert.equal('owned' in exportComparison(state), false);
  const back = importComparison(JSON.parse(JSON.stringify(exportComparison(state, true))));
  assert.deepEqual(back.owned, owned);
  assert.deepEqual(back.products[0].offers[0].price, 900);
  const hostile = importComparison({ format: 'product-studio/comparison', version: 3, products: [{ name: 'x', offers: [{ price: '1', url: 'javascript:alert(1)' }, { price: 5, url: 'javascript:alert(1)' }], facts: { weight: [{ value: { a: 1 } }] }, extra: 1 }, null, { name: 3 }] });
  assert.equal(hostile.products.length, 1);
  assert.deepEqual(hostile.products[0].offers.map((o) => o.url), [null]);
  assert.deepEqual(hostile.products[0].facts, {});
  assert.equal(safeUrl('http://a.example.com'), null);
  assert.throws(() => importComparison({ products: [] }));
});
