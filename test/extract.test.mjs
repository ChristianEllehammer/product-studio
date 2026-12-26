import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromHtml, fromText, termsFromHtml, specRows } from '../server/extract.mjs';

// Every shop, brand, product and number here is made up.
const page = (data, body = '') => `<html><head><script type="application/ld+json">${JSON.stringify(data)}</script></head><body>${body}</body></html>`;
const group = {
  '@type': 'ProductGroup', name: 'Northpeak Ridge Trousers', brand: { name: 'Northpeak' }, description: 'Regular fit trousers. Vandsøjle: 10 000 mm. 4-way stretch.',
  weight: { value: '480 g' },
  hasVariant: [
    { '@type': 'Product', size: '48', color: 'Moss', gtin13: '4006381333931', offers: { price: 900, priceCurrency: 'DKK', availability: 'https://schema.org/InStock' } },
    { '@type': 'Product', size: '50', color: 'Moss', gtin13: '12345', offers: { price: '1100.00', priceCurrency: 'DKK', availability: 'https://schema.org/OutOfStock' } },
  ],
};

test('structured data gives variants and offers, each fact with shop and date', () => {
  const p = fromHtml(page(group, '<p>Fri fragt over 500 kr. 60 dages returret.</p>'), 'https://www.shop.example.com/ridge', '2026-01-02');
  assert.equal(p.name, 'Ridge Trousers');
  assert.equal(p.brand, 'Northpeak');
  assert.deepEqual(p.variants.map((v) => [v.size, v.gtin]), [['48', '4006381333931'], ['50', null]]);
  assert.deepEqual(p.offers.map((o) => [o.price, o.availability, o.shop, o.date]), [[900, 'in stock', 'shop.example.com', '2026-01-02'], [1100, 'out of stock', 'shop.example.com', '2026-01-02']]);
  assert.equal(p.facts.weight[0].value, '480 g');
  assert.equal(p.facts.weight[0].url, 'https://www.shop.example.com/ridge');
  // Running text gives sentences to check, never facts or terms.
  assert.deepEqual([Object.keys(p.facts), p.terms], [['weight'], []]);
  assert.deepEqual(p.hints.map((h) => [h.key, h.value, h.over]), [['waterproof', '10 000 mm', undefined], ['stretch', '4-way stretch', undefined], ['fit', 'Regular fit', undefined], ['returnWindow', '60 days', undefined], ['delivery', 0, 500]]);
});

test('no description or picture is kept', () => {
  const p = fromHtml(page({ ...group, description: 'A long marketing story about the mountains.', image: 'https://img.example.com/a.jpg' }), 'https://shop.example.com/x', '2026-01-02');
  assert.doesNotMatch(JSON.stringify(p), /marketing story|a\.jpg/);
});

test('text outside the specification section and reviews is not read for product hints', () => {
  const p = fromHtml(page({ '@type': 'Product', name: 'Plain Trousers' }, '<nav>Waterproof jackets, 100% cotton</nav><h2>Specifications</h2><p>100% nylon</p><h3>Verified buyer</h3><p>Weight: 900 g and 2 pockets</p>'), 'https://shop.example.com/x', '2026-01-02');
  assert.deepEqual(p.hints.map((h) => [h.key, h.value]), [['material', '100% nylon']]);
  assert.deepEqual(p.facts, {});
});

test('rows in the product’s own specification table are facts, shown as written', () => {
  const read = (body) => fromHtml(page({ '@type': 'Product', name: 'Plain Trousers' }, body), 'https://shop.example.com/x', '2026-01-02');
  const facts = (body) => Object.fromEntries(Object.entries(read(body).facts).map(([k, v]) => [k, v[0].value]));
  assert.deepEqual(facts('<h2>Specifications</h2><table><tr><th>Weight</th><td>480 g</td></tr><tr><td>Vandtæt:</td><td>Nej</td></tr><tr><th>Waterproof</th><th>Breathable</th></tr><tr><td>Pockets</td><td>5</td><td>2</td></tr></table>'), { weight: '480 g', waterproof: 'Nej' });
  assert.deepEqual(facts('<h2>Specifikationer</h2><dl><dt>Materiale 1</dt><dd>100% nylon</dd><dt>Materiale 2</dt><dd>100% polyester</dd></dl>'), { material: 'Materiale 1: 100% nylon · Materiale 2: 100% polyester' });
  assert.deepEqual(facts('<h2>Specifikationer</h2><div role="table"><div role="row"><div role="rowheader">Pasform</div><div role="cell"><span>Regular</span></div></div></div>'), { fit: 'Regular' });
  assert.deepEqual(specRows('<h2>Specifications</h2><table>' + '<tr><td>a'.repeat(5000)), []);
});

test('shop terms in the offer data are facts, for Denmark and when the offers agree', () => {
  const offers = (value, country = 'DK') => ({ price: 900, priceCurrency: 'DKK', availability: 'https://schema.org/InStock', shippingDetails: { shippingRate: { value, currency: 'DKK' }, shippingDestination: { addressCountry: country } }, hasMerchantReturnPolicy: { applicableCountry: country, merchantReturnDays: 365, returnFees: 'https://schema.org/FreeReturn' } });
  const read = (list) => fromHtml(page({ '@type': 'Product', name: 'Pant', offers: list }), 'https://shop.example.com/x', '2026-01-02').terms.map((t) => [t.key, t.value]);
  assert.deepEqual(read([offers(25)]), [['delivery', 25], ['returnWindow', '365 days'], ['returnCost', 0]]);
  assert.deepEqual(read([offers(25), offers(39)]), [['returnWindow', '365 days'], ['returnCost', 0]]);
  assert.deepEqual(read([offers(25, 'SE')]), []);
});

test('a page without structured data is refused with a way forward', () => {
  assert.throws(() => fromHtml('<h1>Trousers 500 kr</h1>', 'https://shop.example.com/x', '2026-01-02'), /Paste text/);
});

test('pasted text sets nothing by itself: the price is a choice', () => {
  const p = fromText('Material: 100% nylon. Weight: 300 g. Price 1.299,- ', { name: 'Trail Pant', shop: 'Cabin Shop', date: '2026-01-02' });
  assert.deepEqual([p.offers, p.terms, p.facts], [[], [], {}]);
  assert.deepEqual(p.hints.filter((h) => h.key === 'price').map((h) => [h.value, h.currency, h.shop]), [[1299, null, 'Cabin Shop']]);
  assert.equal(p.hints.find((h) => h.key === 'material').value, '100% nylon');
  assert.throws(() => fromText('anything', { date: '2026-01-02' }), /name/);
});

test('terms from a shop returns page are sentences to check', () => {
  const hints = termsFromHtml('<p>30 days returns.</p><p>Free returns for everyone.</p>', 'https://shop.example.com/returns', '2026-01-02');
  assert.deepEqual(hints.map((t) => [t.key, t.value, t.url]), [['returnWindow', '30 days', 'https://shop.example.com/returns'], ['returnCost', null, 'https://shop.example.com/returns']]);
  assert.throws(() => termsFromHtml('<p>Hello</p>', 'https://shop.example.com/r', '2026-01-02'), /Nothing about/);
});

test('broken or hostile structured data does not crash', () => {
  assert.throws(() => fromHtml('<script type="application/ld+json">{oops</script>', 'https://shop.example.com/x', '2026-01-02'), /structured/);
  const p = fromHtml(page({ '@graph': [{ '@type': 'Product', name: '<img src=x>', offers: { price: -5 }, hasVariant: null }] }), 'https://shop.example.com/x', '2026-01-02');
  assert.equal(p.offers.length, 0);
});
