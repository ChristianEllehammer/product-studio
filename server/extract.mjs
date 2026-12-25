// Turn a product page or pasted text into facts. A fact is recorded only when a rule finds it;
// everything else stays absent and is shown as unknown. No descriptions or pictures are kept.
import { validGtin, emptyProduct, variantKey } from '../public/lib/model.js';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', aelig: 'æ', oslash: 'ø', aring: 'å', AElig: 'Æ', Oslash: 'Ø', Aring: 'Å', auml: 'ä', ouml: 'ö', Auml: 'Ä', Ouml: 'Ö', reg: '®', trade: '™', ndash: '–', mdash: '—' };
export const decodeEntities = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => {
  if (e[0] !== '#') return ENTITIES[e] ?? all;
  const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});
const clean = (s, max = 200) => decodeEntities(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function visibleText(html) {
  return decodeEntities(html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export function jsonLdProducts(html) {
  const found = [];
  const walk = (node, depth) => {
    if (depth > 6 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, depth + 1));
    const type = [node['@type']].flat();
    if (type.includes('ProductGroup') || type.includes('Product')) return found.push(node);
    walk(node['@graph'], depth + 1); walk(node.mainEntity, depth + 1);
  };
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { walk(JSON.parse(match[1].replace(/[\u0000-\u001f]+/g, ' ')), 0); } catch { /* broken block: ignore */ }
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

const unique = (list) => [...new Set(list)];
const all = (text, pattern) => [...text.matchAll(pattern)];
const NUMBERS = { en: 1, et: 1, to: 2, tre: 3, fire: 4, fem: 5, seks: 6, syv: 7, otte: 8, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
const FIBRE = '(?:polyester|polyamide?|nylon|bomuld|cotton|elast[ha]?ane?|elastan|uld|wool|lyocell|viskose|spandex)';
const PART = `\\d{1,3}(?:[.,]\\d)?\\s?%\\s?(?:(?:genanvendt|recycled|økologisk|organic)\\s)?${FIBRE}(?:\\s?\\((?:genanvendt|recycled|økologisk|organic)\\))?`;
const count = (word) => NUMBERS[word.toLowerCase()] ?? Number(word);

// Each rule returns { value, found } or null. "found" is the short wording that matched.
export const RULES = {
  material(text) {
    // Shops often print the same list twice with different punctuation: keep one of each.
    const seen = new Map();
    for (const m of all(text, new RegExp(`${PART}(?:\\s?(?:,|\\+|og|and|/)?\\s?${PART})*`, 'gi'))) {
      const parts = m[0].toLowerCase().replace(/\s?%\s?/g, '% ').match(new RegExp(PART.replaceAll('%', '% ?'), 'g')) ?? [];
      seen.set(parts.join('|'), parts.join(', '));
    }
    const groups = [...seen.values()];
    return groups.length ? { value: groups.slice(0, 5).join(' · '), found: 'fibre percentages' } : null;
  },
  weight(text) {
    const m = text.match(/(?:vægt|weight)\s*:?\s*(?:ca\.?\s*|approx\.?\s*)?(\d{2,4})\s?(?:g|gram|grams)\b(?:\s*(i str\.?\s?[\w/]+|in size\s[\w/]+))?/i);
    return m ? { value: `${m[1]} g${m[2] ? ` (${m[2]})` : ''}`, found: m[0] } : null;
  },
  waterproof(text) {
    const rating = text.match(/(?:vandsøjle(?:tryk)?|water ?column|waterproofness|waterproof rating)\s*:?\s*(\d[\d .,]{2,7})\s?mm/i);
    if (rating) return { value: `${rating[1].trim()} mm water column`, found: rating[0] };
    for (const m of all(text, /(?<![\p{L}])(vandtæt\p{L}*|waterproof|vandafvisende|water[- ]repellent|DWR)(?![\p{L}])/giu)) {
      if (/(ikke|not|uden|no)\s+(helt\s+|fully\s+)?$/i.test(text.slice(Math.max(0, m.index - 14), m.index))) continue;
      const proof = /^(vandtæt|waterproof)/i.test(m[1]);
      // A waterproof zip or pocket says nothing about the trousers.
      if (proof && /^\p{L}*(e)?\s+(lynlås|zip|lomme|pocket)/iu.test(text.slice(m.index + m[1].length))) continue;
      return { value: proof ? 'Called waterproof, no rating' : 'Water-repellent, not rated waterproof', found: m[0] };
    }
    return null;
  },
  stretch(text) {
    const four = text.match(/(4-vejs[- ]?stræk\p{L}*|4-vejs[- ]?stretch\p{L}*|firevejs\p{L}*|4-way[- ]stretch|four-way stretch)/iu);
    if (four) return { value: '4-way stretch', found: four[0] };
    const panel = text.match(/(stretch[- ]?paneler\p{L}*|stretch[- ]?panels?|paneler i stretch\p{L}*|stretch ?materiale\p{L}*)/iu);
    if (panel) return { value: 'Stretch panels', found: panel[0] };
    const some = text.match(/(?<![\p{L}])(stretch|strækbar\p{L}*)(?![\p{L}])/iu);
    return some ? { value: 'Stretch mentioned', found: some[0] } : null;
  },
  ventilation(text) {
    const m = text.match(/(ventilationslynlås\p{L}*|ventilationsåbning\p{L}*|ventilation zips?|vent(?:ilation)? zippers?|pit zips?|lynlåse? i siden til ventilation)/iu);
    return m ? { value: 'Zip vents', found: m[0] } : null;
  },
  pockets(text) {
    const total = text.match(/(?<![\p{L}\d])(\d{1,2}|en|to|tre|fire|fem|seks|syv|otte|one|two|three|four|five|six|seven|eight)\s(?:lommer|pockets)(?![\p{L}])/iu);
    if (total) return { value: `${count(total[1])} pockets`, found: total[0] };
    const kinds = new Map();
    for (const m of all(text, /(?<![\p{L}\d])(\d|en|et|to|tre|fire|one|two|three|four)\s(?:\p{L}+\s){0,2}?(hånd|ben|lår|bag|side)(?:lommer?)(?![\p{L}])/giu))
      if (!kinds.has(m[2].toLowerCase())) kinds.set(m[2].toLowerCase(), count(m[1]));
    if (!kinds.size) return null;
    const names = { hånd: 'hand', ben: 'leg', lår: 'thigh', bag: 'back', side: 'side' };
    return { value: [...kinds].map(([k, n]) => `${n} ${names[k]}`).join(', ') + ' (may not be all)', found: 'pocket list' };
  },
  fit(text) {
    const m = text.match(/(?<![\p{L}])(regular|slim|relaxed|comfort|loose|athletic|straight)[- ]fit(?![\p{L}])/iu);
    return m ? { value: `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} fit`, found: m[0] } : null;
  },
};

// Shop-wide terms, read from the whole page.
export const TERM_RULES = {
  returnWindow(text) {
    const until = text.match(/returret (?:indtil|frem til|til) (\d{1,2}[./]\d{1,2}[./]\d{2,4})/i);
    if (until) return { value: `until ${until[1]}`, found: until[0] };
    // The shop's own window first; the statutory 14 days of "fortrydelsesret" only as a last resort.
    const days = text.match(/(\d{1,3}) dages (?:fuld |udvidet |gratis )?(?:returret|returnering|retur|bytte)/i) || text.match(/(\d{1,3}) dages fortrydelsesret/i) || text.match(/(\d{1,3})[- ]days? returns?/i);
    return days ? { value: `${days[1]} days`, found: days[0] } : null;
  },
  returnCost(text) {
    const free = text.match(/(gratis retur(?:fragt|nering)?(?![\p{L}])|fri retur(?:fragt)?(?![\p{L}])|free returns?)/iu);
    if (free) return { value: 0, found: free[0] };
    const paid = text.match(/(?:returfragt|returlabel|returneringsgebyr|returgebyr|return (?:fee|label|shipping))[^.\d]{0,25}(\d{2,3})(?:,-|\s?kr| DKK)/i);
    return paid ? { value: Number(paid[1]), found: paid[0] } : null;
  },
  delivery(text) {
    const over = text.match(/(?:fri fragt|gratis fragt|free (?:shipping|delivery))\s(?:ved køb )?(?:over|on orders over)\s(?:DKK\s)?(\d{2,5})/i);
    if (over) return { value: 0, over: Number(over[1]), found: over[0] };
    const free = text.match(/(fri fragt|gratis fragt|free (?:shipping|delivery))(?![\p{L}])(?!\s(?:ved|over|on|fra))/iu);
    return free ? { value: 0, found: free[0] } : null;
  },
};

function money(value) {
  const n = typeof value === 'number' ? value : /^\d+(\.\d{1,2})?$/.test(String(value)) ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 && n < 1_000_000 ? n : null;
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
  const product = emptyProduct(short.replace(/\s+(herre|dame)bukser$/i, ''), brand);
  product.mpn = clean(data.mpn, 60) || null;

  for (const item of variants.length ? variants : [data]) {
    const variant = { size: clean(item.size, 30) || null, colour: clean(item.color, 60) || null, gtin: gtinOf(item) };
    variant.key = variantKey(variant);
    if (!product.variants.some((v) => v.key === variant.key)) product.variants.push(variant);
    const offer = [item.offers].flat()[0];
    const price = money(offer?.price ?? offer?.priceSpecification?.price ?? offer?.lowPrice);
    if (!offer || price === null) continue;
    product.offers.push({ ...source, variant: variant.key, price, currency: clean(offer.priceCurrency || offer.priceSpecification?.priceCurrency, 3) || null, availability: availabilityOf(offer) });
  }

  const weight = data.weight?.value;
  if (weight !== undefined) {
    const grams = String(weight).match(/^(\d+(?:\.\d+)?)\s?(g)?$/i);
    if (grams && (grams[2] || /^(GRM|g)$/i.test(data.weight.unitCode || data.weight.unitText || '')))
      product.facts.weight = [{ value: `${grams[1]} g`, found: 'weight', via: 'structured data', ...source }];
  }
  const page = visibleText(html);
  const description = clean(data.description, 8000);
  // Description and specification section together, so a measured rating beats a bare claim.
  addFacts(product, `${description} | ${specSection(page)}`, source, 'product text');
  if (!product.facts.material && typeof data.material === 'string')
    product.facts.material = [{ value: clean(data.material), found: 'material', via: 'structured data', ...source }];
  addTerms(product, page, source);
  return product;
}

export function fromText(input, { name, brand, shop, url, date }) {
  if (/application\/ld\+json/i.test(input)) return fromHtml(input, url, date);
  const text = clean(input.replace(/<[^>]*>/g, ' '), 60_000);
  const title = clean(name, 160);
  if (!title) throw new ExtractError('Give the product a name.');
  const source = { shop: clean(shop, 80) || shopName(url) || 'pasted text', url: url || null, date };
  const product = emptyProduct(title, clean(brand, 80) || null);
  addFacts(product, text, source, 'pasted text');
  addTerms(product, text, source);
  // A price is taken only when the pasted text holds exactly one.
  const prices = unique(all(text, /(?:DKK\s?(\d{2,6}(?:[.,]\d{2})?))|(?<![\d.,])(\d{1,2}\.\d{3}|\d{2,6})(?:,(\d{2}|-))?\s?(?:kr\.?|DKK|,-)/gi)
    .map((m) => m[1] ? Number(m[1].replace(',', '.')) : Number(m[2].replace('.', '') + (m[3] && m[3] !== '-' ? '.' + m[3] : ''))));
  if (prices.length === 1) {
    const variant = { size: null, colour: null, gtin: null };
    variant.key = variantKey(variant);
    product.variants.push(variant);
    product.offers.push({ ...source, variant: variant.key, price: prices[0], currency: 'DKK', availability: null });
  }
  return product;
}
