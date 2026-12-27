// Real browser run of the whole decision, headless. Screenshots and a video go to docs/evidence.
//   npm run test:browser            offline: uses public/example.json
//   npm run test:browser -- --live  imports from the shops and rewrites public/example.json
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../server/server.mjs';
import { trimForExample } from './trim-example.mjs';
import { fromHtml } from '../server/extract.mjs';

const live = process.argv.includes('--live');
const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'docs/evidence');
const work = await mkdtemp(join(tmpdir(), 'ps-flow-'));
const server = createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
const problems = [];

async function open({ width = 1440, height = 900, colorScheme = 'light' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, acceptDownloads: true });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 422/.test(m.text())) problems.push(m.text()); });
  await page.goto(base);
  return page;
}
const status = (page) => page.locator('#status').textContent();
async function addByUrl(page, url) {
  await page.getByRole('button', { name: 'Add product' }).click();
  await page.getByLabel('Product page address').first().fill(url);
  await page.getByRole('button', { name: 'Fetch facts' }).click();
  await page.waitForFunction(() => !document.querySelector('#add').open || document.querySelector('#add-error').textContent, null, { timeout: 40000 });
  const error = await page.locator('#add-error').textContent();
  if (error) await page.keyboard.press('Escape');
  console.log(error ? `REFUSED ${url}: ${error}` : `added   ${url}: ${await status(page)}`);
  return !error;
}
async function fillOwned(page) {
  // A made-up owned pair.
  await page.locator('#owned-form [name=name]').fill('Old hiking pair (made up)');
  await page.getByLabel('Refund you expect, DKK').fill('700');
  await page.getByLabel('Cost to send it back, DKK').fill('49');
}

if (live) {
  const page = await open();
  await fillOwned(page);
  const RR = 'https://www.revolutionrace.dk/herre/bukser';
  for (const url of [
    `${RR}/friluftsbukser-vandrebukser/nordwand-pro-pants-men-2-0`,
    `${RR}/skalbukser/cyclone-zip-up-3l-pants-men`,
    'https://www.eventyrsport.dk/produkt/keb-trousers-men-long-herrebukser-0832306489/black-550-747',
    'https://www.friluftsland.dk/herre/softshell-bukser/fjallraven-mens-keb-trousers-long',
    'https://www.friluftsland.dk/herre/vandtaette-bukser/marmot-mens-precip-eco-pant',
    'https://www.eventyrsport.dk/produkt/makke-pant-men-long-herrebukser-0722001684/black-109',
  ]) await addByUrl(page, url);
  // RevolutionRace states the return cost on its returns page, not on the product page.
  await page.getByRole('button', { name: /Cost to return at revolutionrace\.dk/ }).last().click();
  await page.locator('#terms-form input').fill('https://www.revolutionrace.dk/kundeservice/returnering-ombytning-produktreklamationer');
  await page.getByRole('button', { name: 'Fetch terms' }).click();
  await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Sentences to check') || document.querySelector('#edit-error').textContent);
  console.log('returns page:', (await page.locator('#edit-error').textContent()) || (await status(page)));
  await page.keyboard.press('Escape');
  const data = await page.evaluate(async () => {
    const { exportComparison } = await import('/lib/model.js');
    return exportComparison(JSON.parse(localStorage.getItem('product-studio/v4')));
  });
  data.size = '';
  await writeFile(join(root, 'public/example.json'), JSON.stringify(trimForExample(data), null, 1) + '\n');
  for (const p of data.listings) console.log(`${p.brand} | ${p.name} | ${[...new Set(p.offers.map((o) => o.shop))]} | facts: ${Object.entries(p.facts).map(([k, v]) => `${k}=${v[0].value}`).join('; ')}`);
  await page.context().close();
}

const example = JSON.parse(await readFile(join(root, 'public/example.json'), 'utf8'));

// ---- the decision, recorded at 1440 ----
// A continuous recording of the headless screen (Chromium's screencast), with a drawn pointer.
const page = await open({ width: 1280, height: 800 });
await page.evaluate(() => {
  const dot = document.createElement('div');
  dot.style.cssText = 'position:fixed;left:-40px;top:-40px;width:18px;height:18px;margin:-9px;border-radius:50%;background:rgb(230 80 30 / .7);border:2px solid #fff;pointer-events:none;z-index:9999';
  addEventListener('mousemove', (e) => { (document.querySelector('dialog[open]') ?? document.body).append(dot); dot.style.left = `${e.clientX}px`; dot.style.top = `${e.clientY}px`; }, true);
});
const cdp = await page.context().newCDPSession(page);
const frames = [];
cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
  frames.push({ data, at: metadata.timestamp });
  cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 85, maxWidth: 1280, maxHeight: 800 });
