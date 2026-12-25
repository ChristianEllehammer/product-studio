// Product, variant (size, colour) and shop offer are separate things. Shared by browser, server
// and tests. The identity rule is adapted from shopping-mcp (contract/matching.py, MIT): only a
// valid GTIN, or part number with brand, proves two listings are the same product.

export const FACTS = [
  ['material', 'Material'], ['weight', 'Weight'], ['waterproof', 'Waterproofness'], ['stretch', 'Stretch'],
  ['ventilation', 'Ventilation'], ['pockets', 'Pockets'], ['fit', 'Fit'],
];
export const TERMS = [['returnWindow', 'Return window'], ['returnCost', 'Cost to return'], ['delivery', 'Delivery cost']];

export function validGtin(code) {
  if (!/^(\d{8}|\d{12,14})$/.test(code ?? '')) return false;
  const digits = [...code].map(Number);
  const check = digits.pop();
  const total = digits.reverse().reduce((sum, d, i) => sum + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (total % 10)) % 10 === check;
}
// A 12-digit UPC and its 13-digit form with a leading zero are the same number.
export const gtinKey = (g) => g.padStart(14, '0');
export const variantKey = (v) => (v.gtin ? `g:${gtinKey(v.gtin)}` : `v:${(v.colour ?? '').toLowerCase()}|${(v.size ?? '').toLowerCase()}`);
export const emptyProduct = (name, brand) => ({ id: crypto.randomUUID(), name, brand: brand ?? null, mpn: null, variants: [], offers: [], facts: {}, terms: [], matches: [] });

const norm = (s) => (s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9æø ]+/g, ' ').replace(/\s+/g, ' ').trim();
const FILLER = new Set(['mens', 'men', 'herre', 'herrebukser', 'bukser', 'pant', 'pants', 'trousers', 'trouser', 'm', 'ms']);
const words = (p) => new Set(norm(p.name).split(' ').filter((w) => w && !FILLER.has(w) && !norm(p.brand).split(' ').includes(w)));

export function matchProducts(a, b) {
  const mine = new Set(a.variants.filter((v) => validGtin(v.gtin)).map((v) => gtinKey(v.gtin)));
  if (b.variants.some((v) => validGtin(v.gtin) && mine.has(gtinKey(v.gtin)))) return 'exact';
  const brands = a.brand && b.brand && norm(a.brand) === norm(b.brand);
  const mpn = (p) => (p.mpn ?? '').replace(/\s+/g, '').toLowerCase();
  if (brands && mpn(a) && mpn(a) === mpn(b)) return 'exact';
  if (a.brand && b.brand && !brands) return 'none';
  const x = words(a), y = words(b);
  return x.size && x.size === y.size && [...x].every((w) => y.has(w)) ? 'possible' : 'none';
}

// Why two listings count as one product: the shared number, or what was missing when you decided.
export function describeMatch(a, b) {
  const numbers = (p) => [...new Set(p.variants.filter((v) => validGtin(v.gtin)).map((v) => v.gtin))];
  const mine = new Set(numbers(a).map(gtinKey));
  const shared = numbers(b).filter((g) => mine.has(gtinKey(g)));
  if (shared.length) return { by: 'number', note: `shared product number (GTIN) ${shared[0]}${shared.length > 1 ? ` and ${shared.length - 1} more` : ''}` };
  if (matchProducts(a, b) === 'exact') return { by: 'number', note: `same brand and part number ${a.mpn}` };
  const lists = (p) => {
    const n = numbers(p), shop = shops(p).join(' and ');
    return n.length ? `${shop} lists ${n.length} (${n.slice(0, 2).join(', ')}${n.length > 2 ? ', …' : ''})` : `${shop} gives none`;
  };
  return { by: 'you', note: `no shared product number: ${lists(a)}; ${lists(b)}. Matched on brand and name only` };
}

