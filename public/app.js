import { FACTS, TERMS, addShopTerms, addShopHints, addProduct, mergePair, undoMerge, canUndo, confirmHint, openHints, shops, uniqueIds, compareSwaps, matchProducts, describeMatch, factOf, termOf, sizesOf, shopOffers, cheapestSwap, deliveryFor, cleanProduct, cleanOwned, exportComparison, importComparison, safeUrl } from './lib/model.js';

const $ = (s) => document.querySelector(s);
const KEY = 'product-studio/v3', OWNED = 'product-studio/owned';
const today = () => new Date().toISOString().slice(0, 10);
const kr = (n, currency = 'DKK') => `${Math.round(n).toLocaleString('en-GB')} ${currency === 'DKK' ? 'kr' : currency ?? ''}`;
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

function restoreUndo(undo) {
  const originals = (Array.isArray(undo?.originals) ? undo.originals : []).map(cleanProduct).filter(Boolean);
  const merged = cleanProduct(undo?.merged);
  return originals.length === 2 && merged ? { originals, merged } : null;
}
const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const stored = read(KEY) ?? {};
const state = {
  products: uniqueIds((Array.isArray(stored.products) ? stored.products : []).map(cleanProduct).filter(Boolean)),
  undo: restoreUndo(stored.undo),
  size: typeof stored.size === 'string' ? stored.size : '',
  apart: Array.isArray(stored.apart) ? stored.apart : [],
  owned: cleanOwned(read(OWNED)) ?? { name: null, refund: null, returnCost: null, facts: {} },
  onlyDiff: false,
};

function say(message) { $('#status').textContent = message; }
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ products: state.products, size: state.size, apart: state.apart, undo: state.undo }));
    localStorage.setItem(OWNED, JSON.stringify(state.owned));
  } catch { say('This browser will not store data. Export before you close the page.'); }
}

function add(incoming) {
  const result = addProduct(state.products, incoming, today());
  state.products = result.products;
  if (result.undo) state.undo = result.undo;
  return result.message;
}

// ---------- rendering ----------

const title = (p) => [p.brand, p.name].filter(Boolean).join(' ');
const FROM = { 'structured data': 'structured data', 'specification row': 'specification row', 'entered by you': 'entered by you' };
const sourceLine = (o, name = o.shop) => h('span', { class: 'src' }, safeUrl(o.url) ? h('a', { href: safeUrl(o.url), target: '_blank', rel: 'noopener noreferrer' }, name) : name, o.date ? ` · ${o.date}` : '', o.confirmed ? ` · confirmed by you ${o.confirmed.date}` : FROM[o.via] ? ` · ${FROM[o.via]}` : '');

// What a confirm button says is exactly what pressing it records.
const hintValue = (hint) => {
  // A choice always names the currency it will record: "kr" in a text does not say which.
  const money = (n, currency) => `${n.toLocaleString('en-GB')} ${currency}`;
  if (hint.key === 'price') return money(hint.value, hint.currency ?? 'DKK');
  if (hint.key === 'delivery' || hint.key === 'returnCost') return hint.value === 0 ? (hint.over ? `free over ${money(hint.over, 'DKK')}` : 'free') : money(hint.value, 'DKK');
  return `“${hint.value}”`;
};
// The whole wording is in the sentence above and in the button's name; the face stays short.
const shortened = (s) => (s.length > 26 ? `${s.slice(0, 22).trimEnd()}…”` : s);
function setHint(p, hint, on, currency) {
  if (!confirmHint(state.products, p.id, hint.id, on ? today() : null, currency ?? (hint.key === 'price' ? 'DKK' : null))) return;
  say(on ? 'Confirmed by you.' : 'Confirmation taken back.');
  changed();
  document.querySelector(`[data-focus="${CSS.escape(`${on ? 'undo' : 'confirm'}:${hint.id}`)}"]`)?.focus();
}
const confirmButton = (p, hint, what) => hint.value !== null && h('button', { type: 'button', class: 'confirm', 'data-focus': `confirm:${hint.id}`, 'aria-label': `Confirm ${hintValue(hint)} as ${what} for ${title(p)}`, onclick: () => setHint(p, hint, true) }, hint.key === 'price' ? `Use ${hintValue(hint)}` : `Confirm ${shortened(hintValue(hint))}`);
const undoButton = (p, hintId, what) => h('button', { type: 'button', class: 'mini', 'data-focus': `undo:${hintId}`, 'aria-label': `Take back your confirmation of ${what} for ${title(p)}`, onclick: () => setHint(p, p.hints.find((x) => x.id === hintId), false) }, 'Undo');
// A sentence from the page: shown with its source, never counted until you confirm it.
const hintBlock = (p, hint, what, lead = 'check') => h('div', { class: 'hint' },
  h('span', { class: 'check-mark' }, lead), ' ', h('q', {}, hint.sentence), ' ', sourceLine(hint), confirmButton(p, hint, what));

