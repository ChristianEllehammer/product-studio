// Random sequences of everything a user can do. After every step: nothing you typed or confirmed
// has gone or changed, and no total uses a figure that is neither plain page data nor yours.
// A price stays on the listing it was entered for, nothing done to one listing changes what
// another one costs, and an import, merge or undo never changes the pair you have.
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

// The prices shown for each listing, whichever product it is part of.
function prices(state) {
  const lines = model.views(state).flatMap((p) => model.allOffers(p));
  return new Map(state.listings.map((l) => [l.lid, JSON.stringify(lines.filter((o) => o.lid === l.lid).map((o) => o.price).sort())]));
}
const termsOf = (state, lid, key) => state.listings.find((l) => l.lid === lid)?.terms.filter((t) => t.key === key) ?? [];

function check(state, mine, where) {
  const all = model.views(state);
  const seen = new Set(all.flatMap((p) => p.lids));
  for (const [key, wanted] of mine) {
    const found = state.entries.filter((e) => identity(e) === key);
    assert.ok(found.length, `${where}: an entry is gone: ${key}`);
    assert.ok(found.some((e) => (wanted.off ? e.off : !e.off)), `${where}: an entry was withdrawn or came back by itself: ${key}`);
    assert.ok(found.every((e) => seen.has(e.lid)), `${where}: an entry belongs to no product: ${key}`);
    if (wanted.lid) assert.ok(found.every((e) => e.lid === wanted.lid), `${where}: entered on one listing, kept on another: ${key}`);
  }
  for (const p of all) {
    for (const line of model.allOffers(p).filter((o) => o.entry)) {
      assert.equal(line.lid, state.entries.find((e) => e.id === line.entry).lid, `${where}: your price is shown on another listing`);
    }
    for (const size of ['', '48']) {
      const swap = model.cheapestSwap(p, size, { refund: 100, returnCost: 0 }, all);
      if (!swap) continue;
      const { price, lid, entry } = swap.offer, delivery = swap.cost.parts[1].amount;
      const own = (key, value) => p.entries.some((e) => e.key === key && e.lid === lid && e.value === value);
      assert.ok(p.lids.includes(lid), `${where}: the price used belongs to no listing`);
      if (poison(price)) assert.ok(own('price', price), `${where}: a total uses a conditional price ${price}`);
      if (entry) assert.ok(own('price', price), where);
      else assert.ok(p.offers.some((o) => o.lid === lid && o.price === price), where);
      if (delivery === null) continue;
      assert.ok(own('delivery', delivery) || (!poison(delivery) && termsOf(state, lid, 'delivery').some((t) => t.value === delivery)), `${where}: delivery ${delivery} is neither yours nor plain data for this listing`);
    }
  }
}

