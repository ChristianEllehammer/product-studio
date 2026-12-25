// Turn a product page or pasted text into facts. A fact is recorded only when a rule finds it;
// everything else stays absent and is shown as unknown. No descriptions or pictures are kept.
import { validGtin, emptyProduct, variantKey } from '../public/lib/model.js';
import { claim, denied, TERM_RULES, pastedPrice } from './claims.mjs';

export { TERM_RULES };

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
// A heading, paragraph or list item ends a statement. Line breaks and table cells do not.
const BLOCK = /^<\/?(?:h[1-6]|p|li|ul|ol|section|article)(?![a-z])/i;
function scan(html) {
  const text = [], scripts = [];
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf('<', at);
    if (open < 0) { text.push(html.slice(at)); break; }
    text.push(html.slice(at, open), ' ');
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    if (!/[a-z/!?]/i.test(html[open + 1] ?? '')) { text.push('<'); at = open + 1; continue; }
    const end = html.indexOf('>', open + 1);
    if (end < 0) { text.push(html.slice(open)); break; }
    at = end + 1;
    if (BLOCK.test(html.slice(open, open + 12))) text.push('| ');
    const name = html.slice(open + 1, open + 12).match(/^[a-z]+/i)?.[0].toLowerCase();
    if (!RAW.has(name)) continue;
    const closing = new RegExp(`</${name}(?![a-z])`, 'gi');
    closing.lastIndex = at;
    const close = closing.exec(html);
    if (!close) break;
    if (name === 'script') scripts.push({ attributes: html.slice(open, Math.min(end, open + 500)), body: html.slice(at, close.index) });
    const after = html.indexOf('>', close.index);
    at = after < 0 ? html.length : after + 1;
  }
  return { text: text.join(''), scripts };
}

export const visibleText = (html) => decodeEntities(scan(html).text).replace(/\s+/g, ' ').trim();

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
  const start = text.search(/(detaljer og specifikationer|tekniske specifikationer|specifikationer|specifications|detaljer detaljer|materialer materialer)/i);
  if (start < 0) return '';
  const section = text.slice(start, start + 8000);
  const end = section.search(/(godkendt køber|type af anmeldelse|verified buyer|relaterede produkter|andre købte|du vil måske|you may also like)/i);
  return end > 0 ? section.slice(0, end) : section;
}

