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
