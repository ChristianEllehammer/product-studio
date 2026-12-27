import { FACTS, TERMS, emptyState, cleanState, views, productById, addListing, merge, canUndoMerge, undoMerge, removeProduct, enter, confirm, withdraw, factOf, termOf, openHints, sameShop, shops, compareSwaps, matchProducts, describeMatch, sizesOf, shopOffers, cheapestSwap, deliveryFor, importPair, cleanProduct, cleanOwned, exportComparison, importComparison, safeUrl } from './lib/model.js';

const $ = (s) => document.querySelector(s);
const KEY = 'product-studio/v4', OWNED = 'product-studio/owned';
const OLD_KEYS = ['product-studio/v2', 'product-studio/v3'];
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
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const state = read(KEY) ? cleanState(read(KEY)) : emptyState();
let owned = cleanOwned(read(OWNED)) ?? { name: null, refund: null, returnCost: null, facts: {} };
let onlyDiff = ['', '1', 'true'].includes(new URLSearchParams(location.search).get('differences'));
// The products as they are now; rebuilt on every render.
let products = views(state);
// The order on screen. Confirming or typing a figure must not move the row you are working on, so
// the order only changes with the list itself, your pair, or when you ask.
let order = [];

function say(message) { $('#status').textContent = message; }
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    localStorage.setItem(OWNED, JSON.stringify(owned));
  } catch { say('This browser will not store data. Export before you close the page.'); }
}
const focusOn = (name, root = document) => root.querySelector(`[data-focus="${CSS.escape(name)}"]`)?.focus();

// ---------- rendering ----------

const title = (p) => [p.brand, p.name].filter(Boolean).join(' ');
const FROM = { 'structured data': 'structured data', 'specification row': 'specification row', 'entered by you': 'entered by you' };
const sourceLine = (o, name = o.shop) => h('span', { class: 'src' }, safeUrl(o.url) ? h('a', { href: safeUrl(o.url), target: '_blank', rel: 'noopener noreferrer' }, name) : name, o.date ? ` · ${o.date}` : '', o.via === 'confirmed by you' ? ` · confirmed by you ${o.date}` : FROM[o.via] ? ` · ${FROM[o.via]}` : '');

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
const hintFocus = (p, hint) => `confirm:${p.id}:${hint.key}:${hint.lid}:${hint.sentence}:${hint.next ?? ''}:${hint.value}`;

function choose(p, hint) {
  const id = confirm(state, p.id, hint, today(), Date.now(), hint.key === 'price' ? 'DKK' : null);
  if (!id) return;
  say('Confirmed by you.');
  changed();
  focusOn(`undo:${id}`);
}
function takeBack(entryId) {
  withdraw(state, entryId, Date.now());
  say('Taken back.');
  changed();
}
const confirmButton = (p, hint, what, root) => hint.value !== null && h('button', { type: 'button', class: 'confirm', 'data-focus': hintFocus(p, hint), 'aria-label': `Confirm ${hintValue(hint)} as ${what} for ${title(p)}`, onclick: () => { choose(p, hint); root?.(); } }, hint.key === 'price' ? `Use ${hintValue(hint)}` : `Confirm ${shortened(hintValue(hint))}`);
const undoButton = (entryId, what, p) => h('button', { type: 'button', class: 'mini', 'data-focus': `undo:${entryId}`, 'aria-label': `Undo your ${what} for ${title(p)}`, onclick: () => takeBack(entryId) }, 'Undo');
// The sentence, and the one that followed it where that may hold a condition.
const quoted = (sentence, next) => sentence && [h('q', {}, sentence), next && [' ', h('q', {}, next)]];
// A sentence from a page: shown with its source, never counted until you confirm it.
const hintBlock = (p, hint, what, lead = 'check') => h('div', { class: 'hint' },
  h('span', { class: 'check-mark' }, lead), ' ', quoted(hint.sentence, hint.next), ' ', sourceLine(hint), confirmButton(p, hint, what));

