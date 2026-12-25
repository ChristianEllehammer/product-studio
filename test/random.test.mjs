// Random sequences of everything a user can do. After every step: nothing you typed or confirmed
// has gone or changed, and no total uses a figure that is neither plain page data nor yours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../public/lib/model.js';
import { fromHtml, fromText } from '../server/extract.mjs';
import { DAY, reload } from './helpers.mjs';

const SEQUENCES = Number(process.env.SEQUENCES) || 2500;
const SEED = Number(process.env.SEED) || Math.floor(Math.random() * 2 ** 31);

// Conditional figures are multiples of 1000 plus 13, so a total that used one can be recognised.
const poison = (n) => n % 1000 === 13;
const SHOPS = ['a.example.com', 'b.example.com'];
const NAMES = ['Ridge Pant', 'Trail Pant', 'Ridge Pant Women'];
const GTINS = ['4006381333931', '7323450915056', null];

function source(seed) {
  let x = seed >>> 0 || 1;
  const next = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 2 ** 32; };
  return { pick: (list) => list[Math.floor(next() * list.length)], chance: (p) => next() < p, int: (n) => Math.floor(next() * n) };
}

// Every page and paste the sequences draw from, read once.
function catalogue(r) {
  const pages = [], pastes = [];
  const condition = [{ validForMemberTier: 'x' }, { eligibleTransactionVolume: 1 }, { doesNotShip: true }, { unknownField: 1 }];
  for (let i = 0; i < 40; i++) {
    const shop = r.pick(SHOPS), name = r.pick(NAMES), gtin = r.pick(GTINS);
    const plainPrice = !r.chance(0.3), plainShipping = !r.chance(0.5);
    const price = plainPrice ? 400 + r.int(5) * 100 : 1013 + r.int(5) * 1000;
    const rate = plainShipping ? r.pick([0, 29, 39]) : 2013 + r.int(3) * 1000;
    const offers = { '@type': 'Offer', price, priceCurrency: 'DKK', availability: 'https://schema.org/InStock', ...(plainPrice ? {} : r.pick([{ validForMemberTier: 'x' }, { availability: 'https://schema.org/Discontinued' }, { priceCurrency: 'SEK' }])) };
    if (r.chance(0.6)) offers.shippingDetails = { shippingRate: { value: rate, currency: 'DKK' }, shippingDestination: { addressCountry: 'DK' }, ...(plainShipping ? {} : r.pick(condition)) };
    const data = { '@type': 'Product', name, brand: 'Northpeak', offers, ...(gtin ? { gtin13: gtin } : {}) };
    pages.push(fromHtml(`<script type="application/ld+json">${JSON.stringify(data)}</script><body><p>Levering koster ${3013 + r.int(3) * 1000} kr</p><p>100% nylon</p>`, `https://${shop}/p${r.int(3)}`, DAY));
    pastes.push(fromText(`Pris ${4013 + r.int(3) * 1000} kr. Fri fragt for medlemmer. 100% polyester`, { name, brand: 'Northpeak', shop: r.chance(0.5) ? shop : '', url: r.chance(0.5) ? `https://${shop}/p${r.int(3)}` : null, date: DAY }));
  }
  return { pages, pastes };
}

const identity = (e) => JSON.stringify([e.type, e.key, e.shop, e.value, e.over ?? null, e.currency ?? null, e.sentence, e.at]);

function check(state, mine, where) {
  const all = model.views(state);
  const seen = new Set(all.flatMap((p) => p.lids));
  for (const [key, wanted] of mine) {
    const found = state.entries.filter((e) => identity(e) === key);
    assert.ok(found.length, `${where}: an entry is gone: ${key}`);
    assert.ok(found.some((e) => (wanted.off ? e.off : !e.off)), `${where}: an entry was withdrawn or came back by itself: ${key}`);
    assert.ok(found.every((e) => seen.has(e.lid)), `${where}: an entry belongs to no product: ${key}`);
  }
  for (const p of all) {
    for (const size of ['', '48']) {
      const swap = model.cheapestSwap(p, size, { refund: 100, returnCost: 0 }, all);
      if (!swap) continue;
      const price = swap.offer.price, delivery = swap.cost.parts[1].amount;
      const own = (key, value) => p.entries.some((e) => e.key === key && e.shop === swap.offer.shop && e.value === value);
      if (poison(price)) assert.ok(own('price', price), `${where}: a total uses a conditional price ${price}`);
      if (swap.offer.entry) assert.ok(own('price', price), where);
      else assert.ok(p.offers.some((o) => o.shop === swap.offer.shop && o.price === price), where);
      if (delivery === null) continue;
      assert.ok(own('delivery', delivery) || (!poison(delivery) && p.terms.some((t) => t.key === 'delivery' && t.shop === swap.offer.shop && t.value === delivery)), `${where}: delivery ${delivery} is neither yours nor plain data for this product`);
    }
  }
}

