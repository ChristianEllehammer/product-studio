// Follow-ups from the fifth review. All shops and products are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../public/lib/model.js';
import { fromHtml, fromText, termsFromHtml } from '../server/extract.mjs';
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

// Eighth round, with the reviewer's sentences and steps.
const figures = (s, key = 'delivery') => terms(paste(s, 'Ridge', 'Cabin'), key).filter((h) => h.value !== null).map((h) => [h.value, h.over ?? null]);

test('a button only when the sentence is nothing but the label and the figure', () => {
  for (const s of [
    'Fragtfri levering over 499 kr.', 'Fragtfrit ved køb over 499 kr.', 'Fragt 39 kr ved køb over 300 kr.', 'Fragt 0 kr. ved køb over 500 kr.',
    'Spar 50 kr på fragten.', 'Spar 50 kr. på fragt i dag.', 'Bestil for 500 kr og betal ikke fragt.', 'Levering fra 29 kr.', 'Fragt op til 49 kr.',
    'Fragt 39 kr, gratis over 500 kr.', 'Fragt 39 kr, gratis bytte.', 'Ingen fri fragt.', 'Ikke fri levering på store varer.', 'Fri fragt for medlemmer.',
    'Ekspreslevering 99 kr.', 'Levering til øer: tillæg 100 kr.', 'Fragt 39 kr. pr. pakke over 20 kg.', 'Gratis fragt over 2 kg.', 'Fri fragt på ordrer over 499.',
    'Fri fragt over 500 kr, ellers 39 kr.', 'Fri fragt fra 800 kr.', 'Køb for 300 kr mere og få fri fragt.', 'Fragtrabat: 25 kr.', 'Vi betaler 39 kr. af din fragt.',
    'Shipping from 29 kr.', 'Free shipping on orders of 800 DKK or more.', 'Free shipping for members.', 'No free delivery.', 'Delivery 39 kr if you spend less than 500 kr.',
    'Save 50 kr. on shipping.', 'Orders under 300 kr pay 39 kr shipping.', 'Free shipping over €50.',
  ]) assert.deepEqual(figures(s), [], s);
  for (const [s, offered] of [
    ['Fragt 39 kr.', [39, null]], ['Levering: 49,-', [49, null]], ['Fragt koster DKK 29.', [29, null]], ['Shipping 39 DKK', [39, null]], ['Fri fragt.', [0, null]], ['Free delivery!', [0, null]],
    ['Fragt: gratis.', [0, null]], ['Fri fragt over 800 kr.', [0, 800]], ['Gratis levering ved køb over 1.000 kr.', [0, 1000]], ['Free shipping on orders over 500 DKK.', [0, 500]],
  ]) assert.deepEqual(figures(s), [offered], s);
  assert.deepEqual(figures('Gratis retur.', 'returnCost'), [[0, null]]);
  assert.deepEqual(figures('Returfragt 39 kr.', 'returnCost'), [[39, null]]);
  assert.deepEqual(figures('Gratis retur ved køb for 500 kr.', 'returnCost'), []);
});

test('the following sentence is shown with a fee too, and never cut', () => {
  const [fee] = terms(paste('Fragt 39 kr. Ved køb over 300 kr. er den gratis.', 'Ridge', 'Cabin'));
  assert.deepEqual([fee.value, fee.next], [39, 'Ved køb over 300 kr. er den gratis.']);
  const condition = `Gælder ${'kun udvalgte varer og '.repeat(10)}kun medlemmer`;
  const [free] = terms(paste(`Fri fragt. ${condition}`, 'Ridge', 'Cabin'));
  assert.deepEqual([free.value, free.next], [0, condition]);
  // Too long to keep whole: then there is nothing to press.
  const [long] = terms(paste(`Fri fragt. ${condition.repeat(3)}`, 'Ridge', 'Cabin'));
  assert.equal(long.value, null);

  const state = stateWith(paste(`Fri fragt. ${condition}`, 'Ridge', 'Cabin'), paste('Skalbukser', 'Storm', 'Cabin'));
  const [first] = model.views(state);
  model.confirm(state, first.id, first.hints.find((h) => h.key === 'delivery'), DAY, tick());
  let all = model.views(state);
  const [offered] = model.sameShop(all, all[1], all[1].listings[0], 'delivery');
  assert.equal(offered.next, `Fri fragt. ${condition}`);
  model.confirm(state, all[1].id, offered, DAY, tick());
  all = model.views(reload(state));
  assert.equal(model.termOf(all[1], all[1].listings[0], 'delivery').next, `Fri fragt. ${condition}`);
});