function factCell(p, key, label) {
  const { best, differs, all, confirmed } = factOf(p, key);
  const waiting = openHints(p, key);
  // Beside a fact, only a sentence with a different figure is worth showing at once.
  const figure = (v) => String(v).replace(/\D/g, '');
  const other = best && (key === 'weight' || key === 'waterproof') ? waiting.find((x) => figure(x.value) && !figure(best.value).startsWith(figure(x.value))) : null;
  const shown = best ? other : waiting[0];
  const rest = waiting.length - (shown ? 1 : 0);
  // Two confirmed values are shown together, each with its shop.
  const side = best?.via === 'confirmed by you' && confirmed.length > 1 ? confirmed : best ? [best] : [];
  return h('div', { class: 'fact' },
    side.map((o) => h('div', {}, h('span', { class: 'value' }, String(o.value)), sourceLine(o), o.entry && undoButton(o.entry, label, p))),
    !best && !shown && h('span', { class: 'unknown' }, 'unknown'),
    differs && h('span', { class: 'differs' }, `Sources differ${side.length < 2 && all[1] ? `: also ${all.find((o) => o.value !== best.value)?.value} (${all.find((o) => o.value !== best.value)?.shop})` : ''}`),
    shown && hintBlock(p, shown, label, best ? 'page also says' : 'check'),
    h('button', { type: 'button', class: 'mini', 'data-focus': `${p.id}:${key}`, 'aria-label': `${best || waiting.length ? 'Check or correct' : 'Add'} ${label} for ${title(p)}`, onclick: () => openEdit(p.id, key, label) }, rest > 0 ? `${rest} more to check` : best || shown ? 'Edit' : 'Add'));
}

const termText = (key, term) => (key === 'returnWindow' ? term.value : term.value === 0 ? (term.over ? `free over ${kr(term.over)}` : 'free') : kr(term.value));
const differentFigure = (hint, term) => hint.value !== null && (hint.value !== term.value || (hint.over ?? 0) !== (term.over ?? 0));
// A figure you typed replaces no sentence: the page's own stay in view, as they may carry a limit.
const typed = (term) => term?.via === 'entered by you';
const replaced = (key, term) => term.replaces && h('span', { class: 'was' }, ` replaces ${termText(key, term.replaces)}`);
// A figure you confirmed keeps its sentence in view: it may carry a condition.
const confirmedFrom = (term) => term.via === 'confirmed by you' && term.found && [quoted(term.found, term.next), ' '];

function termCell(p, key, label) {
  return h('div', { class: 'fact' }, p.listings.map((at) => {
    const term = termOf(p, at, key);
    const waiting = [...openHints(p, key, at.lid), ...sameShop(products, p, at, key)];
    const otherFigure = term && waiting.find((hint) => differentFigure(hint, term));
    const shown = typed(term) ? waiting.slice(0, 3) : [...new Set([waiting[0], otherFigure].filter(Boolean))];
    const rest = waiting.length - shown.length;
    const name = nameOf(p, at);
    return h('div', { class: 'term' }, h('span', { class: 'shop' }, name), ' ',
      term ? h('span', { class: 'value' }, termText(key, term)) : !shown.length && h('span', { class: 'unknown' }, 'unknown'),
      term && h('span', {}, ' ', confirmedFrom(term), sourceLine(term, 'source'), replaced(key, term)),
      term?.entry && undoButton(term.entry, label, p),
      shown.map((x) => hintBlock(p, x, `${label} at ${name}`, term ? 'page also says' : 'check')),
      h('button', { type: 'button', class: 'mini', 'data-focus': `${p.id}:${key}:${at.lid}`, 'aria-label': `${term || waiting.length ? 'Check or correct' : 'Add'} ${label} at ${name} for ${title(p)}`, onclick: () => openEdit(p.id, key, label, at.lid) }, rest > 0 ? `${rest} more to check` : term || shown.length ? 'Edit' : 'Add'));
  }));
}