function factCell(p, key, label) {
  const { best, differs } = factOf(p, key);
  const waiting = openHints(p, key);
  // Beside a fact, only a sentence with a different figure is worth showing at once.
  const figure = (v) => String(v).replace(/\D/g, '');
  const other = best && (key === 'weight' || key === 'waterproof') ? waiting.find((x) => figure(x.value) && !figure(best.value).startsWith(figure(x.value))) : null;
  const shown = best ? other : waiting[0];
  const rest = waiting.length - (shown ? 1 : 0);
  return h('div', { class: 'fact' },
    best ? h('span', { class: 'value' }, String(best.value)) : !shown && h('span', { class: 'unknown' }, 'unknown'),
    best && sourceLine(best),
    best?.hint && undoButton(p, best.hint, label),
    shown && hintBlock(p, shown, label, best ? 'page also says' : 'check'),
    h('button', { type: 'button', class: differs ? 'mini differs' : 'mini', 'data-focus': `${p.id}:${key}`, 'aria-label': `${differs ? 'Sources differ. ' : ''}${best || waiting.length ? 'Check or correct' : 'Add'} ${label} for ${title(p)}`, onclick: () => openEdit(p.id, key, label) }, differs ? 'Sources differ' : rest > 0 ? `${rest} more to check` : best || shown ? 'Edit' : 'Add'));
}

const termText = (key, term) => (key === 'returnWindow' ? term.value : term.value === 0 ? (term.over ? `free over ${kr(term.over)}` : 'free') : kr(term.value));
// Sentences suggesting something else than the term that counts.
const conflicting = (p, key, shop, term) => openHints(p, key, shop).filter((x) => x.value !== null && (x.value !== term.value || (x.over ?? 0) !== (term.over ?? 0)));
function termCell(p, key, label) {
  return h('div', { class: 'fact' }, shops(p).map((shop) => {
    const term = termOf(p, shop, key);
    const waiting = openHints(p, key, shop);
    const shown = term ? conflicting(p, key, shop, term)[0] : waiting[0];
    const rest = waiting.length - (shown ? 1 : 0);
    return h('div', { class: 'term' }, h('span', { class: 'shop' }, shop), ' ',
      term ? h('span', { class: 'value' }, termText(key, term)) : !shown && h('span', { class: 'unknown' }, 'unknown'),
      term && h('span', {}, ' ', sourceLine(term, 'source')),
      term?.hint && undoButton(p, term.hint, label),
      shown && hintBlock(p, shown, `${label} at ${shop}`, term ? 'page also says' : 'check'),
      h('button', { type: 'button', class: 'mini', 'data-focus': `${p.id}:${key}:${shop}`, 'aria-label': `${term || waiting.length ? 'Check or correct' : 'Add'} ${label} at ${shop} for ${title(p)}`, onclick: () => openEdit(p.id, key, label, shop) }, rest > 0 ? `${rest} more to check` : term || shown ? 'Edit' : 'Add'));
  }));
}

function ownedCell(key, label) {
  const value = state.owned.facts[key];
  return h('div', { class: 'fact' },
    value ? h('span', { class: 'value' }, value) : h('span', { class: 'unknown' }, 'not entered'),
    h('button', { type: 'button', class: 'mini', 'data-focus': `owned:${key}`, 'aria-label': `${value ? 'Change' : 'Add'} ${label} for your pair`, onclick: () => openEdit(null, key, label) }, value ? 'Edit' : 'Add'));
}

// No price yet: the amounts found in the pasted text are choices, and you can type one instead.
function priceChoices(p) {
  const choices = openHints(p, 'price');
  return h('div', { class: 'choices' }, choices.map((hint) => hintBlock(p, hint, 'the price', 'amount found')),
    h('button', { type: 'button', class: 'mini', 'data-focus': `${p.id}:price`, 'aria-label': `Type the price for ${title(p)}`, onclick: () => openEdit(p.id, 'price', 'Price', p.hints[0]?.shop ?? shops(p)[0]) }, 'Type the price'));
}

