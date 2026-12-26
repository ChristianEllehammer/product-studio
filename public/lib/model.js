// Three layers, kept apart so that one can never overwrite another:
//   listings  what each page or pasted text said (replaced when the same page is read again)
//   merges    which listings count as one product (undone without touching the other layers)
//   entries   what you typed or confirmed (only you take these back)
// A product on screen is a view built from the three. Shared by browser, server and tests.
// Product, variant (size, colour) and shop offer are separate things. The identity rule is adapted from shopping-mcp (contract/matching.py, MIT): only a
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
export const emptyProduct = (name, brand) => ({ name, brand: brand ?? null, shop: null, mpn: null, page: null, via: null, variants: [], offers: [], facts: {}, terms: [], hints: [] });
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
    const n = numbers(p), shop = [...new Set(p.listings?.map((l) => l.shop) ?? shops(p))].join(' and ') || 'the other listing';
    return n.length ? `${n.length} from ${shop} (${n.slice(0, 2).join(', ')}${n.length > 2 ? ', …' : ''})` : `none from ${shop}`;
  };
  return { by: 'you', note: `no shared product number: ${lists(a)}; ${lists(b)}. Matched on brand and name only` };
}

// Stable text for comparing two records whatever order their fields are in.
const canon = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x));
const union = (lists, key = canon) => [...new Map(lists.flat().map((x) => [key(x), x])).values()];
// A price or a shop term belongs to the one listing it was read on; a fact belongs to the product.
const ofListing = (key) => key === 'price' || TERM_KEYS.has(key);
const hintWords = (h) => canon([h.key, ofListing(h.key) ? h.lid : null, h.shop, h.sentence, h.next ?? null, h.value, h.over ?? null, h.currency ?? null]);
const FACT_KEYS = new Set(FACTS.map(([k]) => k));
const PARTS = new Set(['material', 'pockets']);

export const emptyState = () => ({ listings: [], merges: [], entries: [], apart: [], size: '' });

// ---------- views ----------

export const shops = (p) => [...new Set([...p.offers, ...p.terms, ...p.hints.filter((h) => ofListing(h.key)), ...Object.values(p.facts).flat()].map((o) => o.shop))];

// Each listing with its shop and a name that tells it apart: the shop and the end of the page
// address, or the pasted text it came from.
function listingsOf(list) {
  const seen = new Map();
  return list.map((l) => {
    const shop = l.shop ?? [...l.offers, ...l.terms, ...l.hints, ...Object.values(l.facts).flat()][0]?.shop ?? (l.page ? new URL(l.page).hostname.replace(/^www\./, '') : 'pasted text');
    const slug = l.via === 'page' && l.page ? new URL(l.page).pathname.split('/').filter(Boolean).pop() : null;
    let name = slug ? `${shop} …/${slug}` : `${shop === 'pasted text' ? shop : `${shop}, pasted text`} “${l.name}”`;
    seen.set(name, (seen.get(name) ?? 0) + 1);
    if (seen.get(name) > 1) name += ` (${seen.get(name)})`;
    return { lid: l.lid, shop, name, url: l.page };
  });
}

function view(state, id, list) {
  const lids = new Set(list.map((l) => l.lid));
  const facts = {};
  for (const [key] of FACTS) {
    const all = union(list.map((l) => l.facts[key] ?? []), (o) => canon([o.shop, o.url, o.value, o.via]));
    if (all.length) facts[key] = all;
  }
  return {
    id, lids: [...lids], name: list[0].name,
    brand: list.find((l) => l.brand)?.brand ?? null, mpn: list.find((l) => l.mpn)?.mpn ?? null,
    variants: union(list.map((l) => l.variants), (v) => v.key),
    listings: listingsOf(list),
    offers: union(list.map((l) => l.offers.map((o) => ({ ...o, lid: l.lid })))), facts,
    terms: union(list.map((l) => l.terms.map((t) => ({ ...t, lid: l.lid })))),
    hints: union(list.map((l) => l.hints.map((h) => ({ ...h, lid: l.lid }))), hintWords),
    entries: state.entries.filter((e) => lids.has(e.lid) && !e.off).sort((a, b) => b.at - a.at),
    matches: union([state.merges.filter((m) => m.moved.some((x) => lids.has(x)))], (m) => m.note),
  };
}
export function views(state) {
  const groups = new Map();
  for (const l of state.listings) (groups.get(l.group) ?? groups.set(l.group, []).get(l.group)).push(l);
  return [...groups].map(([id, list]) => view(state, id, list));
}
export const productById = (state, id) => views(state).find((p) => p.id === id);

