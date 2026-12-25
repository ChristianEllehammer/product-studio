import { FACTS, TERMS, addShopTerms, mergeProducts, matchProducts, describeMatch, factOf, termOf, sizesOf, shopOffers, cheapestSwap, deliveryFor, cleanProduct, cleanOwned, exportComparison, importComparison, safeUrl } from './lib/model.js';

const $ = (s) => document.querySelector(s);
const KEY = 'product-studio/v2', OWNED = 'product-studio/owned';
const today = () => new Date().toISOString().slice(0, 10);
const kr = (n, currency = 'DKK') => `${Math.round(n).toLocaleString('en-GB')} ${currency === 'DKK' ? 'kr' : currency ?? ''}`;
// In stock comes first: an unbuyable bargain must not head the list.
const rank = ({ swap }) => (!swap ? 2e9 : swap.cost.total + (swap.offer.stock === 'out of stock' ? 1e9 : 0));
const wide = matchMedia('(min-width: 900px)');

// Elements are built with text nodes only, so shop text can never become markup.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const stored = read(KEY) ?? {};
const state = {
  products: (Array.isArray(stored.products) ? stored.products : []).map(cleanProduct).filter(Boolean),
  size: typeof stored.size === 'string' ? stored.size : '',
  apart: Array.isArray(stored.apart) ? stored.apart : [],
  owned: cleanOwned(read(OWNED)) ?? { name: null, refund: null, returnCost: null, facts: {} },
  onlyDiff: false,
};

function say(message) { $('#status').textContent = message; }
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ products: state.products, size: state.size, apart: state.apart }));
    localStorage.setItem(OWNED, JSON.stringify(state.owned));
  } catch { say('This browser will not store data. Export before you close the page.'); }
}

function addProduct(incoming) {
  const twin = state.products.findIndex((p) => matchProducts(p, incoming) === 'exact');
  if (twin >= 0) {
    state.products[twin] = mergeProducts(state.products[twin], incoming, today());
    return `${state.products[twin].name}: same product, now with ${shopOffers(state.products[twin]).length} shop offer(s).`;
  }
  // Terms already read or entered for this shop also cover the new product.
  for (const t of state.products.flatMap((p) => p.terms))
    if (incoming.offers.some((o) => o.shop === t.shop) && !incoming.terms.some((x) => x.shop === t.shop && x.key === t.key)) incoming.terms.push({ ...t });
  state.products.push(incoming);
  return `Added ${incoming.name}.`;
}

// ---------- rendering ----------

const title = (p) => [p.brand, p.name].filter(Boolean).join(' ');
const sourceLine = (o) => h('span', { class: 'src' }, safeUrl(o.url) ? h('a', { href: safeUrl(o.url), target: '_blank', rel: 'noopener noreferrer' }, o.shop) : o.shop, o.date ? ` · ${o.date}` : '', o.via === 'entered by you' ? ' · entered by you' : '');

function factCell(p, key, label) {
  const { best, differs } = factOf(p, key);
  return h('div', { class: 'fact' },
    best ? h('span', { class: 'value' }, String(best.value)) : h('span', { class: 'unknown' }, 'unknown'),
    best && sourceLine(best),
    h('button', { type: 'button', class: differs ? 'mini differs' : 'mini', 'data-focus': `${p.id}:${key}`, 'aria-label': `${differs ? 'Sources differ. ' : ''}${best ? 'Check or correct' : 'Add'} ${label} for ${title(p)}`, onclick: () => openEdit(p.id, key, label) }, differs ? 'Sources differ' : best ? 'Edit' : 'Add'));
}

function termCell(p, key, label) {
  return h('div', { class: 'fact' }, shopOffersOrShops(p).map((shop) => {
    const term = termOf(p, shop, key);
    const shown = !term ? null : key === 'returnWindow' ? term.value : term.value === 0 ? (term.over ? `free over ${kr(term.over)}` : 'free') : kr(term.value);
    return h('div', { class: 'term' }, h('span', { class: 'shop' }, shop), ' ',
      shown === null ? h('span', { class: 'unknown' }, 'unknown') : h('span', { class: 'value' }, shown),
      term && sourceLine(term),
      h('button', { type: 'button', class: 'mini', 'data-focus': `${p.id}:${key}:${shop}`, 'aria-label': `${term ? 'Check or correct' : 'Add'} ${label} at ${shop} for ${title(p)}`, onclick: () => openEdit(p.id, key, label, shop) }, term ? 'Edit' : 'Add'));
  }));
}
const shopOffersOrShops = (p) => [...new Set([...p.offers, ...p.terms].map((o) => o.shop))];