function ledgerRow({ p, swap }) {
  const offers = shopOffers(p, state.size);
  const head = h('div', { class: 'who' },
    h('h3', {}, title(p)),
    h('button', { type: 'button', class: 'mini', 'aria-label': `Remove ${title(p)}`, onclick: () => { state.products = state.products.filter((x) => x.id !== p.id); say(`Removed ${title(p)}.`); changed(); $('#add-open').focus(); } }, 'Remove'));
  const listed = sizesOf(p).join(', ');
  const matched = p.matches.map((m) => h('p', { class: 'matched' }, `${m.by === 'you' ? 'Treated as one by you' : 'Treated as one automatically'}${m.date ? ` on ${m.date}` : ''}: ${m.note}.`));
  const all = offers.length > 1 && h('ul', { class: 'others', 'aria-label': 'All prices' }, offers.map((o) => h('li', {}, `${o.shop}: ${kr(o.price, o.currency)}${o.max > o.price ? `–${kr(o.max, o.currency)}` : ''}, ${o.stock}${deliveryFor(p, o.shop, o.price) === 0 ? ', free delivery' : ''}`)));
  if (!swap) {
    const why = state.size && !offers.length && sizesOf(p).length ? `No offer in size ${state.size}` : offers.length ? `Price in ${offers[0].currency ?? 'an unstated currency'}; totals need DKK` : 'No price yet';
    return h('li', {}, head, matched, h('div', { class: 'none' }, h('p', {}, h('span', { class: 'unknown' }, why), state.size && listed ? ` · listed sizes: ${listed}` : ''), all, !offers.length && !listed && priceChoices(p)));
  }
  const elsewhere = shops(p).filter((s) => p.offers.some((o) => o.shop === s) && !offers.some((o) => o.shop === s));
  const { offer, cost } = swap;
  const sum = h('dl', { class: 'sum' }, cost.parts.map((part) => h('div', { class: part.amount === null ? 'missing' : '' },
    h('dt', {}, part.label), h('dd', {}, part.amount === null ? (part.why === 'to confirm' ? 'check' : '?') : part.amount < 0 ? `− ${kr(-part.amount)}` : kr(part.amount)))));
  const delivery = termOf(p, offer.shop, 'delivery');
  const pending = delivery ? conflicting(p, 'delivery', offer.shop, delivery)[0] : openHints(p, 'delivery', offer.shop).find((x) => x.value !== null);
  return h('li', {}, head,
    h('p', { class: cost.missing.length ? 'total open' : 'total' }, cost.missing.length > 0 && h('b', {}, 'Incomplete'), h('strong', {}, cost.total < 0 ? `${kr(-cost.total)} back` : kr(cost.total)), h('span', {}, cost.missing.length ? ` without ${cost.missing.join(', ')}` : ' all in')),
    sum,
    h('div', { class: 'offer' },
      h('p', {}, `${offer.stock === 'out of stock' ? 'Out of stock' : offer.stock === 'in stock' ? 'In stock' : 'Stock unknown'} at `, sourceLine(offer),
        offer.max > offer.price ? ` · ${kr(offer.price)}–${kr(offer.max)} by size and colour` : '',
        state.size && !offer.sizeConfirmed ? ` · size ${state.size} not confirmed` : '',
        offer.hint && ' · ', offer.hint && undoButton(p, offer.hint, 'the price')),
      delivery && h('p', {}, `Delivery ${termText('delivery', delivery)}: `, sourceLine(delivery, 'source'), delivery.hint && undoButton(p, delivery.hint, 'delivery')),
      pending && hintBlock(p, pending, `delivery at ${offer.shop}`, delivery ? 'page also says' : 'delivery, check')),
    (all || elsewhere.length > 0) && h('div', { class: 'more' }, all, elsewhere.length > 0 && h('ul', { class: 'others' }, elsewhere.map((shop) => h('li', {}, `${shop}: size ${state.size} not listed`)))),
    matched);
}

function renderCompare(products) {
  const rows = [
    ...FACTS.map(([key, label]) => ({ label, values: products.map((p) => factOf(p, key).best?.value), own: state.owned.facts[key], cell: (p) => factCell(p, key, label), ownCell: () => ownedCell(key, label) })),
    ...TERMS.map(([key, label]) => ({ label, values: products.map((p) => { const found = shops(p).map((s) => termOf(p, s, key)?.value); return found.length && found.every((v) => v !== undefined) ? JSON.stringify(found) : undefined; }), cell: (p) => termCell(p, key, label), ownCell: () => h('span', { class: 'quiet' }, '—') })),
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
    h('button', { type: 'button', onclick: () => { Object.assign(state, mergePair(state.products, a.id, b.id, today())); say('Merged into one product.'); changed(); $('#undo').focus(); } }, 'Treat as one'),
    h('button', { type: 'button', onclick: () => { state.apart.push(pair); changed(); } }, 'Keep apart'))));
}

