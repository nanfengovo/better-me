import assert from 'node:assert/strict';
import test from 'node:test';
import { ToolError, type SourceDefinition } from '@better-me/opportunities';
import type { SourceAdapterContext } from '../src/contracts.js';
import { createAutoDnsResolver, createControlledSourceTransport, createGoogleDohResolver, isFakeIpAddress, isPublicAddress, SourceTransportError, type PinnedResponse, type PinnedSendRequest } from '../src/transport.js';

function source(overrides: Partial<SourceDefinition['endpointPolicy']> = {}): SourceDefinition {
  return {
    sourceId: 'synthetic-source', name: 'Synthetic source', adapterId: 'synthetic-adapter', adapterVersion: '1',
    capabilities: ['list-jobs'], runtime: ['local-service'], entityType: 'job-posting', enabled: true, status: 'active', remoteFilters: [],
    endpointPolicy: { allowedHosts: ['careers.example.com'], allowedPathPrefixes: ['/jobs'], requireHttps: true, allowRedirects: false, maxRedirects: 0, ...overrides },
    attribution: { label: 'Synthetic source', usage: 'metadata', requiresAttribution: true },
    refreshPolicy: { mode: 'manual', minIntervalSeconds: 60, maxRecords: 100, maxPages: 2, requestsPerMinute: 30 },
  };
}
function context(limits: { requests?: number; bytes?: number; signal?: AbortSignal } = {}) {
  let requests = 0, bytes = 0;
  const signal = limits.signal ?? new AbortController().signal;
  const value: SourceAdapterContext = {
    observedAt: '2026-10-18T00:00:00.000Z', requestId: 'synthetic-request', signal, actorScope: 'synthetic-user',
    budget: { requests: limits.requests ?? 10, bytes: limits.bytes ?? 100000, timeoutMs: 1000 },
    consumeRequests: (count = 1) => { requests += count; if (requests > value.budget.requests) throw new ToolError('budget-exceeded'); },
    consumeBytes: (count) => { bytes += count; if (bytes > value.budget.bytes) throw new ToolError('budget-exceeded'); },
    throwIfCancelled: () => { if (signal.aborted) throw new ToolError('cancelled'); },
  };
  return { value, requests: () => requests, bytes: () => bytes };
}
function response(status: number, chunks: string[], headers: Record<string, string> = {}) {
  let closed = false;
  const value: PinnedResponse = {
    status, headers,
    body: (async function* () { for (const chunk of chunks) yield new TextEncoder().encode(chunk); })(),
    close: () => { closed = true; },
  };
  return { value, closed: () => closed };
}
const publicDns = async () => [{ address: '1.1.1.1', family: 4 as const }];

test('global-only address policy excludes private/metadata, mapped IPv6 and transition/documentation networks', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '100.100.100.200', '168.63.129.16', '192.168.1.1', '172.16.0.1', '0.0.0.0', '198.18.0.1', '224.0.0.1', '192.0.2.3', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '64:ff9b::a00:1', '2001:db8::1', '2002:7f00:1::', '3fff::1']) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of ['1.1.1.1', '8.8.8.8', '2606:4700:4700::1111', '2001:4860:4860::8888']) assert.equal(isPublicAddress(address), true, address);
});