function ownedCell(key, label) {
  const value = owned.facts[key];
  return h('div', { class: 'fact' },
    value ? h('span', { class: 'value' }, value) : h('span', { class: 'unknown' }, 'not entered'),
    h('button', { type: 'button', class: 'mini', 'data-focus': `owned:${key}`, 'aria-label': `${value ? 'Change' : 'Add'} ${label} for your pair`, onclick: () => openEdit(null, key, label) }, value ? 'Edit' : 'Add'));
}

// A listing is named by its shop; when a product has several, by its page or pasted text too.
const several = (p) => p.listings.length > 1;
const nameOf = (p, at) => (several(p) ? p.listings.find((l) => l.lid === at.lid).name : at.shop);

// Amounts found on the page are choices, and you can always type a price instead.
const typeButton = (p, at, priced) => h('button', { type: 'button', class: 'mini', 'data-focus': `${p.id}:price:${at.lid}`, 'aria-label': `Type the price for ${title(p)}${several(p) ? ` at ${nameOf(p, at)}` : ''}`, onclick: () => openEdit(p.id, 'price', 'Price', at.lid) }, priced ? 'Type another price' : 'Type the price');
const priceChoices = (p, at) => openHints(p, 'price', at.lid).slice(0, 4).map((hint) => hintBlock(p, hint, several(p) ? `the price at ${nameOf(p, at)}` : 'the price', 'amount found'));

// Every listing keeps its own price; with several, each is shown with its own choices.
function priceList(p, offers) {
  return h('ul', { class: 'others', 'aria-label': `All prices for ${title(p)}` }, p.listings.map((l) => {
    const lines = offers.filter((o) => o.lid === l.lid);
    return h('li', {}, h('span', { class: 'shop' }, l.name), ': ',
      lines.length ? lines.map((o) => `${kr(o.price, o.currency)}${o.max > o.price ? `–${kr(o.max, o.currency)}` : ''}${o.variant ? ` (${o.variant})` : ''}, ${o.entry ? `your price${o.stock === 'out of stock' ? ', out of stock' : ''}` : o.stock}${deliveryFor(p, o, o.price) === 0 ? ', free delivery' : ''}`).join('; ') : h('span', { class: 'unknown' }, state.size && p.offers.some((o) => o.lid === l.lid) ? `size ${state.size} not listed` : 'no price yet'),
      lines.map((o) => o.entry && undoButton(o.entry, `price at ${l.name}`, p)), ' ', typeButton(p, l, lines.length > 0), priceChoices(p, l));
  }));
}

