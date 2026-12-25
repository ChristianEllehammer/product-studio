// Structured offers, shipping and return policies, read with an allow list. An entry is a fact
// only when every field on it is one we know and it is plainly unconditional: new, buyable now,
// for everyone, in DKK, delivered to a home in Denmark. Anything else becomes a sentence to
// check, with the reason. A field we have never seen is a condition until shown otherwise.

const REASONS = {
  validForMemberTier: 'it is only for members', eligibleTransactionVolume: 'it applies only to some order sizes',
  doesNotShip: 'it says the shop does not ship', deliveryMethod: 'it names a special delivery method',
  eligibleCustomerType: 'it is only for some customers', eligibleRegion: 'it is only for some places',
  freeShippingThreshold: 'it has a threshold', validFrom: 'it starts on a certain date',
};
const list = (v) => [v ?? []].flat().filter((x) => x !== null && x !== undefined);
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const unknownFields = (o, allowed) => Object.keys(o).filter((k) => !allowed.includes(k)).map((k) => REASONS[k] ?? `it has a field we do not know (${k.slice(0, 40)})`);
const typed = (o, ...types) => (o['@type'] === undefined || types.includes(o['@type']) ? [] : [`it is a ${String(o['@type']).slice(0, 40)}`]);
const number = (v) => ((typeof v === 'number' || /^\d+(\.\d{1,2})?$/.test(String(v))) && Number(v) >= 0 && Number(v) < 1_000_000 ? Number(v) : null);
const code = (v) => (typeof v === 'string' && /^[A-Z]{3}$/.test(v) ? v : null);
const inDenmark = (v) => list(v).length === 1 && list(v)[0] === 'DK';

const OFFER = ['@type', '@id', 'url', 'price', 'priceCurrency', 'priceSpecification', 'availability', 'itemCondition', 'sku', 'mpn', 'gtin', 'gtin8', 'gtin12', 'gtin13', 'gtin14', 'name', 'priceValidUntil', 'shippingDetails', 'hasMerchantReturnPolicy', 'seller'];
const WRAPPER = ['@type', '@id', 'url', 'offers', 'priceCurrency', 'lowPrice', 'highPrice', 'offerCount'];

// Each offer with the reasons its wrapper already gives against it.
export function offersOf(offers) {
  return list(offers).slice(0, 30).filter(isObject).flatMap((o) => {
    if (!o.offers) return [{ offer: o, reasons: [] }];
    const reasons = unknownFields(o, WRAPPER);
    return list(o.offers).slice(0, 30).filter(isObject).map((inner) => ({ offer: { priceCurrency: o.priceCurrency, ...inner }, reasons }));
  });
}

// One price for an offer (null when it has none, or several), its currency, and what is against it.
export function readOffer({ offer, reasons }, date) {
  const why = [...reasons, ...typed(offer, 'Offer', 'AggregateOffer'), ...unknownFields(offer, offer['@type'] === 'AggregateOffer' ? [...OFFER, 'lowPrice', 'highPrice', 'offerCount'] : OFFER)];
  const specs = list(offer.priceSpecification);
  for (const s of specs) {
    why.push(...unknownFields(s, ['@type', 'price', 'priceCurrency', 'valueAddedTaxIncluded']), ...typed(s, 'PriceSpecification', 'UnitPriceSpecification'));
    if (s.valueAddedTaxIncluded === false) why.push('it leaves out VAT');
  }
  const prices = [...new Set([offer.price, ...specs.map((s) => s.price), offer.lowPrice !== undefined && offer.lowPrice === offer.highPrice ? offer.lowPrice : undefined].filter((p) => p !== undefined).map(number))];
  const price = prices.length === 1 && prices[0] > 0 ? prices[0] : null;
  const currencies = [...new Set([offer.priceCurrency, ...specs.map((s) => s.priceCurrency)].filter(Boolean))];
  const currency = currencies.length === 1 ? code(currencies[0]) : null;
  if (currency !== 'DKK') why.push(currency ? `it is priced in ${currency}` : 'it does not name one currency');
  const condition = String(offer.itemCondition ?? '');
  if (condition && !/(^|\/)NewCondition$/.test(condition)) why.push('it is not sold as new');
  const stock = String(offer.availability ?? '');
  const availability = /(^|\/)(InStock|LimitedAvailability)$/.test(stock) ? 'in stock' : /(^|\/)(OutOfStock|SoldOut)$/.test(stock) ? 'out of stock' : null;
  if (!availability) why.push(stock ? `its availability is ${stock.split('/').pop().slice(0, 30)}` : 'it does not say it can be bought');
  if (offer.priceValidUntil !== undefined && !(/^\d{4}-\d{2}-\d{2}/.test(offer.priceValidUntil) && String(offer.priceValidUntil).slice(0, 10) >= date)) why.push('its price has expired');
  if (offer.seller && (!isObject(offer.seller) || unknownFields(offer.seller, ['@type', '@id', 'name', 'url', 'logo']).length)) why.push('it names a seller with terms');
  return { price, currency, availability, reasons: [...new Set(why)], shipping: list(offer.shippingDetails), returns: list(offer.hasMerchantReturnPolicy) };
}