const pause = (ms = 900) => page.waitForTimeout(ms);
const scrollTo = async (locator, block = 'center') => { await locator.evaluate((el, b) => el.scrollIntoView({ behavior: 'smooth', block: b }), block); await pause(800); };
const click = async (locator) => {
  await scrollTo(locator);
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 20 });
  await pause(250);
  await page.mouse.down(); await page.mouse.up();
  await pause(600);
};
const type = async (label, value) => { await click(page.locator('#owned-form').getByLabel(label)); await page.keyboard.type(value, { delay: 60 }); await pause(400); };
await page.mouse.move(640, 400);
await pause();
await click(page.getByRole('button', { name: 'Open the trousers example' }));
await type('Name', 'Old hiking pair (made up)');
await type('Refund you expect, DKK', '700');
await type('Cost to send it back, DKK', '49');
// The two Keb listings share a name but no product number, so the app says why and asks.
await scrollTo(page.locator('.match'));
await pause(3000);
await click(page.getByRole('button', { name: 'Treat as one' }));
await scrollTo(page.locator('.matched').first());
await pause(3000);
await type('Your size', '50');
await scrollTo(page.locator('#cost'), 'start');
await pause(2500);
const nordwand = page.locator('#ledger > li', { hasText: 'Nordwand' });
assert.match(await nordwand.locator('.total').textContent(), /Incomplete.*delivery \(to confirm\)/);
// Hint one: the shop's sentence about delivery. One press, and the total is complete.
await scrollTo(nordwand.locator('.hint').first());
await pause(3000);
// The sentence has more in it than the figure, so there is nothing to press: it is typed.
assert.equal(await nordwand.getByRole('button', { name: /^Confirm .* as delivery/ }).count(), 0);
await click(nordwand.getByRole('button', { name: /^Type the delivery/ }));
await click(page.locator('#edit-form [name=value]'));
await page.keyboard.type('0', { delay: 60 });
await click(page.locator('#edit-form [name=over]'));
await page.keyboard.type('800', { delay: 60 });
await click(page.locator('#edit').getByRole('button', { name: 'Save' }));
assert.match(await nordwand.textContent(), /Delivery free over 800 kr.*Fri fragt over 800 DKK/, 'the limit counts and the sentence stays');
assert.doesNotMatch(await page.locator('#ledger').textContent(), /Same shop said/, 'a row with its own sentence is not offered a neighbour’s figure');
assert.match(await nordwand.locator('.total').textContent(), /all in/);
await scrollTo(nordwand);
await pause(2500);
// Below the typed limit the delivery is unknown again.
await click(nordwand.getByRole('button', { name: /^Type the price/ }));
await click(page.locator('#edit-form [name=value]'));
await page.keyboard.type('700', { delay: 60 });
await page.locator('#edit-form [name=currency]').selectOption('DKK');
await click(page.locator('#edit').getByRole('button', { name: 'Save' }));
assert.match(await nordwand.locator('.total').textContent(), /Incomplete.*delivery/);
await pause(2000);
await click(nordwand.getByRole('button', { name: /^Undo your price/ }));
assert.match(await nordwand.locator('.total').textContent(), /all in/);
// Hint two: what the page says about stretch.
await scrollTo(page.locator('#facts'), 'start');
await pause(2000);
await click(page.locator('#compare').getByRole('button', { name: /^Confirm .* as Stretch for RevolutionRace Nordwand/ }).first());
await pause(2500);
await scrollTo(page.locator('#cost'), 'start');
await pause(1500);
await click(page.getByLabel('Only rows that differ'));
await scrollTo(page.locator('#facts'), 'start');
await pause(2000);
await click(page.locator('#compare').getByRole('button', { name: /^Check or correct Weight for Fjällräven Keb/ }));
await pause(2500);
await click(page.locator('#edit').getByRole('button', { name: 'Close' }));
await scrollTo(page.locator('#cost'), 'start');
await pause(2000);
const stopped = Date.now() / 1000;
await cdp.send('Page.stopScreencast');
assert.ok(frames.length > 50, 'the recording has frames');
const list = [];
for (const [i, frame] of frames.entries()) {
  await writeFile(join(work, `frame-${i}.jpg`), Buffer.from(frame.data, 'base64'));
  list.push(`file 'frame-${i}.jpg'`, `duration ${Math.max(0.001, (frames[i + 1]?.at ?? Math.max(stopped, frame.at + 1)) - frame.at).toFixed(3)}`);
}
list.push(`file 'frame-${frames.length - 1}.jpg'`);
await writeFile(join(work, 'frames.txt'), list.join('\n'));
console.log(`recorded ${frames.length} frames`);
const state = await page.evaluate(() => [localStorage.getItem('product-studio/v4'), localStorage.getItem('product-studio/owned')]);
await page.context().close();