function ownedCell(key, label) {
  const value = state.owned.facts[key];
  return h('div', { class: 'fact' },
    value ? h('span', { class: 'value' }, value) : h('span', { class: 'unknown' }, 'not entered'),
    h('button', { type: 'button', class: 'mini', 'data-focus': `owned:${key}`, 'aria-label': `${value ? 'Change' : 'Add'} ${label} for your pair`, onclick: () => openEdit(null, key, label) }, value ? 'Edit' : 'Add'));
}

function ledgerRow({ p, swap }) {
  const offers = shopOffers(p, state.size);
  const head = h('div', { class: 'who' },
    h('h3', {}, title(p)),
    h('button', { type: 'button', class: 'mini', 'aria-label': `Remove ${title(p)}`, onclick: () => { state.products = state.products.filter((x) => x.id !== p.id); say(`Removed ${title(p)}.`); changed(); $('#add-open').focus(); } }, 'Remove'));
  const listed = sizesOf(p).join(', ');
  const matched = p.matches.map((m) => h('p', { class: 'matched' }, `${m.by === 'you' ? 'Treated as one by you' : 'Treated as one automatically'}${m.date ? ` on ${m.date}` : ''}: ${m.note}.`));
  if (!swap) return h('li', {}, head, matched, h('p', { class: 'none' }, h('span', { class: 'unknown' }, state.size && !offers.length ? `No offer in size ${state.size}` : 'No price in DKK recorded'), state.size && listed ? ` · listed sizes: ${listed}` : ''));
  const elsewhere = shopOffersOrShops(p).filter((s) => p.offers.some((o) => o.shop === s) && !offers.some((o) => o.shop === s));
  const { offer, cost } = swap;
  const sum = h('dl', { class: 'sum' }, cost.parts.map((part) => h('div', { class: part.amount === null ? 'missing' : '' },
    h('dt', {}, part.label), h('dd', {}, part.amount === null ? '?' : part.amount < 0 ? `− ${kr(-part.amount)}` : kr(part.amount)))));
  return h('li', {}, head,
    h('p', { class: 'total' }, h('strong', {}, cost.total < 0 ? `${kr(-cost.total)} back` : kr(cost.total)), h('span', {}, cost.missing.length ? ` so far · ${cost.missing.join(', ')} unknown` : ' all in')),
    sum,
    h('p', { class: 'offer' }, `${offer.stock === 'out of stock' ? 'Out of stock' : offer.stock === 'in stock' ? 'In stock' : 'Stock unknown'} at `, sourceLine(offer),
      offer.max > offer.price ? ` · ${kr(offer.price)}–${kr(offer.max)} by size and colour` : '',
      state.size && !offer.sizeConfirmed ? ` · size ${state.size} not confirmed` : ''),
    (offers.length > 1 || elsewhere.length > 0) && h('ul', { class: 'others', 'aria-label': 'All shops' }, offers.map((o) => h('li', {}, `${o.shop}: ${kr(o.price, o.currency)}${o.max > o.price ? `–${kr(o.max, o.currency)}` : ''}, ${o.stock}${deliveryFor(p, o.shop, o.price) === 0 ? ', free delivery' : ''}`)), elsewhere.map((shop) => h('li', {}, `${shop}: size ${state.size} not listed`))),
    matched);
}

