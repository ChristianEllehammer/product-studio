// Third review: structured data is read with an allow list, and nothing of yours is lost.
// All shops and products are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as model from '../public/lib/model.js';
import { fromHtml, fromText } from '../server/extract.mjs';
import { robotsAllows } from '../server/safefetch.mjs';
import { createServer } from '../server/server.mjs';
import { DAY, tick, stateWith, only, reload } from './helpers.mjs';

const URL_ = 'https://shop.example.com/ridge';
const stock = (s) => `https://schema.org/${s}`;
const offer = (extra = {}) => ({ '@type': 'Offer', price: 600, priceCurrency: 'DKK', availability: stock('InStock'), ...extra });
const ship = (value, extra = {}) => ({ '@type': 'OfferShippingDetails', shippingRate: { '@type': 'MonetaryAmount', value, currency: 'DKK' }, shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'DK' }, ...extra });
const ld = (...nodes) => nodes.map((n) => `<script type="application/ld+json">${JSON.stringify(n)}</script>`).join('');
const product = (data = {}) => ({ '@type': 'Product', name: 'Ridge Pant', offers: offer(), ...data });
const read = (data, body = '', url = URL_) => fromHtml(ld(data) + body, url, DAY);
const delivery = (l) => l.terms.find((t) => t.key === 'delivery')?.value;

test('1: a shipping entry with any condition or unknown field is not a fact', () => {
  const cases = [
    { doesNotShip: true }, { deliveryMethod: 'https://schema.org/OnSitePickup' }, { validForMemberTier: { name: 'Gold' } },
    { eligibleTransactionVolume: { minPrice: 500 } }, { somethingNew: 1 }, { shippingDestination: { addressCountry: 'SE' } }, { shippingDestination: undefined },
  ];
  for (const extra of cases) {
    const l = read(product({ offers: offer({ shippingDetails: ship(0, extra) }) }));
    assert.equal(delivery(l), undefined, JSON.stringify(extra));
    assert.match(l.hints.find((h) => h.key === 'delivery').sentence, /^Shop data says delivery/, JSON.stringify(extra));
  }
  const euro = { shippingRate: { value: 5, currency: 'EUR' }, shippingDestination: { addressCountry: 'DK' } };
  assert.equal(delivery(read(product({ offers: offer({ shippingDetails: [ship(0), euro] }) }))), undefined, 'a sibling in another currency');
  assert.equal(delivery(read(product({ offers: offer({ shippingDetails: ship(0) }) }))), 0, 'the plain case still counts');
});

test('1: a conditional or unbuyable offer is not a price', () => {
  for (const extra of [{ validForMemberTier: { name: 'Gold' } }, { availability: stock('Discontinued') }, { availability: stock('PreOrder') }, { availability: undefined }, { itemCondition: stock('UsedCondition') }, { priceValidUntil: '2025-12-31' }, { eligibleQuantity: 3 }, { priceSpecification: { price: 600, priceCurrency: 'DKK', validForMemberTier: 'x' } }, { priceCurrency: 'SEK' }]) {
    const l = read(product({ offers: offer(extra) }));
    assert.deepEqual(l.offers, [], JSON.stringify(extra));
    assert.equal(l.hints.filter((h) => h.key === 'price').length, 1, JSON.stringify(extra));
    assert.equal(model.cheapestSwap(only(stateWith(l)), '', {}), null, JSON.stringify(extra));
  }
});

test('1: one product’s delivery never becomes another’s', () => {
  const dear = read(product({ name: 'Ridge Pant', offers: offer({ price: 1500, shippingDetails: ship(0) }) }));
  const cheap = read(product({ name: 'Trail Short', offers: offer({ price: 299 }) }), '', 'https://shop.example.com/trail');
  const state = stateWith(dear, cheap);
  const [, short] = model.views(state);
  assert.equal(model.termOf(short, short.listings[0], 'delivery'), null);
  assert.ok(model.cheapestSwap(short, '', {}, model.views(state)).cost.missing.includes('delivery (to confirm)'));
  assert.deepEqual(model.sameShop(model.views(state), short, short.listings[0], 'delivery').map((h) => h.value), [0]);
});

