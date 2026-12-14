import { createHmac } from 'node:crypto';
import { Agent, request, type IncomingMessage, type ServerResponse } from 'node:http';

const atlasPreviewAgent = new Agent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 15_000 });

const verifiedSearchRequests = new WeakSet<IncomingMessage>();
export const isVerifiedPreviewSearch = (req: IncomingMessage) => verifiedSearchRequests.has(req);

export function atlasPreviewMiddleware(origin: string, broker: { ensure(): Promise<{ endpoint: string; token: string }> }) {
  const bootstrap = '/__better-me/dev/local-job-index';
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const path = req.url ?? '';
    const setup = path === bootstrap;
    if (!setup && !req.headers['x-atlas-preview']) return next();
    const fail = (status: number, error: string) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ error })); };
    const local = req.headers.host === 'localhost:5173' && req.headers['x-atlas-preview'] === 'http://localhost:5173';
    const page = local ? 'http://localhost:5173' : origin;
    if (req.headers['x-atlas-preview'] !== page || req.headers['sec-fetch-site'] !== 'same-origin' || (req.headers.origin !== undefined && req.headers.origin !== page) || (req.method === 'POST' && req.headers.origin !== page)) return fail(403, '仅限当前工作区预览。');
    const search = path === '/api/jd/search-session' && page === origin;
    if (setup || search ? req.method !== 'POST' : !['GET','POST'].includes(req.method ?? '') || !/^\/api\/v1\/(?:atlas|dataset|sources|jobs|companies|locations|enrichment)(?:\/[a-zA-Z0-9_:-]+)*$/.test(path)) return fail(403, '此请求不属于预览岗位接口。');
    try {
      const { token, endpoint } = await broker.ensure();
      if (endpoint !== 'http://127.0.0.1:5178') return fail(503, '岗位服务地址无效。');
      const ticket = createHmac('sha256', token).update('atlas-preview:' + page).digest('base64url');
      if (setup) { res.writeHead(200, { 'content-type':'application/json', 'cache-control':'no-store' }); res.end(JSON.stringify({ endpoint: page, token: ticket })); return; }
      if (req.headers['x-atlas-ticket'] !== ticket) return fail(401, '请重新连接工作区索引。');
      if (search) { verifiedSearchRequests.add(req); return next(); }
      const upstream = request(endpoint + path, { method: req.method, agent: atlasPreviewAgent, headers: { authorization: `Bearer ${token}`, origin: 'http://localhost:5173', 'content-type':'application/json', ...(req.headers['idempotency-key'] ? { 'idempotency-key': req.headers['idempotency-key'] } : {}) } }, reply => {
        res.writeHead(reply.statusCode ?? 502, { 'content-type':'application/json', 'cache-control':'no-store', 'x-content-type-options':'nosniff' }); reply.pipe(res); reply.on('error', () => res.destroy());
      });
      res.once('close', () => { if (!res.writableEnded) upstream.destroy(); }); upstream.setTimeout(180000, () => upstream.destroy());
      upstream.on('error', () => { if (!res.headersSent && !res.destroyed) fail(503, '岗位服务连接中断，请重试。'); else res.destroy(); }); req.pipe(upstream);
    } catch { if (!res.destroyed) fail(503, '工作区岗位服务尚未就绪，请稍后重试。'); }
  };
}
