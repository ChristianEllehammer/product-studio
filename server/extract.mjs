// Turn a product page or pasted text into facts and hints. A fact comes only from structured
// data: JSON-LD, or a specification row with a clear name and value. Everything read from
// running text is a hint for the user to confirm. No descriptions or pictures are kept.
import { validGtin, emptyProduct, variantKey } from '../public/lib/model.js';
import { factHints, termHints, priceHints } from './hints.mjs';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', aelig: 'æ', oslash: 'ø', aring: 'å', AElig: 'Æ', Oslash: 'Ø', Aring: 'Å', auml: 'ä', ouml: 'ö', Auml: 'Ä', Ouml: 'Ö', reg: '®', trade: '™', ndash: '–', mdash: '—' };
export const decodeEntities = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => {
  if (e[0] !== '#') return ENTITIES[e] ?? all;
  const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});
const clean = (s, max = 200) => decodeEntities(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// One left-to-right pass over the markup. Each search starts where the last one ended, so an
// unclosed "<" or "<!--" costs one scan, not one per occurrence.
const RAW = new Set(['script', 'style', 'noscript', 'svg', 'template']);
// A block element ends a statement. Table cells and inline elements do not.
const BLOCK = /^<\/?(?:h[1-6]|p|li|ul|ol|section|article|tr|div|header|nav|footer|button)(?![a-z])/i;
function scan(html) {
  const text = [], scripts = [], rows = [];
  const table = rowReader(rows);
  const say = (s) => { text.push(s); table.text(s); };
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf('<', at);
    if (open < 0) { say(html.slice(at)); break; }
    say(html.slice(at, open));
    say(' ');
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    if (!/[a-z/!?]/i.test(html[open + 1] ?? '')) { say('<'); at = open + 1; continue; }
    const end = html.indexOf('>', open + 1);
    if (end < 0) { say(html.slice(open)); break; }
    at = end + 1;
    if (BLOCK.test(html.slice(open, open + 12))) text.push('| ');
    const name = html.slice(open + 1, open + 12).match(/^[a-z]+/i)?.[0].toLowerCase();
    table.tag(html.slice(open, Math.min(end, open + 400)));
    if (!RAW.has(name)) continue;
    const closing = new RegExp(`</${name}(?![a-z])`, 'gi');
    closing.lastIndex = at;
    const close = closing.exec(html);
    if (!close) break;
    if (name === 'script') scripts.push({ attributes: html.slice(open, Math.min(end, open + 500)), body: html.slice(at, close.index) });
    const after = html.indexOf('>', close.index);
    at = after < 0 ? html.length : after + 1;
  }
  return { text: text.join(''), scripts, rows };
}