// ---------- adding, merging, removing ----------

// A listing's content, without the ids a fresh read would give it anew.
const content = ({ lid, group, read, hints, ...rest }) => canon({ ...rest, hints: hints.map(({ id, date, ...h }) => h) });
// Only a page can be read again. Each pasted text is its own source, whatever address it names.
const samePage = (a, b) => a.via === 'page' && b.via === 'page' && Boolean(a.page) && a.page === b.page;
const newListing = (incoming, date, lid = crypto.randomUUID(), group = crypto.randomUUID()) => ({ ...structuredClone(incoming), lid, group, read: date });

// Listings with a shared product number belong together.
function autoMerge(state, listing, date) {
  const other = views(state).find((p) => p.id !== listing.group && matchProducts(p, listing) === 'exact');
  if (other) merge(state, other.id, listing.group, date);
  return Boolean(other);
}

export function addListing(state, incoming, date) {
  const known = state.listings.find((l) => content(l) === content({ ...incoming, lid: null, group: null }));
  if (known) return `${incoming.name} is already here.`;
  // The same page read again replaces what it said. Your entries and merges are not part of it.
  const at = state.listings.findIndex((l) => samePage(l, incoming));
  if (at >= 0) {
    const { lid, group } = state.listings[at];
    state.listings[at] = newListing(incoming, date, lid, group);
    return `${incoming.name}: read again. What you typed or confirmed is unchanged.`;
  }
  const listing = newListing(incoming, date);
  state.listings.push(listing);
  return autoMerge(state, listing, date) ? `${incoming.name}: same product number, now one product.` : `Added ${incoming.name}.`;
}

export function merge(state, intoId, fromId, date) {
  const into = productById(state, intoId), from = productById(state, fromId);
  if (!into || !from || intoId === fromId) return false;
  state.merges.push({ ...describeMatch(into, from), date, moved: from.lids, from: fromId, into: intoId });
  for (const l of state.listings) if (l.group === fromId) l.group = intoId;
  return true;
}
export const canUndoMerge = (state) => Boolean(state.merges.at(-1)?.moved.every((lid) => state.listings.some((l) => l.lid === lid)));
export function undoMerge(state) {
  if (!canUndoMerge(state)) return false;
  const last = state.merges.pop();
  for (const l of state.listings) if (last.moved.includes(l.lid)) l.group = last.from;
  state.apart.push([last.into, last.from].join('+'));
  return true;
}

// Removing a product is your own decision, so its entries go with it.
export function removeProduct(state, id) {
  const gone = new Set(state.listings.filter((l) => l.group === id).map((l) => l.lid));
  state.listings = state.listings.filter((l) => !gone.has(l.lid));
  state.entries = state.entries.filter((e) => !gone.has(e.lid));
  state.merges = state.merges.filter((m) => !m.moved.some((lid) => gone.has(lid)));
}

// ---------- what you type and confirm ----------

// A price or a shop term goes on the listing you entered it for, never on a shop or a product.
// Without one it is only accepted when the product has a single listing.
export function enter(state, productId, entry, at) {
  const mine = state.listings.filter((l) => l.group === productId);
  const home = mine.find((l) => l.lid === entry.lid) ?? (mine.length === 1 || !ofListing(entry.key) ? mine[0] : undefined);
  const clean = home && cleanEntry({ ...entry, id: crypto.randomUUID(), lid: home.lid, at, off: null });
  if (clean) state.entries.push(clean);
  return clean?.id ?? null;
}
// Confirming copies the sentence into your own layer, so it stays when the page changes.
export function confirm(state, productId, hint, date, at, currency = null) {
  return enter(state, productId, { type: 'confirmed', lid: hint.lid, key: hint.key, shop: hint.shop, value: hint.value, over: hint.over, currency: hint.currency ?? currency, sentence: hint.sentence, next: hint.next, url: hint.url, date }, at);
}
export function withdraw(state, entryId, at) {
  const entry = state.entries.find((e) => e.id === entryId);
  if (entry) entry.off = at;
}

// ---------- what a product says ----------

const fromEntry = (e) => ({ value: e.value, ...(e.over ? { over: e.over } : {}), shop: e.shop, url: e.url, date: e.date, via: e.type === 'typed' ? 'entered by you' : 'confirmed by you', found: e.sentence, ...(e.next ? { next: e.next } : {}), entry: e.id, lid: e.lid });