const all = (text, pattern) => [...text.matchAll(pattern)];
const NUMBERS = { en: 1, et: 1, to: 2, tre: 3, fire: 4, fem: 5, seks: 6, syv: 7, otte: 8, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
const FIBRE = '(?:polyester|polyamide?|nylon|bomuld|cotton|elast[ha]?ane?|elastan|uld|wool|lyocell|viskose|spandex)';
const PART = `\\d{1,3}(?:[.,]\\d)?\\s?%\\s?(?:(?:genanvendt|recycled|økologisk|organic)\\s)?${FIBRE}(?:\\s?\\((?:genanvendt|recycled|økologisk|organic)\\))?`;
const count = (word) => NUMBERS[word.toLowerCase()] ?? Number(word);

// Each rule returns { value, found } or null. "found" is the short wording that matched.
const statedWeights = (text) => all(text, /(?:vægt|weight)\s*:?\s*(?:ca\.?\s*|approx\.?\s*)?(?<![\d.,])(\d{2,4})\s?(?:g|gram|grams)\b(?:\s*(i str\.?\s?[\w/]+|in size\s[\w/]+))?/gi);

export const RULES = {
  material(text) {
    // Shops often print the same list twice with different punctuation: keep one of each.
    const seen = new Map();
    for (const m of all(text, new RegExp(`${PART}(?:\\s?(?:,|\\+|og|and|/|\\|)?\\s?${PART})*`, 'gi'))) {
      if (denied(text, m.index, m[0].length)) return null;
      const parts = m[0].toLowerCase().replace(/\s?%\s?/g, '% ').match(new RegExp(PART.replaceAll('%', '% ?'), 'g')) ?? [];
      seen.set(parts.join('|'), parts.join(', '));
    }
    const groups = [...seen.values()];
    return groups.length ? { value: groups.slice(0, 5).join(' · '), found: 'fibre percentages' } : null;
  },
  weight(text) {
    const stated = statedWeights(text);
    // Two different weights on one page (another size, or one material's weight): neither is chosen.
    const m = new Set(stated.map((x) => x[1])).size === 1 ? stated[0] : null;
    return m ? { value: `${m[1]} g${m[2] ? ` (${m[2]})` : ''}`, found: m[0] } : null;
  },
  waterproof(text) {
    const pattern = /(?:vandsøjle(?:tryk)?|water ?column|waterproofness|waterproof rating)\s*:?\s*(\d[\d .,]{2,7})\s?mm/i;
    const ratings = new Set(all(text, new RegExp(pattern.source, 'gi')).map((x) => x[1].replace(/\D/g, '')));
    const rating = ratings.size === 1 ? claim(text, pattern) : null;
    // Differing figures (face fabric and seat, say) cannot be summed up in one number.
    if (ratings.size > 1) return null;
    if (rating) return { value: `${rating[1].trim()} mm water column`, found: rating[0] };
    // A waterproof zip or pocket says nothing about the trousers.
    const proof = claim(text, /(?<![\p{L}])(?:vandtæt\p{L}*|waterproof)(?![\p{L}])(?!\s+(?:lynlås|zip|lomme|pocket))/iu);
    if (proof) return { value: 'Called waterproof, no rating', found: proof[0] };
    const repels = claim(text, /(?<![\p{L}])(?:vandafvisende|water[- ]repellent|DWR)(?![\p{L}])/iu);
    return repels ? { value: 'Water-repellent, not rated waterproof', found: repels[0] } : null;
  },
  stretch(text) {
    const kinds = [
      ['4-way stretch', /4-vejs[- ]?stræk\p{L}*|4-vejs[- ]?stretch\p{L}*|firevejs\p{L}*|4-way[- ]stretch|four-way stretch/iu],
      ['Stretch panels', /stretch[- ]?paneler\p{L}*|stretch[- ]?panels?|paneler i stretch\p{L}*|stretch ?materiale\p{L}*/iu],
      ['Stretch mentioned', /(?<![\p{L}])(?:stretch|strækbar\p{L}*)(?![\p{L}])/iu],
    ];
    // Any denial of stretch makes the whole fact unknown.
    if (kinds.some(([, pattern]) => pattern.test(text) && !claim(text, pattern))) return null;
    for (const [value, pattern] of kinds) {
      const m = claim(text, pattern);
      if (m) return { value, found: m[0] };
    }
    return null;
  },
  ventilation(text) {
    const m = claim(text, /ventilationslynlås\p{L}*|ventilationsåbning\p{L}*|ventilation zips?|vent(?:ilation)? zippers?|pit zips?|lynlåse? i siden til ventilation/iu);
    return m ? { value: 'Zip vents', found: m[0] } : null;
  },
  pockets(text) {
    const total = claim(text, /(?<![\p{L}\d])(\d{1,2}|en|to|tre|fire|fem|seks|syv|otte|one|two|three|four|five|six|seven|eight)\s(?:lommer|pockets)(?![\p{L}])/iu);
    if (total) return { value: `${count(total[1])} pockets`, found: total[0] };
    const kinds = new Map();
    for (const m of all(text, /(?<![\p{L}\d])(\d|en|et|to|tre|fire|one|two|three|four)\s(?:\p{L}+\s){0,2}?(hånd|ben|lår|bag|side)(?:lommer?)(?![\p{L}])/giu))
      if (!denied(text, m.index, m[0].length) && !kinds.has(m[2].toLowerCase())) kinds.set(m[2].toLowerCase(), count(m[1]));
    if (!kinds.size) return null;
    const names = { hånd: 'hand', ben: 'leg', lår: 'thigh', bag: 'back', side: 'side' };
    return { value: [...kinds].map(([k, n]) => `${n} ${names[k]}`).join(', ') + ' (may not be all)', found: 'pocket list' };
  },
  fit(text) {
    const m = claim(text, /(?<![\p{L}])(regular|slim|relaxed|comfort|loose|athletic|straight)[- ]fit(?![\p{L}])/iu);
    return m ? { value: `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} fit`, found: m[0] } : null;
  },
};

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
const availabilityOf = (o) => /InStock|LimitedAvailability/i.test(o?.availability) ? 'in stock' : /OutOfStock|SoldOut/i.test(o?.availability) ? 'out of stock' : null;

export function shopName(url) {
  if (!url) return null;
  return new URL(url).hostname.replace(/^www\./, '');
}

function addFacts(product, text, source, via) {
  for (const [key, rule] of Object.entries(RULES)) {
    const hit = rule(text);
    if (hit && !product.facts[key]?.length) product.facts[key] = [{ value: hit.value, found: clean(hit.found, 80), via, ...source }];
  }
}
function addTerms(product, text, source) {
  for (const [key, rule] of Object.entries(TERM_RULES)) {
    const hit = rule(text);
    if (hit) product.terms.push({ key, value: hit.value, ...(hit.over ? { over: hit.over } : {}), found: clean(hit.found, 80), via: 'page text', ...source });
  }
}

export class ExtractError extends Error {}

// A shop's own page about returns or delivery, for terms the product page does not state.
export function termsFromHtml(html, url, date) {
  const product = { terms: [] };
  addTerms(product, visibleText(html), { shop: shopName(url), url, date });
  if (!product.terms.length) throw new ExtractError('No return or delivery terms were recognised on that page. You can enter them yourself.');
  return product.terms;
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

  for (const item of variants.length ? variants : [data]) {
    const variant = { size: clean(item.size, 30) || null, colour: clean(item.color, 60) || null, gtin: gtinOf(item) };
    variant.key = variantKey(variant);
    if (!product.variants.some((v) => v.key === variant.key)) product.variants.push(variant);
    // Every offer counts: a shop may list a sold-out one before the one you can buy.
    for (const offer of offersOf(item.offers)) {
      const price = priceOf(offer);
      if (price === null) continue;
      const entry = { ...source, variant: variant.key, price, currency: clean(offer.priceCurrency || [offer.priceSpecification].flat()[0]?.priceCurrency, 3) || null, availability: availabilityOf(offer) };
      if (!product.offers.some((o) => o.variant === entry.variant && o.price === entry.price && o.currency === entry.currency && o.availability === entry.availability)) product.offers.push(entry);
    }
  }

  const weight = data.weight?.value;
  if (weight !== undefined) {
    const grams = String(weight).match(/^(\d+(?:\.\d+)?)\s?(g)?$/i);
    if (grams && (grams[2] || /^(GRM|g)$/i.test(data.weight.unitCode || data.weight.unitText || '')))
      product.facts.weight = [{ value: `${grams[1]} g`, found: 'weight', via: 'structured data', ...source }];
  }
  const page = visibleText(html);
  const description = clean(String(data.description ?? '').slice(0, 8000).replace(/\n+/g, ' | '), 8000);
  // Description and specification section together, so a measured rating beats a bare claim.
  const words = `${description} | ${specSection(page)}`;
  addFacts(product, words, source, 'product text');
  // The page's own text contradicting its data (more than rounding) leaves the weight open.
  const stated = product.facts.weight?.[0];
  if (stated?.via === 'structured data' && statedWeights(words).some((m) => Math.abs(Number(m[1]) / parseFloat(stated.value) - 1) > 0.02)) delete product.facts.weight;
  if (!product.facts.material && typeof data.material === 'string')
    product.facts.material = [{ value: clean(data.material), found: 'material', via: 'structured data', ...source }];
  addTerms(product, page, source);
  return product;
}

export function fromText(input, { name, brand, shop, url, date }) {
  if (/application\/ld\+json/i.test(input)) return fromHtml(input, url, date);
  // Line breaks and no-break spaces matter when reading numbers; other markup does not.
  const raw = decodeEntities(scan(input.slice(0, 200_000)).text).slice(0, 60_000);
  const text = raw.replace(/\s+/g, ' ').trim();
  const title = clean(name, 160);
  if (!title) throw new ExtractError('Give the product a name.');
  const source = { shop: clean(shop, 80) || shopName(url) || 'pasted text', url: url || null, date };
  const product = emptyProduct(title, clean(brand, 80) || null);
  addFacts(product, text, source, 'pasted text');
  addTerms(product, text, source);
  const price = pastedPrice(raw);
  if (price !== null) {
    const variant = { size: null, colour: null, gtin: null };
    variant.key = variantKey(variant);
    product.variants.push(variant);
    product.offers.push({ ...source, variant: variant.key, price, currency: 'DKK', availability: null });
  }
  return product;
}