function ledgerRow({ p, swap }) {
  const offers = shopOffers(p, state.size);
  const head = h('div', { class: 'who' },
    h('h3', {}, title(p)),
    h('button', { type: 'button', class: 'mini', 'aria-label': `Remove ${title(p)}`, onclick: () => { removeProduct(state, p.id); say(`Removed ${title(p)}.`); changed(); $('#add-open').focus(); } }, 'Remove'));
  const listed = sizesOf(p).join(', ');
  const matched = p.matches.map((m) => h('p', { class: 'matched' }, `${m.by === 'you' ? 'Treated as one by you' : 'Treated as one automatically'}${m.date ? ` on ${m.date}` : ''}: ${m.note}.`));
  if (!swap) {
    const why = state.size && !offers.length && sizesOf(p).length ? `No offer in size ${state.size}` : offers.length ? `Price in ${offers[0].currency ?? 'an unstated currency'}; totals need DKK` : 'No price yet';
    const only = p.listings[0];
    return h('li', {}, head, matched, h('div', { class: 'none' }, h('p', {}, h('span', { class: 'unknown' }, why), state.size && listed ? ` · listed sizes: ${listed}` : ''),
      several(p) ? priceList(p, offers) : [offers[0]?.entry && undoButton(offers[0].entry, 'price', p), priceChoices(p, only), typeButton(p, only, offers.length > 0)]));
  }
  const { offer, cost } = swap;
  // A total for something you cannot buy must say so where the total is.
  const gone = offer.stock === 'out of stock' && h('b', {}, state.size && offer.sizeConfirmed ? `Out of stock in size ${state.size}` : 'Out of stock');
  const sum = h('dl', { class: 'sum' }, cost.parts.map((part) => h('div', { class: part.amount === null ? 'missing' : '' },
    h('dt', {}, part.label), h('dd', {}, part.amount === null ? (part.why === 'to confirm' ? 'check' : '?') : part.amount < 0 ? `− ${kr(-part.amount)}` : kr(part.amount)))));
  const delivery = termOf(p, offer, 'delivery');
  // A sentence with no figure to press still shows while nothing else counts: it says what to type.
  // What this page says comes before a neighbour's figure, which may not hold at this price.
  const own = openHints(p, 'delivery', offer.lid);
  const pending = delivery ? undefined : own.find((x) => x.value !== null) ?? own[0] ?? sameShop(products, p, offer, 'delivery')[0];
  // The other sentences stay beside the suggested one, as any of them may be its condition.
  const waiting = [...new Set([pending, ...own])].filter(Boolean);
  const otherFigure = delivery && waiting.find((hint) => differentFigure(hint, delivery));
  const onRow = waiting.slice(0, 3);
  if (otherFigure && !onRow.includes(otherFigure)) onRow[onRow.length - 1] = otherFigure;
  const more = waiting.length - onRow.length;
  // Which page and variant the total is for.
  const which = several(p) ? ` · cheapest: ${nameOf(p, offer)}${offer.variant ? `, ${offer.variant}` : ''}` : '';
  return h('li', {}, head,
    h('p', { class: cost.missing.length ? 'total open' : 'total' }, gone, cost.missing.length > 0 && h('b', {}, 'Incomplete'), h('strong', {}, cost.total < 0 ? `${kr(-cost.total)} back` : kr(cost.total)), h('span', {}, cost.missing.length ? ` before ${cost.missing.join(', ')}` : ' all in')),
    sum,
    h('div', { class: 'offer' },
      h('p', {}, offer.entry ? 'Your price at ' : `${offer.stock === 'out of stock' ? 'Out of stock' : offer.stock === 'in stock' ? 'In stock' : 'Stock unknown'} at `, sourceLine(offer), which,
        offer.max > offer.price ? ` · ${kr(offer.price)}–${kr(offer.max)} by size and colour` : '',
        state.size && !offer.sizeConfirmed ? ` · size ${state.size} not confirmed` : '',
        !several(p) && [offer.entry && undoButton(offer.entry, 'price', p), typeButton(p, p.listings[0], true)]),
      delivery && h('p', {}, `Delivery ${termText('delivery', delivery)}: `, confirmedFrom(delivery), sourceLine(delivery, 'source'), replaced('delivery', delivery), delivery.entry && undoButton(delivery.entry, 'delivery', p)),
      onRow.map((x) => hintBlock(p, x, `delivery at ${nameOf(p, offer)}`, delivery ? 'page also says' : 'delivery, check')),
      more > 0 && h('button', { type: 'button', class: 'mini', 'data-focus': `${p.id}:delivery:${offer.lid}:row:more`, 'aria-label': `Check or correct delivery at ${nameOf(p, offer)} for ${title(p)}`, onclick: () => openEdit(p.id, 'delivery', 'Delivery cost', offer.lid) }, `${more} more to check`),
      !delivery && pending?.value === null && h('button', { type: 'button', class: 'mini', 'data-focus': `${p.id}:delivery:${offer.lid}:row:type`, 'aria-label': `Type the delivery at ${nameOf(p, offer)} for ${title(p)}`, onclick: () => openEdit(p.id, 'delivery', 'Delivery cost', offer.lid) }, 'Type the delivery')),
    several(p) && h('div', { class: 'more' }, priceList(p, offers)),
    matched);
}