function renderCompare(products) {
  const rows = [
    ...FACTS.map(([key, label]) => ({ label, values: products.map((p) => factOf(p, key).best?.value), own: state.owned.facts[key], cell: (p) => factCell(p, key, label), ownCell: () => ownedCell(key, label) })),
    ...TERMS.map(([key, label]) => ({ label, values: products.map((p) => JSON.stringify(shopOffersOrShops(p).map((s) => termOf(p, s, key)?.value ?? null))), cell: (p) => termCell(p, key, label), ownCell: () => h('span', { class: 'quiet' }, '—') })),
  ].filter((r) => {
    if (!state.onlyDiff) return true;
    const values = [...r.values, ...(r.own ? [r.own] : [])];
    return values.some((v) => v === undefined) || new Set(values.map(String)).size > 1;
  });
  const owned = state.owned.name || 'Your pair';
  if (wide.matches) {
    return h('div', { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': 'Comparison table' }, h('table', {},
      h('thead', {}, h('tr', {}, h('td', {}), h('th', { scope: 'col', class: 'own' }, owned), products.map((p) => h('th', { scope: 'col' }, title(p))))),
      h('tbody', {}, rows.map((r) => h('tr', {}, h('th', { scope: 'row' }, r.label), h('td', { class: 'own' }, r.ownCell()), products.map((p) => h('td', {}, r.cell(p))))))));
  }
  // Narrow screens: one block per attribute, so values of the same kind sit under each other.
  return h('div', { class: 'stack' }, rows.map((r) => h('section', {}, h('h3', {}, r.label),
    h('dl', {}, h('div', { class: 'own' }, h('dt', {}, owned), h('dd', {}, r.ownCell())), products.map((p) => h('div', {}, h('dt', {}, title(p)), h('dd', {}, r.cell(p))))))));
}

function renderMatches() {
  const found = [];
  state.products.forEach((a, i) => state.products.slice(i + 1).forEach((b) => {
    const pair = [a.id, b.id].join('+');
    if (!state.apart.includes(pair) && matchProducts(a, b) === 'possible') found.push({ a, b, pair });
  }));
  $('#matches').replaceChildren(...found.map(({ a, b, pair }) => h('div', { class: 'match' },
    h('p', {}, `“${title(a)}” and “${title(b)}” have matching names. Same product?`),
    h('p', { class: 'quiet' }, `There is ${describeMatch(a, b).note.replace('. Matched on brand and name only', '')}.`, FACTS.filter(([k]) => (k === 'material' || k === 'weight') && a.facts[k] && b.facts[k] && factOf(a, k).best.value !== factOf(b, k).best.value).map(([k, label]) => k === 'material' ? ' Material differs.' : ` ${label}: ${factOf(a, k).best.value} against ${factOf(b, k).best.value}.`)),
    h('button', { type: 'button', onclick: () => { state.products = state.products.filter((p) => p.id !== b.id).map((p) => (p.id === a.id ? mergeProducts(a, b, today()) : p)); say('Merged into one product.'); changed(); } }, 'Treat as one'),
    h('button', { type: 'button', onclick: () => { state.apart.push(pair); changed(); } }, 'Keep apart'))));
}

function render() {
  const focus = document.activeElement?.dataset?.focus;
  const ranked = state.products.map((p) => ({ p, swap: cheapestSwap(p, state.size, state.owned) }))
    .sort((a, b) => rank(a) - rank(b));
  const any = ranked.length > 0;
  $('#empty').hidden = any;
  $('#cost').hidden = $('#facts').hidden = !any;
  renderMatches();
  $('#ledger').replaceChildren(...ranked.map(ledgerRow));
  $('#compare').replaceChildren(...(any ? [renderCompare(ranked.map((r) => r.p))] : []));
  $('#sizes').replaceChildren(...[...new Set(state.products.flatMap(sizesOf))].map((s) => h('option', { value: s })));
  if (focus) document.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus();
}
function changed() { save(); render(); }

// ---------- editing one fact ----------

let editing = null;
function openEdit(id, key, label, shop) {
  const p = state.products.find((x) => x.id === id);
  editing = { id, key, shop };
  $('#edit-title').textContent = `${label}${shop ? ` at ${shop}` : ''} · ${p ? title(p) : 'your pair'}`;
  const list = !p ? [] : shop ? p.terms.filter((t) => t.key === key && t.shop === shop) : p.facts[key] ?? [];
  $('#edit-sources').replaceChildren(...list.map((o) => h('li', {}, h('strong', {}, String(o.value)), ' ', sourceLine(o), o.found ? h('span', { class: 'quiet' }, ` · matched “${o.found}” in ${o.via}`) : '')));
  const money = key === 'returnCost' || key === 'delivery';
  const input = $('#edit-form').elements.value;
  $('#edit-form').reset();
  input.type = money ? 'number' : 'text';
  if (money) input.min = '0'; else input.removeAttribute('min');
  input.value = p ? '' : state.owned.facts[key] ?? '';
  input.required = Boolean(p);
  $('#edit-label').textContent = money ? 'Your figure, DKK' : p ? 'Your value' : 'Value (empty to clear)';
  $('#edit-url').hidden = !p;
  $('#terms-form').hidden = !shop;
  $('#terms-form').reset();
  $('#edit-error').textContent = '';
  $('#edit').showModal();
  input.focus();
}

