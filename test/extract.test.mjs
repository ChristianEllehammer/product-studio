import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromHtml, fromText, termsFromHtml, RULES, TERM_RULES } from '../server/extract.mjs';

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
  assert.equal(p.facts.waterproof[0].value, '10 000 mm water column');
  assert.equal(p.facts.waterproof[0].url, 'https://www.shop.example.com/ridge');
  assert.equal(p.facts.material, undefined);
  assert.equal(p.facts.pockets, undefined);
  assert.deepEqual(p.terms.map((t) => [t.key, t.value, t.over]), [['returnWindow', '60 days', undefined], ['delivery', 0, 500]]);
});

test('no description or picture is kept', () => {
  const p = fromHtml(page({ ...group, description: 'A long marketing story about the mountains.', image: 'https://img.example.com/a.jpg' }), 'https://shop.example.com/x', '2026-01-02');
  assert.doesNotMatch(JSON.stringify(p), /marketing story|a\.jpg/);
});

test('text outside the specification section and reviews is not read as product facts', () => {
  const p = fromHtml(page({ '@type': 'Product', name: 'Plain Trousers' }, '<nav>Waterproof jackets, 100% cotton</nav><h2>Specifications</h2><p>100% nylon</p><h3>Verified buyer</h3><p>Weight: 900 g and 2 pockets</p>'), 'https://shop.example.com/x', '2026-01-02');
  assert.equal(p.facts.material[0].value, '100% nylon');
  assert.equal(p.facts.weight, undefined);
  assert.equal(p.facts.pockets, undefined);
  assert.equal(p.facts.waterproof, undefined);
});

test('claims are not upgraded', () => {
  assert.equal(RULES.waterproof('Ikke vandtæt.'), null);
  assert.equal(RULES.waterproof('Two pockets with waterproof zip'), null);
  assert.equal(RULES.waterproof('PFC-free DWR finish').value, 'Water-repellent, not rated waterproof');
  assert.equal(RULES.waterproof('Vandtæt membran').value, 'Called waterproof, no rating');
  assert.equal(RULES.weight('Weight of the backpack'), null);
  assert.equal(RULES.pockets('pockets on the thighs'), null);
  assert.equal(TERM_RULES.returnCost('Returns are possible'), null);
  assert.equal(TERM_RULES.returnCost('Returfragt 39 kr.').value, 39);
  assert.equal(RULES.material('65 % polyester, 35 % bomuld. 65% polyester og 35% bomuld').value, '65% polyester, 35% bomuld');
});

test('a page without structured data is refused with a way forward', () => {
  assert.throws(() => fromHtml('<h1>Trousers 500 kr</h1>', 'https://shop.example.com/x', '2026-01-02'), /Paste text/);
});

test('pasted text: facts and a single price; two prices give no price', () => {
  const one = fromText('Material: 100% nylon. Weight: 300 g. Price 1.299,- ', { name: 'Trail Pant', shop: 'Cabin Shop', date: '2026-01-02' });
  assert.equal(one.offers[0].price, 1299);
  assert.equal(one.offers[0].shop, 'Cabin Shop');
  assert.equal(one.facts.material[0].via, 'pasted text');
  assert.equal(fromText('Before 900 kr, now 700 kr', { name: 'Trail Pant', date: '2026-01-02' }).offers.length, 0);
  assert.throws(() => fromText('anything', { date: '2026-01-02' }), /name/);
});

test('terms can be read from a shop returns page', () => {
  const terms = termsFromHtml('<p>30 days returns. Free returns.</p>', 'https://shop.example.com/returns', '2026-01-02');
  assert.deepEqual(terms.map((t) => [t.key, t.value, t.url]), [['returnWindow', '30 days', 'https://shop.example.com/returns'], ['returnCost', 0, 'https://shop.example.com/returns']]);
  assert.throws(() => termsFromHtml('<p>Hello</p>', 'https://shop.example.com/r', '2026-01-02'), /No return/);
});

test('broken or hostile structured data does not crash', () => {
  assert.throws(() => fromHtml('<script type="application/ld+json">{oops</script>', 'https://shop.example.com/x', '2026-01-02'), /structured/);
  const p = fromHtml(page({ '@graph': [{ '@type': 'Product', name: '<img src=x>', offers: { price: -5 }, hasVariant: null }] }), 'https://shop.example.com/x', '2026-01-02');
  assert.equal(p.offers.length, 0);
});