test('2: a table about other products is not this product’s fact', () => {
  for (const body of [
    '<h2>Relaterede produkter</h2><table><tr><td>Vægt</td><td>99 g</td></tr></table>',
    '<h2>Relaterede produkter</h2><h3>Specifikationer</h3><table><tr><td>Vægt</td><td>99 g</td></tr></table>',
    '<h2>Specifications</h2><p>See below.</p><h2>You may also like</h2><table><tr><td>Weight</td><td>99 g</td></tr></table>',
    '<h2>Specifications</h2><table><tr><td>Colour</td><td>Moss</td></tr></table><table><tr><td>Weight</td><td>99 g</td></tr></table>',
    '<table><tr><td>Weight</td><td>99 g</td></tr></table>',
    '<h2>Specifications</h2><h2>Specifications</h2><table><tr><td>Weight</td><td>99 g</td></tr></table>',
  ]) {
    const l = read(product(), body);
    assert.equal(l.facts.weight, undefined, body);
    assert.match(l.hints.find((h) => h.key === 'weight').sentence, /another product/, body);
  }
  assert.equal(read(product(), '<h2>Specifications</h2><table><tr><td>Weight</td><td>400 g</td></tr></table>').facts.weight[0].value, '400 g');
});

test('3: the newest confirmation of a term replaces the older one, visibly and undoably', () => {
  const l = read(product());
  const hint = (value, url) => ({ id: url, key: 'delivery', value, sentence: `Levering koster ${value} kr`, shop: 'shop.example.com', url, date: DAY });
  l.hints.push(hint(0, 'https://shop.example.com/a'), hint(39, 'https://shop.example.com/returns'));
  const state = stateWith(l);
  const [free, paid] = only(state).hints.filter((h) => h.key === 'delivery');
  model.confirm(state, only(state).id, free, DAY, tick());
  const second = model.confirm(state, only(state).id, paid, DAY, tick());
  const term = model.termOf(only(state), only(state).listings[0], 'delivery');
  assert.deepEqual([term.value, term.replaces.value, model.cheapestSwap(only(state), '', {}).cost.total], [39, 0, 639]);
  model.withdraw(state, second, tick());
  assert.equal(model.termOf(only(state), only(state).listings[0], 'delivery').value, 0);
});

test('4: a typed price without a shop and a typed delivery survive a reload', () => {
  const state = stateWith({ ...model.emptyProduct('Pant', null), via: 'paste' });
  const id = only(state).id;
  model.enter(state, id, { type: 'typed', key: 'price', shop: 'pasted text', value: 500, currency: 'DKK', date: DAY }, tick());
  model.enter(state, id, { type: 'typed', key: 'delivery', shop: 'pasted text', value: 39, date: DAY }, tick());
  assert.equal(model.cheapestSwap(only(reload(state)), '', { refund: 0, returnCost: 0 }).cost.total, 539);
});

test('4: importing, reading the page again and undoing a merge keep what you entered', () => {
  const state = stateWith(read(product()));
  const unconfirmed = JSON.parse(JSON.stringify(model.exportComparison(state)));
  model.enter(state, only(state).id, { type: 'typed', key: 'price', shop: 'shop.example.com', value: 450, currency: 'DKK', date: DAY }, tick());
  const file = JSON.parse(JSON.stringify(model.exportComparison(state)));
  const copy = model.emptyState();
  model.importComparison(copy, unconfirmed, DAY);
  model.importComparison(copy, file, DAY);
  assert.deepEqual(model.allOffers(only(copy)).map((o) => o.price), [450], 'the file’s entry is added to the copy');
  model.importComparison(state, unconfirmed, DAY);
  model.addListing(state, read(product({ offers: offer({ price: 700 }) })), DAY);
  assert.deepEqual(model.allOffers(only(state)).map((o) => o.price), [450], 'read again');
  model.addListing(state, read(product({ name: 'Ridge Pant', gtin13: '4006381333931' }), '', 'https://other.example.com/ridge'), DAY);
  const [a, b] = model.views(state);
  model.merge(state, a.id, b.id, DAY);
  model.addListing(state, read(product({ offers: offer({ price: 800 }) })), DAY);
  model.undoMerge(state);
  const back = model.views(state)[0];
  assert.deepEqual([back.offers[0].price, model.allOffers(back)[0].price], [800, 450], 'the later read and your price both stay');
});

