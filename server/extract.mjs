// Turn a product page or pasted text into facts and hints. A fact comes only from structured
// data: JSON-LD, or a specification row with a clear name and value. Everything read from
// running text is a hint for the user to confirm. No descriptions or pictures are kept.
import { validGtin, emptyProduct, variantKey } from '../public/lib/model.js';
import { factHints, termHints, priceHints } from './hints.mjs';
import { offersOf, readOffer, structuredTerms } from './offers.mjs';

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
// Cells matter only to the shop terms: a label in one and a figure in another make no button.
const CELL = /^<(?:td|th|dt|dd)(?![a-z])/i;
function scan(html, cells = false) {
  const text = [], scripts = [], rows = [], headings = [];
  const table = tableReader(rows, headings);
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
    else if (cells && CELL.test(html.slice(open, open + 5))) text.push('¦ ');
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
  return { text: text.join(''), scripts, rows, headings };
}

// Between a specification heading and its table only empty wrappers are expected.
const WRAPPER = new Set(['div', 'section', 'span', 'br', 'hr']);
const CARD = /\s(?:class|id|aria-label|data-[a-z-]+)\s*=\s*["'][^"']*(?:(?<![^"'\s])(?:product|produkt)(?![^"'\s])|card|kort|relat|other|andre|similar|lignende|recommend|anbefal|teaser|tile|slider|carousel|swiper|review|anmeld|compar|upsell|recently[-_]*viewed|sidst[-_]*sete|you[-_]*may[-_]*also[-_]*like|tilbehør|size[-_]*guide|navigation|cross[-_]*sell|bundle|suggest|recs|accessor|also[-_]*bought|cart|footer|products|produkter|(?:product|produkt)[-_]*(?:list|grid|item|row))/i;

// Headings, and specification rows with the table they sit in: <tr> with a name cell and one value
// cell, <dt>/<dd> pairs, and the same written with role="row". Other cell counts are not read.
// A table remembers the heading above it, and whether it follows that heading with nothing but
// plain wrappers in between: no text, link or picture, and nothing that looks like a product card.
function tableReader(rows, headings) {
  let row = null, cell = null, term = null, heading = null, plain = true, tables = 0;
  const open = [];
  const words = (parts) => decodeEntities(parts.join('')).replace(/\s+/g, ' ').trim();
  const add = (name, value) => rows.push({ name, value, table: open.at(-1) ?? null });
  const close = () => {
    const value = words(cell.parts);
    if (cell.kind === 'dt') term = value;
    else if (cell.kind === 'dd') { if (term) add(term, value); term = null; }
    else row?.cells.push({ value, head: cell.tag === 'th' });
    cell = null;
  };
  return {
    text: (s) => {
      if (heading && heading.parts.length < 60) heading.parts.push(s);
      else if (s.trim()) plain = false;
      if (cell && cell.parts.length < 60) cell.parts.push(s);
    },
    tag(raw) {
      const m = raw.match(/^<(\/?)([a-z0-9]+)/i);
      if (!m) return;
      const closing = m[1] === '/', tag = m[2].toLowerCase();
      if (/^h[1-6]$/.test(tag)) {
        if (!closing) heading = { level: Number(tag[1]), parts: [] };
        else if (heading) { headings.push({ level: heading.level, text: words(heading.parts) }); heading = null; plain = true; }
        return;
      }
      if (closing) {
        if (cell && tag === cell.tag && --cell.depth === 0) close();
        if (row && tag === row.tag && --row.depth === 0) {
          const [name, value, ...more] = row.cells;
          if (value && !more.length && !value.head) add(name.value, value.value);
          row = null;
        }
        if (open.length && tag === open.at(-1).tag && --open.at(-1).depth === 0) { open.pop(); term = null; }
        return;
      }
      const role = raw.match(/\srole\s*=\s*["']?(table|row|rowheader|cell)(?![a-z])/i)?.[1].toLowerCase();
      if (cell && tag === cell.tag) cell.depth++;
      if (row && tag === row.tag) row.depth++;
      if (open.length && tag === open.at(-1).tag) open.at(-1).depth++;
      if (tag === 'caption' && open.length) open.at(-1).plain = false;
      if (tag === 'table' || tag === 'dl' || role === 'table') { open.push({ tag, depth: 1, id: ++tables, heading: headings.length - 1, plain: plain && !CARD.test(raw) }); return; }
      if (plain && !open.length && !heading && (!WRAPPER.has(tag) || CARD.test(raw))) plain = false;
      if (tag === 'tr' || role === 'row') row = { tag, depth: 1, cells: [] };
      else if (tag === 'dt' || tag === 'dd' || (row && (tag === 'th' || tag === 'td' || role === 'cell' || role === 'rowheader')))
        cell = { tag, depth: 1, parts: [], kind: tag === 'dt' || tag === 'dd' ? tag : 'cell' };
    },
  };
}

const RELATED = /relater|andre (?:købte|kunder|så)|du (?:vil|må|kan) (?:måske|også)|lignende|passer (?:godt )?(?:til|sammen)|you may|related|similar|also (?:like|bought)|anbefal|recommend|sammenlign|compare/i;
const SPEC = /specifikation|specification|produktdata|detaljer/i;

// The product's own specification rows: the first table right under the page's one specification
// heading that is not part of a section about other products. When in doubt, rows are not "own".
export function specRows(html) {
  const { rows, headings } = scan(html);
  let related = 0;
  const spec = headings.map((h, i) => {
    if (related && h.level <= related) related = 0;
    if (!related && RELATED.test(h.text)) related = h.level;
    return !related && SPEC.test(h.text) ? i : -1;
  }).filter((i) => i >= 0);
  const table = spec.length === 1 ? rows.find((r) => r.table && r.table.heading === spec[0] && r.table.plain)?.table : null;
  return rows.map((r) => ({ name: r.name, value: r.value, own: Boolean(table) && r.table?.id === table.id }));
}

export const visibleText = (html) => decodeEntities(scan(html).text).replace(/\s+/g, ' ').trim();

export function jsonLdProducts(html) {
  const found = [];
  const walk = (node, depth, main = false) => {
    if (depth > 6 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, depth + 1, main));
    const type = [node['@type']].flat();
    if (type.includes('ProductGroup') || type.includes('Product')) return found.push(main ? Object.assign(node, { isMain: true }) : node);
    walk(node['@graph'], depth + 1); walk(node.mainEntity, depth + 1, true);
  };
  for (const { attributes, body } of scan(html).scripts) {
    if (!/type\s*=\s*["']?application\/ld\+json/i.test(attributes)) continue;
    try { walk(JSON.parse(body.replace(/[\u0000-\u001f]+/g, ' ')), 0); } catch { /* broken block: ignore */ }
  }
  return found;
}

// The page's own product among all it describes (related products are often described too).
export function mainProduct(html, url) {
  const found = jsonLdProducts(html);
  const plain = (s) => clean(s, 160).toLowerCase();
  const path = (u) => { try { return new URL(u, url).pathname.replace(/\/$/, ''); } catch { return null; } };
  const title = plain(scan(html).headings.find((h) => h.level === 1)?.text ?? '');
  const tiers = [
    found.filter((p) => p.isMain),
    found.filter((p) => title && plain(p.name) && (title.includes(plain(p.name)) || plain(p.name).includes(title))),
    found.filter((p) => url && [p.url, p.mainEntityOfPage?.['@id'] ?? p.mainEntityOfPage].some((u) => typeof u === 'string' && path(u) === path(url))),
    found,
  ];
  const best = tiers.find((t) => t.length) ?? [];
  return best.find((p) => p.hasVariant) ?? best[0] ?? null;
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
// A row elsewhere on the page may be about another product: it is only something to check.
function rowHints(rows, source) {
  return rows.flatMap(({ name, value }) => {
    const key = rowKey(clean(name, 60)), shown = clean(value, 120);
    return key && shown ? [{ id: crypto.randomUUID(), key, value: shown, sentence: `In a table that may be about another product: ${clean(name, 40)}: ${shown}`.slice(0, 195), ...source }] : [];
  }).slice(0, 8);
}

const UNITS = { GRM: 'g', KGM: 'kg', MMT: 'mm', CMT: 'cm', P1: '%' };
function property(p) {
  if (!['string', 'number', 'boolean'].includes(typeof p?.value)) return ['', ''];
  const unit = clean(p.unitText || (p.unitCode ? UNITS[p.unitCode] ?? p.unitCode : ''), 20);
  return [String(p.name ?? ''), unit && !String(p.value).endsWith(unit) ? `${p.value} ${unit}` : String(p.value)];
}

const gtinOf = (o) => [o.gtin13, o.gtin, o.gtin12, o.gtin14, o.gtin8].map((g) => String(g ?? '')).find(validGtin) ?? null;
const brandOf = (o) => clean(typeof o.brand === 'string' ? o.brand : o.brand?.name, 80) || null;

export function shopName(url) {
  if (!url) return null;
  return new URL(url).hostname.replace(/^www\./, '');
}

export class ExtractError extends Error {}

// A shop's own page about returns or delivery, for terms the product page does not state.
// What it says is shown as hints.
export function termsFromHtml(html, url, date) {
  const hints = termHints(decodeEntities(scan(html, true).text), { shop: shopName(url), url, date });
  if (!hints.length) throw new ExtractError('Nothing about returns or delivery was found on that page. You can enter the terms yourself.');
  return hints;
}

export function fromHtml(html, url, date) {
  const data = mainProduct(html, url);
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

  product.page = url || null;
  product.via = 'page';
  const offers = [], doubtful = new Map();
  for (const item of variants.length ? variants : [data]) {
    const variant = { size: clean(item.size, 30) || null, colour: clean(item.color, 60) || null, gtin: gtinOf(item) };
    variant.key = variantKey(variant);
    if (!product.variants.some((v) => v.key === variant.key)) product.variants.push(variant);
    // Every offer counts: a shop may list a sold-out one before the one you can buy.
    for (const found of offersOf(item.offers)) {
      const offer = readOffer(found, date);
      offers.push(offer);
      if (offer.price === null) continue;
      if (!offer.reasons.length) {
        const entry = { ...source, variant: variant.key, price: offer.price, currency: offer.currency, availability: offer.availability };
        if (!product.offers.some((o) => o.variant === entry.variant && o.price === entry.price && o.availability === entry.availability)) product.offers.push(entry);
        continue;
      }
      const sentence = `Shop data says ${offer.price} ${offer.currency ?? ''}, but ${offer.reasons.join('; ')}`.slice(0, 195);
      if (doubtful.size < 6) doubtful.set(sentence, { id: crypto.randomUUID(), key: 'price', value: offer.price, currency: offer.currency, sentence, ...source });
    }
  }
  const terms = structuredTerms(offers);
  product.terms = terms.facts.map((t) => ({ ...t, found: 'offer data', via: 'structured data', ...source }));

  const weight = data.weight?.value;
  if (weight !== undefined) {
    const grams = String(weight).match(/^(\d+(?:\.\d+)?)\s?(g)?$/i);
    if (grams && (grams[2] || /^(GRM|g)$/i.test(data.weight.unitCode || data.weight.unitText || '')))
      product.facts.weight = [{ value: `${grams[1]} g`, found: 'weight', via: 'structured data', ...source }];
  }
  if (typeof data.material === 'string' && clean(data.material))
    product.facts.material = [{ value: clean(data.material), found: 'material', via: 'structured data', ...source }];
  addRows(product, [data.additionalProperty ?? []].flat().slice(0, 100).map(property), source, 'structured data');
  const { text } = scan(html);
  const rows = specRows(html);
  addRows(product, rows.filter((r) => r.own).map((r) => [r.name, r.value]), source, 'specification row');

  const page = decodeEntities(text);
  // Some shops leave list marks like "\*" in the description.
  const description = decodeEntities(String(data.description ?? '').slice(0, 8000)).replace(/(?:\\+\*?)+/g, ' | ');
  // Product claims are looked for only in the description and specification section.
  product.hints = [...doubtful.values(), ...terms.doubts.map((d) => ({ id: crypto.randomUUID(), ...d, ...source })), ...rowHints(rows.filter((r) => !r.own), source), ...factHints(`${description}\n${specSection(page.replace(/\s+/g, ' '))}`, source), ...termHints(decodeEntities(scan(html, true).text), source)];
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
  product.page = url || null;
  product.via = 'paste';
  product.shop = source.shop;
  product.hints = [...priceHints(text, source), ...factHints(text, source), ...termHints(decodeEntities(scan(input.slice(0, 200_000), true).text).slice(0, 60_000), source)];
  return product;
}
