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
export const emptyProduct = (name, brand) => ({ id: crypto.randomUUID(), name, brand: brand ?? null, mpn: null, variants: [], offers: [], facts: {}, terms: [], hints: [], matches: [] });
export const CURRENCIES = ['DKK', 'SEK', 'NOK', 'EUR', 'USD', 'GBP'];
const TERM_KEYS = new Set(TERMS.map(([k]) => k));

const norm = (s) => (s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9æø ]+/g, ' ').replace(/\s+/g, ' ').trim();
const GENDERS = { men: ['men', 'mens', 'herre', 'herrer', 'herrebukser', 'm', 'ms'], women: ['women', 'womens', 'dame', 'damer', 'damebukser', 'kvinder', 'w', 'ws'] };
const genderOf = (p) => {
  const found = norm(p.name.replace(/[’']/g, '')).split(' ');
  return Object.keys(GENDERS).find((g) => found.some((w) => GENDERS[g].includes(w))) ?? null;
};
const FILLER = new Set([...GENDERS.men, ...GENDERS.women, 'bukser', 'pant', 'pants', 'trousers', 'trouser', 'm', 'ms']);
const words = (p) => new Set(norm(p.name).split(' ').filter((w) => w && !FILLER.has(w) && !norm(p.brand).split(' ').includes(w)));

export function matchProducts(a, b) {
  const mine = new Set(a.variants.filter((v) => validGtin(v.gtin)).map((v) => gtinKey(v.gtin)));
  if (b.variants.some((v) => validGtin(v.gtin) && mine.has(gtinKey(v.gtin)))) return 'exact';
  const brands = a.brand && b.brand && norm(a.brand) === norm(b.brand);
  if (a.brand && b.brand && !brands) return 'none';
  // A part number is often shared by the men's and women's model.
  const men = genderOf(a), other = genderOf(b);
  if (men && other && men !== other) return 'none';
  const mpn = (p) => (p.mpn ?? '').replace(/\s+/g, '').toLowerCase();
  if (brands && mpn(a) && mpn(a) === mpn(b)) return 'exact';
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

// Stable text for comparing two records whatever order their fields are in.
const canon = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x));
const hintKey = (h) => canon([h.key, h.shop, h.url, h.sentence, h.value, h.over ?? null, h.currency ?? null]);
// The same shop sentence, on whichever of the shop's pages it was read.
const termWords = (h) => canon([h.key, h.shop, h.sentence, h.value, h.over ?? null]);
const union = (a, b, key = canon) => {
  const seen = new Map(a.map((x) => [key(x), x]));
  for (const x of b) if (!seen.has(key(x)) || (x.confirmed && !seen.get(key(x)).confirmed)) seen.set(key(x), x);
  return [...seen.values()].map((x) => structuredClone(x));
};

// A merge keeps every offer, fact, term and hint, each with its own source.
export function mergeProducts(into, from, date = null) {
  const out = structuredClone(into);
  const match = { ...describeMatch(into, from), date };
  out.matches = [...out.matches, ...from.matches].filter((x) => x.note !== match.note);
  // A second import of the same page is not a match between two listings.
  if (!from.offers.length || from.offers.some((o) => o.url === null || !into.offers.some((i) => i.url === o.url && i.shop === o.shop))) out.matches.push(match);
  out.brand ??= from.brand;
  out.mpn ??= from.mpn;
  out.variants = union(out.variants, from.variants, (v) => v.key);
  out.offers = union(out.offers, from.offers);
  out.terms = union(out.terms, from.terms);
  out.hints = union(out.hints, from.hints, hintKey);
  for (const [key] of FACTS) {
    const list = union(out.facts[key] ?? [], from.facts[key] ?? [], (o) => canon([o.shop, o.url, o.value, o.via]));
    if (list.length) out.facts[key] = list;
  }
  return out;
}

// The addresses a record was itself read from. Shop terms it only inherited do not count.
const pagesOf = (p) => new Set([...p.offers, ...Object.values(p.facts).flat(), ...p.hints.filter((h) => !TERM_KEYS.has(h.key))].map((o) => o.url).filter(Boolean));

// Reading a page again replaces what it said before; what you typed or confirmed stays.
function refresh(old, incoming) {
  const pages = pagesOf(incoming);
  const stays = (o) => !pages.has(o.url) || o.via === 'entered by you';
  const confirmed = new Map(old.hints.filter((h) => h.confirmed).map((h) => [hintKey(h), h.confirmed]));
  const out = structuredClone(old);
  out.offers = out.offers.filter(stays);
  out.terms = out.terms.filter(stays);
  out.hints = out.hints.filter(stays);
  for (const [key, list] of Object.entries(out.facts)) out.facts[key] = list.filter(stays);
  const merged = mergeProducts(out, incoming);
  merged.matches = old.matches;
  merged.hints = merged.hints.map((h) => (confirmed.has(hintKey(h)) ? { ...h, confirmed: confirmed.get(hintKey(h)) } : h));
  return merged;
}

// Return and delivery terms belong to the shop: what is read or entered once covers all it sells here.
const sellsAt = (p, shop) => [...p.offers, ...p.hints.filter((h) => h.key === 'price')].some((o) => o.shop === shop);
export function addShopTerms(products, shop, terms) {
  for (const p of products) {
    if (!sellsAt(p, shop)) continue;
    const same = (a, b) => a.shop === b.shop && a.key === b.key && a.url === b.url && a.via === b.via;
    // Structured data stays first, so another source is shown beside it rather than over it.
    p.terms = [...p.terms.filter((t) => !terms.some((n) => same(t, n))), ...terms.map((t) => ({ ...t }))];
  }
}
export function addShopHints(products, shop, hints) {
  for (const p of products) if (sellsAt(p, shop)) p.hints = union(p.hints, hints, termWords);
}

// Confirm one hint (date) or take the confirmation back (date null). A shop's sentence about its
// terms is confirmed wherever it appears; a price or a term has one confirmed choice per source.
export function confirmHint(products, productId, hintId, date, currency = null) {
  const hint = products.find((p) => p.id === productId)?.hints.find((h) => h.id === hintId);
  if (!hint || hint.value === null) return false;
  const chosen = hint.currency ?? currency;
  if (date && hint.key === 'price' && !CURRENCIES.includes(chosen)) return false;
  const words = TERM_KEYS.has(hint.key) ? termWords : hintKey;
  const wanted = words(hint), slot = canon([hint.key, hint.shop, hint.url]);
  const single = hint.key === 'price' || TERM_KEYS.has(hint.key);
  for (const p of products) {
    if (p.id !== productId && !TERM_KEYS.has(hint.key)) continue;
    if (!p.hints.some((h) => words(h) === wanted)) continue;
    p.hints = p.hints.map((h) => {
      if (words(h) === wanted) return { ...h, confirmed: date ? { by: 'you', date, ...(h.key === 'price' ? { currency: chosen } : {}) } : null };
      return date && single && canon([h.key, h.shop, h.url]) === slot ? { ...h, confirmed: null } : h;
    });
  }
  return true;
}

// Offers that count: from structured data, and prices you have picked or typed.
export const allOffers = (p) => [...p.offers, ...p.hints.filter((h) => h.key === 'price' && h.confirmed).map((h) => ({ shop: h.shop, url: h.url, date: h.date, variant: '', price: h.value, currency: h.confirmed.currency, availability: null, hint: h.id }))];
export const shops = (p) => [...new Set([...p.offers, ...p.terms, ...p.hints.filter((h) => h.key === 'price' || TERM_KEYS.has(h.key)), ...Object.values(p.facts).flat()].map((o) => o.shop))];

const confirmedAs = (h) => ({ value: h.value, ...(h.over ? { over: h.over } : {}), shop: h.shop, url: h.url, date: h.date, via: 'confirmed by you', found: h.sentence, confirmed: h.confirmed, hint: h.id });
// Unconfirmed hints are never among these: they show beside the facts, not as facts.
const pick = (list) => list.find((o) => o.via === 'entered by you') ?? list.find((o) => o.via === 'confirmed by you') ?? list[0] ?? null;
export function factOf(p, key) {
  const confirmed = p.hints.filter((h) => h.key === key && h.confirmed).map(confirmedAs);
  // Materials and pockets come in parts: the sentences you confirm add up to one answer.
  if ((key === 'material' || key === 'pockets') && confirmed.length > 1) confirmed.splice(0, confirmed.length, { ...confirmed[0], value: [...new Set(confirmed.map((o) => o.value))].join(' · ') });
  const list = [...(p.facts[key] ?? []), ...confirmed];
  return { best: pick(list), all: list, differs: new Set(list.map((o) => o.value)).size > 1 };
}
export function termOf(p, shop, key) {
  return pick([...p.terms.filter((t) => t.shop === shop && t.key === key), ...p.hints.filter((h) => h.shop === shop && h.key === key && h.confirmed).map(confirmedAs)]);
}
// Sentences still waiting for your decision. For a shop's terms give the shop too.
export const openHints = (p, key, shop) => p.hints.filter((h) => h.key === key && !h.confirmed && (!shop || h.shop === shop));

// Free delivery "over N" applies only to prices above N; otherwise the cost is unknown.
export function deliveryFor(p, shop, price) {
  const term = termOf(p, shop, 'delivery');
  return !term || (term.over && price <= term.over) ? null : term.value;
}

export const sizesOf = (p) => [...new Set(p.variants.map((v) => v.size).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'da', { numeric: true }));

// One line per shop and currency: the price range of the offers that fit the chosen size.
export function shopOffers(p, size = '') {
  const variants = new Map(p.variants.map((v) => [v.key, v]));
  const byShop = new Map();
  for (const offer of allOffers(p)) {
    const variant = variants.get(offer.variant);
    if (size && variant?.size && variant.size.toLowerCase() !== size.trim().toLowerCase()) continue;
    const group = `${offer.shop}\n${offer.currency}`;
    if (!byShop.has(group)) byShop.set(group, []);
    byShop.get(group).push({ ...offer, size: variant?.size ?? null });
  }
  return [...byShop.values()].map((list) => {
    const inStock = list.filter((o) => o.availability !== 'out of stock');
    const use = inStock.length ? inStock : list;
    const cheapest = use.reduce((a, b) => (b.price < a.price ? b : a));
    return {
      shop: cheapest.shop, url: cheapest.url, date: cheapest.date, currency: cheapest.currency, hint: cheapest.hint,
      price: cheapest.price, max: Math.max(...use.map((o) => o.price)),
      stock: inStock.length ? (inStock.some((o) => o.availability === 'in stock') ? 'in stock' : 'stock unknown') : 'out of stock',
      sizeConfirmed: !size || list.some((o) => o.size),
    };
  }).sort((a, b) => (a.stock === 'out of stock') - (b.stock === 'out of stock') || a.price - b.price);
}

// What swapping costs: new price + delivery + sending the old pair back - the money you get back.
// An unknown part is never counted as zero; the total then says which part is missing and why.
export function replacementCost(offer, { delivery, owned, toConfirm = false }) {
  if (!offer || offer.currency !== 'DKK') return null;
  const parts = [
    { key: 'price', label: 'New pair', amount: offer.price },
    { key: 'delivery', label: 'Delivery', amount: delivery ?? null, why: toConfirm ? 'to confirm' : 'unknown' },
    { key: 'returnCost', label: 'Send old pair back', amount: owned?.returnCost ?? null, why: 'not entered' },
    { key: 'refund', label: 'Refund for old pair', amount: owned?.refund == null ? null : -owned.refund, why: 'not entered' },
  ];
  return { parts, total: parts.reduce((sum, p) => sum + (p.amount ?? 0), 0), missing: parts.filter((p) => p.amount === null).map((p) => `${p.label.toLowerCase()} (${p.why})`) };
}

export function cheapestSwap(p, size, owned) {
  const options = shopOffers(p, size).map((offer) => ({ offer, cost: replacementCost(offer, { delivery: deliveryFor(p, offer.shop, offer.price), owned, toConfirm: !termOf(p, offer.shop, 'delivery') && openHints(p, 'delivery', offer.shop).length > 0 }) })).filter((o) => o.cost);
  return options.sort(compareSwaps)[0] ?? null;
}

// Buyable first, then complete totals: a total with unknown parts is not comparable with a whole one.
export function compareSwaps(a, b) {
  const tier = (o) => (!o ? 4 : (o.offer.stock === 'out of stock' ? 2 : 0) + (o.cost.missing.length ? 1 : 0));
  return tier(a) - tier(b) || (a?.cost.total ?? 0) - (b?.cost.total ?? 0);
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
  const ids = new Set();
  out.hints = list(p.hints, 200).map((h) => {
    const key = [...FACTS, ...TERMS, ['price']].find(([k]) => k === h.key)?.[0];
    const value = h.value === null ? null : typeof h.value === 'number' ? amount(h.value) : text(h.value, 300);
    if (!key || !text(h.sentence) || (h.value !== null && value === null)) return null;
    let id = text(h.id, 60) ?? crypto.randomUUID();
    if (ids.has(id)) id = crypto.randomUUID();
    ids.add(id);
    const currency = CURRENCIES.includes(h.currency) ? h.currency : null;
    const c = h.confirmed && value !== null && /^\d{4}-\d{2}-\d{2}$/.test(h.confirmed.date) ? h.confirmed : null;
    const chosen = currency ?? (CURRENCIES.includes(c?.currency) ? c.currency : null);
    const valid = c && (key === 'price' ? typeof value === 'number' && chosen : key === 'returnWindow' || !TERM_KEYS.has(key) || typeof value === 'number');
    return { id, key, sentence: text(h.sentence, 200), value, ...(amount(h.over) ? { over: h.over } : {}), ...(key === 'price' ? { currency } : {}), ...source(h), confirmed: valid ? { by: 'you', date: c.date, ...(key === 'price' ? { currency: chosen } : {}) } : null };
  }).filter(Boolean);
  out.terms = list(p.terms, 60).filter((t) => TERMS.some(([k]) => k === t.key)).map((t) => { const o = observation(t); return o && { key: t.key, ...o, ...(amount(t.over) ? { over: t.over } : {}) }; })
    .filter((t) => t && (t.key === 'returnWindow' || typeof t.value === 'number'));
  return out;
}
export function cleanOwned(o) {
  if (!o || typeof o !== 'object') return null;
  const facts = Object.fromEntries(FACTS.map(([k]) => [k, text(o.facts?.[k], 200)]).filter(([, v]) => v));
  const out = { name: text(o.name, 120), refund: amount(o.refund), returnCost: amount(o.returnCost), facts };
  // An entry with nothing in it is no entry, so importing it cannot blank what you typed.
  return out.name || out.refund !== null || out.returnCost !== null || Object.keys(facts).length ? out : null;
}

// Two records never share an id: removing or merging one must not touch the other.
export function uniqueIds(products) {
  const seen = new Set();
  return products.map((p) => {
    const out = seen.has(p.id) ? { ...p, id: crypto.randomUUID() } : p;
    seen.add(out.id);
    return out;
  });
}

const content = ({ id, hints, ...rest }) => canon({ ...rest, hints: hints.map(({ id: own, confirmed, ...h }) => h) });

export function addProduct(products, incoming, date) {
  if (products.some((p) => content(p) === content(incoming))) return { products, message: `${incoming.name} is already here.` };
  const at = products.findIndex((p) => matchProducts(p, incoming) === 'exact');
  if (at >= 0) {
    const old = products[at];
    if ([...pagesOf(incoming)].some((url) => pagesOf(old).has(url))) {
      const fresh = refresh(old, incoming);
      return { products: products.map((p, i) => (i === at ? fresh : p)), message: `${fresh.name}: read again.` };
    }
    const merged = mergeProducts(old, incoming, date);
    return { products: products.map((p, i) => (i === at ? merged : p)), message: `${merged.name}: same product, now with ${shops(merged).length} shop(s).`, undo: undoFor(old, incoming, merged) };
  }
  // Terms already read or entered for this shop also cover the new product, with their own address.
  const added = structuredClone(incoming);
  if (products.some((p) => p.id === added.id)) added.id = crypto.randomUUID();
  for (const p of products) {
    for (const t of p.terms) if (sellsAt(added, t.shop)) added.terms = union(added.terms, [t]);
    for (const h of p.hints) if (TERM_KEYS.has(h.key) && sellsAt(added, h.shop)) added.hints = union(added.hints, [h], termWords);
  }
  return { products: [...products, added], message: `Added ${added.name}.` };
}

// An undo holds the two records as they were, and the merged one to tell what you changed since.
function undoFor(first, second, merged) {
  const other = structuredClone(second);
  if (other.id === first.id) other.id = crypto.randomUUID();
  return { originals: [structuredClone(first), other], merged: structuredClone(merged) };
}
export function mergePair(products, firstId, secondId, date) {
  const i = products.findIndex((p) => p.id === firstId);
  const j = products.findIndex((p, n) => n !== i && p.id === secondId);
  if (i < 0 || j < 0) return { products, undo: null };
  const merged = mergeProducts(products[i], products[j], date);
  return { products: products.flatMap((p, n) => (n === j ? [] : [n === i ? merged : p])), undo: undoFor(products[i], products[j], merged) };
}
export const canUndo = (products, undo) => Boolean(undo) && products.some((p) => p.id === undo.merged.id);

// Gives back both records, then carries over what was typed or confirmed since the merge.
export function undoMerge(products, undo) {
  if (!canUndo(products, undo)) return products;
  const now = products.find((p) => p.id === undo.merged.id);
  const originals = structuredClone(undo.originals);
  const confirmed = new Map(now.hints.map((h) => [h.id, h.confirmed]));
  for (const p of originals) p.hints = p.hints.map((h) => (confirmed.has(h.id) ? { ...h, confirmed: confirmed.get(h.id) } : h));
  const home = (o) => originals.find((p) => o.url && pagesOf(p).has(o.url)) ?? originals.find((p) => sellsAt(p, o.shop)) ?? originals[0];
  const added = (mine, before, key = canon) => { const known = new Set(before.map(key)); return mine.filter((o) => !known.has(key(o))); };
  for (const [key] of FACTS) for (const o of added(now.facts[key] ?? [], undo.merged.facts[key] ?? [])) {
    const p = home(o);
    p.facts[key] = [...(p.facts[key] ?? []).filter((x) => x.via !== o.via || o.via !== 'entered by you'), o];
  }
  for (const t of added(now.terms, undo.merged.terms)) {
    const p = home(t);
    p.terms = [...p.terms.filter((x) => !(x.via === 'entered by you' && x.via === t.via && x.key === t.key && x.shop === t.shop)), t];
  }
  for (const h of added(now.hints, undo.merged.hints, (x) => x.id)) home(h).hints.push(h);
  return products.flatMap((p) => (p.id === undo.merged.id ? originals : [p]));
}
export function exportComparison({ products, size, owned }, includeOwned = false) {
  return { format: 'product-studio/comparison', version: 3, size, products, ...(includeOwned && owned ? { owned } : {}) };
}
export function importComparison(data) {
  if (data?.format !== 'product-studio/comparison' || data.version !== 3 || !Array.isArray(data.products)) throw new Error('This is not a Product Studio comparison file.');
  // Ids in a file are not trusted: every imported record gets its own.
  return { products: data.products.slice(0, 40).map(cleanProduct).filter(Boolean).map((p) => ({ ...p, id: crypto.randomUUID() })), size: text(data.size, 30) ?? '', owned: cleanOwned(data.owned) };
}