// Your value wins, then what you confirmed, then the page. Sentences you have not confirmed are
// never here. Confirmed values from different shops stay side by side.
export function factOf(p, key) {
  const mine = p.entries.filter((e) => e.key === key);
  const typed = mine.find((e) => e.type === 'typed');
  const byShop = new Map();
  for (const e of mine.filter((x) => x.type === 'confirmed')) (byShop.get(e.shop) ?? byShop.set(e.shop, []).get(e.shop)).push(e);
  const confirmed = [...byShop.values()].map((list) => (PARTS.has(key) ? { ...fromEntry(list[0]), value: [...new Set(list.map((e) => e.value))].reverse().join(' · ') } : fromEntry(list[0])));
  const all = [...(typed ? [fromEntry(typed)] : []), ...confirmed, ...(p.facts[key] ?? [])];
  return { best: all[0] ?? null, all, confirmed, differs: new Set(all.map((o) => String(o.value).toLowerCase())).size > 1 };
}

// One value per term and listing: your newest replaces your older one and the page's. A page that
// says two things says nothing. `at` is a listing or one of its offers.
export function termOf(p, at, key) {
  const mine = p.entries.filter((e) => e.key === key && e.lid === at.lid && e.shop === at.shop);
  const page = p.terms.filter((t) => t.lid === at.lid && t.shop === at.shop && t.key === key);
  const stated = new Set(page.map((t) => canon([t.value, t.over ?? null]))).size === 1 ? page[0] : null;
  if (!mine.length) return stated;
  const best = fromEntry(mine[0]);
  const older = [...mine.slice(1).map(fromEntry), ...page].find((o) => o.value !== best.value || (o.over ?? 0) !== (best.over ?? 0));
  return { ...best, ...(older ? { replaces: older } : {}) };
}

const takenBy = (p) => new Set(p.entries.map((e) => canon([e.key, ofListing(e.key) ? e.lid : null, e.sentence, e.next ?? null, e.value])));
const untaken = (p, hints) => { const taken = takenBy(p); return hints.filter((h) => !taken.has(canon([h.key, ofListing(h.key) ? h.lid : null, h.sentence, h.next ?? null, h.value]))); };

// Sentences still waiting for your decision, on one listing or on all of them.
export function openHints(p, key, lid) {
  return untaken(p, p.hints.filter((h) => h.key === key && (!lid || h.lid === lid)));
}

// The words you confirmed travel with a suggestion, so their condition is not lost on the way.
const heard = (term) => {
  if (term.via !== 'confirmed by you' || !term.found) return {};
  const words = term.found.startsWith('Same shop said') ? term.next : [term.found, term.next].filter(Boolean).join(' ');
  return words ? { next: words } : {};
};

// What another page at the same shop has for a term: a suggestion here, never a fact.
export function sameShop(all, p, at, key) {
  // Pasted text with no shop name is nobody's shop, so it has no neighbour there.
  if (at.shop === 'pasted text' || termOf(p, at, key)) return [];
  const out = new Map();
  for (const other of all) {
    for (const listing of other.listings) {
      if (listing.lid === at.lid || listing.shop !== at.shop) continue;
      const term = termOf(other, listing, key);
      const source = other.id === p.id ? listing.name : [other.brand, other.name].filter(Boolean).join(' ');
      if (term) out.set(canon([term.value, term.over ?? null]), { key, lid: at.lid, shop: at.shop, value: term.value, ...(term.over ? { over: term.over } : {}), ...heard(term), url: term.url, date: term.date, sentence: `Same shop said this for ${source}`.slice(0, 195) });
    }
  }
  return untaken(p, [...out.values()]);
}

// Free delivery "over N" applies only to prices above N; otherwise the cost is unknown.
export function deliveryFor(p, at, price) {
  const term = termOf(p, at, 'delivery');
  return !term || (term.over && price <= term.over) ? null : term.value;
}

export const sizesOf = (p) => [...new Set(p.variants.map((v) => v.size).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'da', { numeric: true }));

// Each listing's page offers, except where you have given a price for that listing: your typed
// price, else the one you confirmed. It never touches another listing's price.
export function allOffers(p) {
  const mine = new Map();
  for (const e of p.entries.filter((x) => x.key === 'price')) if (!mine.has(e.lid) || (e.type === 'typed' && mine.get(e.lid).type !== 'typed')) mine.set(e.lid, e);
  return [
    ...p.offers.filter((o) => !mine.has(o.lid)),
    ...[...mine.values()].map((e) => ({ lid: e.lid, shop: e.shop, url: e.url, date: e.date, variant: '', price: e.value, currency: e.currency, availability: null, entry: e.id })),
  ];
}