const same = (a, b, keys) => keys.every((k) => a[k] === b[k]);
export function mergeProducts(into, from, date = null) {
  const out = structuredClone(into);
  const match = { ...describeMatch(into, from), date };
  out.matches = [...out.matches, ...from.matches].filter((x) => x.note !== match.note);
  // A second import of the same page is not a match between two listings.
  if (from.offers.some((o) => !into.offers.some((i) => i.url === o.url && i.shop === o.shop))) out.matches.push(match);
  out.brand ??= from.brand;
  out.mpn ??= from.mpn;
  for (const v of from.variants) if (!out.variants.some((o) => o.key === v.key)) out.variants.push(v);
  // Importing the same page again replaces what it said before. Other pages of that shop stay.
  const page = (o) => o.url ?? o.shop;
  const pages = new Set([...from.offers, ...from.terms, ...Object.values(from.facts).flat()].map(page));
  out.offers = [...out.offers.filter((o) => !pages.has(page(o))), ...from.offers];
  out.terms = [...out.terms.filter((o) => !pages.has(page(o)) || o.via === 'entered by you'), ...from.terms];
  for (const [key] of FACTS) {
    const kept = (out.facts[key] ?? []).filter((o) => !pages.has(page(o)) || o.via === 'entered by you');
    const list = [...kept, ...(from.facts[key] ?? []).filter((n) => !kept.some((o) => same(o, n, ['shop', 'value', 'via'])))];
    if (list.length) out.facts[key] = list;
  }
  return out;
}

// Return and delivery terms belong to the shop: what is read or entered once covers all it sells here.
export function addShopTerms(products, shop, terms) {
  for (const p of products) {
    if (!p.offers.some((o) => o.shop === shop)) continue;
    const same = (a, b) => a.key === b.key && a.url === b.url && a.via === b.via;
    const kept = p.terms.filter((t) => t.shop !== shop || !terms.some((n) => same(t, n)));
    // Page text stays first, so a returns page is shown beside it rather than over it.
    p.terms = [...kept, ...terms.map((t) => ({ ...t }))];
  }
}

export const shops = (p) => [...new Set([...p.offers, ...p.terms, ...Object.values(p.facts).flat()].map((o) => o.shop))];

// The observation to show: what the user entered wins; "differs" says the sources disagree.
export function factOf(p, key) {
  const list = p.facts[key] ?? [];
  const best = list.find((o) => o.via === 'entered by you') ?? list[0] ?? null;
  return { best, all: list, differs: new Set(list.map((o) => o.value)).size > 1 };
}
export function termOf(p, shop, key) {
  const list = p.terms.filter((t) => t.shop === shop && t.key === key);
  return list.find((t) => t.via === 'entered by you') ?? list[0] ?? null;
}

// Free delivery "over N" applies only to prices of at least N; otherwise the cost is unknown.
export function deliveryFor(p, shop, price) {
  const term = termOf(p, shop, 'delivery');
  return !term || (term.over && price < term.over) ? null : term.value;
}

export const sizesOf = (p) => [...new Set(p.variants.map((v) => v.size).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'da', { numeric: true }));

// One line per shop: the price range of the offers that fit the chosen size.
export function shopOffers(p, size = '') {
  const variants = new Map(p.variants.map((v) => [v.key, v]));
  const byShop = new Map();
  for (const offer of p.offers) {
    const variant = variants.get(offer.variant);
    if (size && variant?.size && variant.size.toLowerCase() !== size.trim().toLowerCase()) continue;
    if (!byShop.has(offer.shop)) byShop.set(offer.shop, []);
    byShop.get(offer.shop).push({ ...offer, size: variant?.size ?? null });
  }
  return [...byShop].map(([shop, list]) => {
    const inStock = list.filter((o) => o.availability !== 'out of stock');
    const use = inStock.length ? inStock : list;
    const cheapest = use.reduce((a, b) => (b.price < a.price ? b : a));
    return {
      shop, url: cheapest.url, date: cheapest.date, currency: cheapest.currency,
      price: cheapest.price, max: Math.max(...use.map((o) => o.price)),
      stock: inStock.length ? (inStock.some((o) => o.availability === 'in stock') ? 'in stock' : 'stock unknown') : 'out of stock',
      sizeConfirmed: !size || list.some((o) => o.size),
    };
  }).sort((a, b) => (a.stock === 'out of stock') - (b.stock === 'out of stock') || a.price - b.price);
}