function renderCompare(products) {
  const rows = [
    ...FACTS.map(([key, label]) => ({ label, values: products.map((p) => factOf(p, key).best?.value), own: owned.facts[key], cell: (p) => factCell(p, key, label), ownCell: () => ownedCell(key, label) })),
    ...TERMS.map(([key, label]) => ({ label, values: products.map((p) => { const found = p.listings.map((l) => termOf(p, l, key)?.value); return found.length && found.every((v) => v !== undefined) ? JSON.stringify(found) : undefined; }), cell: (p) => termCell(p, key, label), ownCell: () => h('span', { class: 'quiet' }, '—') })),
  ].filter((r) => {
    if (!onlyDiff) return true;
    const values = [...r.values, ...(r.own ? [r.own] : [])];
    return values.some((v) => v === undefined) || new Set(values.map(String)).size > 1;
  });
  const ownName = owned.name || 'Your pair';
  if (wide.matches) {
    return h('div', { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': 'Comparison table' }, h('table', {},
      h('thead', {}, h('tr', {}, h('td', {}), h('th', { scope: 'col', class: 'own' }, ownName), products.map((p) => h('th', { scope: 'col' }, title(p))))),
      h('tbody', {}, rows.map((r) => h('tr', {}, h('th', { scope: 'row' }, r.label), h('td', { class: 'own' }, r.ownCell()), products.map((p) => h('td', {}, r.cell(p))))))));
  }
  // Narrow screens: one block per attribute, so values of the same kind sit under each other.
  return h('div', { class: 'stack' }, rows.map((r) => h('section', {}, h('h3', {}, r.label),
    h('dl', {}, h('div', { class: 'own' }, h('dt', {}, ownName), h('dd', {}, r.ownCell())), products.map((p) => h('div', {}, h('dt', {}, title(p)), h('dd', {}, r.cell(p))))))));
}

function renderMatches() {
  const found = [];
  products.forEach((a, i) => products.slice(i + 1).forEach((b) => {
    const pair = [a.id, b.id].join('+');
    if (!state.apart.includes(pair) && matchProducts(a, b) === 'possible') found.push({ a, b, pair });
  }));
  $('#matches').replaceChildren(...found.map(({ a, b, pair }) => h('div', { class: 'match' },
    h('p', {}, `“${title(a)}” and “${title(b)}” have matching names. Same product?`),
    h('p', { class: 'quiet' }, `There is ${describeMatch(a, b).note.replace('. Matched on brand and name only', '')}.`, FACTS.filter(([k]) => (k === 'material' || k === 'weight') && a.facts[k] && b.facts[k] && factOf(a, k).best.value !== factOf(b, k).best.value).map(([k, label]) => k === 'material' ? ' Material differs.' : ` ${label}: ${factOf(a, k).best.value} against ${factOf(b, k).best.value}.`)),
    h('button', { type: 'button', onclick: () => { merge(state, a.id, b.id, today()); say('Merged into one product.'); changed(); $('#undo').focus(); } }, 'Treat as one'),
    h('button', { type: 'button', onclick: () => { state.apart.push(pair); changed(); } }, 'Keep apart'))));
}

function render() {
  const focus = document.activeElement?.dataset?.focus;
  products = views(state);
  const sorted = products.map((p) => ({ p, swap: cheapestSwap(p, state.size, owned, products) }))
    .sort((a, b) => compareSwaps(a.swap, b.swap));
  const byId = new Map(sorted.map((r) => [r.p.id, r]));
  if (order.length !== byId.size || !order.every((id) => byId.has(id))) order = sorted.map((r) => r.p.id);
  const ranked = order.map((id) => byId.get(id));
  // Hidden but still taking its room, so nothing below moves when it appears.
  $('#resort').style.visibility = ranked.every((r, i) => compareSwaps(r.swap, sorted[i].swap) === 0) ? 'hidden' : 'visible';
  const any = ranked.length > 0;
  $('#empty').hidden = any;
  $('#cost').hidden = $('#facts').hidden = !any;
  renderMatches();
  $('#undo').hidden = !canUndoMerge(state);
  $('#ledger').replaceChildren(...ranked.map(ledgerRow));
  $('#compare').replaceChildren(...(any ? [renderCompare(ranked.map((r) => r.p))] : []));
  $('#sizes').replaceChildren(...[...new Set(products.flatMap(sizesOf))].map((s) => h('option', { value: s })));
  if (focus) focusOn(focus);
}
function changed() { save(); render(); }

