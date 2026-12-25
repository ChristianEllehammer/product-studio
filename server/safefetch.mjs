// Fetch one public product page without letting the caller reach anything else.
// https on port 443 only, public addresses only (checked again for every redirect and pinned to
// the connection, so DNS cannot change in between), robots.txt honoured, size and time capped.
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';

export const USER_AGENT = 'ProductStudio/0.2 (local personal comparison tool)';
export class FetchError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const blocked = new net.BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(ip, bits, 'ipv4');
// For IPv6 only global unicast (2000::/3) is allowed, minus ranges that embed or tunnel IPv4.
const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new net.BlockList();
for (const [ip, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]])
  blockedV6.addSubnet(ip, bits, 'ipv6');

export function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) return globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
  return false;
}

export function checkUrl(input) {
  let url;
  try { url = new URL(input); } catch { throw new FetchError('url', 'That is not a web address.'); }
  if (url.protocol !== 'https:') throw new FetchError('url', 'Only https addresses are fetched.');
  if (url.username || url.password) throw new FetchError('url', 'Addresses with a user name or password are not fetched.');
  if (url.port) throw new FetchError('url', 'Only the standard https port is fetched.');
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) throw new FetchError('private', 'That address is on a private network.');
  } else if (!host.includes('.') || /\.(local|localhost|internal|home|lan|home\.arpa)$/i.test(host)) {
    throw new FetchError('private', 'That host name is not a public web site.');
  }
  url.hash = '';
  return url;
}

export function publicLookup(resolve = dns.lookup) {
  return (hostname, options, callback) => {
    resolve(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) return callback(new FetchError('dns', 'The host name could not be found.'));
      // One private answer is enough to refuse: a mixed reply is how rebinding starts.
      if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address)))
        return callback(new FetchError('private', 'That host name points at a private network.'));
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

// One hop, no redirect following. Returns { status, headers, body }.
function requestOnce(url, { signal, maxBytes, lookup }) {
  return new Promise((resolve, reject) => {
    const fail = (e) => reject(e instanceof FetchError ? e
      : signal.aborted ? new FetchError('timeout', 'The shop took too long to answer.')
      : new FetchError('network', 'The page could not be fetched.'));
    const request = https.get(url, {
      lookup, signal, agent: false,
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,text/plain;q=0.8', 'accept-encoding': 'br, gzip, deflate', 'accept-language': 'da,en;q=0.8' },
    }, (response) => {
      const { statusCode: status, headers } = response;
      const encoding = (headers['content-encoding'] || 'identity').toLowerCase();
      const decoder = { br: zlib.createBrotliDecompress, gzip: zlib.createGunzip, deflate: zlib.createInflate }[encoding];
      if (status !== 200) { response.destroy(); return resolve({ status, headers, body: '' }); }
      if (!decoder && encoding !== 'identity') { response.destroy(); return fail(new FetchError('encoding', 'The page uses an unsupported compression.')); }
      const stream = decoder ? response.pipe(decoder()) : response;
      const chunks = [];
      let size = 0;
      const stop = (e) => { request.destroy(); stream.destroy(); fail(e); };
      stream.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) return stop(new FetchError('size', 'The page is larger than the size limit.'));
        chunks.push(chunk);
      });
      stream.on('end', () => resolve({ status, headers, body: Buffer.concat(chunks).toString('utf8') }));
      stream.on('error', stop);
      response.on('error', stop);
    });
    request.on('error', fail);
  });
}

// A robots.txt pattern ("*" wildcards, optional "$" end) matched left to right: no backtracking.
function patternMatches(pattern, path) {
  const anchored = pattern.endsWith('$');
  const [first, ...rest] = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(first)) return false;
  let at = first.length;
  if (!rest.length) return !anchored || at === path.length;
  const last = anchored ? rest.pop() : null;
  for (const part of rest) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return last === null || (path.length - last.length >= at && path.endsWith(last));
}

const MAX_RULES = 1000, MAX_RULE = 500, MAX_PATH = 4000;

// Minimal robots.txt: the groups for our name or "*", longest matching rule wins, Allow on a tie.
// Rules we cannot afford to evaluate mean "do not fetch".
export function robotsAllows(text, path) {
  const groups = [];
  let current = null, inAgents = false;
  for (const raw of text.split('\n')) {
    const line = raw.split('#', 1)[0];
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase(), value = line.slice(colon + 1).trim();
    if (key === 'user-agent') {
      if (!inAgents) groups.push(current = { agents: [], rules: [] });
      current.agents.push(value.toLowerCase()); inAgents = true;
    } else if (key === 'allow' || key === 'disallow') {
      inAgents = false;
      if (current && value) current.rules.push({ allow: key === 'allow', value });
    }
  }
  let mine = groups.filter((g) => g.agents.some((a) => a !== '*' && a && 'productstudio'.startsWith(a)));
  if (!mine.length) mine = groups.filter((g) => g.agents.includes('*'));
  const rules = mine.flatMap((g) => g.rules);
  if (rules.length > MAX_RULES || rules.some((r) => r.value.length > MAX_RULE) || path.length > MAX_PATH) return false;
  let best = { length: -1, allow: true };
  for (const { value, allow } of rules) {
    if (patternMatches(value, path) && (value.length > best.length || (value.length === best.length && allow)))
      best = { length: value.length, allow };
  }
  return best.allow;
}

export function createFetcher({ transport = requestOnce, lookup = publicLookup(), timeoutMs = 15000, maxBytes = 3_000_000, maxRedirects = 3, spacingMs = 2000 } = {}) {
  const nextSlot = new Map(), robots = new Map();
  async function hop(url, signal, limit) {
    const at = Math.max(Date.now(), nextSlot.get(url.host) || 0);
    nextSlot.set(url.host, at + spacingMs);
    if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()));
    if (signal.aborted) throw new FetchError('timeout', 'The shop took too long to answer.');
    return transport(url, { signal, maxBytes: limit, lookup });
  }
  async function follow(input, signal, limit, guard) {
    let url = checkUrl(input);
    for (let count = 0; ; count++) {
      if (guard) await guard(url, signal);
      const response = await hop(url, signal, limit);
      if (![301, 302, 303, 307, 308].includes(response.status)) return { ...response, url };
      if (count >= maxRedirects || !response.headers.location) throw new FetchError('redirect', 'The page redirected too many times.');
      url = checkUrl(new URL(response.headers.location, url).href);
    }
  }
  async function guardRobots(url, signal) {
    let text = robots.get(url.host);
    if (text === undefined) {
      const response = await follow(new URL('/robots.txt', url).href, signal, 500_000);
      if (response.status === 200) text = response.body;
      else if (response.status >= 400 && response.status < 500 && response.status !== 429) text = '';
      else throw new FetchError('robots', `The shop's crawling rules could not be read (status ${response.status}).`);
      robots.set(url.host, text);
    }
    if (!robotsAllows(text, url.pathname + url.search))
      throw new FetchError('robots', 'The shop asks automated tools not to fetch this page.');
  }
  return async function fetchPage(input) {
    const signal = AbortSignal.timeout(timeoutMs);
    const response = await follow(input, signal, maxBytes, guardRobots);
    if ([401, 403, 429].includes(response.status))
      throw new FetchError('refused', `The shop refused the request (status ${response.status}). Open the page yourself and paste its text instead.`);
    if (response.status !== 200) throw new FetchError('status', `The shop answered with status ${response.status}.`);
    if (!/^(text\/html|application\/xhtml)/i.test(response.headers['content-type'] || ''))
      throw new FetchError('type', 'That address is not a web page.');
    return { url: response.url.href, html: response.body };
  };
}