test('every DNS answer must be public; sender receives one pinned approved address', async () => {
  const ctx = context();
  let sent: PinnedSendRequest | undefined;
  const answer = response(200, ['{"hello":', '"世界"}']);
  const transport = createControlledSourceTransport({ resolve: publicDns, send: async (request) => { sent = request; return answer.value; } });
  const result = await transport.request({ source: source(), context: ctx.value, url: 'https://careers.example.com/jobs/list' });
  assert.equal(result.text, '{"hello":"世界"}');
  assert.equal(sent!.address.address, '1.1.1.1');
  assert.equal(sent!.url.hostname, 'careers.example.com');
  assert.equal(ctx.requests(), 1);
  assert.equal(ctx.bytes(), new TextEncoder().encode(result.text).byteLength);
  assert.equal(answer.closed(), true);
  let calls = 0;
  const mixed = createControlledSourceTransport({ resolve: async () => [...await publicDns(), { address: '10.0.0.1', family: 4 }], send: async () => { calls++; return response(200, ['']).value; } });
  await assert.rejects(mixed.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' }), (error: unknown) => error instanceof SourceTransportError && error.code === 'unsafe-endpoint');
  assert.equal(calls, 0);
});

test('credential, local/IP, encoded traversal and path-prefix bypass URLs never reach DNS or send', async () => {
  let dnsCalls = 0;
  const transport = createControlledSourceTransport({ resolve: async () => { dnsCalls++; return publicDns(); }, send: async () => response(200, ['']).value });
  for (const url of [
    'http://careers.example.com/jobs', 'https://user:password@careers.example.com/jobs', 'https://localhost/jobs',
    'https://127.0.0.1/jobs', 'https://careers.example.com:444/jobs', 'https://careers.example.com/jobs-secret',
    'https://careers.example.com/jobs/%2e%2e/admin', 'https://careers.example.com/jobs/%252e%252e/admin',
    'https://careers.example.com/jobs#private', 'https://careers.example.com/jobs/%5cadmin',
  ]) await assert.rejects(transport.request({ source: source(), context: context().value, url }), (error: unknown) => error instanceof SourceTransportError && error.code === 'unsafe-endpoint');
  assert.equal(dnsCalls, 0);
});

test('redirects are disabled by default and every explicitly allowed redirect revalidates DNS and policy', async () => {
  const first = response(302, [], { location: '/jobs/next' });
  const transport = createControlledSourceTransport({ resolve: publicDns, send: async () => first.value });
  await assert.rejects(transport.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' }));
  assert.equal(first.closed(), true);
  let calls = 0, dnsCalls = 0;
  const allowed = createControlledSourceTransport({
    resolve: async () => { dnsCalls++; return publicDns(); },
    send: async () => { calls++; return calls === 1 ? response(302, [], { location: '/jobs/next' }).value : response(200, ['ok']).value; },
  });
  const ctx = context();
  const output = await allowed.request({ source: source({ allowRedirects: true, maxRedirects: 1 }), context: ctx.value, url: 'https://careers.example.com/jobs' });
  assert.equal(output.url, 'https://careers.example.com/jobs/next');
  assert.equal(calls, 2); assert.equal(dnsCalls, 2); assert.equal(ctx.requests(), 2);
  const escaped = createControlledSourceTransport({ resolve: publicDns, send: async () => response(302, [], { location: 'https://169.254.169.254/latest/meta-data/' }).value });
  await assert.rejects(escaped.request({ source: source({ allowRedirects: true, maxRedirects: 1 }), context: context().value, url: 'https://careers.example.com/jobs' }), (error: unknown) => error instanceof SourceTransportError && error.code === 'unsafe-endpoint');
});

test('stream budgets stop oversized bodies and account UTF-8 bytes without trusting content-length', async () => {
  const answer = response(200, ['1234', '5678']);
  const limited = createControlledSourceTransport({ resolve: publicDns, send: async () => answer.value, maxResponseBytes: 6 });
  await assert.rejects(limited.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' }), (error: unknown) => error instanceof SourceTransportError && error.code === 'response-too-large');
  assert.equal(answer.closed(), true);
  const byteBudget = createControlledSourceTransport({ resolve: publicDns, send: async () => response(200, ['中文']).value });
  await assert.rejects(byteBudget.request({ source: source(), context: context({ bytes: 5 }).value, url: 'https://careers.example.com/jobs' }), (error: unknown) => error instanceof ToolError && error.code === 'budget-exceeded');
  let sent = 0;
  const zeroRequests = createControlledSourceTransport({ resolve: publicDns, send: async () => { sent++; return response(200, ['']).value; } });
  await assert.rejects(zeroRequests.request({ source: source(), context: context({ requests: 0 }).value, url: 'https://careers.example.com/jobs' }), (error: unknown) => error instanceof ToolError && error.code === 'budget-exceeded');
  assert.equal(sent, 0);
});

test('429 exposes bounded Retry-After metadata without auto-retrying or leaking response bodies', async () => {
  const transport = createControlledSourceTransport({ resolve: publicDns, send: async () => response(429, ['secret body'], { 'retry-after': '120' }).value });
  await assert.rejects(transport.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' }), (error: unknown) => {
    assert.ok(error instanceof SourceTransportError);
    assert.equal(error.code, 'rate-limited'); assert.equal(error.retryAfterSeconds, 120); assert.equal(error.status, 429);
    assert.equal(error.message.includes('secret'), false); return true;
  });
});

test('503 conveys HTTP-date Retry-After for the scheduling caller', async () => {
  const now = Date.parse('2026-11-25T02:00:00.000Z');
  const transport = createControlledSourceTransport({
    resolve: publicDns, now: () => now,
    send: async () => response(503, ['temporary maintenance'], { 'retry-after': new Date(now + 130_000).toUTCString() }).value,
  });
  await assert.rejects(transport.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' }),
    (error: unknown) => error instanceof SourceTransportError && error.code === 'http-error' && error.status === 503 && error.retryAfterSeconds === 130);
});

test('abort and deadline interrupt stalled DNS and stalled response streams', async () => {
  const stalledDns = createControlledSourceTransport({ resolve: () => new Promise(() => undefined), send: async () => response(200, ['']).value, timeoutMs: 15 });
  await assert.rejects(stalledDns.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' }), (error: unknown) => error instanceof SourceTransportError && error.code === 'timeout');
  const controller = new AbortController();
  const neverBody: PinnedResponse = { status: 200, headers: {}, body: { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => undefined) }) }, close: () => undefined };
  const stalledBody = createControlledSourceTransport({ resolve: publicDns, send: async () => neverBody });
  const pending = stalledBody.request({ source: source(), context: context({ signal: controller.signal }).value, url: 'https://careers.example.com/jobs' });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(pending, (error: unknown) => error instanceof SourceTransportError && error.code === 'cancelled');
});