// ---------- editing one fact ----------

let editing = null;
function openEdit(id, key, label, lid) {
  const p = productById(state, id);
  const at = p?.listings.find((l) => l.lid === lid);
  editing = { id, key, lid, label, shop: at?.shop };
  $('#edit-title').textContent = `${label}${at ? ` at ${nameOf(p, at)}` : ''} · ${p ? title(p) : 'your pair'}`;
  listSources();
  const money = key === 'returnCost' || key === 'delivery' || key === 'price';
  const input = $('#edit-form').elements.value;
  $('#edit-form').reset();
  input.type = money ? 'number' : 'text';
  if (money) { input.min = '0'; input.step = '0.01'; } else input.removeAttribute('min');
  input.value = p ? '' : owned.facts[key] ?? '';
  input.required = Boolean(p);
  $('#edit-label').textContent = key === 'price' ? 'Your price' : money ? 'Your figure, DKK' : p ? 'Your value' : 'Value (empty to clear)';
  $('#edit-over').hidden = !p || key !== 'delivery';
  overError('');
  $('#edit-currency').hidden = key !== 'price';
  $('#edit-form').elements.currency.required = key === 'price';
  $('#edit-url').hidden = !p || key === 'price';
  $('#terms-form').hidden = !at || key === 'price';
  $('#terms-form').reset();
  $('#edit-error').textContent = '';
  if (!$('#edit').open) $('#edit').showModal();
  input.focus();
}
// Every source for this value: your entries, the page, and sentences still to check.
function listSources() {
  const { id, key, lid } = editing;
  const p = productById(state, id);
  if (!p) return $('#edit-sources').replaceChildren();
  products = views(state);
  const at = p.listings.find((l) => l.lid === lid);
  const mine = p.entries.filter((e) => e.key === key && (!at || e.lid === lid));
  const facts = key === 'price' ? [] : at ? p.terms.filter((t) => t.key === key && t.lid === lid) : p.facts[key] ?? [];
  const waiting = [...openHints(p, key, lid), ...(at && key !== 'price' ? sameShop(products, p, at, key) : [])];
  $('#edit-sources').replaceChildren(
    ...mine.map((e) => h('li', {}, h('strong', {}, hintValue(e)), ' ', sourceLine({ ...e, via: e.type === 'typed' ? 'entered by you' : 'confirmed by you' }), quoted(e.sentence, e.next),
      h('button', { type: 'button', class: 'mini', 'aria-label': `Undo ${hintValue(e)}`, onclick: () => { takeBack(e.id); listSources(); } }, 'Undo'))),
    ...facts.map((o) => h('li', {}, h('strong', {}, String(o.value)), ' ', sourceLine(o))),
    ...waiting.map((x) => h('li', {}, h('span', { class: 'check-mark' }, 'check '), quoted(x.sentence, x.next), ' ', sourceLine(x), confirmButton(p, x, editing.label, listSources))));
}

// Said beside the limit field, which takes the cursor.
function overError(message) {
  const input = $('#edit-form').elements.over;
  $('#edit-over-error').textContent = message;
  input.setAttribute('aria-invalid', Boolean(message));
  if (message) input.focus();
}
$('#edit-form').elements.over.addEventListener('input', () => overError(''));

