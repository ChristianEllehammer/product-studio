import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { checkUrl, isPublicAddress, publicLookup, robotsAllows, createFetcher } from '../server/safefetch.mjs';

const code = (c) => (e) => e.code === c;

test('only plain https addresses of public hosts are accepted', () => {
  for (const url of ['http://shop.example.com/', 'file:///etc/passwd', 'ftp://shop.example.com/', 'data:text/html,x', 'not a url'])
    assert.throws(() => checkUrl(url), code('url'), url);
  assert.throws(() => checkUrl('https://user:pw@shop.example.com/'), code('url'));
  assert.throws(() => checkUrl('https://shop.example.com:8443/'), code('url'));
  for (const url of ['https://127.0.0.1/', 'https://2130706433/', 'https://0x7f.1/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://10.1.2.3/', 'https://169.254.169.254/latest/meta-data/', 'https://localhost/', 'https://localhost./', 'https://router.lan/', 'https://printer.local/', 'https://intranet/'])
    assert.throws(() => checkUrl(url), code('private'), url);
  assert.equal(checkUrl('https://shop.example.com/a?b=1#c').href, 'https://shop.example.com/a?b=1');
});

test('private, reserved and IPv4-carrying addresses are refused', () => {
  for (const a of ['0.0.0.0', '10.0.0.1', '100.64.0.1', '127.1.2.3', '169.254.169.254', '172.31.255.255', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'fd00::1', 'ff02::1', '::ffff:192.168.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'nonsense'])
    assert.equal(isPublicAddress(a), false, a);
  for (const a of ['93.184.216.34', '8.8.8.8', '2606:4700::1111']) assert.equal(isPublicAddress(a), true, a);
});

test('a host name that resolves to a private address is refused, also when mixed with public ones', () => {
  const lookup = (answers) => publicLookup((host, options, done) => done(null, answers));
  for (const answers of [[{ address: '127.0.0.1', family: 4 }], [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }], []])
    lookup(answers)('shop.example.com', {}, (error) => assert.equal(error.code, 'private'));
  lookup([{ address: '93.184.216.34', family: 4 }])('shop.example.com', {}, (error, address) => assert.equal(address, '93.184.216.34'));
});

test('robots.txt: longest rule wins and our own group replaces the general one', () => {
  const text = 'User-agent: *\nDisallow: /private/\nDisallow: /*?series=\nAllow: /private/ok\n';
  assert.equal(robotsAllows(text, '/p/trousers'), true);
  assert.equal(robotsAllows(text, '/private/x'), false);
  assert.equal(robotsAllows(text, '/private/ok'), true);
  assert.equal(robotsAllows(text, '/p?series=2'), false);
  assert.equal(robotsAllows('User-agent: ProductStudio\nDisallow: /\nUser-agent: *\nAllow: /', '/x'), false);
  assert.equal(robotsAllows('', '/x'), true);
});

// A made-up shop: the transport stands in for the network, everything else is real.
const fake = (routes) => async (url) => ({ status: 200, headers: { 'content-type': 'text/html' }, body: '', ...(routes[url.href] ?? { status: 404 }) });
const fetcher = (routes, extra) => createFetcher({ transport: fake(routes), spacingMs: 0, ...extra });
const redirect = (to) => ({ status: 302, headers: { location: to } });

test('every redirect is checked again', async () => {
  for (const [to, expected] of [['http://shop.example.com/b', 'url'], ['https://127.0.0.1/', 'private'], ['https://[fd00::1]/', 'private'], ['file:///etc/passwd', 'url']])
    await assert.rejects(fetcher({ 'https://shop.example.com/a': redirect(to) })('https://shop.example.com/a'), code(expected), to);
  await assert.rejects(fetcher({ 'https://shop.example.com/a': redirect('/a') })('https://shop.example.com/a'), code('redirect'));
});

test('robots.txt, refusals and non-pages stop the import', async () => {
  const page = 'https://shop.example.com/p';
  await assert.rejects(fetcher({ 'https://shop.example.com/robots.txt': { body: 'User-agent: *\nDisallow: /p' }, [page]: {} })(page), code('robots'));
  await assert.rejects(fetcher({ 'https://shop.example.com/robots.txt': { status: 503 }, [page]: {} })(page), code('robots'));
  await assert.rejects(fetcher({ [page]: { status: 429 } })(page), code('refused'));
  await assert.rejects(fetcher({ [page]: { headers: { 'content-type': 'application/pdf' } } })(page), code('type'));
  // A redirect may not lead to a page the other host's robots.txt forbids.
  await assert.rejects(fetcher({ [page]: redirect('https://other.example.com/x'), 'https://other.example.com/robots.txt': { body: 'User-agent: *\nDisallow: /' } })(page), code('robots'));
});

// Size and time limits are exercised on the real transport, against a local plain-http stand-in.
async function realTransport(t, handler, options) {
  const { default: https } = await import('node:https');
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  t.mock.method(https, 'get', (url, { lookup, agent, ...rest }, onResponse) => http.get(`http://127.0.0.1:${server.address().port}${url.pathname}`, rest, onResponse));
  return createFetcher({ spacingMs: 0, ...options })('https://shop.example.com/p');
}

test('size limit counts the unpacked page', async (t) => {
  await assert.rejects(realTransport(t, (req, res) => {
    if (req.url === '/robots.txt') { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
    res.end(zlib.gzipSync(Buffer.alloc(5_000_000, 'a')));
  }, { maxBytes: 100_000 }), code('size'));
});

test('a slow shop times out', async (t) => {
  await assert.rejects(realTransport(t, (req, res) => {
    if (req.url === '/robots.txt') { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.write('<html>');
  }, { timeoutMs: 200 }), code('timeout'));
});