test('arbitrary auth/cookie headers are rejected and invalid UTF-8 is never silently repaired', async () => {
  const transport = createControlledSourceTransport({ resolve: publicDns, send: async () => response(200, ['ok']).value });
  await assert.rejects(transport.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs', headers: { authorization: 'Bearer private-key' } }));
  const malformed = createControlledSourceTransport({ resolve: publicDns, send: async () => ({ status: 200, headers: {}, body: (async function* () { yield new Uint8Array([0xc0, 0xaf]); })(), close: () => undefined }) });
  await assert.rejects(malformed.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' }), (error: unknown) => error instanceof SourceTransportError && error.code === 'invalid-response');
});

test('source/host sliding-window rate budget includes redirects and waiting remains cancellable', async () => {
  const limitedSource = source({ allowRedirects: true, maxRedirects: 1 });
  limitedSource.refreshPolicy.requestsPerMinute = 1;
  let calls = 0;
  const transport = createControlledSourceTransport({ resolve: publicDns, timeoutMs: 20, send: async () => { calls++; return response(302, [], { location: '/jobs/next' }).value; } });
  await assert.rejects(transport.request({ source: limitedSource, context: context().value, url: 'https://careers.example.com/jobs' }), (error: unknown) => error instanceof SourceTransportError && error.code === 'timeout');
  assert.equal(calls, 1);
  const controller = new AbortController();
  const pending = transport.request({ source: limitedSource, context: context({ signal: controller.signal }).value, url: 'https://careers.example.com/jobs' });
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(pending, (error: unknown) => error instanceof SourceTransportError && error.code === 'cancelled');
  assert.equal(calls, 1);
});

test('explicit Google DoH pins its TLS bootstrap and charges DNS plus source requests to one budget', async () => {
  let bootstrap: PinnedSendRequest | undefined;
  const resolve = createGoogleDohResolver({ send: async (input) => {
    bootstrap = input;
    return response(200, [JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '1.1.1.1' }] })]).value;
  } });
  const transport = createControlledSourceTransport({ resolve, send: async () => response(200, ['source body']).value });
  const ctx = context();
  const result = await transport.request({ source: source(), context: ctx.value, url: 'https://careers.example.com/jobs' });
  assert.equal(result.text, 'source body'); assert.equal(ctx.requests(), 2);
  assert.equal(bootstrap!.address.address, '8.8.8.8'); assert.equal(bootstrap!.url.hostname, 'dns.google');
  assert.equal(bootstrap!.url.searchParams.get('name'), 'careers.example.com');
  assert.equal(bootstrap!.url.search.includes('/jobs'), false);
  assert.ok(ctx.bytes() > 'source body'.length);
  await assert.rejects(transport.request({ source: source(), context: context({ requests: 1 }).value, url: 'https://careers.example.com/jobs' }), (error: unknown) => error instanceof ToolError && error.code === 'budget-exceeded');
});

