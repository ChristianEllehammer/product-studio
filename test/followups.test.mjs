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

// Seventh round: a condition in the next sentence, and amounts beside "free".
const terms = (l, key = 'delivery') => l.hints.filter((h) => h.key === key);

test('a free offer keeps the sentence that follows it in the same block, also once confirmed', () => {
  const page = fromHtml('<script type="application/ld+json">{"@type":"Product","name":"Ridge"}</script><p>Fri fragt. Gælder kun medlemmer.</p><p>Gratis retur. Kun i butikken.</p>', 'https://shop.example.com/p', DAY);
  for (const l of [page, paste('Fri fragt. Gælder kun medlemmer.\nGratis retur. Kun i butikken.', 'Ridge', 'Cabin')]) {
    assert.deepEqual(terms(l).map((h) => [h.sentence, h.next]), [['Fri fragt.', 'Gælder kun medlemmer.']]);
    assert.deepEqual(terms(l, 'returnCost').map((h) => [h.sentence, h.next]), [['Gratis retur.', 'Kun i butikken.']]);
  }
  const state = stateWith(paste('Fri fragt. Gælder kun medlemmer', 'Ridge', 'Cabin'));
  const [p] = model.views(state);
  model.confirm(state, p.id, p.hints.find((h) => h.key === 'delivery'), DAY, tick());
  const after = model.views(reload(state))[0];
  const term = model.termOf(after, after.listings[0], 'delivery');
  assert.deepEqual([term.found, term.next], ['Fri fragt.', 'Gælder kun medlemmer']);
  assert.deepEqual(model.openHints(after, 'delivery'), []);
});

test('a sentence in another block is not attached', () => {
  const page = fromHtml('<script type="application/ld+json">{"@type":"Product","name":"Ridge"}</script><p>Fri fragt.</p><p>Gælder kun medlemmer</p>', 'https://shop.example.com/p', DAY);
  assert.equal(terms(page)[0].next, undefined);
  assert.equal(terms(paste('Fri fragt.\nGælder kun medlemmer', 'Ridge', 'Cabin'))[0].next, undefined);
});

test('an amount beside “free” is never offered as the fee', () => {
  for (const [s, key] of [['Fri fragt fra 800 kr.', 'delivery'], ['Free shipping on orders of 800 DKK or more.', 'delivery'], ['Gratis retur ved køb for 500 kr.', 'returnCost'], ['Fri fragt over 500 kr, ellers 39 kr.', 'delivery']]) {
    const found = terms(paste(s, 'Ridge', 'Cabin'), key);
    assert.ok(found.length, s);
    assert.ok(found.every((h) => h.value === null || h.value === 0), s);
  }
  assert.deepEqual(terms(paste('Fri fragt over 500 kr.', 'Ridge', 'Cabin')).map((h) => [h.value, h.over]), [[0, 500]]);
  assert.deepEqual(terms(paste('Fragt 39 kr.', 'Ridge', 'Cabin')).map((h) => h.value), [39]);
});

test('the words you confirmed come along with a same-shop suggestion', () => {
  const state = stateWith(paste('Fri fragt. Gælder kun medlemmer', 'Ridge', 'Cabin'), paste('Skalbukser', 'Storm', 'Cabin'));
  const [first] = model.views(state);
  model.confirm(state, first.id, first.hints.find((h) => h.key === 'delivery'), DAY, tick());
  const all = model.views(state);
  const [offered] = model.sameShop(all, all[1], all[1].listings[0], 'delivery');
  assert.equal(offered.next, 'Fri fragt. Gælder kun medlemmer');
});