// One line per listing and currency: the price range of the offers that fit the chosen size, with
// the variant that has the lowest price.
export function shopOffers(p, size = '') {
  const variants = new Map(p.variants.map((v) => [v.key, v]));
  const lines = new Map();
  const fits = (offer) => {
    const own = variants.get(offer.variant)?.size;
    return !size || !own || own.toLowerCase() === size.trim().toLowerCase();
  };
  // A price you give says nothing about stock: that stays what the page says for your size.
  const pageStock = (lid) => {
    const page = p.offers.filter((o) => o.lid === lid && fits(o));
    const availability = ['in stock', null].find((a) => page.some((o) => o.availability === a)) ?? (page.length ? 'out of stock' : null);
    // The size is only confirmed by an offer that has the status shown.
    return { availability, size: page.filter((o) => o.availability === availability).map((o) => variants.get(o.variant)?.size).find(Boolean) ?? null };
  };
  for (const offer of allOffers(p)) {
    const variant = variants.get(offer.variant);
    if (!fits(offer)) continue;
    const group = `${offer.lid}\n${offer.shop}\n${offer.currency}`;
    if (!lines.has(group)) lines.set(group, []);
    lines.get(group).push({ ...offer, size: variant?.size ?? null, colour: variant?.colour ?? null, ...(offer.entry ? pageStock(offer.lid) : {}) });
  }
  return [...lines.values()].map((list) => {
    const inStock = list.filter((o) => o.availability !== 'out of stock');
    const use = inStock.length ? inStock : list;
    const cheapest = use.reduce((a, b) => (b.price < a.price ? b : a));
    return {
      lid: cheapest.lid, shop: cheapest.shop, url: cheapest.url, date: cheapest.date, currency: cheapest.currency, entry: cheapest.entry,
      price: cheapest.price, max: Math.max(...use.map((o) => o.price)),
      variant: [cheapest.colour, cheapest.size && `size ${cheapest.size}`].filter(Boolean).join(', '),
      stock: inStock.length ? (inStock.some((o) => o.availability === 'in stock') ? 'in stock' : 'stock unknown') : 'out of stock',
      sizeConfirmed: !size || Boolean(cheapest.size && (cheapest.availability === 'in stock' || !use.some((x) => x.availability === 'in stock'))),
    };
  }).sort((a, b) => (a.stock === 'out of stock') - (b.stock === 'out of stock') || a.price - b.price);
}

// What swapping costs: new price + delivery + sending the old pair back - the money you get back.
// An unknown part is never counted as zero; the total then says which part is missing and why.
// Missing parts, named so that "before …" reads.
const SHORT = { returnCost: 'return cost', refund: 'refund' };
export function replacementCost(offer, { delivery, owned, toConfirm = false }) {
  if (!offer || offer.currency !== 'DKK') return null;
  const parts = [
    { key: 'price', label: 'New pair', amount: offer.price },
    { key: 'delivery', label: 'Delivery', amount: delivery ?? null, why: toConfirm ? 'to confirm' : 'unknown' },
    { key: 'returnCost', label: 'Send old pair back', amount: owned?.returnCost ?? null, why: 'not entered' },
    { key: 'refund', label: 'Refund for old pair', amount: owned?.refund == null ? null : -owned.refund, why: 'not entered' },
  ];
  return { parts, total: parts.reduce((sum, p) => sum + (p.amount ?? 0), 0), missing: parts.filter((p) => p.amount === null).map((p) => `${SHORT[p.key] ?? p.label.toLowerCase()} (${p.why})`) };
}

export function cheapestSwap(p, size, owned, all = []) {
  const options = shopOffers(p, size).map((offer) => ({ offer, cost: replacementCost(offer, { delivery: deliveryFor(p, offer, offer.price), owned, toConfirm: !termOf(p, offer, 'delivery') && (openHints(p, 'delivery', offer.lid).length > 0 || sameShop(all, p, offer, 'delivery').length > 0) }) })).filter((o) => o.cost);
  return options.sort(compareSwaps)[0] ?? null;
}
// Buyable first, then complete totals: a total with unknown parts is not comparable with a whole one.
export function compareSwaps(a, b) {
  const tier = (o) => (!o ? 4 : (o.offer.stock === 'out of stock' ? 2 : 0) + (o.cost.missing.length ? 1 : 0));
  return tier(a) - tier(b) || (a?.cost.total ?? 0) - (b?.cost.total ?? 0);
}