function render() {
  const focus = document.activeElement?.dataset?.focus;
  const ranked = state.products.map((p) => ({ p, swap: cheapestSwap(p, state.size, state.owned) }))
    .sort((a, b) => compareSwaps(a.swap, b.swap));
  const any = ranked.length > 0;
  $('#empty').hidden = any;
  $('#cost').hidden = $('#facts').hidden = !any;
  renderMatches();
  $('#undo').hidden = !canUndo(state.products, state.undo);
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
  editing = { id, key, shop, label };
  $('#edit-title').textContent = `${label}${shop ? ` at ${shop}` : ''} · ${p ? title(p) : 'your pair'}`;
  listSources();
  const money = key === 'returnCost' || key === 'delivery' || key === 'price';
  const input = $('#edit-form').elements.value;
  $('#edit-form').reset();
  input.type = money ? 'number' : 'text';
  if (money) { input.min = '0'; input.step = '0.01'; } else input.removeAttribute('min');
  input.value = p ? '' : state.owned.facts[key] ?? '';
  input.required = Boolean(p);
  $('#edit-label').textContent = key === 'price' ? 'Your price' : money ? 'Your figure, DKK' : p ? 'Your value' : 'Value (empty to clear)';
  $('#edit-currency').hidden = key !== 'price';
  $('#edit-form').elements.currency.required = key === 'price';
  $('#edit-url').hidden = !p || key === 'price';
  $('#terms-form').hidden = !shop || key === 'price';
  $('#terms-form').reset();
  $('#edit-error').textContent = '';
  if (!$('#edit').open) $('#edit').showModal();
  input.focus();
}
// Every source for this value: facts, and sentences to confirm or take back.
function listSources() {
  const { id, key, shop } = editing;
  const p = state.products.find((x) => x.id === id);
  if (!p) return $('#edit-sources').replaceChildren();
  const facts = key === 'price' ? [] : shop ? p.terms.filter((t) => t.key === key && t.shop === shop) : p.facts[key] ?? [];
  const hints = p.hints.filter((x) => x.key === key && (!shop || key === 'price' || x.shop === shop));
  const act = (hint, on) => { setHint(p, hint, on); listSources(); $('#edit').querySelector(`[data-focus="${CSS.escape(`${on ? 'undo' : 'confirm'}:${hint.id}`)}"]`)?.focus(); };
  $('#edit-sources').replaceChildren(
    ...facts.map((o) => h('li', {}, h('strong', {}, String(o.value)), ' ', sourceLine(o))),
    ...hints.map((x) => h('li', {}, x.confirmed ? h('strong', {}, `${hintValue(x)} `) : h('span', { class: 'check-mark' }, 'check '), h('q', {}, x.sentence), ' ', sourceLine(x),
      x.confirmed
        ? h('button', { type: 'button', class: 'mini', 'data-focus': `undo:${x.id}`, onclick: () => act(x, false) }, 'Undo')
        : x.value !== null && h('button', { type: 'button', class: 'confirm', 'data-focus': `confirm:${x.id}`, onclick: () => act(x, true) }, x.key === 'price' ? `Use ${hintValue(x)}` : `Confirm ${hintValue(x)}`))));
}

$('#edit-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const { id, key, shop } = editing;
  const value = event.target.elements.value.value.trim();
  if (!id) {
    if (value) state.owned.facts[key] = value.slice(0, 200); else delete state.owned.facts[key];
  } else {
    const p = state.products.find((x) => x.id === id);
    const url = safeUrl(event.target.elements.url.value);
    if (key === 'price') {
      // A typed price is a confirmed choice of your own, so it can be taken back like the others.
      const hint = { id: crypto.randomUUID(), key, sentence: 'Price typed by you', value: Number(value), currency: event.target.elements.currency.value, shop, url: p.hints.find((x) => x.shop === shop)?.url ?? null, date: today(), confirmed: null };
      p.hints.push(hint);
      confirmHint(state.products, id, hint.id, today());
    } else {
      const note = { value: shop && key !== 'returnWindow' ? Number(value) : value, found: null, via: 'entered by you', shop: shop ?? 'you', url, date: today() };
      if (shop) addShopTerms(state.products, shop, [{ key, ...note }]);
      else p.facts[key] = [...(p.facts[key] ?? []).filter((o) => o.via !== 'entered by you'), note];
    }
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
    const { hints } = await post({ url: form.elements.url.value, shop });
    const keys = new Set(hints.map((t) => t.key));
    addShopHints(state.products, shop, hints);
    changed();
    listSources();
    say(`Sentences to check from ${shop}: ${TERMS.filter(([k]) => keys.has(k)).map(([, l]) => l.toLowerCase()).join(', ')}.`);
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
      const message = add(clean);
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
$('#undo').addEventListener('click', () => {
  state.products = undoMerge(state.products, state.undo);
  state.undo = null;
  say('The merge is undone.');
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
  const messages = next.products.map(add);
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