async function seeded(options) {
  const p = await open(options);
  await p.evaluate(([a, b]) => { localStorage.setItem('product-studio/v4', a); localStorage.setItem('product-studio/owned', b); }, state);
  await p.reload();
  await p.locator('#ledger li').first().waitFor();
  return p;
}
// Every total is either a plain amount or marked incomplete: no stray characters.
const checkTotals = async (p) => {
  for (const t of await p.locator('#ledger .total').allTextContents()) assert.match(t, /^(Out of stock( in size \w+)?)?(Incomplete)?([1-9][\d,]*|0) kr/, t);
  // Each shop term names its shop once, with a space before the value.
  for (const t of await p.locator('#compare .term').allTextContents()) assert.match(t, /^[a-z]+\.dk (?!source)/, t);
};
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const [width, height, colorScheme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark'], [320, 700, 'light'], [768, 900, 'light']]) {
  const p = await seeded({ width, height, colorScheme });
  await checkTotals(p);
  assert.equal(await overflow(p), 0, `no sideways scroll at ${width}`);
  if (width === 1440 || width === 390) {
    await p.screenshot({ path: join(out, `after-${width}-${colorScheme}.png`) });
    await p.screenshot({ path: join(work, `full-${width}-${colorScheme}.png`), fullPage: true });
    await p.locator('#facts').scrollIntoViewIfNeeded();
    await p.evaluate(() => document.querySelector('#facts').scrollIntoView());
    await p.screenshot({ path: join(out, `facts-${width}-${colorScheme}.png`) });
  }
  await p.context().close();
}