// What swapping costs: new price + delivery + sending the old pair back - the money you get back.
// An unknown part is never counted as zero; the total is then marked as incomplete.
export function replacementCost(offer, { delivery, owned }) {
  if (!offer || offer.currency !== 'DKK') return null;
  const parts = [
    { key: 'price', label: 'New pair', amount: offer.price },
    { key: 'delivery', label: 'Delivery', amount: delivery ?? null },
    { key: 'returnCost', label: 'Send old pair back', amount: owned?.returnCost ?? null },
    { key: 'refund', label: 'Refund for old pair', amount: owned?.refund == null ? null : -owned.refund },
  ];
  return { parts, total: parts.reduce((sum, p) => sum + (p.amount ?? 0), 0), missing: parts.filter((p) => p.amount === null).map((p) => p.label.toLowerCase()) };
}

export function cheapestSwap(p, size, owned) {
  const options = shopOffers(p, size).map((offer) => ({ offer, cost: replacementCost(offer, { delivery: deliveryFor(p, offer.shop, offer.price), owned }) })).filter((o) => o.cost);
  const stocked = options.filter((o) => o.offer.stock !== 'out of stock');
  return (stocked.length ? stocked : options).sort((a, b) => a.cost.total - b.cost.total)[0] ?? null;
}

// Imported files are untrusted: rebuild every object field by field.
const text = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.slice(0, max) : null);
const amount = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1_000_000 ? v : null);
export const safeUrl = (v) => { try { const u = new URL(v); return u.protocol === 'https:' && !u.username ? u.href : null; } catch { return null; } };
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max).filter((x) => x && typeof x === 'object') : []);
const source = (o) => ({ shop: text(o.shop, 80) ?? 'unknown shop', url: safeUrl(o.url), date: /^\d{4}-\d{2}-\d{2}$/.test(o.date) ? o.date : null });
const observation = (o) => {
  const value = typeof o.value === 'number' ? amount(o.value) : text(o.value, 300);
  return value === null ? null : { value, found: text(o.found, 80), via: text(o.via, 40), ...source(o) };
};

export function cleanProduct(p) {
  if (!p || typeof p !== 'object' || !text(p.name)) return null;
  const out = emptyProduct(text(p.name, 160), text(p.brand, 80));
  out.id = text(p.id, 60) ?? out.id;
  out.mpn = text(p.mpn, 60);
  out.variants = list(p.variants, 400).map((v) => {
    const variant = { size: text(v.size, 30), colour: text(v.colour, 60), gtin: validGtin(v.gtin) ? v.gtin : null };
    return { ...variant, key: variantKey(variant) };
  });
  out.offers = list(p.offers, 1200).filter((o) => amount(o.price) !== null).map((o) => ({ ...source(o), variant: text(o.variant, 120), price: o.price, currency: text(o.currency, 3), availability: ['in stock', 'out of stock'].includes(o.availability) ? o.availability : null }));
  for (const [key] of FACTS) {
    const items = list(p.facts?.[key], 12).map(observation).filter(Boolean);
    if (items.length) out.facts[key] = items;
  }
  out.matches = list(p.matches, 12).filter((x) => text(x.note) && ['number', 'you'].includes(x.by)).map((x) => ({ by: x.by, note: text(x.note, 400), date: /^\d{4}-\d{2}-\d{2}$/.test(x.date) ? x.date : null }));
  out.terms = list(p.terms, 60).filter((t) => TERMS.some(([k]) => k === t.key)).map((t) => { const o = observation(t); return o && { key: t.key, ...o, ...(amount(t.over) ? { over: t.over } : {}) }; })
    .filter((t) => t && (t.key === 'returnWindow' || typeof t.value === 'number'));
  return out;
}
export function cleanOwned(o) {
  if (!o || typeof o !== 'object') return null;
  const facts = Object.fromEntries(FACTS.map(([k]) => [k, text(o.facts?.[k], 200)]).filter(([, v]) => v));
  return { name: text(o.name, 120), refund: amount(o.refund), returnCost: amount(o.returnCost), facts };
}
export function exportComparison({ products, size, owned }, includeOwned = false) {
  return { format: 'product-studio/comparison', version: 2, size, products, ...(includeOwned && owned ? { owned } : {}) };
}
export function importComparison(data) {
  if (data?.format !== 'product-studio/comparison' || data.version !== 2 || !Array.isArray(data.products)) throw new Error('This is not a Product Studio comparison file.');
  return { products: data.products.slice(0, 40).map(cleanProduct).filter(Boolean), size: text(data.size, 30) ?? '', owned: cleanOwned(data.owned) };
}