test('DoH cannot bless private DNS answers, redirect its fixed provider or run without trusted accounting', async () => {
  const privateResolver = createGoogleDohResolver({ send: async () => response(200, ['{"Status":0,"Answer":[{"type":1,"data":"10.0.0.1"}]}']).value });
  const ctx = context();
  await assert.rejects(privateResolver('careers.example.com', ctx.value, ctx.value.signal), (error: unknown) => error instanceof SourceTransportError && error.code === 'unsafe-endpoint');
  const redirected = createGoogleDohResolver({ send: async () => response(302, [], { location: 'https://other.example.com/resolve' }).value });
  await assert.rejects(redirected('careers.example.com', context().value, new AbortController().signal));
  await assert.rejects(privateResolver('careers.example.com'), (error: unknown) => error instanceof ToolError && error.code === 'invalid-context');
});

test('host proxy routing enforces URL allowlists, respects bypass rules, and rejects disallowed redirects before proxy dial', async () => {
  const seen: Array<{ url: string; proxyUrl?: string }> = [];
  let dnsLookups = 0;
  const transport = createControlledSourceTransport({
    resolve: async () => { dnsLookups++; return [{ address: '93.184.216.34', family: 4 }]; },
    resolveProxy: () => ({ url: 'http://127.0.0.1:7890', bypass: 'direct.example.com' }),
    send: async (request) => {
      seen.push({ url: request.url.toString(), ...(request.proxyUrl ? { proxyUrl: request.proxyUrl.toString() } : {}) });
      return response(200, ['ok']).value;
    },
  });
  const proxied = await transport.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' });
  assert.equal(proxied.text, 'ok');
  assert.equal(dnsLookups, 1);
  assert.deepEqual(seen[0], { url: 'https://careers.example.com/jobs', proxyUrl: 'http://127.0.0.1:7890/' });

  const bypassedSource = { ...source(), endpointPolicy: { ...source().endpointPolicy, allowedHosts: ['direct.example.com'] } };
  const direct = await transport.request({ source: bypassedSource, context: context().value, url: 'https://direct.example.com/jobs' });
  assert.equal(direct.text, 'ok');
  assert.equal(dnsLookups, 2);
  assert.deepEqual(seen[1], { url: 'https://direct.example.com/jobs' });

  await assert.rejects(
    transport.request({ source: source(), context: context().value, url: 'https://10.0.0.1/jobs' }),
    (error: unknown) => error instanceof SourceTransportError && error.code === 'unsafe-endpoint',
  );
});

