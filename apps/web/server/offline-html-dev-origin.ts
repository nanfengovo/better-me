import type {ClientRequest,IncomingMessage} from "node:http";

/** This stamp is based on the original Vite request, before the proxy
 * normalizes Host/Origin. User-supplied stamp is always removed. It is not
 * authentication: Host still requires a valid exact owner/task/session lease. */
export function stampOfflineHtmlDevRead(proxy:Pick<ClientRequest,"removeHeader"|"setHeader">,req:IncomingMessage,enabled:boolean):void{
 const header="x-betterme-local-offline-html";
 proxy.removeHeader(header);
 if(enabled!==true||req.method!=="GET"||!/^\/api\/v1\/agent\/tasks\/ct_[a-f0-9]{32}\/offline-html-preview(?:\?|$)/u.test(req.url??"")||
   !["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress??"")||
   Object.keys(req.headers).some(k=>/^(?:forwarded|x-forwarded-.+|x-real-ip)$/iu.test(k)))return;
 const host=req.headers.host,origin=req.headers.origin,site=req.headers["sec-fetch-site"];
 if(typeof host!=="string"||! /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/iu.test(host)||
   (site!==undefined&&site!=="same-origin")|| (origin!==undefined?origin!==`http://${host}`:site!=="same-origin"))return;
 proxy.setHeader(header,"dev");
}