// Specification rows: <tr> with a name cell and one value cell, <dt>/<dd> pairs, and the same
// written with role="row". A row with any other number of cells is not read.
function rowReader(rows) {
  let row = null, cell = null, term = null;
  const close = () => {
    const value = decodeEntities(cell.parts.join('')).replace(/\s+/g, ' ').trim();
    if (cell.kind === 'dt') term = value;
    else if (cell.kind === 'dd') { if (term) rows.push([term, value]); term = null; }
    else row?.cells.push({ value, head: cell.tag === 'th' });
    cell = null;
  };
  return {
    text: (s) => { if (cell && cell.parts.length < 60) cell.parts.push(s); },
    tag(raw) {
      const m = raw.match(/^<(\/?)([a-z0-9]+)/i);
      if (!m) return;
      const closing = m[1] === '/', tag = m[2].toLowerCase();
      if (closing) {
        if (cell && tag === cell.tag && --cell.depth === 0) close();
        if (row && tag === row.tag && --row.depth === 0) {
          const [name, value, ...more] = row.cells;
          if (value && !more.length && !value.head) rows.push([name.value, value.value]);
          row = null;
        }
        return;
      }
      const role = raw.match(/\srole\s*=\s*["']?(row|rowheader|cell)(?![a-z])/i)?.[1].toLowerCase();
      if (cell && tag === cell.tag) cell.depth++;
      if (row && tag === row.tag) row.depth++;
      if (tag === 'tr' || role === 'row') row = { tag, depth: 1, cells: [] };
      else if (tag === 'dt' || tag === 'dd' || (row && (tag === 'th' || tag === 'td' || role === 'cell' || role === 'rowheader')))
        cell = { tag, depth: 1, parts: [], kind: tag === 'dt' || tag === 'dd' ? tag : 'cell' };
    },
  };
}

export const visibleText = (html) => decodeEntities(scan(html).text).replace(/\s+/g, ' ').trim();
export const specRows = (html) => scan(html).rows;

export function jsonLdProducts(html) {
  const found = [];
  const walk = (node, depth) => {
    if (depth > 6 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, depth + 1));
    const type = [node['@type']].flat();
    if (type.includes('ProductGroup') || type.includes('Product')) return found.push(node);
    walk(node['@graph'], depth + 1); walk(node.mainEntity, depth + 1);
  };
  for (const { attributes, body } of scan(html).scripts) {
    if (!/type\s*=\s*["']?application\/ld\+json/i.test(attributes)) continue;
    try { walk(JSON.parse(body.replace(/[\u0000-\u001f]+/g, ' ')), 0); } catch { /* broken block: ignore */ }
  }
  return found.sort((a, b) => Number(Boolean(b.hasVariant)) - Number(Boolean(a.hasVariant)));
}

// The part of the page that is about this product: from a specification heading to the reviews.
export function specSection(text) {
  const start = text.search(/(detaljer og specifikationer|tekniske specifikationer|specifikationer|specifications|detaljer[\s|]+detaljer|materialer[\s|]+materialer)/i);
  if (start < 0) return '';
  const section = text.slice(start, start + 8000);
  const end = section.search(/(godkendt køber|type af anmeldelse|verified buyer|relaterede produkter|andre købte|du vil måske|you may also like)/i);
  return end > 0 ? section.slice(0, end) : section;
}

// The row names that say clearly what the value is. Anything else is left to the text hints.
const ROW_NAMES = {
  material: /^(?:materiale|material|materials|materialer|ydermateriale|yderstof|shell fabric|outer fabric)(?: \d)?$/,
  weight: /^(?:vægt|produktvægt|weight|product weight)$/,
  waterproof: /^(?:vandsøjle|vandsøjletryk|vandtæt|vandtæthed|waterproof|waterproofness|waterproof rating|water column)$/,
  stretch: /^stretch$/,
  ventilation: /^ventilation$/,
  pockets: /^(?:lommer|pockets)$/,
  fit: /^(?:pasform|fit)$/,
};
const rowKey = (name) => {
  const n = name.toLowerCase().replace(/\s*:$/, '');
  return Object.keys(ROW_NAMES).find((key) => ROW_NAMES[key].test(n)) ?? null;
};
// Values are shown as written. Material rows belong together, so they are kept side by side.
function addRows(product, rows, source, via) {
  const found = {};
  for (const [name, raw] of rows) {
    const key = rowKey(clean(name, 60)), value = clean(raw, 160);
    if (!key || !value) continue;
    (found[key] ??= new Map()).set(key === 'material' ? `${clean(name, 40).replace(/:$/, '')}: ${value}` : value, clean(name, 60));
  }
  for (const [key, values] of Object.entries(found)) {
    const list = key === 'material'
      ? [{ value: [...values.keys()].slice(0, 6).join(' · ').slice(0, 300), found: 'material rows' }]
      : [...values].slice(0, 3).map(([value, name]) => ({ value, found: name }));
    for (const item of list) {
      if ((product.facts[key] ??= []).some((o) => o.value.toLowerCase() === item.value.toLowerCase())) continue;
      product.facts[key].push({ ...item, via, ...source });
    }
  }
}

function money(value) {
  const n = typeof value === 'number' ? value : /^\d+(\.\d{1,2})?$/.test(String(value)) ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 && n < 1_000_000 ? n : null;
}
// The offers themselves, also when a shop wraps them in an AggregateOffer.
function offersOf(offers) {
  return [offers].flat().slice(0, 30).flatMap((o) => (!o ? [] : o.offers ? [o.offers].flat().slice(0, 30).map((inner) => ({ priceCurrency: o.priceCurrency, ...inner })) : [o]));
}
// One price, or none: a range or two differing price specifications is not a price.
function priceOf(offer) {
  if (offer.price !== undefined) return money(offer.price);
  if (offer.priceSpecification) {
    const prices = [...new Set([offer.priceSpecification].flat().map((s) => money(s?.price)))];
    return prices.length === 1 ? prices[0] : null;
  }
  return offer.lowPrice !== undefined && money(offer.lowPrice) === money(offer.highPrice) ? money(offer.lowPrice) : null;
}
const gtinOf = (o) => [o.gtin13, o.gtin, o.gtin12, o.gtin14, o.gtin8].map((g) => String(g ?? '')).find(validGtin) ?? null;
const brandOf = (o) => clean(typeof o.brand === 'string' ? o.brand : o.brand?.name, 80) || null;
// Shop terms stated in the offers' structured data, only for Denmark and kroner, and only when
// every offer that states one agrees.
function structuredTerms(offers, source) {
  const found = { delivery: new Set(), returnWindow: new Set(), returnCost: new Set() };
  const inDenmark = (country) => !country || [country].flat().includes('DK');
  const kroner = (m) => (m && (m.currency === 'DKK') && /^\d+(\.\d+)?$/.test(String(m.value)) ? Number(m.value) : null);
  for (const offer of offers) {
    for (const s of [offer.shippingDetails].flat().filter(Boolean)) {
      const rate = kroner(s.shippingRate);
      if (rate !== null && [s.shippingDestination].flat().filter(Boolean).every((d) => inDenmark(d.addressCountry))) found.delivery.add(rate);
    }
    for (const r of [offer.hasMerchantReturnPolicy].flat().filter(Boolean)) {
      if (!inDenmark(r.applicableCountry) || /NotPermitted/i.test(r.returnPolicyCategory)) continue;
      if (Number.isInteger(r.merchantReturnDays) && r.merchantReturnDays > 0) found.returnWindow.add(`${r.merchantReturnDays} days`);
      if (/FreeReturn$/i.test(r.returnFees)) found.returnCost.add(0);
      else if (kroner(r.returnShippingFeesAmount) !== null) found.returnCost.add(kroner(r.returnShippingFeesAmount));
    }
  }
  return Object.entries(found).filter(([, v]) => v.size === 1).map(([key, v]) => ({ key, value: [...v][0], found: 'offer policy', via: 'structured data', ...source }));
}
const availabilityOf = (o) => /InStock|LimitedAvailability/i.test(o?.availability) ? 'in stock' : /OutOfStock|SoldOut/i.test(o?.availability) ? 'out of stock' : null;

export function shopName(url) {
  if (!url) return null;
  return new URL(url).hostname.replace(/^www\./, '');
}

export class ExtractError extends Error {}

// A shop's own page about returns or delivery, for terms the product page does not state.
// What it says is shown as hints.
export function termsFromHtml(html, url, date) {
  const hints = termHints(decodeEntities(scan(html).text), { shop: shopName(url), url, date });
  if (!hints.length) throw new ExtractError('Nothing about returns or delivery was found on that page. You can enter the terms yourself.');
  return hints;
}

export function fromHtml(html, url, date) {
  const [data] = jsonLdProducts(html);
  if (!data) throw new ExtractError('This page has no structured product data. Copy the product text from the page and use "Paste text".');
  const variants = [data.hasVariant ?? []].flat().slice(0, 300);
  const name = clean(data.name, 160);
  if (!name) throw new ExtractError('The page does not name the product.');
  const source = { shop: shopName(url), url: url || null, date };
  const brand = brandOf(data) || brandOf(variants[0] ?? {});
  // Shops often repeat the brand in the product name.
  const short = brand && name.toLowerCase().startsWith(`${brand.toLowerCase()} `) ? name.slice(brand.length + 1) : name;
  // "Keb Trousers Men Herrebukser" says the gender twice; "Keb Herrebukser" must keep it.
  const product = emptyProduct(/(?<!\p{L})(men|mens|women|womens)(?!\p{L})/iu.test(short) ? short.replace(/\s+(herre|dame)bukser$/i, '') : short, brand);
  product.mpn = clean(data.mpn, 60) || null;

  const allOffers = [];
  for (const item of variants.length ? variants : [data]) {
    const variant = { size: clean(item.size, 30) || null, colour: clean(item.color, 60) || null, gtin: gtinOf(item) };
    variant.key = variantKey(variant);
    if (!product.variants.some((v) => v.key === variant.key)) product.variants.push(variant);
    // Every offer counts: a shop may list a sold-out one before the one you can buy.
    for (const offer of offersOf(item.offers)) {
      allOffers.push(offer);
      const price = priceOf(offer);
      if (price === null) continue;
      const entry = { ...source, variant: variant.key, price, currency: clean(offer.priceCurrency || [offer.priceSpecification].flat()[0]?.priceCurrency, 3) || null, availability: availabilityOf(offer) };
      if (!product.offers.some((o) => o.variant === entry.variant && o.price === entry.price && o.currency === entry.currency && o.availability === entry.availability)) product.offers.push(entry);
    }
  }

  product.terms = structuredTerms(allOffers, source);
  const weight = data.weight?.value;
  if (weight !== undefined) {
    const grams = String(weight).match(/^(\d+(?:\.\d+)?)\s?(g)?$/i);
    if (grams && (grams[2] || /^(GRM|g)$/i.test(data.weight.unitCode || data.weight.unitText || '')))
      product.facts.weight = [{ value: `${grams[1]} g`, found: 'weight', via: 'structured data', ...source }];
  }
  if (typeof data.material === 'string' && clean(data.material))
    product.facts.material = [{ value: clean(data.material), found: 'material', via: 'structured data', ...source }];
  addRows(product, [data.additionalProperty ?? []].flat().slice(0, 100).map((p) => [String(p?.name ?? ''), ['string', 'number', 'boolean'].includes(typeof p?.value) ? String(p.value) : '']), source, 'structured data');
  const { text, rows } = scan(html);
  addRows(product, rows, source, 'specification row');

  const page = decodeEntities(text);
  // Some shops leave list marks like "\*" in the description.
  const description = decodeEntities(String(data.description ?? '').slice(0, 8000)).replace(/(?:\\+\*?)+/g, ' | ');
  // Product claims are looked for only in the description and specification section.
  product.hints = [...factHints(`${description}\n${specSection(page.replace(/\s+/g, ' '))}`, source), ...termHints(page, source)];
  return product;
}

// Pasted text has no structure to trust: everything in it, price included, is a hint.
export function fromText(input, { name, brand, shop, url, date }) {
  // Line breaks and no-break spaces matter when reading sentences and numbers.
  const text = decodeEntities(scan(input.slice(0, 200_000)).text).slice(0, 60_000);
  const title = clean(name, 160);
  if (!title) throw new ExtractError('Give the product a name.');
  const source = { shop: clean(shop, 80) || shopName(url) || 'pasted text', url: url || null, date };
  const product = emptyProduct(title, clean(brand, 80) || null);
  product.hints = [...priceHints(text, source), ...factHints(text, source), ...termHints(text, source)];
  return product;
}