test('production HTTPS sender starts TLS on the approved CONNECT socket with the origin SNI', async () => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const server = createServer();
  let authority: string | undefined;
  let tlsHello: Buffer | undefined;
  server.on('connect', (req, socket) => {
    authority = req.url;
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.once('data', chunk => { tlsHello = Buffer.from(chunk); socket.destroy(); });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const transport = createControlledSourceTransport({ resolve: publicDns, proxy: { url: `http://127.0.0.1:${addr.port}` } });
    await assert.rejects(transport.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' }));
    assert.equal(authority, '1.1.1.1:443');
    assert.equal(tlsHello?.[0], 22);
    assert.ok(tlsHello?.includes(Buffer.from('careers.example.com')));
  } finally { await new Promise<void>(done => server.close(() => done())); }
});

test('Workday transports only the bounded public search shape on its declared tenant and site', async () => {
  const origin = 'https://example.wd5.myworkdayjobs.com';
  const path = '/wday/cxs/example/Careers/jobs';
  const seen: PinnedSendRequest[] = [];
  const client = createControlledSourceTransport({resolve: publicDns, send: async req => { seen.push(req); return response(200, ['{}']).value; }});
  const input = { source: {...source({allowedHosts: ['example.wd5.myworkdayjobs.com'], allowedPathPrefixes: [path]}), entryUrl: origin + '/Careers/siteMap.xml'},
    url: origin + path, searchText: 'software', limit: 20, offset: 0, context: context().value };
  await client.searchWorkday!(input);
  assert.deepEqual(JSON.parse(seen[0]!.workdaySearchBody!), {appliedFacets:{},limit:20,offset:0,searchText:'software'});
  await assert.rejects(client.searchWorkday!({...input, limit:21}), SourceTransportError);
  await assert.rejects(client.searchWorkday!({...input, source:{...input.source, entryUrl:origin+'/Different/siteMap.xml'}}), SourceTransportError);
  assert.equal(seen.length, 1);
});

test('production proxy sender retries second approved DNS address on pre-header tunnel disconnect and maps ETIMEDOUT to timeout', async () => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const server = createServer();
  const authorities: string[] = [];
  server.on('connect', (req, socket) => {
    authorities.push(req.url ?? '');
    if (authorities.length === 1) {
      socket.destroy();
      return;
    }
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.once('data', () => socket.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const multiDns = async () => [
      { address: '1.1.1.1', family: 4 as const },
      { address: '8.8.8.8', family: 4 as const },
    ];
    const transport = createControlledSourceTransport({
      resolve: multiDns,
      proxy: { url: `http://127.0.0.1:${addr.port}` },
    });
    const retryCtx = context({ requests: 5 });
    await assert.rejects(transport.request({ source: source(), context: retryCtx.value, url: 'https://careers.example.com/jobs' }));
    assert.deepEqual(authorities, ['1.1.1.1:443', '8.8.8.8:443']);
    assert.equal(retryCtx.requests(), 2, 'retry candidate IP must be charged against request budget');

    // When budget allows only 1 request, retry on second candidate IP must fail with budget-exceeded before dialing IP 2.
    authorities.length = 0;
    const tightCtx = context({ requests: 1 });
    await assert.rejects(
      transport.request({ source: source(), context: tightCtx.value, url: 'https://careers.example.com/jobs' }),
      (error: unknown) => error instanceof ToolError && error.code === 'budget-exceeded',
    );
    assert.deepEqual(authorities, ['1.1.1.1:443']);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }

  const timedOutSocket = createControlledSourceTransport({
    resolve: publicDns,
    send: async () => {
      throw Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
    },
  });
  await assert.rejects(
    timedOutSocket.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' }),
    (error: unknown) => error instanceof SourceTransportError && error.code === 'timeout',
  );
});

test('auto DNS resolver falls back to Google DoH only on Fake-IP answers and preserves private-IP blocking', async () => {
  assert.equal(isFakeIpAddress('198.18.0.44'), true);
  assert.equal(isFakeIpAddress('198.19.255.1'), true);
  assert.equal(isFakeIpAddress('127.0.0.1'), false);
  assert.equal(isFakeIpAddress('10.0.0.1'), false);
  assert.equal(isFakeIpAddress('104.16.148.37'), false);

  let dohCalls = 0;
  let dohProxySeen: string | undefined;
  const fakeIpAuto = createAutoDnsResolver({
    systemResolve: async () => [{ address: '198.18.0.44', family: 4 }],
    resolveProxy: () => ({ url: 'http://127.0.0.1:7890' }),
    send: async (input) => {
      dohCalls++;
      dohProxySeen = input.proxyUrl?.toString();
      return response(200, [JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '104.16.148.37' }] })]).value;
    },
  });
  const transport = createControlledSourceTransport({
    resolve: fakeIpAuto,
    send: async (input) => {
      assert.equal(input.address.address, '104.16.148.37');
      return response(200, ['ok-via-doh']).value;
    },
  });
  const ok = await transport.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' });
  assert.equal(ok.text, 'ok-via-doh');
  assert.equal(dohCalls, 1);
  assert.equal(dohProxySeen, 'http://127.0.0.1:7890/');

  // Public OS DNS returns directly without calling DoH.
  let publicDohCalls = 0;
  const directAuto = createAutoDnsResolver({
    systemResolve: async () => [{ address: '93.184.216.34', family: 4 }],
    dohResolve: async () => { publicDohCalls++; return [{ address: '1.1.1.1', family: 4 }]; },
  });
  const directTransport = createControlledSourceTransport({ resolve: directAuto, send: async () => response(200, ['direct-ok']).value });
  assert.equal((await directTransport.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' })).text, 'direct-ok');
  assert.equal(publicDohCalls, 0);

  // Private/loopback OS DNS must NEVER fall back to DoH and remains blocked.
  let privateDohCalls = 0;
  const privateAuto = createAutoDnsResolver({
    systemResolve: async () => [{ address: '127.0.0.1', family: 4 }],
    dohResolve: async () => { privateDohCalls++; return [{ address: '1.1.1.1', family: 4 }]; },
  });
  const privateTransport = createControlledSourceTransport({ resolve: privateAuto, send: async () => response(200, ['never']).value });
  await assert.rejects(
    privateTransport.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' }),
    (error: unknown) => error instanceof SourceTransportError && error.code === 'unsafe-endpoint',
  );
  assert.equal(privateDohCalls, 0);
});