// ---- keyboard only: add by pasted text, correct a fact, export, import ----
const k = await seeded({});
const count = () => k.locator('#ledger > li').count();
const before = await count();
await k.getByRole('button', { name: 'Add product' }).focus();
await k.keyboard.press('Enter');
await k.locator('#paste summary').focus();
await k.keyboard.press('Enter');
await k.locator('#text-form [name=name]').focus();
await k.keyboard.type('Made-up Pant');
await k.locator('#text-form [name=text]').focus();
await k.keyboard.type('Material: 100% nylon. Weight: 300 g. 500 kr');
await k.keyboard.press('Tab');
await k.keyboard.press('Enter');
await k.waitForFunction(() => !document.querySelector('#add').open);
assert.equal(await count(), before + 1);
// Pasted text set no price: the amount is offered, and one press uses it.
const made = k.locator('#ledger > li', { hasText: 'Made-up Pant' });
assert.match(await made.textContent(), /No price yet/);
await made.getByRole('button', { name: /^Confirm 500 DKK as the price/ }).press('Enter');
assert.match(await made.locator('.total').textContent(), /kr/);
await k.getByRole('button', { name: 'Add Fit for Made-up Pant' }).focus();
await k.keyboard.press('Enter');
await k.keyboard.type('Loose fit');
await k.keyboard.press('Enter');
assert.match(await k.locator('#compare').textContent(), /Loose fit/);
assert.equal(await k.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Check or correct Fit for Made-up Pant', 'focus returns to the edited fact');
await k.getByRole('button', { name: 'Remove Made-up Pant' }).focus();
await k.keyboard.press('Enter');
assert.equal(await count(), before);
await k.getByRole('button', { name: 'Export' }).focus();
await k.keyboard.press('Enter');
const [download] = await Promise.all([k.waitForEvent('download'), k.getByRole('button', { name: 'Save file' }).press('Enter')]);
const file = join(work, 'export.json');
await download.saveAs(file);
const exported = JSON.parse(await readFile(file, 'utf8'));
assert.equal(exported.listings.length, before + 1, 'the two Keb listings are one product');
assert.equal(exported.owned, undefined, 'own pair is not exported by default');
const ledger = await k.locator('#ledger').textContent();
await k.context().close();

const fresh = await open({});
await fresh.locator('#import-file').setInputFiles(file);
await fresh.locator('#ledger li').first().waitFor();
await fillOwned(fresh);
await fresh.getByLabel('Your size').fill('50');
assert.equal(await fresh.locator('#ledger').textContent(), ledger, 'import gives the same comparison');

// A file with another pair: nothing changes until you choose.
const other = join(work, 'other-pair.json');
await writeFile(other, JSON.stringify({ ...exported, size: '48', owned: { name: 'Another made-up pair', refund: 800, returnCost: 50, facts: {} } }));
await fresh.locator('#import-file').setInputFiles(other);
await fresh.locator('#pair-dialog').waitFor();
await fresh.screenshot({ path: join(out, 'import-asks-1440.png') });
await fresh.getByRole('button', { name: 'Keep mine' }).press('Enter');
assert.deepEqual([await fresh.getByLabel('Refund you expect, DKK').inputValue(), await fresh.getByLabel('Your size').inputValue()], ['700', '50']);
assert.match(await status(fresh), /The pair you have is unchanged/);
await fresh.locator('#import-file').setInputFiles(other);
await fresh.getByRole('button', { name: 'Use the file’s' }).press('Enter');
assert.deepEqual([await fresh.getByLabel('Refund you expect, DKK').inputValue(), await fresh.getByLabel('Your size').inputValue()], ['800', '48']);
await fresh.context().close();

// ---- merging, clicked through: nothing is lost, and undo survives an edit and a reload ----
async function paste(p, name, text, extra = {}) {
  await p.getByRole('button', { name: 'Add product' }).click();
  if (!(await p.locator('#paste').evaluate((d) => d.open))) await p.locator('#paste summary').click();
  for (const [field, value] of Object.entries({ name, brand: 'Northpeak', ...extra, text })) await p.locator(`#text-form [name=${field}]`).fill(value);
  await p.getByRole('button', { name: 'Read pasted text' }).click();
  await p.waitForFunction(() => !document.querySelector('#add').open);
}
async function mergeFlow(extraA, extraB, { terms = false } = {}) {
  const m = await open({ width: 1280, height: 900 });
  const rows = m.locator('#ledger > li');
  await paste(m, 'Ridge Trousers', 'Material: 100% nylon. Price 500 kr', extraA);
  await m.getByRole('button', { name: /^Confirm 500 DKK as the price/ }).click();
  if (terms) {
    // Listing A states a term for its shop before B exists, so B inherits it.
    await m.locator('#compare').getByRole('button', { name: /^Add Delivery cost at Cabin/ }).click();
    await m.locator('#edit-form [name=value]').fill('39');
    await m.getByRole('button', { name: 'Save' }).click();
  }
  await paste(m, 'Ridge Trousers', 'Material: 100% polyester. Price 450 kr', extraB);
  await m.getByRole('button', { name: /^Confirm 450 DKK as the price/ }).click();
  await m.getByRole('button', { name: 'Treat as one' }).click();
  assert.equal(await rows.count(), 1);
  const both = await rows.first().textContent();
  assert.match(both, extraA.url ? /450 kr–500 kr|450 kr.*500/ : /450 kr.*500|450 kr–500 kr/, both);
  await m.locator('#compare').getByRole('button', { name: /Material for/ }).last().click();
  const sentences = await m.locator('#edit-sources').textContent();
  assert.match(sentences, /100% nylon/); assert.match(sentences, /100% polyester/);
  await m.keyboard.press('Escape');
  await m.locator('#compare').getByRole('button', { name: /^Add Fit for Northpeak/ }).first().click();
  await m.locator('#edit-form [name=value]').fill('Loose fit');
  await m.getByRole('button', { name: 'Save' }).click();
  await m.reload();
  await m.getByRole('button', { name: 'Undo the last merge' }).click();
  assert.equal(await rows.count(), 2, 'both listings are back');
  const after = await m.locator('#ledger').textContent();
  assert.match(after, /500 kr/); assert.match(after, /450 kr/);
  assert.match(await m.locator('#compare').textContent(), /Loose fit/, 'the edit is kept');
  await m.context().close();
}
await mergeFlow({}, {});
await mergeFlow({ shop: 'Cabin', url: 'https://cabin.example.com/a' }, { shop: 'Cabin', url: 'https://cabin.example.com/b' }, { terms: true });
console.log('merge flows passed');

// ---- a typed delivery takes the limit a button would have stored ----
{
  const p = await seeded({});
  const offer = (size, price) => ({ '@type': 'Product', name: 'Limit', size, offers: { '@type': 'Offer', price, priceCurrency: 'DKK', availability: 'https://schema.org/InStock' } });
  const product = fromHtml(`<script type="application/ld+json">${JSON.stringify({ '@type': 'ProductGroup', name: 'Two size pant', hasVariant: [offer('50', 850), offer('52', 700)] })}</script><p>Kundeservice Fri fragt over 800 kr.</p>`, 'https://madeup.example.com/p', '2026-01-02');
  await p.route('**/api/import', (route) => route.fulfill({ json: { product } }));
  await p.getByRole('button', { name: 'Add product' }).click();
  await p.getByLabel('Product page address').first().fill('https://madeup.example.com/p');
  await p.getByRole('button', { name: 'Fetch facts' }).click();
  await p.waitForFunction(() => !document.querySelector('#add').open);
  await p.locator('#owned-form [name=size]').fill('50');
  const row = p.locator('#ledger > li', { hasText: 'Two size pant' });
  const open = () => p.locator('#compare').getByRole('button', { name: /Delivery cost at madeup\.example\.com for Two size pant/ }).click();
  const save = async (value, over) => {
    await p.locator('#edit-form [name=value]').fill(value);
    await p.locator('#edit-form [name=over]').fill(over);
    await p.locator('#edit').getByRole('button', { name: 'Save' }).click();
  };
  await open();
  assert.equal(await p.locator('#edit-form [name=value]').inputValue() + await p.locator('#edit-form [name=over]').inputValue(), '', 'nothing is filled in from the sentence');
  await save('39', '800');
  assert.match(await p.locator('#edit-over-error').textContent(), /limit goes with free delivery/);
  assert.ok(await p.locator('#edit').evaluate((d) => d.open), 'nothing was saved');
  await p.keyboard.press('Escape');
  // By keyboard: 0 alone is refused at the limit field, which takes the focus.
  const active = () => p.evaluate(() => document.activeElement.name);
  const opener = p.locator('#compare').getByRole('button', { name: /Delivery cost at madeup\.example\.com for Two size pant/ });
  await opener.focus();
  await p.keyboard.press('Enter');
  await p.keyboard.type('0');
  await p.keyboard.press('Enter');
  assert.match(await p.locator('#edit-over-error').textContent(), /Fill in the limit/);
  assert.equal(await active(), 'over');
  assert.ok(await p.locator('#edit').evaluate((d) => d.open), 'still open');
  assert.match(await row.locator('.total').textContent(), /before delivery \(to confirm\)/, 'nothing was saved');
  await p.keyboard.type('800');
  assert.equal(await p.locator('#edit-over-error').textContent(), '', 'the message goes when you answer');
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => !document.querySelector('#edit').open);
  assert.match(await row.locator('.total').textContent(), /199 kr all in/, 'above the limit delivery counts');
  for (const where of [row, p.locator('#compare')]) assert.match(await where.textContent(), /Kundeservice Fri fragt over 800 kr\./, 'typing does not hide the sentence');
  await p.locator('#owned-form [name=size]').fill('52');
  assert.match(await row.locator('.total').textContent(), /before delivery/, 'below it delivery is unknown');
  // 0 in the limit field says free at any price.
  await open();
  await save('0', '0');
  for (const size of ['52', '50']) {
    await p.locator('#owned-form [name=size]').fill(size);
    assert.match(await row.locator('.total').textContent(), /all in/, size);
  }
  // Other figures need no limit, with the field empty or 0.
  for (const over of ['', '0']) {
    await open();
    await save('39', over);
    assert.match(await row.locator('.total').textContent(), /all in/);
  }
  await p.locator('#compare').getByRole('button', { name: /Cost to return at madeup/ }).click();
  assert.ok(await p.locator('#edit-over').isHidden(), 'only delivery has a limit');
  await p.context().close();
}

