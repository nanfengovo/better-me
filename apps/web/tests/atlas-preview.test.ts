import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atlasPreviewMiddleware, isVerifiedPreviewSearch } from '../server/atlas-preview';

test('preview bootstrap issues an origin-scoped ticket, never the service secret', async () => {
  const origin = 'https://workspace-example.v0.build';
  const secret = 'a'.repeat(43);
  const middleware = atlasPreviewMiddleware(origin, { ensure: async () => ({ token: secret, endpoint: 'http://127.0.0.1:5178' }) });
  const server = createServer((req, res) => void middleware(req, res, () => { res.writeHead(isVerifiedPreviewSearch(req) ? 204 : 404); res.end(); }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const boot = base + '/__better-me/dev/local-job-index';
    const headers = { origin, 'x-atlas-preview': origin, 'sec-fetch-site': 'same-origin' };
    const response = await fetch(boot, { method:'POST', headers });
    assert.equal(response.status, 200);
    const result = await response.json(); assert.equal(result.endpoint, origin); assert.match(result.token, /^[\w-]{43}$/); assert.notEqual(result.token, secret);
    for (const override of [{ origin: 'https://example.com' }, { 'sec-fetch-site': 'cross-site' }, { 'x-atlas-preview': '' }]) {
      assert.equal((await fetch(boot, { method:'POST', headers: { ...headers, ...override } as Record<string,string> })).status, 403);
    }
    const search = base + '/api/jd/search-session';
    const authorized = { ...headers, 'x-atlas-ticket': result.token };
    assert.equal((await fetch(search, { method: 'POST', headers: authorized })).status, 204);
    assert.equal((await fetch(search, { method: 'POST', headers })).status, 401);
    assert.equal((await fetch(search, { method: 'POST', headers: { ...authorized, 'x-atlas-ticket': 'invalid' } })).status, 401);
    assert.equal((await fetch(search, { method: 'POST', headers: { ...authorized, origin: 'https://other.example' } })).status, 403);
    assert.equal((await fetch(search, { headers: authorized })).status, 403);
    assert.equal((await fetch(base + '/api/v1/sources', { headers })).status, 401);
    assert.equal((await fetch(base + '/api/v1/agent/identity', { headers: { ...headers, 'x-atlas-ticket': result.token } })).status, 403);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