test('pasting an older saved text again changes nothing that was saved', () => {
  for (const shop of ['Cabin', 'Lodge']) {
    const old = { ...paste('Nice trousers.', 'Ridge', 'Cabin'), shop: null };
    const state = stateWith(old);
    const [p] = model.views(state);
    const at = p.listings[0];
    for (const [key, value] of [['price', 500], ['delivery', 39]]) model.enter(state, p.id, { type: 'typed', key, lid: at.lid, shop: at.shop, value, ...(key === 'price' ? { currency: 'DKK' } : {}), date: DAY }, tick());
    const before = structuredClone(state);
    model.addListing(state, paste('Nice trousers.', 'Ridge', shop), DAY);
    assert.deepEqual(state.listings[0], before.listings[0], shop);
    assert.deepEqual(state.entries, before.entries, shop);
    const [first] = model.views(state);
    assert.equal(model.termOf(first, first.listings[0], 'delivery').value, 39, shop);
  }
});

test('size and stock come from the same offer, also with a typed price', () => {
  const state = stateWith(sized([['Black', '50', 'OutOfStock'], ['Blue', null, 'InStock']]));
  const [p] = model.views(state);
  model.enter(state, p.id, { type: 'typed', key: 'price', shop: 'shop.example.com', value: 380, currency: 'DKK', date: DAY }, tick());
  const [line] = model.shopOffers(model.views(state)[0], '50');
  assert.deepEqual([line.stock, line.sizeConfirmed], ['in stock', false]);
  const mixed = stateWith(sized([['Black', '50', 'PreOrder'], ['Blue', null, 'InStock']]));
  const [page] = model.shopOffers(model.views(mixed)[0], '50');
  assert.deepEqual([page.stock, page.sizeConfirmed], ['in stock', false]);
});

test('blocks about other things are not this product’s specification', () => {
  for (const cls of ['product__list', 'product__grid', 'product__item', 'recently-viewed', 'sidst-sete', 'you-may-also-like', 'tilbehør', 'size-guide', 'navigation']) assert.equal(under(cls).facts.weight, undefined, cls);
});

// Ninth round.
test('a size is confirmed by the cheapest offer itself', () => {
  const state = stateWith(model.cleanProduct(fromHtml(`<script type="application/ld+json">${JSON.stringify({ '@type': 'ProductGroup', name: 'Ridge', hasVariant: [['Blue', null, 400], ['Black', '50', 500]].map(([color, size, price]) => ({ '@type': 'Product', name: 'Ridge', color, ...(size ? { size } : {}), offers: { '@type': 'Offer', price, priceCurrency: 'DKK', availability: stock('InStock') } })) })}</script>`, 'https://shop.example.com/ridge', DAY)));
  const [line] = model.shopOffers(model.views(state)[0], '50');
  assert.deepEqual([line.price, line.sizeConfirmed], [400, false]);
});

test('a label and a figure from different blocks give no button', () => {
  const page = (body) => fromHtml(`<script type="application/ld+json">{"@type":"Product","name":"Ridge"}</script><p>Alt om bukserne her.</p>${body}`, 'https://shop.example.com/p', DAY);
  for (const l of [page('<ul><li>Levering</li></ul><p>499 kr.</p>'), page('<p>Levering<br>499 kr.</p>'), page('<p>Levering:<br>499 kr.</p>'), page('<p>Læs mere om varen. Levering<br>499 kr.</p>'), page('<p>Læs mere om varen.&nbsp;Levering<br>499 kr.</p>'), paste('Levering\n499 kr.', 'Ridge', 'Cabin')]) {
    assert.ok(terms(l).length, 'the sentence stays');
    assert.deepEqual(terms(l).filter((h) => h.value !== null), []);
  }
  assert.deepEqual(figures('Levering 499 kr.'), [[499, null]]);
  for (const gap of ['', '\n']) {
    const [delivery] = terms(page(`<p>Fragt 39 kr.<br>${gap}Kun i dag.</p>`));
    assert.equal(delivery.value, 39);
    assert.equal(delivery.next, 'Kun i dag.');
  }
  for (const [html, value, over] of [['Fragt 39<br>kr.', 39, null], ['Fri fragt ved køb<br>over 399 kr.', 0, 399], ['Gratis levering ved køb over<br>399 kr.', 0, 399]]) {
    const [delivery] = terms(page(`<p>${html}</p>`));
    assert.deepEqual([delivery.value, delivery.over ?? null], [value, over]);
  }
});

test('a wrapper named only product is not this product’s specification', () => {
  for (const cls of ['product', 'produkt', 'col product']) assert.equal(under(cls).facts.weight, undefined, cls);
  assert.equal(under('product-specs').facts.weight?.[0].value, '400 g');
});