// ---- a file with a newer price: the message says which one counts ----
{
  const save = async (p, name) => {
    await p.getByRole('button', { name: 'Export' }).click();
    const [file] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Save file' }).click()]);
    await file.saveAs(join(work, name));
    return join(work, name);
  };
  const a = await open({}), b = await open({});
  await paste(a, 'Sale Pant', '500 kr. Før 700 kr.', { shop: 'Outlet' });
  await b.locator('#import-file').setInputFiles(await save(a, 'before.json'));
  await b.locator('#ledger li').first().waitFor();
  assert.doesNotMatch(await status(b), /newest counts/, 'no price of yours yet');
  await b.getByRole('button', { name: /^Type the price/ }).click();
  await b.locator('#edit-form [name=value]').fill('650');
  await b.locator('#edit-form [name=currency]').selectOption('DKK');
  await b.locator('#edit').getByRole('button', { name: 'Save' }).click();
  await a.getByRole('button', { name: /^Confirm 500 DKK as the price/ }).click();
  await b.locator('#import-file').setInputFiles(await save(a, 'after.json'));
  await b.waitForFunction(() => /^500 kr/.test(document.querySelector('#ledger .sum dd')?.textContent ?? '') || /500 kr/.test(document.querySelector('#ledger')?.textContent ?? ''));
  assert.match(await status(b), /Of your prices for a listing, the newest counts/);
  const c = await open({});
  await c.locator('#import-file').setInputFiles(join(work, 'after.json'));
  await c.locator('#ledger li').first().waitFor();
  assert.doesNotMatch(await status(c), /newest counts/, 'one price of yours: there is nothing to choose between');
  await a.context().close();
  await b.context().close();
  await c.context().close();
}