$('#edit-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const { id, key, lid, shop } = editing;
  const value = event.target.elements.value.value.trim();
  const over = key === 'delivery' ? event.target.elements.over.value.trim() : '';
  // "Free" may hold only above a limit, so 0 needs an answer: 0 there means at any price.
  if (id && key === 'delivery' && Number(value) === 0 && !over) return overError('Fill in the limit: 0 if delivery is always free.');
  if (id && Number(over) > 0 && Number(value) !== 0) return overError('A limit goes with free delivery. Enter 0 as your figure, or clear the limit.');
  if (!id) {
    if (value) owned.facts[key] = value.slice(0, 200); else delete owned.facts[key];
  } else {
    const figure = key === 'price' || key === 'delivery' || key === 'returnCost';
    enter(state, id, { type: 'typed', lid, key, shop: shop ?? 'you', value: figure ? Number(value) : value, ...(over ? { over: Number(over) } : {}), currency: key === 'price' ? event.target.elements.currency.value : null, url: safeUrl(event.target.elements.url.value), date: today() }, Date.now());
  }
  $('#edit').close();
  say('Saved.');
  changed();
});

async function post(body) {
  const response = await fetch('/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error ?? 'The import failed.'), { status: response.status, code: data.code });
  return data;
}
// A page that cannot be read still has a way in: paste its text. What you have typed there is
// never replaced, and the cursor is not moved out from under you. The address is only filled in
// while the rest of the form is empty: otherwise one shop's text could end up under another's.
let carried = '';
function offerPaste(address, code, errorBox) {
  const usable = code !== 'url' && code !== 'private';
  if (!usable) return;
  if (!/paste/i.test(errorBox.textContent)) errorBox.textContent += ' Paste the product text instead.';
  $('#paste').open = true;
  const url = $('#text-form').elements.namedItem('url');
  const empty = ['name', 'shop', 'text'].every((n) => !$('#text-form').elements.namedItem(n).value.trim());
  if (empty && (url.value === '' || url.value === carried)) url.value = carried = address;
  if (!$('#text-form').contains(document.activeElement)) $('#text-form').elements.namedItem('name').focus();
}

async function busy(form, task, errorBox) {
  const button = form.querySelector('button');
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Reading…';
  errorBox.textContent = '';
  try { await task(); } catch (error) {
    errorBox.textContent = error.message === 'Failed to fetch' ? 'The local server is not running.' : error.message;
    if (form.id === 'url-form' && error.status === 422) offerPaste(form.elements.namedItem('url').value, error.code, errorBox);
  } finally { button.disabled = false; button.textContent = label; }
}

$('#terms-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target, { shop } = editing;
  busy(form, async () => {
    const { hints } = await post({ url: form.elements.url.value, shop });
    const keys = new Set(hints.map((t) => t.key));
    // The sentences go with every listing that sells at this shop; each is confirmed where you want it.
    // Pastes without a shop name are not one shop, so only the one you asked from gets them.
    const at = new Set(shop === 'pasted text' ? [editing.lid] : views(state).flatMap((p) => p.listings).filter((l) => l.shop === shop).map((l) => l.lid));
    for (const l of state.listings.filter((x) => at.has(x.lid))) l.hints.push(...structuredClone(hints));
    changed();
    listSources();
    say(`Sentences to check from ${shop}: ${TERMS.filter(([k]) => keys.has(k)).map(([, l]) => l.toLowerCase()).join(', ')}.`);
  }, $('#edit-error'));
});

// ---------- adding ----------

$('#add-open').addEventListener('click', () => { $('#add-error').textContent = ''; $('#paste-error').textContent = ''; $('#paste').open = false; $('#add').showModal(); const url = $('#url-form').elements.namedItem('url'); url.focus(); url.select(); });
for (const form of [$('#url-form'), $('#text-form')]) {
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    busy(form, async () => {
      const { product } = await post(Object.fromEntries(new FormData(form)));
      const clean = cleanProduct(product);
      if (!clean) throw new Error('No product was found.');
      const message = addListing(state, clean, today());
      form.reset();
      $('#add').close();
      say(message);
      changed();
    }, form.id === 'url-form' ? $('#add-error') : $('#paste-error'));
  });
}

// One main button: the way in that is open.
$('#paste').addEventListener('toggle', () => {
  const pasting = $('#paste').open;
  $('#url-form button').classList.toggle('primary', !pasting);
  $('#text-form button').classList.toggle('primary', pasting);
});