test(`random sequences keep every entry and use nothing unconfirmed (seed ${SEED}, ${SEQUENCES} sequences)`, { timeout: 600_000 }, () => {
  console.log(`seed ${SEED}, ${SEQUENCES} sequences; repeat with SEED=${SEED}`);
  const r = source(SEED);
  const { pages, pastes } = catalogue(r);
  const counts = {};
  for (let n = 0; n < SEQUENCES; n++) {
    let state = model.emptyState(), clock = 0, owned = null;
    const files = [], mine = new Map(), trail = [];
    const note = (id, lid) => { const e = state.entries.find((x) => x.id === id); if (e) mine.set(identity(e), { off: false, lid }); };
    for (let step = 0; step < 25; step++) {
      const all = model.views(state), p = all.length ? r.pick(all) : null;
      const listing = p && state.listings.find((l) => l.lid === r.pick(p.lids));
      const shop = listing && ([...listing.offers, ...listing.terms, ...listing.hints][0]?.shop ?? 'pasted text');
      const op = r.pick(['import', 'import', 'paste', 'type', 'type', 'confirm', 'confirm', 'refresh', 'merge', 'undo', 'withdraw', 'export', 'load', 'reload', 'pair']);
      const where = `seed ${SEED}, sequence ${n}, step ${step} (${[...trail.slice(-4), op].join(' → ')})`;
      trail.push(op);
      counts[op] = (counts[op] ?? 0) + 1;
      const before = prices(state);
      const pair = JSON.stringify([owned, state.size]), hadPair = Boolean(owned || state.size);
      // The one listing this step is allowed to reprice.
      let touched = null;
      if (op === 'import' || op === 'paste') {
        const page = r.pick(op === 'import' ? pages : pastes);
        touched = state.listings.find((l) => page.page && l.page === page.page && l.via === page.via)?.lid ?? null;
        model.addListing(state, page, DAY);
      } else if (op === 'type' && listing) {
        const key = r.pick(['price', 'price', 'delivery', 'returnCost', 'material', 'fit']), figure = ['price', 'delivery', 'returnCost'].includes(key);
        touched = listing.lid;
        ++clock;
        // Every typed price is different, so it can be followed.
        const value = key === 'price' ? 100_000 + clock : figure ? 1 + r.int(900) : r.pick(['Loose', '100% wool']);
        note(model.enter(state, p.id, { type: 'typed', lid: listing.lid, key, shop: figure ? shop : 'you', value, currency: key === 'price' ? 'DKK' : null, date: DAY }, clock), listing.lid);
      } else if (op === 'confirm' && listing) {
        // A sentence on this listing, or what another listing at the same shop says about delivery.
        const sibling = state.listings.filter((l) => l.lid !== listing.lid).flatMap((l) => l.terms).filter((t) => t.key === 'delivery' && t.shop === shop).map((t) => ({ key: t.key, shop, value: t.value, url: t.url, sentence: 'Same shop said this' }));
        const waiting = [...listing.hints, ...sibling].filter((h) => h.value !== null);
        touched = listing.lid;
        if (waiting.length) note(model.confirm(state, p.id, { ...r.pick(waiting), lid: listing.lid }, DAY, ++clock, 'DKK'), listing.lid);
      } else if (op === 'refresh' && state.listings.length) {
        // The same page again, saying something else now.
        const old = r.pick(state.listings);
        touched = old.lid;
        if (old.page) model.addListing(state, { ...r.pick(old.via === 'page' ? pages : pastes), page: old.page }, DAY);
      } else if (op === 'merge' && all.length > 1) {
        const other = r.pick(all.filter((x) => x.id !== p.id));
        model.merge(state, p.id, other.id, DAY);
      } else if (op === 'undo') model.undoMerge(state);
      else if (op === 'withdraw' && state.entries.some((e) => !e.off)) {
        const entry = r.pick(state.entries.filter((e) => !e.off));
        touched = entry.lid;
        model.withdraw(state, entry.id, ++clock);
        if (mine.has(identity(entry))) mine.get(identity(entry)).off = !state.entries.some((e) => identity(e) === identity(entry) && !e.off);
      } else if (op === 'pair') {
        owned = r.chance(0.3) ? null : { name: null, refund: r.int(900), returnCost: r.chance(0.5) ? 50 : null, facts: {} };
        state.size = r.pick(['', '48', '50']);
      } else if (op === 'export') files.push(JSON.stringify(model.exportComparison(state, { owned, includeOwned: true })));
      else if (op === 'load' && files.length) {
        const next = model.importComparison(state, JSON.parse(r.pick(files)), DAY);
        if (model.importPair) {
          const kept = model.importPair({ owned, size: state.size }, next).pair;
          owned = kept.owned;
          state.size = kept.size;
        } else owned = next.owned ?? owned; // what the app did before importPair
        // An entry you removed with its product comes back only because you imported it.
        for (const e of state.entries) if (!mine.has(identity(e))) mine.set(identity(e), { off: Boolean(e.off) });
      } else if (op === 'reload') state = reload(state);
      if (hadPair && ['load', 'merge', 'undo', 'import', 'paste'].includes(op)) assert.equal(JSON.stringify([owned, state.size]), pair, `${where}: the pair you have changed`);
      const after = prices(state);
      for (const [lid, was] of before) if (lid !== touched) assert.equal(after.get(lid), was, `${where}: the price of another listing changed`);
      check(state, mine, where);
    }
  }
  console.log(Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', '));
});