test(`random sequences keep every entry and use nothing unconfirmed (seed ${SEED}, ${SEQUENCES} sequences)`, { timeout: 600_000 }, () => {
  console.log(`seed ${SEED}, ${SEQUENCES} sequences; repeat with SEED=${SEED}`);
  const r = source(SEED);
  const { pages, pastes } = catalogue(r);
  const counts = {};
  for (let n = 0; n < SEQUENCES; n++) {
    let state = model.emptyState(), clock = 0;
    const files = [], mine = new Map(), trail = [];
    const note = (id) => { const e = state.entries.find((x) => x.id === id); if (e) mine.set(identity(e), { off: false }); };
    for (let step = 0; step < 25; step++) {
      const all = model.views(state), p = all.length ? r.pick(all) : null;
      const op = r.pick(['import', 'import', 'paste', 'type', 'type', 'confirm', 'confirm', 'refresh', 'merge', 'undo', 'withdraw', 'export', 'load', 'reload']);
      trail.push(op);
      counts[op] = (counts[op] ?? 0) + 1;
      if (op === 'import') model.addListing(state, r.pick(pages), DAY);
      else if (op === 'paste') model.addListing(state, r.pick(pastes), DAY);
      else if (op === 'type' && p) {
        const key = r.pick(['price', 'delivery', 'returnCost', 'material', 'fit']), figure = ['price', 'delivery', 'returnCost'].includes(key);
        note(model.enter(state, p.id, { type: 'typed', key, shop: figure ? r.pick([...model.shops(p), 'pasted text']) : 'you', value: figure ? 1 + r.int(900) : r.pick(['Loose', '100% wool']), currency: key === 'price' ? 'DKK' : null, date: DAY }, ++clock));
      } else if (op === 'confirm' && p) {
        const waiting = [...p.hints, ...model.shops(p).flatMap((s) => model.sameShop(all, p, s, 'delivery'))].filter((h) => h.value !== null);
        if (waiting.length) note(model.confirm(state, p.id, r.pick(waiting), DAY, ++clock, 'DKK'));
      } else if (op === 'refresh' && state.listings.length) {
        // The same page again, saying something else now.
        const old = r.pick(state.listings);
        if (old.page) model.addListing(state, { ...r.pick(old.via === 'page' ? pages : pastes), page: old.page }, DAY);
      } else if (op === 'merge' && all.length > 1) {
        const other = r.pick(all.filter((x) => x.id !== p.id));
        model.merge(state, p.id, other.id, DAY);
      } else if (op === 'undo') model.undoMerge(state);
      else if (op === 'withdraw' && state.entries.some((e) => !e.off)) {
        const entry = r.pick(state.entries.filter((e) => !e.off));
        model.withdraw(state, entry.id, ++clock);
        if (mine.has(identity(entry))) mine.set(identity(entry), { off: !state.entries.some((e) => identity(e) === identity(entry) && !e.off) });
      } else if (op === 'export') files.push(JSON.stringify(model.exportComparison(state)));
      else if (op === 'load' && files.length) {
        model.importComparison(state, JSON.parse(r.pick(files)), DAY);
        // An entry you removed with its product comes back only because you imported it.
        for (const e of state.entries) if (!mine.has(identity(e))) mine.set(identity(e), { off: Boolean(e.off) });
      } else if (op === 'reload') state = reload(state);
      check(state, mine, `seed ${SEED}, sequence ${n}, step ${step} (${trail.slice(-5).join(' → ')})`);
    }
  }
  console.log(Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', '));
});
