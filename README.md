# Product Studio

Open-source, buyer-first product comparison across brands and shops. The first slice answers one
question: **you are returning a pair of outdoor trousers; what does swapping cost, and what do you get?**

## Run

Node 22 or newer. Nothing to install to use it.

```sh
npm start          # http://127.0.0.1:8000
```

Choose **Open the trousers example**, or add a product by its page address or by pasted text.

## What it does

- Reads one public product page at a time: https only, no private network addresses, size and time
  limits, every redirect checked again, `robots.txt` honoured. Structured product data (JSON-LD) first.
- Keeps product, variant (size, colour) and shop offer apart. Listings that share a product number
  become one product with several offers; matching names alone only raise a question.
  The product number, or why there is none, stays on the product.
- Shows each fact with its source and date. What no rule finds is shown as unknown; you can add or
  correct it, and it is marked as entered by you.
- Takes a price, delivery or return term from structured data only when every field on it is one it
  knows and nothing is conditional (new, buyable now, everyone, DKK, home delivery to Denmark).
  Anything else becomes a sentence to check, with the reason.
- Every price and shop term belongs to the one listing (page or pasted text) it came from or you
  entered it on. Listings merged into one product show their prices side by side.
- Keeps what you type and confirm apart from what was read, so reading a page again, importing,
  merging and undoing a merge never remove it.
- Computes: new price + delivery + sending the old pair back − your refund. Unknown parts are named,
  never counted as free.
- The pair you have stays in your browser. Export leaves it out unless you ask.

## Limits

- The example holds prices and facts read on 2026-12-25 from revolutionrace.dk, eventyrsport.dk and
  friluftsland.dk. They go out of date; check the shop before buying.
- Running text is never turned into a fact. It is shown as a sentence to check, so a new import
  has many unknowns until you confirm them. A delivery or return fee gets a button only when the
  sentence is just its label and figure; otherwise you type it. Read the sentence before you press:
  a condition may stand elsewhere on the page.
- Extraction rules are written for Danish and English trouser pages. They record what the page says,
  not whether it is true. Pocket lists may be incomplete.
- RevolutionRace pages give no size or product number, so size stock there is not confirmed.
- One shop tried (lundhags.com) answered `429 Too Many Requests`; it was left alone. Use pasted text.
- There is no product search or discovery: you bring the pages.
- DKK only for the swap cost. No ranking is paid for.

## Develop

`npm ci`, then `npm run check`. See [AGENTS.md](AGENTS.md). Screenshots and a recording of the headless
browser flow are in [docs/evidence](docs/evidence).