$('#edit-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const { id, key, shop } = editing;
  const value = event.target.elements.value.value.trim();
  if (!id) {
    if (value) state.owned.facts[key] = value.slice(0, 200); else delete state.owned.facts[key];
  } else {
    const p = state.products.find((x) => x.id === id);
    const note = { value: shop && key !== 'returnWindow' ? Number(value) : value, found: null, via: 'entered by you', shop: shop ?? 'you', url: safeUrl(event.target.elements.url.value), date: today() };
    if (shop) addShopTerms(state.products, shop, [{ key, ...note }]);
    else p.facts[key] = [...(p.facts[key] ?? []).filter((o) => o.via !== 'entered by you'), note];
  }
  $('#edit').close();
  say('Saved.');
  changed();
});

async function post(body) {
  const response = await fetch('/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? 'The import failed.');
  return data;
}
async function busy(form, task, errorBox) {
  const button = form.querySelector('button');
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Reading…';
  errorBox.textContent = '';
  try { await task(); } catch (error) { errorBox.textContent = error.message === 'Failed to fetch' ? 'The local server is not running.' : error.message; } finally { button.disabled = false; button.textContent = label; }
}

$('#terms-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target, { shop } = editing;
  busy(form, async () => {
    const { terms } = await post({ url: form.elements.url.value, shop });
    const keys = new Set(terms.map((t) => t.key));
    addShopTerms(state.products, shop, terms);
    $('#edit').close();
    say(`Read from ${shop}: ${TERMS.filter(([k]) => keys.has(k)).map(([, l]) => l.toLowerCase()).join(', ')}.`);
    changed();
  }, $('#edit-error'));
});

// ---------- adding ----------

$('#add-open').addEventListener('click', () => { $('#add-error').textContent = ''; $('#add').showModal(); });
for (const form of [$('#url-form'), $('#text-form')]) {
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    busy(form, async () => {
      const { product } = await post(Object.fromEntries(new FormData(form)));
      const clean = cleanProduct(product);
      if (!clean) throw new Error('No product was found.');
      const message = addProduct(clean);
      form.reset();
      $('#add').close();
      say(message);
      changed();
    }, $('#add-error'));
  });
}

// ---------- your pair, export, import ----------

function fillOwned() {
  const f = $('#owned-form').elements;
  f.namedItem('name').value = state.owned.name ?? '';
  f.refund.value = state.owned.refund ?? '';
  f.returnCost.value = state.owned.returnCost ?? '';
  f.size.value = state.size;
}
$('#owned-form').addEventListener('submit', (e) => e.preventDefault());
$('#owned-form').addEventListener('input', (event) => {
  const f = event.currentTarget.elements;
  const number = (v) => (v === '' || Number(v) < 0 ? null : Number(v));
  Object.assign(state.owned, { name: f.namedItem('name').value || null, refund: number(f.refund.value), returnCost: number(f.returnCost.value) });
  state.size = f.size.value.trim();
  changed();
});
$('#only-diff').addEventListener('change', (e) => { state.onlyDiff = e.target.checked; render(); });
wide.addEventListener('change', render);

$('#export').addEventListener('click', () => $('#export-dialog').showModal());
$('#export-save').addEventListener('click', () => {
  const data = exportComparison(state, $('#include-owned').checked);
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  h('a', { href: url, download: 'product-studio-comparison.json' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('#export-dialog').close();
  say(`Exported ${data.products.length} product(s).`);
});

function load(data) {
  const next = importComparison(data);
  const messages = next.products.map(addProduct);
  if (next.size && !state.size) state.size = next.size;
  if (next.owned) state.owned = next.owned;
  fillOwned();
  say(`Imported ${messages.length} product(s).`);
  changed();
}
$('#import-file').addEventListener('change', async (event) => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  try {
    if (file.size > 2_000_000) throw new Error('That file is too large.');
    load(JSON.parse(await file.text()));
  } catch (error) { say(error instanceof SyntaxError ? 'That file is not readable JSON.' : error.message); }
});
$('#load-example').addEventListener('click', async () => {
  try { load(await (await fetch('/example.json')).json()); } catch { say('The example could not be loaded.'); }
});

fillOwned();
render();
