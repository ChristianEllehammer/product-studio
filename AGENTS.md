# AGENTS.md

## Project

Product Studio: compare products across brands and shops, and see what swapping a returned item
costs. A small local Node server plus a browser app with no build step and no runtime
dependencies. See `README.md`.

## Check

`npm run check` is the one check: syntax of every file and the tests. Node 26 (`.nvmrc`), `npm ci`.
CI (`.github/workflows/ci.yml`) runs the same command. It skips changes that only touch documentation.
It does not run the browser flow: `npm run test:browser` needs a Playwright Chromium on the machine
(set `CHROMIUM_PATH` if its revision differs) and `ffmpeg`, runs headless and rewrites `docs/evidence`.
`npm run test:browser -- --live` also fetches the real shop pages and rewrites `public/example.json`.

## Structure

- `server`: safe fetching (`safefetch.mjs`), facts (`extract.mjs`), offers, shipping and returns (`offers.mjs`, allow list), sentences to check (`hints.mjs`), local server.
- `public`: the app; `lib/model.js` holds product, variant, offer, merge and cost rules.
- `test`: `node --test`, made-up pages only, no network beyond the local machine.

## Rules that matter here

- The repository is public. Never commit real purchases, order numbers, names, sizes, email text,
  local paths or secrets. The owned pair in evidence is made up.
- `vercel.json` turns off Git-triggered deployments, so a push or merge never changes the hosted
  site. Keep it unless the owner decides to deploy.
- Store facts with source address and date. No copied descriptions, product photos or shop logos.
- A fact comes only from structured data (JSON-LD, a specification row) or from the user. Running
  text only becomes a sentence to check (`server/hints.mjs`). Never add phrase rules that try to
  understand prose, and never let a hint into a total, ranking or comparison.
- Read offers, shipping and return policies by allow list. An unknown field is a doubt, not ignored.
- Read data (`listings`) and the user's data (`entries`) stay separate; only the user withdraws an
  entry. `test/random.test.mjs` guards this; repeat a failure with its printed `SEED`.
- A price or shop term, typed, confirmed or read, belongs to exactly one listing (`lid`), never to a
  shop, product or merged group. An import never changes the owned pair when one is entered.
- Fetch politely: keep the robots.txt check and the spacing. A shop that refuses is a limit, not
  something to work around.
- Changes to `safefetch.mjs` need an attack-case test.

## Never

- Skip or weaken a test, or raise a time limit, to get a green run.
- Merge with a red check, force-push or use `--no-verify`.
- Deploy, release, post, edit `.env` files, or put secrets in the repo, in CI or in logs.

## Reporting

Say what changed, what you ran and its result, what is left, and the exact head commit.

## Public project card

`portfolio.json` is what the owner's website shows about this project. When you ship something a
visitor would notice, update `highlight` and `updated` in the same change, in English and Danish, and
`stage` or `summary` if they are no longer true. Keep `summary` under 280 characters and `highlight`
under 160. The text goes public without another review: only plain claims that can be checked; no
secrets, personal or work information, figures, names of other people or plans. A new link or image
needs the owner's approval.
