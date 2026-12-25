// One reading of Danish and English number writing: "1.299,95", "1 299", "12,999", "499,-".
// Returns null when the digits cannot be read one way only.
export const NUMBER = '(?:\\d{1,3}(?:[ \\u00a0\\u202f.,]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)';

export function parseAmount(input) {
  // "50 299" may be a size followed by a price: a plain space only groups after a single digit.
  if (/^\d{2,3} \d{3}/.test(input)) return null;
  const s = input.replace(/[ \u00a0\u202f]/g, '');
  const m = s.match(/^(\d+|\d{1,3}(?:\.\d{3})+|\d{1,3}(?:,\d{3})+)(?:([.,])(\d{1,2}))?$/);
  if (!m) return null;
  const [, whole, mark, decimals] = m;
  if (mark && whole.includes(mark)) return null;
  return Number(whole.replace(/[.,]/g, '') + (decimals ? `.${decimals}` : ''));
}