test('old files and old data are refused with a reason', () => {
  assert.throws(() => model.importComparison(model.emptyState(), { format: 'product-studio/comparison', version: 3, products: [] }, DAY), /saved by an earlier version.*Add the products again/);
});

test('a sized price range gives no price, and you can still type one', () => {
  const l = read(product({ offers: { '@type': 'AggregateOffer', lowPrice: 500, highPrice: 700, priceCurrency: 'DKK' } }));
  assert.deepEqual(l.offers, []);
  const state = stateWith(l);
  model.enter(state, only(state).id, { type: 'typed', key: 'price', shop: 'shop.example.com', value: 650, currency: 'DKK', date: DAY }, tick());
  assert.equal(model.cheapestSwap(only(state), '', {}).offer.price, 650);
});

test('confirmed materials from two shops show the difference', () => {
  const state = stateWith(read(product({ gtin13: '4006381333931' })), read(product({ gtin13: '4006381333931' }), '', 'https://other.example.org/ridge'));
  for (const [shop, value] of [['shop.example.com', '100% nylon'], ['other.example.org', '100% polyester']]) {
    model.confirm(state, only(state).id, { key: 'material', shop, value, sentence: value, url: null }, DAY, tick());
  }
  const fact = model.factOf(only(state), 'material');
  assert.deepEqual([fact.confirmed.map((o) => o.value).sort(), fact.differs], [['100% nylon', '100% polyester'], true]);
});

test('a related product group does not win over the page’s product', () => {
  const related = { '@type': 'ProductGroup', name: 'Other Jacket', hasVariant: [product({ name: 'Other Jacket' })] };
  assert.equal(read([related, product()], '<h1>Ridge Pant</h1>').name, 'Ridge Pant');
  assert.equal(read([related, product({ url: URL_ })]).name, 'Ridge Pant');
});

test('units are kept, and a term name does not leak past its list', () => {
  assert.equal(read(product({ additionalProperty: [{ name: 'Weight', value: 480, unitCode: 'GRM' }] })).facts.weight[0].value, '480 g');
  const l = read(product(), '<h2>Specifications</h2><dl><dt>Weight</dt></dl><dl><dd>Colour moss</dd></dl>');
  assert.equal(l.facts.weight, undefined);
});

test('robots.txt with a byte order mark is read, and a short agent name is not ours', () => {
  assert.equal(robotsAllows('\uFEFFUser-agent: *\nDisallow: /x', '/x'), false);
  assert.equal(robotsAllows('User-agent: p\nDisallow: /', '/x'), true);
  assert.equal(robotsAllows('User-agent: ProductStudio\nDisallow: /', '/x'), false);
});

test('a null body is a bad request', async (t) => {
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: '/api/import', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end('null');
  });
  assert.equal(status, 400);
});

// Fourth review: an entry belongs to one listing.
const twin = (name, extra, url) => read(product({ name, gtin13: '4006381333931', offers: offer(extra) }), '', url);
const BLACK = 'https://shop.example.com/black', GREEN = 'https://shop.example.com/green';
const priceOf = (state, url) => {
  const { lid } = state.listings.find((l) => l.page === url);
  return model.views(state).flatMap(model.allOffers).filter((o) => o.lid === lid).map((o) => o.price);
};

