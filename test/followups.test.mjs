// Follow-ups from the fifth review. All shops and products are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../public/lib/model.js';
import { fromHtml, fromText } from '../server/extract.mjs';
import { DAY, tick, stateWith, reload } from './helpers.mjs';

const paste = (text, name, shop) => model.cleanProduct(fromText(text, { name, shop, date: DAY }));

test('a paste with nothing detected keeps its shop, so another shop gets no suggestion', () => {
  let state = stateWith(paste('Nice trousers.', 'Ridge', 'Cabin'), paste('Other trousers.', 'Trail', 'Lodge'));
  const [ridge] = model.views(state);
  model.enter(state, ridge.id, { type: 'typed', lid: ridge.listings[0].lid, key: 'delivery', shop: 'Cabin', value: 39, date: DAY }, tick());
  state = reload(state);
  const all = model.views(state);
  assert.deepEqual(all.map((p) => p.listings[0].shop), ['Cabin', 'Lodge']);
  assert.deepEqual(model.sameShop(all, all[1], all[1].listings[0], 'delivery'), []);
});

test('pasted texts without a shop name are not one shop', () => {
  const state = stateWith(paste('Nice trousers.', 'Ridge'), paste('Other trousers.', 'Trail'));
  const [ridge] = model.views(state);
  model.enter(state, ridge.id, { type: 'typed', key: 'delivery', shop: 'pasted text', value: 39, date: DAY }, tick());
  const all = model.views(state);
  assert.deepEqual(model.sameShop(all, all[1], all[1].listings[0], 'delivery'), []);
});

test('a specification wrapper named after the product does not demote its table', () => {
  const read = (cls) => fromHtml(`<script type="application/ld+json">{"@type":"Product","name":"Ridge"}</script><h2>Specifications</h2><div class="${cls}"><table><tr><td>Weight</td><td>400 g</td></tr></table></div>`, 'https://shop.example.com/p', DAY);
  for (const cls of ['product-specs', 'produkt-data']) assert.equal(read(cls).facts.weight?.[0].value, '400 g', cls);
  for (const cls of ['product-card', 'related-products', 'other-products', 'product-tile']) assert.equal(read(cls).facts.weight, undefined, cls);
});

test('the reason for a match reads right with no shop number and two shops', () => {
  const state = stateWith(paste('A.', 'Ridge', 'Cabin'), paste('B.', 'Ridge', 'Lodge'));
  const [a, b] = model.views(state);
  assert.equal(model.describeMatch(a, b).note, 'no shared product number: none from Cabin; none from Lodge. Matched on brand and name only');
});

// Sixth review.
const under = (cls) => fromHtml(`<script type="application/ld+json">{"@type":"Product","name":"Ridge"}</script><h2>Specifikationer</h2><div class="tab"></div><div class="${cls}"><dl><dt>Vægt</dt><dd>400 g</dd></dl></div>`, 'https://shop.example.com/p', DAY);

test('a list, grid or block about other products is not this product’s specification', () => {
  for (const cls of ['products', 'produkter', 'product-list', 'produktliste', 'product-grid', 'product-item', 'product-reviews', 'reviews', 'product-comparison', 'product-bundle', 'product-swiper', 'upsell-products', 'suggested-products', 'product-recs', 'anmeldelser', 'cross-sell', 'crosssell', 'accessories', 'also-bought', 'cart', 'mini-cart', 'footer', 'site_footer']) {
    const l = under(cls);
    assert.equal(l.facts.weight, undefined, cls);
    assert.ok(l.hints.some((h) => h.key === 'weight'), cls);
  }
  for (const cls of ['product-specs', 'produkt-data', 'product-information']) assert.equal(under(cls).facts.weight?.[0].value, '400 g', cls);
});

const stock = (s) => `https://schema.org/${s}`;
const sized = (variants) => model.cleanProduct(fromHtml(`<script type="application/ld+json">${JSON.stringify({ '@type': 'ProductGroup', name: 'Ridge', hasVariant: variants.map(([color, size, availability]) => ({ '@type': 'Product', name: 'Ridge', color, ...(size ? { size } : {}), offers: { '@type': 'Offer', price: 400, priceCurrency: 'DKK', availability: stock(availability) } })) })}</script>`, 'https://shop.example.com/ridge', DAY));

test('a price you type does not make a sold-out size available', () => {
  const state = stateWith(sized([['Black', '50', 'OutOfStock'], ['Black', '48', 'InStock']]));
  const [p] = model.views(state);
  model.enter(state, p.id, { type: 'typed', key: 'price', shop: 'shop.example.com', value: 380, currency: 'DKK', date: DAY }, tick());
  const [line] = model.shopOffers(model.views(state)[0], '50');
  assert.deepEqual([line.price, line.stock, line.sizeConfirmed], [380, 'out of stock', true]);
  assert.equal(model.shopOffers(model.views(state)[0], '48')[0].stock, 'in stock');
});

test('a variant without a size does not confirm your size', () => {
  const state = stateWith(sized([['Black', '50', 'OutOfStock'], ['Blue', null, 'InStock']]));
  const [line] = model.shopOffers(model.views(state)[0], '50');
  assert.deepEqual([line.stock, line.sizeConfirmed], ['in stock', false]);
});

test('no plain free button when the sentence has an amount that is not read as a limit', () => {
  for (const s of ['Fri fragt fra 800 kr.', 'Fri fragt ved køb på 800 kr.', 'Free shipping on orders of 800 DKK or more.', 'Gratis retur ved køb for 500 kr.']) {
    const choices = paste(s, 'Ridge', 'Cabin').hints.filter((h) => h.key === 'delivery' || h.key === 'returnCost');
    assert.ok(choices.length, s);
    assert.ok(!choices.some((h) => h.value === 0 && !h.over), s);
  }
  assert.ok(paste('Fri fragt.', 'Ridge', 'Cabin').hints.some((h) => h.value === 0));
});

test('a paste saved without its shop is not added twice', () => {
  const old = paste('Nice trousers.', 'Ridge', 'Cabin');
  const state = stateWith({ ...old, shop: null });
  model.addListing(state, old, DAY);
  assert.equal(state.listings.length, 1);
  assert.equal(state.listings[0].shop, 'Cabin');
});

test('a missing part is named so the sentence reads', () => {
  const offer = { price: 400, currency: 'DKK' };
  assert.deepEqual(model.replacementCost(offer, { delivery: 0, owned: null }).missing, ['return cost (not entered)', 'refund (not entered)']);
});