test('temporary DNS failure retries the same resolver once, validates the answer and sends exactly once', async () => {
  for (const publicAnswer of [true, false]) {
    const ctx = context({ requests: 1 });
    let lookups = 0, sends = 0;
    const transport = createControlledSourceTransport({
      resolve: createAutoDnsResolver({
        systemResolve: async hostname => {
          assert.equal(hostname, 'careers.example.com');
          if (++lookups === 1) throw Object.assign(new Error('transient'), { code: 'EAI_AGAIN' });
          return publicAnswer ? publicDns() : [{ address: '127.0.0.1', family: 4 }];
        },
        dohResolve: async () => assert.fail('DNS failure must not select another resolver'),
      }),
      send: async request => { sends++; assert.equal(request.address.address, '1.1.1.1'); return response(200, ['ok']).value; },
    });
    const pending = transport.request({ source: source(), context: ctx.value, url: 'https://careers.example.com/jobs' });
    if (publicAnswer) assert.equal((await pending).text, 'ok');
    else await assert.rejects(pending, { code: 'unsafe-endpoint' });
    assert.equal(lookups, 2);
    assert.equal(sends, Number(publicAnswer));
    assert.equal(ctx.requests(), sends);
  }
});

test('persistent DNS failures do not dispatch, leak resolver details or switch proxy routes', async () => {
  for (const code of ['EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED']) {
    const ctx = context();
    let lookups = 0;
    const transport = createControlledSourceTransport({
      proxy: { url: 'http://127.0.0.1:7890' },
      resolve: async () => { lookups++; throw Object.assign(new Error('PRIVATE_RESOLVER_INFO'), { code }); },
      send: async () => assert.fail('source must not be contacted before resolution'),
    });
    await assert.rejects(transport.request({ source: source(), context: ctx.value, url: 'https://careers.example.com/jobs' }),
      (error: unknown) => {
        assert.ok(error instanceof SourceTransportError);
        assert.equal(error.code, 'dns-error');
        assert.doesNotMatch(error.message, /PRIVATE_RESOLVER_INFO/);
        return true;
      });
    assert.equal(lookups, code === 'EAI_AGAIN' ? 2 : 1);
    assert.equal(ctx.requests(), 0);
  }
});

test('DNS retry respects cancellation, request deadline, and distinguishes dialing from resolution', async () => {
  for (const cancel of [true, false]) {
    const caller = new AbortController();
    let lookups = 0;
    const transport = createControlledSourceTransport({
      timeoutMs: cancel ? 1000 : 20,
      resolve: async () => {
        lookups++;
        if (cancel) setImmediate(() => caller.abort());
        throw Object.assign(new Error('transient'), { code: 'EAI_AGAIN' });
      },
      send: async () => assert.fail('must not dial'),
    });
    await assert.rejects(transport.request({ source: source(), context: context({ signal: caller.signal }).value, url: 'https://careers.example.com/jobs' }),
      { code: cancel ? 'cancelled' : 'timeout' });
    assert.equal(lookups, 1);
  }
  const rejectedDial = createControlledSourceTransport({
    resolve: publicDns, send: async () => { throw Object.assign(new Error('socket refused'), { code: 'ECONNREFUSED' }); },
  });
  await assert.rejects(rejectedDial.request({ source: source(), context: context().value, url: 'https://careers.example.com/jobs' }),
    (error: unknown) => error instanceof SourceTransportError && error.code !== 'dns-error');
});