// ---- a condition stays in view, before and after the fee beside it is pressed ----
{
  const F1 = 'Fragtfri levering over 499 kr.', F2 = 'Fragtfri levering til butik.', F3 = 'Fragtfri ombytning og levering 0 kr.';
  const members = 'Levering koster 49 kr. for ikke-medlemmer.';
  const look = async (p) => {
    const cell = p.locator('#compare .term', { has: p.getByRole('button', { name: /Delivery cost at Outlet/ }) });
    const quotes = (where) => where.locator('.hint q:first-of-type').allTextContents();
    return [await quotes(p.locator('#ledger > li')), await quotes(cell)];
  };
  for (const [text, button, before, after] of [
    [`${F1}\n${F2}\n${F3}\nFragt 39 kr.`, '39 DKK', [['Fragt 39 kr.', F1, F2], [F1]], [[F1, F2, F3], [F1]]],
    [`${F1}\nFragt 39 kr.`, '39 DKK', [['Fragt 39 kr.', F1], [F1]], [[F1], [F1]]],
    [`${members}\nFri fragt.`, 'free', [['Fri fragt.', members], [members]], [[members], [members]]],
    ['Fragt 39 kr.', '39 DKK', [['Fragt 39 kr.'], ['Fragt 39 kr.']], [[], []]],
    [`${F1}\nFragt 49 kr.\nFragt 39 kr.`, '39 DKK', [['Fragt 49 kr.', F1, 'Fragt 39 kr.'], [F1]], [[F1, 'Fragt 49 kr.'], [F1, 'Fragt 49 kr.']]],
    ['Fri fragt. Kun i dag. Fri fragt. Kun for medlemmer.', 'free', [['Fri fragt.', 'Fri fragt.'], ['Fri fragt.']], [['Fri fragt.'], ['Fri fragt.']]],
  ]) {
    const p = await open({});
    await paste(p, 'Fee Pant', `1000 kr.\n${text}`, { shop: 'Outlet' });
    await p.getByRole('button', { name: /^Confirm 1,000 DKK as the price/ }).click();
    assert.deepEqual(await look(p), before, text);
    await p.locator('#ledger').getByRole('button', { name: new RegExp(`^Confirm ${button} as delivery`) }).first().click();
    assert.deepEqual(await look(p), after, text);
    await p.context().close();
  }
  const crowded = await open({});
  await paste(crowded, 'Fee Pant', '1000 kr.\nFri fragt. Kun i dag. Fri fragt. Kun for medlemmer. Fri fragt. Kun online. Gratis levering. Fragt 49 kr.', { shop: 'Outlet' });
  await crowded.getByRole('button', { name: /^Confirm 1,000 DKK as the price/ }).click();
  const ledger = crowded.locator('#ledger');
  await ledger.getByRole('button', { name: /^Confirm free as delivery/ }).first().click();
  assert.ok(await ledger.getByRole('button', { name: /^Confirm 49 DKK as delivery/ }).isVisible());
  await crowded.context().close();

  // A typed figure replaces no sentence: three are shown, the rest one press away.
  const p = await open({});
  await paste(p, 'Fee Pant', `1000 kr.\n${F1}\n${F2}\n${F3}\nFragt 39 kr.`, { shop: 'Outlet' });
  await p.getByRole('button', { name: /^Confirm 1,000 DKK as the price/ }).click();
  await p.locator('#compare').getByRole('button', { name: /^Check or correct Delivery cost at Outlet/ }).click();
  await p.locator('#edit-form [name=value]').fill('29');
  await p.locator('#edit').getByRole('button', { name: 'Save' }).click();
  assert.deepEqual((await look(p)).map((q) => q.length), [3, 3]);
  await p.locator('#ledger').getByRole('button', { name: /^Check or correct delivery at Outlet/ }).press('Enter');
  assert.match(await p.locator('#edit-sources').textContent(), /Fragt 39 kr\./);
  await p.context().close();
}

// ---- a refused page leads to paste; confirming keeps your place; the filter is in the address ----
{
  const p = await seeded({});
  await p.route('**/api/import', (route) => route.fulfill({ status: 422, json: { error: 'The shop answered 403.', code: 'status' } }));
  await p.getByRole('button', { name: 'Add product' }).click();
  await p.getByLabel('Product page address').first().fill('https://no.example.com/x');
  await p.getByRole('button', { name: 'Fetch facts' }).click();
  await p.locator('#text-form [name=name]').waitFor();
  assert.match(await p.locator('#add-error').textContent(), /Paste the product text instead/);
  assert.equal(await p.locator('#text-form [name=url]').inputValue(), 'https://no.example.com/x');
  assert.equal(await p.locator('#add button.primary').textContent(), 'Read pasted text');
  await p.keyboard.press('Escape');
  // Two made-up pastes whose delivery can be confirmed with one press.
  await p.unroute('**/api/import');
  for (const [name, text] of [['Sorted pant', '400 kr. Fragt 99 kr.'], ['Later pant', '2000 kr. Fragt 1 kr.']]) {
    await p.getByRole('button', { name: 'Add product' }).click();
    await p.locator('#paste summary').click();
    await p.locator('#text-form [name=name]').fill(name);
    await p.locator('#text-form [name=url]').fill('');
    await p.locator('#text-form [name=shop]').fill(name);
    await p.locator('#text-form [name=text]').fill(text);
    await p.getByRole('button', { name: 'Read pasted text' }).click();
    await p.waitForFunction(() => !document.querySelector('#add').open);
    await p.locator('#ledger > li', { hasText: name }).getByRole('button', { name: /as the price/ }).first().click();
  }
  const names = () => p.locator('#ledger h3').allTextContents();
  const order = await names();
  await p.locator('#ledger').getByRole('button', { name: /^Confirm .* as delivery/ }).last().click();
  assert.deepEqual(await names(), order, 'confirming does not move rows');
  await p.locator('#only-diff').check();
  const other = await p.context().newPage();
  await other.goto(p.url());
  assert.ok(await other.locator('#only-diff').isChecked(), 'the address carries the filter');
  await p.context().close();
}