// Imported files and stored data are untrusted: rebuild every object field by field.
const text = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.slice(0, max) : null);
const amount = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1_000_000 ? v : null);
export const safeUrl = (v) => { try { const u = new URL(v); return u.protocol === 'https:' && !u.username ? u.href : null; } catch { return null; } };
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max).filter((x) => x && typeof x === 'object') : []);
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const source = (o) => ({ shop: text(o.shop, 80) ?? 'unknown shop', url: safeUrl(o.url), date: day(o.date) });
const observation = (o) => {
  const value = typeof o.value === 'number' ? amount(o.value) : text(o.value, 300);
  return value === null ? null : { value, found: text(o.found, 80), via: text(o.via, 40), ...source(o) };
};
// A value fits its key: figures for fees and prices, words for the rest.
const valueFor = (key, v) => (key === 'price' || key === 'delivery' || key === 'returnCost' ? amount(v) : text(v, 300));
const knownKey = (k) => (k === 'price' || FACT_KEYS.has(k) || TERM_KEYS.has(k) ? k : null);

export function cleanProduct(p) {
  if (!p || typeof p !== 'object' || !text(p.name)) return null;
  const out = emptyProduct(text(p.name, 160), text(p.brand, 80));
  out.shop = text(p.shop, 80);
  out.mpn = text(p.mpn, 60);
  out.page = safeUrl(p.page);
  out.via = ['page', 'paste'].includes(p.via) ? p.via : null;
  out.variants = list(p.variants, 400).map((v) => {
    const variant = { size: text(v.size, 30), colour: text(v.colour, 60), gtin: validGtin(v.gtin) ? v.gtin : null };
    return { ...variant, key: variantKey(variant) };
  });
  out.offers = list(p.offers, 1200).filter((o) => amount(o.price) !== null).map((o) => ({ ...source(o), variant: text(o.variant, 120), price: o.price, currency: text(o.currency, 3), availability: ['in stock', 'out of stock'].includes(o.availability) ? o.availability : null }));
  for (const [key] of FACTS) {
    const items = list(p.facts?.[key], 12).map(observation).filter(Boolean);
    if (items.length) out.facts[key] = items;
  }
  out.terms = list(p.terms, 60).filter((t) => TERM_KEYS.has(t.key)).map((t) => { const o = observation(t); return o && { key: t.key, ...o, ...(amount(t.over) ? { over: t.over } : {}) }; })
    .filter((t) => t && valueFor(t.key, t.value) !== null);
  out.hints = list(p.hints, 200).map((h) => {
    const key = knownKey(h.key), value = key && h.value !== null ? valueFor(key, h.value) : null;
    if (!key || !text(h.sentence) || (h.value !== null && value === null)) return null;
    return { id: text(h.id, 60) ?? crypto.randomUUID(), key, sentence: text(h.sentence, 200), value, ...(text(h.next) ? { next: text(h.next, 1000) } : {}), ...(amount(h.over) ? { over: h.over } : {}), ...(key === 'price' ? { currency: CURRENCIES.includes(h.currency) ? h.currency : null } : {}), ...source(h) };
  }).filter(Boolean);
  return out;
}

function cleanEntry(e) {
  const key = knownKey(e.key), value = key ? valueFor(key, e.value) : null;
  if (value === null || !['typed', 'confirmed'].includes(e.type) || !text(e.id, 60) || !text(e.lid, 60)) return null;
  if (key === 'price' && !(CURRENCIES.includes(e.currency) && value > 0)) return null;
  return { id: e.id.slice(0, 60), lid: e.lid.slice(0, 60), type: e.type, key, value, ...(amount(e.over) ? { over: e.over } : {}), ...(key === 'price' ? { currency: e.currency } : {}), ...source(e), sentence: text(e.sentence, 200), ...(text(e.next) ? { next: text(e.next, 1000) } : {}), at: Number.isFinite(e.at) ? e.at : 0, off: Number.isFinite(e.off) ? e.off : null };
}

export function cleanOwned(o) {
  if (!o || typeof o !== 'object') return null;
  const facts = Object.fromEntries(FACTS.map(([k]) => [k, text(o.facts?.[k], 200)]).filter(([, v]) => v));
  const out = { name: text(o.name, 120), refund: amount(o.refund), returnCost: amount(o.returnCost), facts };
  // An entry with nothing in it is no entry, so importing it cannot blank what you typed.
  return out.name || out.refund !== null || out.returnCost !== null || Object.keys(facts).length ? out : null;
}