// ---------- your pair, export, import ----------

function fillOwned() {
  const f = $('#owned-form').elements;
  f.namedItem('name').value = owned.name ?? '';
  f.refund.value = owned.refund ?? '';
  f.returnCost.value = owned.returnCost ?? '';
  f.size.value = state.size;
}
$('#owned-form').addEventListener('submit', (e) => e.preventDefault());
$('#owned-form').addEventListener('input', (event) => {
  const f = event.currentTarget.elements;
  const number = (v) => (v === '' || Number(v) < 0 ? null : Number(v));
  Object.assign(owned, { name: f.namedItem('name').value || null, refund: number(f.refund.value), returnCost: number(f.returnCost.value) });
  state.size = f.size.value.trim();
  order = [];
  changed();
});
$('#undo').addEventListener('click', () => {
  if (undoMerge(state)) say('The merge is undone.');
  changed();
});
$('#resort').addEventListener('click', () => { order = []; render(); $('#cost-title').focus(); say('Sorted by total.'); });
$('#only-diff').checked = onlyDiff;
$('#only-diff').addEventListener('change', (e) => {
  onlyDiff = e.target.checked;
  const params = new URLSearchParams(location.search);
  if (onlyDiff) params.set('differences', '1'); else params.delete('differences');
  history.replaceState(null, '', params.size ? `?${params}` : location.pathname);
  render();
});
wide.addEventListener('change', render);

$('#export').addEventListener('click', () => $('#export-dialog').showModal());
$('#export-save').addEventListener('click', () => {
  const data = exportComparison(state, { owned, includeOwned: $('#include-owned').checked });
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  h('a', { href: url, download: 'product-studio-comparison.json' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('#export-dialog').close();
  say(`Exported ${views(state).length} product(s).`);
});

const usePair = (pair) => {
  order = [];
  owned = pair.owned ?? { name: null, refund: null, returnCost: null, facts: {} };
  state.size = pair.size;
  fillOwned();
};
function load(data) {
  const next = importComparison(state, data, today());
  const had = Boolean(cleanOwned(owned) || state.size);
  const { pair, ask } = importPair({ owned, size: state.size }, next);
  usePair(pair);
  const about = ask || had ? 'The pair you have is unchanged.' : pair.owned || pair.size ? 'The pair you have was filled in from the file.' : '';
  const priced = state.entries.filter((e) => e.key === 'price' && !e.off).map((e) => e.lid);
  const which = new Set(priced).size < priced.length ? 'Of your prices for a listing, the newest counts.' : '';
  say([`Imported ${next.count} listing(s). What you typed or confirmed is kept.`, which, about].filter(Boolean).join(' '));
  changed();
  if (ask) askPair(pair, ask);
}
// The file describes another pair than yours: both are shown and you choose.
let offered = null;
function askPair(mine, file) {
  offered = file;
  const lines = (x) => [['Name', x.owned?.name], ['Refund', x.owned?.refund], ['Cost to send back', x.owned?.returnCost], ['Size', x.size || null], ...FACTS.map(([k, l]) => [l, x.owned?.facts[k]])];
  const theirs = lines(file);
  $('#pair-rows').replaceChildren(...lines(mine).map(([label, value], i) => (value ?? theirs[i][1]) != null && h('tr', {}, h('th', { scope: 'row' }, label), h('td', {}, String(value ?? '—')), h('td', {}, String(theirs[i][1] ?? '—')))).filter(Boolean));
  $('#pair-dialog').showModal();
}
$('#pair-use').addEventListener('click', () => {
  usePair(offered);
  $('#pair-dialog').close();
  say('The pair you have now comes from the file.');
  changed();
});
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
if (!read(KEY) && OLD_KEYS.some((k) => localStorage.getItem(k))) say('A comparison saved by an earlier version of Product Studio is in this browser and cannot be read. Add the products again from their pages; the old data has not been deleted.');