// ---- a refusal never takes over what you typed; a confirmed sentence stays in view ----
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await context.newPage();
  p.on('pageerror', (e) => problems.push(e.message));
  let answer = { error: 'The shop refused the request (status 403). Open the page yourself and paste its text instead.', code: 'refused' };
  await p.route('**/api/import', async (route) => {
    if (route.request().postDataJSON().text !== undefined) return route.continue();
    await new Promise((r) => setTimeout(r, 700));
    await route.fulfill(answer.hints ? { status: 200, json: answer } : { status: 422, json: answer });
  });
  await p.goto(base);
  const field = (name) => p.locator(`#text-form [name=${name}]`);
  const refuse = async (url, during) => {
    await p.locator('#url-form [name=url]').fill(url);
    await p.locator('#url-form button').click();
    await during?.();
    await p.waitForFunction(() => document.querySelector('#add-error').textContent);
  };
  const focused = () => p.evaluate(() => `${document.activeElement.form?.id}/${document.activeElement.getAttribute('name')}`);
  await p.getByRole('button', { name: 'Add product' }).click();
  await refuse('https://no.example.com/a');
  assert.equal(await field('url').inputValue(), 'https://no.example.com/a');
  assert.equal((await p.locator('#add-error').textContent()).match(/paste/gi).length, 1, 'said once');
  await refuse('https://no.example.com/b');
  assert.equal(await field('url').inputValue(), 'https://no.example.com/b', 'an address we filled in follows the refusal');
  // With text already written, the address does not move to the next shop that refuses.
  await field('name').fill('Shop A pant');
  await field('text').fill('500 kr. Fragt 29 kr.');
  await refuse('https://other.example.com/b');
  assert.equal(await field('url').inputValue(), 'https://no.example.com/b', 'the address stays with its text');
  await field('name').fill('');
  await field('text').fill('');
  await field('url').fill('https://typed.example.com/mine');
  await refuse('https://no.example.com/c', async () => { await field('text').click(); await p.keyboard.type('Fragt'); });
  await p.keyboard.type(' 29 kr.');
  assert.equal(await field('url').inputValue(), 'https://typed.example.com/mine', 'your address is kept');
  assert.equal(await field('text').inputValue(), 'Fragt 29 kr.', 'your sentence stays where you write it');
  assert.equal(await focused(), 'text-form/text');
  await field('url').fill('');
  answer = { error: 'Only https addresses are fetched.', code: 'url' };
  await refuse('http://no.example.com/d');
  assert.doesNotMatch(await p.locator('#add-error').textContent(), /paste/i);
  assert.equal(await field('url').inputValue(), '', 'an address that cannot be used is not carried over');
  const box = await p.locator('#add').boundingBox();
  assert.ok(box.y + box.height <= 900, 'the dialog fits the window');
  // A paste with nothing in it, then the shop's returns page.
  await field('name').fill('Plain pant');
  await field('shop').fill('cabin.example.com');
  await field('text').fill('Nice trousers.');
  await p.getByRole('button', { name: 'Read pasted text' }).click();
  await p.waitForFunction(() => !document.querySelector('#add').open);
  answer = { hints: [{ id: 'h1', key: 'delivery', sentence: 'Fri fragt.', value: 0, shop: 'cabin.example.com', url: 'https://cabin.example.com/returns', date: '2026-01-02' }] };
  await p.locator('#compare').getByRole('button', { name: /^Add Delivery cost at cabin/ }).click();
  await p.locator('#terms-form [name=url]').fill('https://cabin.example.com/returns');
  await p.getByRole('button', { name: 'Fetch terms' }).click();
  await p.locator('#edit-sources .confirm').click();
  await p.keyboard.press('Escape');
  assert.match(await p.locator('#compare').textContent(), /confirmed by you/);
  assert.match(await p.locator('#compare').textContent(), /Fri fragt\./, 'the sentence you confirmed stays on the row');
  // A condition in the next sentence stays beside the figure; an amount beside "free" is no fee.
  await p.getByRole('button', { name: 'Add product' }).click();
  await p.locator('#paste summary').click();
  await field('name').fill('Member pant');
  await field('shop').fill('Lodge');
  await field('text').fill('500 kr. Fri fragt. Gælder kun medlemmer\nGratis retur ved køb for 500 kr.');
  await p.getByRole('button', { name: 'Read pasted text' }).click();
  await p.waitForFunction(() => !document.querySelector('#add').open);
  const member = p.locator('#ledger > li', { hasText: 'Member pant' });
  await member.getByRole('button', { name: /^Confirm 500 DKK as the price/ }).click();
  assert.match(await member.textContent(), /Gælder kun medlemmer/, 'shown before confirming');
  await member.getByRole('button', { name: /^Confirm free as delivery/ }).click();
  assert.match(await member.textContent(), /Delivery free.*Fri fragt\..*Gælder kun medlemmer/, 'and after');
  assert.equal(await p.getByRole('button', { name: /^Confirm 500 DKK as Cost to return/ }).count(), 0);
  // With no button to press, the sentence still shows on the row, with a way to type the figure.
  await p.getByRole('button', { name: 'Add product' }).click();
  await p.locator('#paste summary').click();
  await field('name').fill('Limit pant');
  await field('shop').fill('Depot');
  await field('text').fill('700 kr. Fri fragt fra 800 kr.');
  await p.getByRole('button', { name: 'Read pasted text' }).click();
  await p.waitForFunction(() => !document.querySelector('#add').open);
  const limit = p.locator('#ledger > li', { hasText: 'Limit pant' });
  await limit.getByRole('button', { name: /^Confirm 700 DKK as the price/ }).click();
  assert.match(await limit.textContent(), /Fri fragt fra 800 kr\./, 'the sentence is on the row');
  assert.equal(await limit.getByRole('button', { name: /^Confirm .* as delivery/ }).count(), 0);
  assert.equal(await limit.getByRole('button', { name: /^Type the delivery/ }).count(), 1);
  // The newest price counts: type one, then press an amount in the dialog.
  await p.getByRole('button', { name: 'Add product' }).click();
  await p.locator('#paste summary').click();
  await field('name').fill('Sale pant');
  await field('shop').fill('Outlet');
  await field('text').fill('500 kr. Før 700 kr.');
  await p.getByRole('button', { name: 'Read pasted text' }).click();
  await p.waitForFunction(() => !document.querySelector('#add').open);
  const sale = p.locator('#ledger > li', { hasText: 'Sale pant' });
  const newPair = () => sale.locator('.sum div', { hasText: 'New pair' }).locator('dd').textContent();
  await sale.getByRole('button', { name: /^Type the price/ }).click();
  await p.locator('#edit-form [name=value]').fill('650');
  await p.locator('#edit-form [name=currency]').selectOption('DKK');
  await p.locator('#edit').getByRole('button', { name: 'Save' }).click();
  assert.equal(await newPair(), '650 kr');
  assert.equal(await sale.getByRole('button', { name: /as the price/ }).count(), 0, 'the row does not crowd');
  await sale.getByRole('button', { name: /^Type the price/ }).click();
  await p.locator('#edit-sources').getByRole('button', { name: /^Confirm 500 DKK as Price/ }).click();
  await p.keyboard.press('Escape');
  assert.equal(await newPair(), '500 kr');
  await sale.getByRole('button', { name: /^Undo your price/ }).click();
  assert.equal(await newPair(), '650 kr');
  for (const value of ['0', 'false']) {
    await p.goto(`${base}/?differences=${value}`);
    assert.equal(await p.locator('#only-diff').isChecked(), false, value);
  }
  await p.goto(`${base}/?keep=1`);
  await p.locator('#only-diff').check();
  assert.match(p.url(), /keep=1/);
  await context.close();
}

