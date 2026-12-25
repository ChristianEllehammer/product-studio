// The committed example must not carry shop descriptions: it keeps only short snippets, one for
// each thing they would let you confirm. A real import shows the whole sentence, on your machine.
export const SNIPPET = 80;
export function trimForExample(data) {
  for (const p of data.listings) {
    const seen = new Set();
    p.hints = p.hints.filter((h) => {
      const same = JSON.stringify([h.key, h.shop, h.value, h.over ?? null]);
      if (h.sentence.length > SNIPPET || seen.has(same)) return false;
      seen.add(same);
      return true;
    });
  }
  return data;
}