const cleanListing = (l) => {
  const p = cleanProduct(l);
  return p && { ...p, lid: text(l.lid, 60) ?? crypto.randomUUID(), group: text(l.group, 60) ?? crypto.randomUUID(), read: day(l.read) };
};
const cleanMerge = (m) => (text(m.note, 400) && ['number', 'you'].includes(m.by) ? { by: m.by, note: m.note.slice(0, 400), date: day(m.date), moved: (Array.isArray(m.moved) ? m.moved : []).filter((x) => typeof x === 'string').slice(0, 40), from: text(m.from, 60), into: text(m.into, 60) } : null);

// Used for stored data after a reload, and as the first step of an import.
export function cleanState(data) {
  const listings = list(data?.listings, 80).map(cleanListing).filter(Boolean);
  return {
    listings,
    merges: list(data?.merges, 80).map(cleanMerge).filter(Boolean),
    entries: list(data?.entries, 2000).map(cleanEntry).filter(Boolean),
    apart: (Array.isArray(data?.apart) ? data.apart : []).filter((x) => typeof x === 'string').slice(0, 200),
    size: text(data?.size, 30) ?? '',
  };
}

export const VERSION = 4;
export function exportComparison(state, { owned = null, includeOwned = false } = {}) {
  const { listings, merges, entries, size } = state;
  return structuredClone({ format: 'product-studio/comparison', version: VERSION, size: includeOwned ? size : '', listings, merges, entries, ...(includeOwned && owned ? { owned } : {}) });
}

// An import only adds: listings it does not have, and entries. Nothing of yours is replaced or
// withdrawn by a file, and ids in a file are never trusted to mean "the same as yours".
export function importComparison(state, data, date) {
  if (data?.format !== 'product-studio/comparison') throw new Error('This is not a Product Studio comparison file.');
  if (data.version !== VERSION) throw new Error(data.version < VERSION ? `This file was saved by an earlier version of Product Studio (format ${data.version}) and cannot be read. Add the products again from their pages.` : 'This file was saved by a newer version of Product Studio.');
  const file = cleanState(data);
  const lids = new Map(), groups = new Map(), added = [];
  for (const l of file.listings) {
    const known = state.listings.find((x) => x.lid === l.lid && x.name === l.name && x.page === l.page && x.via === l.via)
      ?? state.listings.find((x) => samePage(x, l))
      ?? state.listings.find((x) => content(x) === content(l));
    if (known) { lids.set(l.lid, known.lid); groups.set(l.group, known.group); continue; }
    added.push(l);
  }
  for (const l of added) {
    const lid = state.listings.some((x) => x.lid === l.lid) ? crypto.randomUUID() : l.lid;
    if (!groups.has(l.group)) groups.set(l.group, crypto.randomUUID());
    lids.set(l.lid, lid);
    state.listings.push({ ...l, lid, group: groups.get(l.group) });
  }
  for (const m of file.merges) {
    const moved = m.moved.map((x) => lids.get(x)).filter(Boolean);
    if (moved.length && !state.merges.some((x) => x.note === m.note && x.moved.join() === moved.join()) && added.length) state.merges.push({ ...m, moved, from: groups.get(m.from) ?? crypto.randomUUID(), into: groups.get(m.into) ?? state.listings.find((l) => l.lid === moved[0]).group });
  }
  const identity = ({ id, lid, off, ...rest }) => canon(rest);
  for (const e of file.entries) {
    const lid = lids.get(e.lid);
    if (!lid || state.entries.some((x) => x.lid === lid && identity(x) === identity(e))) continue;
    state.entries.push({ ...e, lid, id: state.entries.some((x) => x.id === e.id) ? crypto.randomUUID() : e.id });
  }
  for (const l of added) autoMerge(state, state.listings.find((x) => x.lid === lids.get(l.lid)), date);
  return { count: file.listings.length, owned: cleanOwned(data.owned), size: file.size };
}

// The pair you have (with your size) is never changed by a file when you have entered anything.
// `ask` is what the file says, when it differs and you should choose.
export function importPair(mine, theirs) {
  const pair = (x) => ({ owned: cleanOwned(x.owned), size: x.size ?? '' });
  const yours = pair(mine), file = pair(theirs);
  const empty = (x) => !x.owned && !x.size;
  if (empty(yours)) return { pair: file, ask: null };
  return { pair: yours, ask: !empty(file) && canon(file) !== canon(yours) ? file : null };
}
