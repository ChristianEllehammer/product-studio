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
  await page.getByRole('button', { name: /Add Cost to return at revolutionrace\.dk/ }).first().click();
  await page.locator('#terms-form input').fill('https://www.revolutionrace.dk/kundeservice/returnering-ombytning-produktreklamationer');
  await page.getByRole('button', { name: 'Fetch terms' }).click();
  await page.waitForFunction(() => !document.querySelector('#edit').open || document.querySelector('#edit-error').textContent);
  console.log('returns page:', (await page.locator('#edit-error').textContent()) || (await status(page)));
  const data = await page.evaluate(async () => {
    const { exportComparison } = await import('/lib/model.js');
    return exportComparison(JSON.parse(localStorage.getItem('product-studio/v2')));
  });
  data.size = '';
  await writeFile(join(root, 'public/example.json'), JSON.stringify(data, null, 1) + '\n');
  for (const p of data.products) console.log(`${p.brand} | ${p.name} | ${[...new Set(p.offers.map((o) => o.shop))]} | facts: ${Object.entries(p.facts).map(([k, v]) => `${k}=${v[0].value}`).join('; ')}`);
  await page.context().close();
}

const example = JSON.parse(await readFile(join(root, 'public/example.json'), 'utf8'));

// ---- the decision, recorded at 1440 ----
const page = await open({ height: 900 });
let frames = 0;
const pause = async () => { await page.waitForTimeout(150); await page.screenshot({ path: join(work, `frame-${String(frames++).padStart(2, '0')}.png`) }); };
await pause();
await page.getByRole('button', { name: 'Open the trousers example' }).click();
await page.locator('#ledger li').first().waitFor();
await fillOwned(page);
await pause();
// The two Keb listings share a name but no product number, so the app asks.
await page.getByRole('button', { name: 'Treat as one' }).click();
await pause();
await page.getByLabel('Your size').fill('50');
await pause();
await page.locator('#facts').scrollIntoViewIfNeeded();
await pause();
await page.getByLabel('Only rows that differ').check();
await pause();
const sources = page.getByRole('button', { name: /^Sources differ/ }).first();
if (await sources.count()) { await sources.click(); await pause(); await pause(); await page.keyboard.press('Escape'); }
await page.locator('#cost').scrollIntoViewIfNeeded();
await pause();
const state = await page.evaluate(() => [localStorage.getItem('product-studio/v2'), localStorage.getItem('product-studio/owned')]);
await page.context().close();

async function seeded(options) {
  const p = await open(options);
  await p.evaluate(([a, b]) => { localStorage.setItem('product-studio/v2', a); localStorage.setItem('product-studio/owned', b); }, state);
  await p.reload();
  await p.locator('#ledger li').first().waitFor();
  return p;
}
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const [width, height, colorScheme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark'], [320, 700, 'light'], [768, 900, 'light']]) {
  const p = await seeded({ width, height, colorScheme });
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
assert.equal(exported.products.length, before);
assert.equal(exported.owned, undefined, 'own pair is not exported by default');
const ledger = await k.locator('#ledger').textContent();
await k.context().close();

const fresh = await open({});
await fresh.locator('#import-file').setInputFiles(file);
await fresh.locator('#ledger li').first().waitFor();
await fillOwned(fresh);
await fresh.getByLabel('Your size').fill('50');
assert.equal(await fresh.locator('#ledger').textContent(), ledger, 'import gives the same comparison');
await fresh.context().close();

// ---- before: the first alpha from main, given the same products by hand ----
const alpha = join(work, 'alpha.html');
await writeFile(alpha, execFileSync('git', ['show', 'main:index.html'], { cwd: root }));
const items = example.products.map((p) => ({ id: p.id, name: p.name, brand: p.brand, url: p.offers[0].url, price: Math.min(...p.offers.map((o) => o.price)), owned: false, selected: true, specs: Object.fromEntries(Object.entries(p.facts).map(([key, v]) => [key, String(v[0].value)])) }));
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
    ${await Promise.all([['Before: alpha on main', `before-${width}.png`], ['After: feat/first-slice', `after-${width}-light.png`]].map(async ([label, name]) => `<figure style="margin:0"><figcaption style="height:52px">${label}</figcaption><img width="${width}" src="${await data(name)}"></figure>`)).then((a) => a.join(''))}</body>`);
  await sheet.screenshot({ path: join(out, `side-by-side-${width}.png`) });
  await sheet.close();
}
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '2/3', '-i', join(work, 'frame-%02d.png'), '-vf', 'scale=1280:-2,fps=10', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(out, 'decision-flow.mp4')]);

await browser.close();
server.close();
assert.deepEqual(problems, []);
if (process.env.KEEP) console.log('work folder', work); else await rm(work, { recursive: true });
console.log('browser flow passed');