test('a confirmed price goes on the page its sentence came from', () => {
  const state = stateWith(twin('Ridge Black', { price: 999 }, BLACK), twin('Ridge Green', { price: 1599, validForMemberTier: 'x' }, GREEN));
  const hint = only(state).hints.find((h) => h.key === 'price');
  model.confirm(state, only(state).id, hint, DAY, tick(), 'DKK');
  assert.deepEqual([priceOf(state, BLACK), priceOf(state, GREEN)], [[999], [1599]]);
  assert.equal(model.cheapestSwap(only(state), '', {}).offer.price, 999);
  model.undoMerge(state);
  assert.deepEqual([priceOf(state, BLACK), priceOf(state, GREEN)], [[999], [1599]]);
});

test('a typed price never covers another listing', () => {
  const state = stateWith(twin('Ridge Black', { price: 999 }, BLACK));
  model.enter(state, only(state).id, { type: 'typed', key: 'price', shop: 'shop.example.com', value: 799, currency: 'DKK', date: DAY }, tick());
  model.addListing(state, twin('Ridge Green', { price: 1599 }, GREEN), DAY);
  assert.deepEqual([priceOf(state, BLACK), priceOf(state, GREEN)], [[799], [1599]]);
  assert.equal(model.shopOffers(only(state)).length, 2);
  assert.equal(model.enter(state, only(state).id, { type: 'typed', key: 'price', shop: 'shop.example.com', value: 1, currency: 'DKK', date: DAY }, tick()), null, 'with two listings, a price needs one of them');
});

test('delivery confirmed on one page is only a suggestion for its sibling', () => {
  const state = stateWith(twin('Ridge Black', {}, BLACK), twin('Ridge Green', {}, GREEN));
  const [black, green] = only(state).listings;
  model.enter(state, only(state).id, { type: 'typed', lid: black.lid, key: 'delivery', shop: black.shop, value: 39, date: DAY }, tick());
  const p = only(state);
  assert.equal(model.termOf(p, green, 'delivery'), null);
  assert.deepEqual(model.sameShop([p], p, green, 'delivery').map((h) => [h.value, h.lid]), [[39, green.lid]]);
});

test('each pasted text is its own source, even with the same address', () => {
  const paste = (text) => fromText(text, { name: 'Pant', url: BLACK, date: DAY });
  assert.equal(stateWith(paste('500 kr'), paste('450 kr')).listings.length, 2);
});

test('an import never changes the pair you have; it offers the file’s', () => {
  const file = model.emptyState();
  file.size = '50';
  const data = model.exportComparison(file, { owned: { refund: 800, facts: {} }, includeOwned: true });
  const mine = { owned: { refund: 950, facts: {} }, size: '' };
  const state = model.emptyState();
  const next = model.importComparison(state, data, DAY);
  const { pair, ask } = model.importPair(mine, next);
  assert.deepEqual([state.size, pair.owned.refund, pair.size, ask.owned.refund, ask.size], ['', 950, '', 800, '50']);
  assert.equal(model.importPair({ owned: null, size: '' }, next).pair.size, '50', 'with no pair, the file’s is used');
});

test('a table in a card about other trousers is not this product’s fact', () => {
  const rows = '<table><tr><td>Weight</td><td>99 g</td></tr></table>';
  for (const body of [
    `<h2>Specifications</h2><div><p>Other trousers</p>${rows}</div>`,
    `<h2>Specifications</h2><div class="product-card">${rows}</div>`,
    `<h2>Specifications</h2><a href="/other">${rows}</a>`,
    `<h2>Specifications</h2><div aria-label="Andre bukser">${rows}</div>`,
    `<h2>Specifications</h2><table><caption>Trail Short</caption><tr><td>Weight</td><td>99 g</td></tr></table>`,
  ]) assert.equal(read(product(), body).facts.weight, undefined, body);
});
