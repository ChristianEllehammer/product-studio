// Running text is never a fact. Here it only becomes a hint: the sentence, where it is, and at
// most a suggestion that the user can confirm with one press. No rule tries to understand
// denials, conditions or comparisons: the person reading the sentence does that.
import { NUMBER, parseAmount } from '../public/lib/numbers.js';

const MAX = 195, MAX_NEXT = 400, PER_KEY = 3;

// Sentences, with a lone label ("Vægt") or a lone answer ("Nej") kept beside its neighbour. Each
// one knows what follows it in its own block, where a condition may stand, and whether it was put
// together from more than one block.
function split(text) {
  const out = [];
  let held = '', joined = false;
  for (const block of text.replace(/\s*\f\s*/g, '\f').split(/\n+|\s*[|•·]\s*/)) {
    const parts = block.split('\f').flatMap((line, lineIndex) =>
      line.split(/(?<=[.!?])(?<!(?<!\p{L})(?:ca|str|approx|inkl|ekskl)\.)\s+(?=[\p{Lu}\d"“])/u).map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean)
        .map((text, index) => ({ text, startsLine: lineIndex > 0 && index === 0 })));
    for (const [i, { text: part, startsLine }] of parts.entries()) {
      const next = parts[i + 1]?.text;
      if (!held && part.length < 8 && out.length && /^(nej|no|ja|yes|ikke|false|true|none)\b/i.test(part)) { out.at(-1).text += ` ${part}`; out.at(-1).next = next; continue; }
      // A bare heading on its own HTML line does not price the next line.
      const heading = /^(?:levering|fragt|shipping|delivery|retur|return)$/i.test(held);
      joined ||= Boolean(held) && (!i || (startsLine && heading));
      held = held ? `${held} ${part}` : part;
      // A short piece without a full stop is a label or a question: its answer follows.
      if (held.length >= 25 || /[.!]$|\?\s*(?:nej|no|ja|yes)\b.{0,6}$/i.test(held)) { out.push({ text: held, next, joined }); held = ''; joined = false; }
    }
  }
  if (held) out.push({ text: held, joined });
  return out;
}
export const sentences = (text) => split(text).map((s) => s.text);

// The sentence, or the part of a long one around what matched. Always under 200 characters.
function quote(sentence, at) {
  if (sentence.length <= MAX) return sentence;
  const start = Math.max(0, Math.min(at - 90, sentence.length - MAX + 2));
  return `${start ? '…' : ''}${sentence.slice(start, start + MAX - 2)}…`;
}

const FIBRE = '(?:polyester|polyamide?|nylon|bomuld|cotton|elast[ha]?ane?|elastan|uld|wool|lyocell|viskose|spandex)';
const PART = `\\d{1,3}(?:[.,]\\d)?\\s?%\\s?(?:(?:genanvendt|recycled|økologisk|organic)\\s)?${FIBRE}(?:\\s?\\((?:genanvendt|recycled|økologisk|organic)\\))?`;
const FACT_TOPICS = {
  material: new RegExp(`${PART}(?:\\s?(?:,|\\+|og|and|/)?\\s?${PART})*`, 'iu'),
  weight: /(?:vægt|weight)[^\d]{0,20}\d{2,4}\s?(?:g|gram|grams)(?!\p{L})/iu,
  waterproof: /(?:vandsøjle\p{L}*|water ?column)(?:[^\d]{0,12}\d[\d .,]{2,7}\s?mm)?|\p{L}*(?:vandtæt|waterproof)\p{L}*|vandafvisende|water[- ](?:repellent|resistant)|DWR/iu,
  stretch: /(?:(?:4-vejs|firevejs|4-way|four-way)[- ]?)?\p{L}*(?:stretch|stræk)\p{L}*/iu,
  ventilation: /ventilation(?:slynlås|såbning)\p{L}*|ventilation zips?|vent(?:ilation)? zippers?|pit zips?|ventilation\p{L}*/iu,
  pockets: /(?<![\p{L}\d])(?:\d{1,2}|en|et|to|tre|fire|fem|seks|syv|otte|one|two|three|four|five|six|seven|eight)\s(?:\p{L}+\s){0,2}?\p{L}*(?:lommer?|pockets?)(?!\p{L})/iu,
  fit: /(?:regular|slim|relaxed|comfort|loose|athletic|straight)[- ]fit/iu,
};
// The suggestion is the page's own words (or the figure in them), never an interpretation.
function suggestion(key, sentence, found) {
  if (key === 'weight') return found.match(/\d{2,4}\s?(?:g|gram|grams)$/i)[0].replace(/\s?(grams|gram|g)$/i, ' g');
  if (key === 'waterproof') return found.match(/\d[\d .,]{2,7}\s?mm/i)?.[0] ?? found;
  if (key === 'pockets') return [...sentence.matchAll(new RegExp(FACT_TOPICS.pockets.source, 'giu'))].map((m) => m[0]).join(', ');
  return found;
}

export function factHints(text, source) {
  const list = sentences(text), out = [];
  for (const [key, topic] of Object.entries(FACT_TOPICS)) {
    const seen = new Set();
    for (const sentence of list) {
      const m = sentence.match(topic);
      if (!m) continue;
      const shown = quote(sentence, m.index);
      if (seen.has(shown)) continue;
      seen.add(shown);
      out.push(hint(key, shown, suggestion(key, sentence, m[0]).slice(0, 120), source));
      if (seen.size === PER_KEY) break;
    }
  }
  return out;
}

const hint = (key, sentence, value, source, extra = {}) => ({ id: crypto.randomUUID(), key, sentence, value, ...extra, ...source });

const CODES = { kr: null, ',-': null, dkk: 'DKK', sek: 'SEK', nok: 'NOK', eur: 'EUR', '€': 'EUR', usd: 'USD', $: 'USD', gbp: 'GBP', '£': 'GBP' };
const BEFORE = 'DKK|SEK|NOK|EUR|USD|GBP|kr\\.|€|£|\\$', AFTER = 'kr\\.?(?!\\p{L})|,-|(?:DKK|SEK|NOK|EUR|USD|GBP)(?!\\p{L})|€|£';
// Every amount written with a currency, as written. "kr" alone does not say which krone.
export function amounts(sentence) {
  const money = new RegExp(`(?<!\\p{L})(${BEFORE})\\s?(${NUMBER})(?!\\d)|(?<![\\d.,])(${NUMBER})\\s?(${AFTER})`, 'giu');
  return [...sentence.matchAll(money)].flatMap((m) => {
    const value = parseAmount(m[2] ?? m[3]);
    const code = (m[1] ?? m[4]).toLowerCase().replace(/^kr\.$/, 'kr');
    return value === null ? [] : [{ value, currency: CODES[code] ?? null, at: m.index }];
  });
}

// A fee gets a button only when the whole sentence is its label and its figure, in one of the forms
// below. Anything more, in any wording, may change what the figure means, so there is nothing to
// press: the user reads the sentence and types the figure. Do not widen this to read other words.
const MONEY = `(?<money>(?:(?:DKK|kr\\.?)\\s?)?(?:${NUMBER})(?:\\s?(?:kr\\.?|,-|DKK))?)`;
const FREE = '(?:gratis|fri|free)';
const form = (body) => new RegExp(`^${body}\\s?[.!]?$`, 'iu');
const forms = (label, limit) => [
  form(`${label}(?:\\s?:| koster| er| is| costs)?\\s?${MONEY}`),
  form(`(?:${FREE} ${label}|${label}\\s?: ?(?:gratis|free))`),
  ...(limit ? [form(`${FREE} ${label}(?: ved køb| on orders)? (?:over|above) ${MONEY}`)] : []),
];
const FORMS = {
  delivery: forms('(?:fragt|levering|shipping|delivery)', true),
  returnCost: forms('(?:returfragt|returgebyr|returneringsgebyr|retur|returnering|return shipping|return fee|returns?)', false),
};
function feeChoices(key, sentence) {
  const [fee, free, over] = FORMS[key];
  if (free.test(sentence)) return [{ value: 0 }];
  const found = fee.exec(sentence) ?? over?.exec(sentence);
  // An amount without a currency is not an amount.
  const [amount] = found ? amounts(found.groups.money) : [];
  if (!amount) return [];
  return fee.test(sentence) ? [{ value: amount.value }] : amount.value > 0 ? [{ value: 0, over: amount.value }] : [];
}

// "Free" has to stand near "return" before free returns are even suggested.
const FREE_RETURN = /(?<!\p{L})(?:gratis|fri|free)(?!\p{L}).{0,30}retur|retur\p{L}*.{0,20}(?<!\p{L})(?:gratis|fri|free)(?!\p{L})/iu;
const SAYS_FREE = /(?<!\p{L})(gratis|fri|free)(?!\p{L})|fragtfri/iu;
const TERM_TOPICS = {
  returnWindow: (s) => /retur|return|fortrydelsesret/iu.test(s) && windowChoices(s).length > 0,
  returnCost: (s) => FREE_RETURN.test(s) || (/retur|return/iu.test(s) && (/gebyr|fee/iu.test(s) || amounts(s).length > 0)),
  delivery: (s) => /(?<!retur)(?:fragt|levering)|(?<!return )(?:shipping|delivery)/iu.test(s) && (SAYS_FREE.test(s) || amounts(s).length > 0),
};
function windowChoices(sentence) {
  const found = [...sentence.matchAll(/(?<!\d|\d-)(\d{1,3})[ -]?(?:dage?s?|days?)(?!\p{L})/giu)].map((m) => ({ value: `${m[1]} days` }));
  for (const m of sentence.matchAll(/(?<!\d)\d{1,2}[./]\d{1,2}[./]\d{2,4}/g)) found.push({ value: `until ${m[0]}` });
  return found.slice(0, 2);
}

// The first PER_KEY different sentences of a list. Saying one again with something else after it
// does not use up another place.
function first(found) {
  const times = new Map();
  return found.filter(({ shown }) => {
    if (!times.has(shown) && times.size === PER_KEY) return false;
    times.set(shown, (times.get(shown) ?? 0) + 1);
    return times.get(shown) <= PER_KEY;
  });
}

export function termHints(text, source) {
  const list = split(text), out = [];
  for (const [key, matches] of Object.entries(TERM_TOPICS)) {
    const seen = new Set(), found = [];
    for (const { text: sentence, next, joined } of list) {
      if (!matches(sentence)) continue;
      const at = Math.max(0, sentence.search(/retur|return|fragt|levering|shipping|delivery|fortrydelse/iu));
      const shown = quote(sentence, at);
      // A condition often follows in the next sentence, so that one is shown too, and never cut: if
      // it is too long to keep, there is nothing to press.
      const after = key !== 'returnWindow' && next ? next : null;
      const whole = !after || after.length <= MAX_NEXT;
      const said = `${shown}\n${after}`;
      if (seen.has(said)) continue;
      seen.add(said);
      const choices = key === 'returnWindow' ? windowChoices(shown) : whole && !joined ? feeChoices(key, sentence) : [];
      found.push({ shown, choices, next: after && (whole ? after : quote(after, 0)) });
    }
    // Sentences with something to press are kept too, so others cannot push a fee out. All are
    // listed in page order: what stands first may be the condition on what follows.
    const pressable = first(found.filter((f) => f.choices.some((c) => c.value !== null)));
    const keep = new Set([...pressable, ...first(found)]);
    for (const { shown, choices, next } of found.filter((f) => keep.has(f))) {
      for (const c of choices.length ? choices : [{ value: null }]) out.push(hint(key, shown, c.value, source, { ...(c.over ? { over: c.over } : {}), ...(next ? { next } : {}) }));
    }
  }
  return out;
}

// Amounts in pasted text are offered as choices for the price. None is chosen here.
export function priceHints(text, source) {
  const out = [], seen = new Set();
  for (const sentence of sentences(text)) {
    for (const a of amounts(sentence)) {
      const id = `${a.value} ${a.currency}`;
      if (a.value <= 0 || a.value >= 1_000_000 || seen.has(id)) continue;
      seen.add(id);
      out.push(hint('price', quote(sentence, a.at), a.value, source, { currency: a.currency }));
      if (out.length === 6) return out;
    }
  }
  return out;
}