// ---- before: the first alpha from main, given the same products by hand ----
const alpha = join(work, 'alpha.html');
await writeFile(alpha, execFileSync('git', ['show', '5bb7fe6:index.html'], { cwd: root }));
const items = example.listings.map((p) => ({ id: p.lid, name: p.name, brand: p.brand, url: p.page, price: Math.min(...p.offers.map((o) => o.price)), owned: false, selected: true, specs: Object.fromEntries([...p.hints.filter((h) => !['price', 'returnWindow', 'returnCost', 'delivery'].includes(h.key)).reverse().map((h) => [h.key, String(h.value)]), ...Object.entries(p.facts).map(([key, v]) => [key, String(v[0].value)])]) }));
for (const width of [1440, 390]) {
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 } });
  const p = await context.newPage();
  await p.goto(`file://${alpha}`);
  await p.evaluate((i) => { localStorage.setItem('ps-v1', i); localStorage.setItem('ps-refund', '700'); }, JSON.stringify(items));
  await p.reload();
  await p.getByRole('button', { name: 'Compare', exact: true }).first().click();
  await p.screenshot({ path: join(out, `before-${width}.png`) });
  await context.close();
}

// ---- side by side, and the video as mp4 ----
const data = async (name) => `data:image/png;base64,${(await readFile(join(out, name))).toString('base64')}`;
for (const width of [1440, 390]) {
  const sheet = await browser.newPage({ viewport: { width: width * 2 + 72, height: (width === 390 ? 844 : 900) + 100 } });
  await sheet.setContent(`<body style="margin:0;background:#777;display:flex;gap:24px;padding:24px;font:600 28px system-ui;color:#fff">
    ${await Promise.all([['Before: the first alpha', `before-${width}.png`], ['After', `after-${width}-light.png`]].map(async ([label, name]) => `<figure style="margin:0"><figcaption style="height:52px">${label}</figcaption><img width="${width}" src="${await data(name)}"></figure>`)).then((a) => a.join(''))}</body>`);
  await sheet.screenshot({ path: join(out, `side-by-side-${width}.png`) });
  await sheet.close();
}
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(work, 'frames.txt'), '-vf', 'fps=25,scale=trunc(iw/2)*2:trunc(ih/2)*2', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(out, 'decision-flow.mp4')]);

await browser.close();
server.close();
assert.deepEqual(problems, []);
if (process.env.KEEP) console.log('work folder', work); else await rm(work, { recursive: true });
console.log('browser flow passed');