function shippingEntry(s) {
  if (!isObject(s)) return { value: null, reasons: ['it cannot be read'] };
  const why = [...typed(s, 'OfferShippingDetails'), ...unknownFields(s, ['@type', '@id', 'name', 'shippingRate', 'shippingDestination', 'deliveryTime'])];
  const rate = isObject(s.shippingRate) ? s.shippingRate : null;
  if (rate) why.push(...unknownFields(rate, ['@type', 'value', 'currency']), ...typed(rate, 'MonetaryAmount'));
  const value = rate && rate.currency === 'DKK' ? number(rate.value) : null;
  if (value === null) why.push(rate?.currency && rate.currency !== 'DKK' ? `it is in ${String(rate.currency).slice(0, 3)}` : 'it gives no single rate in DKK');
  const places = list(s.shippingDestination);
  if (!places.length) why.push('it does not say where it delivers');
  for (const d of places) {
    why.push(...unknownFields(d, ['@type', 'addressCountry']));
    if (!inDenmark(d.addressCountry)) why.push('it is not only for Denmark');
  }
  // No figure is offered for something that is not delivery to your door.
  const useless = s.doesNotShip || s.deliveryMethod;
  return { delivery: useless ? null : value, reasons: [...new Set(why)] };
}

function returnEntry(r) {
  if (!isObject(r)) return { reasons: ['it cannot be read'] };
  const why = [...typed(r, 'MerchantReturnPolicy'), ...unknownFields(r, ['@type', '@id', 'applicableCountry', 'returnPolicyCategory', 'merchantReturnDays', 'returnMethod', 'returnFees', 'returnShippingFeesAmount', 'merchantReturnLink', 'refundType'])];
  if (!inDenmark(r.applicableCountry)) why.push('it is not only for Denmark');
  if (r.returnPolicyCategory !== undefined && !/(MerchantReturnFiniteReturnWindow|MerchantReturnUnlimitedWindow)$/.test(r.returnPolicyCategory)) why.push('returns are not generally allowed');
  if (r.returnMethod !== undefined && !list(r.returnMethod).some((m) => /ReturnByMail$/.test(m))) why.push('returns are not by post');
  if (r.refundType !== undefined && !list(r.refundType).every((t) => /FullRefund$/.test(t))) why.push('it is not a full refund');
  const days = Number.isInteger(r.merchantReturnDays) && r.merchantReturnDays > 0 ? `${r.merchantReturnDays} days` : null;
  const amount = isObject(r.returnShippingFeesAmount) && r.returnShippingFeesAmount.currency === 'DKK' && !unknownFields(r.returnShippingFeesAmount, ['@type', 'value', 'currency']).length ? number(r.returnShippingFeesAmount.value) : null;
  const fee = /FreeReturn$/.test(r.returnFees) && r.returnShippingFeesAmount === undefined ? 0 : /ReturnShippingFees$/.test(r.returnFees) ? amount : null;
  if (r.returnFees !== undefined && fee === null) why.push('the fee is not one plain figure in DKK');
  return { returnWindow: days, returnCost: fee, reasons: [...new Set(why)] };
}

// A term is a fact when every entry on every offer is plain and they agree. Otherwise each
// figure is offered for checking, with what was wrong.
export function structuredTerms(offers) {
  const facts = [], doubts = [];
  const groups = [['shipping', shippingEntry, ['delivery']], ['returns', returnEntry, ['returnWindow', 'returnCost']]];
  for (const [field, read, keys] of groups) {
    const entries = offers.flatMap((o) => o[field].slice(0, 20).map((raw) => {
      const entry = read(raw);
      return { ...entry, reasons: [...new Set([...entry.reasons, ...o.reasons])] };
    }));
    const complete = offers.every((o) => o[field].length);
    for (const key of keys) {
      const values = [...new Set(entries.map((e) => e[key] ?? null))];
      const plain = complete && entries.every((e) => !e.reasons.length);
      if (!entries.length) continue;
      if (plain && values.length === 1) { if (values[0] !== null) facts.push({ key, value: values[0] }); continue; }
      const seen = new Set();
      for (const e of entries) {
        const why = e.reasons.length ? e.reasons.join('; ') : !complete ? 'not every variant states it' : 'it differs between variants';
        const value = e[key] ?? null;
        if (seen.has(`${value} ${why}`) || seen.size >= 4) continue;
        seen.add(`${value} ${why}`);
        const figure = value === null ? 'something' : key === 'returnWindow' ? value : `${value} DKK`;
        const what = { delivery: 'delivery costs', returnWindow: 'returns are open', returnCost: 'returning costs' }[key];
        doubts.push({ key, value, sentence: `Shop data says ${what} ${figure}, but ${why}`.slice(0, 195) });
      }
    }
  }
  return { facts, doubts };
}
