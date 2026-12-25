// Claims, shop terms and prices read from running text. The rule everywhere: when the wording
// denies, limits or conditions a statement, it is not recorded as a plain fact.
import { NUMBER, parseAmount } from '../public/lib/numbers.js';

const NEGATOR = /(?<!\p{L})(ikke|ej|uden|ingen|intet|hverken|heller|not|no|non|without|never|neither|nor|free of|fri for|isn[’']t|aren[’']t|doesn[’']t)(?!\p{L})/iu;
// "Waterproof: No", "stretch-free", "vandtætte er de ikke", and a lone "No" on the next line.
const DENIED_AFTER = /^\s*(?:[:?–-]\s*)?(?:nej|no|none|not|ingen|ikke)(?!\p{L})|^[- ](?:free|fri)(?!\p{L})|^\s(?:er|is|are)\s(?:(?:de|den|det|they|it)\s)?(?:ikke|not)(?!\p{L})|^\s*(?:\|\s*)+(?:nej|no|none)\s*(?:\||$)/iu;
// A sentence end; the dot in "1.000" or "ca.5" is not one.
const SENTENCE = /[.!?;|•·](?!\d)/;

export const sentenceBefore = (text, at) => text.slice(Math.max(0, at - 80), at).split(SENTENCE).at(-1);
export const sentenceAfter = (text, at) => text.slice(at, at + 90).split(SENTENCE)[0];

export function denied(text, at, length) {
  return NEGATOR.test(sentenceBefore(text, at)) || DENIED_AFTER.test(text.slice(at + length, at + length + 40));
}
// The first match the page does not deny. A denial anywhere overrides: conflicting wording is unknown.
export function claim(text, pattern) {
  const found = [...text.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`))];
  return found.some((m) => denied(text, m.index, m[0].length)) ? null : found[0] ?? null;
}

const FOREIGN = /€|£|\$|(?<!\p{L})(eur|sek|nok|usd|gbp)(?!\p{L})/iu;
const LIMITED = /(?<!\p{L})(medlem\p{L}*|members?|club|klub\p{L}*|kode|code|kun|only|pakkeshop\p{L}*|afhentning|pick-?up|butik\p{L}*|stores?|hvis|if)(?!\p{L})/iu;

function freeDelivery(text) {
  const mentions = [...text.matchAll(/(?<!\p{L})(?:(?:fri|gratis) (?:fragt|levering)|free (?:shipping|delivery))(?!\p{L})/giu)];
  let over = 0, found = null;
  for (const m of mentions) {
    const before = sentenceBefore(text, m.index), after = sentenceAfter(text, m.index + m[0].length);
    if (NEGATOR.test(before) || DENIED_AFTER.test(after)) return null;
    const limit = after.match(new RegExp(`^[^\\d€£$]{0,45}?(?<!\\p{L})(?:over|above|mindst|minimum)\\s+(?:DKK\\s?|kr\\.?\\s?)?(${NUMBER})(?!\\d)`, 'iu'));
    if (limit) {
      // Only a plain "over N kroner" can be computed. Anything more is a condition we cannot check.
      const rest = after.slice(0, limit[0].length + 6), amount = parseAmount(limit[1]);
      if (amount === null || FOREIGN.test(rest) || LIMITED.test(after.slice(0, limit[0].length)) || LIMITED.test(before)) return null;
      if (amount > over) { over = amount; found = m[0] + limit[0]; }
      continue;
    }
    if (/^\s*[,(–-]?\s*(\*|(?:til|ved|på|hvis|for|over|fra|from|to|on|when|above|with|med|if|i|in|kun|only)(?!\p{L}))/iu.test(after)) return null;
    if (/(?<!\p{L})(over|medlem\p{L}*|members?|club|køb for|spend|mindst|kun|only)(?!\p{L})/iu.test(before)) return null;
    found ??= m[0];
  }
  return found ? { value: 0, ...(over ? { over } : {}), found } : null;
}

function returnCost(text) {
  const free = [...text.matchAll(/(?<!\p{L})(?:(?:gratis|fri) retur(?:fragt|nering|forsendelse)?|free (?:returns?|return shipping))(?!\p{L})/giu)];
  const paid = [...text.matchAll(new RegExp(`(?<!\\p{L})(?:returfragt|returlabel|returneringsgebyr|returgebyr|return (?:fee|label|shipping))[^.\\d]{0,25}(${NUMBER})(?:,-|\\s?kr| DKK)`, 'giu'))];
  for (const m of [...free, ...paid]) {
    const before = sentenceBefore(text, m.index), after = sentenceAfter(text, m.index + m[0].length);
    if (NEGATOR.test(before) || DENIED_AFTER.test(after)) return null;
    if (LIMITED.test(before) || /(?<!\p{L})(for at få|to get|når|when|over \d)/iu.test(before)) return null;
    if (/^\s*[,(–-]?\s*(\*|(?:i butik|in store|til butik|for|ved|på|over|hvis|if|når|when|skal du|you (?:must|need))(?!\p{L}))/iu.test(after)) return null;
  }
  if (free.length) return paid.length ? null : { value: 0, found: free[0][0] };
  const fees = [...new Set(paid.map((m) => parseAmount(m[1])))];
  return fees.length === 1 && fees[0] !== null ? { value: fees[0], found: paid[0][0] } : null;
}

function returnWindow(text) {
  const until = [...text.matchAll(/returret (?:indtil|frem til|til) (\d{1,2}[./]\d{1,2}[./]\d{2,4})/giu)];
  // "bytte" alone is exchange, not return.
  let days = [...text.matchAll(/(?<!\d)(\d{1,3})(?: dages (?:fuld |udvidet |gratis )?(?:returret|returnering|retur)|[- ]days? (?:free )?returns?)/giu)];
  if (!until.length && !days.length) days = [...text.matchAll(/(?<!\d)(\d{1,3}) dages fortrydelsesret/giu)];
  for (const m of [...until, ...days])
    if (NEGATOR.test(sentenceBefore(text, m.index)) || DENIED_AFTER.test(text.slice(m.index + m[0].length, m.index + m[0].length + 30)) || /(?<!\p{L})(medlem\p{L}*|members?|club)(?!\p{L})/iu.test(sentenceBefore(text, m.index))) return null;
  const values = [...new Set((until.length ? until : days).map((m) => (until.length ? `until ${m[1]}` : `${m[1]} days`)))];
  return values.length === 1 ? { value: values[0], found: (until[0] ?? days[0])[0] } : null;
}

export const TERM_RULES = { returnWindow, returnCost, delivery: freeDelivery };

// The price in pasted text: exactly one amount in kroner that is not a fee or a threshold, and
// nothing that says it is a "from" or "before" price. Otherwise there is no price.
export function pastedPrice(text) {
  const prices = new Set();
  const money = new RegExp(`(?<![\\p{L}])(?:DKK|kr\\.)\\s?(${NUMBER})(?![\\d])|(?<![\\d.,])(${NUMBER})\\s?(?:kr\\.?(?!\\p{L})|DKK(?!\\p{L})|,-)`, 'giu');
  for (const m of text.matchAll(money)) {
    const before = text.slice(Math.max(0, m.index - 40), m.index), after = text.slice(m.index + m[0].length, m.index + m[0].length + 20);
    if (/(?<!\p{L})(over|above|under|fragt|levering|shipping|delivery|gebyr|fee)(?:[^\p{L}\d\n]+\p{L}+){0,2}[^\p{L}\d\n]*$/iu.test(before) || /^\s*(?:i |in )?(fragt|levering|shipping|delivery)/iu.test(after)) continue;
    if (/(?<!\p{L})(før|førpris|var|was|spar|save|rabat|vejl\.?|rrp|fra|from)[\s:]*$/iu.test(before) || /\d[ \u00a0]$/.test(before)) return null;
    const amount = parseAmount(m[1] ?? m[2]);
    if (amount === null) return null;
    prices.add(amount);
  }
  return prices.size === 1 && [...prices][0] > 0 ? [...prices][0] : null;
}