// Tenth round. The table rows below say what main says for them: the same sentence, and for the
// return window the same figure. Only a row that is nothing but label and figure gets a button.
test('a label and a figure in one table row stay one sentence, on a product page and a returns page', () => {
  for (const [label, cell, key, value] of [
    ['Levering til pakkeshop i hele Danmark', '39 kr.', 'delivery', null],
    ['Fortrydelsesret og returnering af varer', '30 dage', 'returnWindow', '30 days'],
    ['Omkostninger ved returnering af varer', '45 kr.', 'returnCost', null],
    ['Levering', '39 kr.', 'delivery', 39],
  ]) {
    const table = `<table><tr><td>${label}</td><td>${cell}</td></tr></table>`;
    const product = fromHtml(`<script type="application/ld+json">{"@type":"Product","name":"Ridge"}</script><p>Alt om bukserne her.</p>${table}`, 'https://shop.example.com/p', DAY);
    for (const found of [terms(product, key), termsFromHtml(table, 'https://shop.example.com/returns', DAY).filter((h) => h.key === key)]) {
      assert.deepEqual(found.map((h) => [h.sentence, h.value]), [[`${label} ${cell}`, value]], label);
    }
  }
});

test('the newest price counts, typed or confirmed, and undo goes back', () => {
  const state = stateWith(paste('500 kr. Før 700 kr.', 'Ridge', 'Cabin'));
  const price = (s = state) => model.shopOffers(model.views(s)[0])[0].price;
  const [p] = model.views(state);
  model.enter(state, p.id, { type: 'typed', key: 'price', shop: 'Cabin', value: 650, currency: 'DKK', date: DAY }, tick());
  const used = model.confirm(state, p.id, p.hints.find((h) => h.key === 'price' && h.value === 500), DAY, tick(), 'DKK');
  assert.equal(price(), 500);
  assert.equal(price(reload(state)), 500);
  // A file's order does not matter, and its older figure does not take over.
  const file = model.exportComparison(state);
  const fresh = model.emptyState();
  model.importComparison(fresh, { ...file, entries: [...file.entries].reverse() }, DAY);
  assert.equal(price(fresh), 500);
  model.enter(fresh, model.views(fresh)[0].id, { type: 'typed', key: 'price', shop: 'Cabin', value: 600, currency: 'DKK', date: DAY }, tick());
  model.importComparison(fresh, file, DAY);
  assert.equal(price(fresh), 600);
  model.withdraw(state, used, tick());
  assert.equal(price(), 650);
});

// Issue #5: what cannot be pressed, or is said again and again, must not push the fee out.
const shownFor = (text, key = 'delivery') => fromText(text, { name: 'Ridge', date: DAY }).hints.filter((h) => h.key === key);

test('a fee with a button is kept, however many sentences without one precede it', () => {
  const found = shownFor('Fragtfri levering over 499 kr.\nFragtfri levering til butik.\nFragtfri ombytning og levering 0 kr.\nFragt 39 kr.');
  assert.deepEqual(found.map((h) => h.value), [null, null, null, 39]);
  assert.equal(found[3].sentence, 'Fragt 39 kr.');
});

test('sentences are listed in page order, so a condition stays before the fee it goes with', () => {
  for (const [text, expected] of [
    ['Fragtfri levering over 499 kr.\nFragt 39 kr.', [['Fragtfri levering over 499 kr.', null], ['Fragt 39 kr.', 39]]],
    ['Levering koster 49 kr. for ikke-medlemmer.\nFri fragt.', [['Levering koster 49 kr. for ikke-medlemmer.', null], ['Fri fragt.', 0]]],
  ]) assert.deepEqual(shownFor(text).map((h) => [h.sentence, h.value]), expected, text);
});

test('a repeated sentence counts once, whatever follows it', () => {
  const found = shownFor('Fri fragt. Kun i dag.\nFri fragt. Kun for medlemmer.\nFri fragt. Kun i butikken.\nFragt 39 kr.');
  assert.deepEqual(found.map((h) => [h.sentence, h.value, h.next]), [
    ['Fri fragt.', 0, 'Kun i dag.'], ['Fri fragt.', 0, 'Kun for medlemmer.'], ['Fri fragt.', 0, 'Kun i butikken.'], ['Fragt 39 kr.', 39, undefined],
  ]);
});

test('a sentence without a button that was shown before is still shown', () => {
  const found = shownFor('Fri fragt for medlemmer.\nFragt 29 kr.\nFragt 39 kr.\nFragt 49 kr.');
  assert.deepEqual(found.map((h) => h.value), [null, 29, 39, 49]);
});
