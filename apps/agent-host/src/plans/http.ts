import type { IncomingMessage, ServerResponse } from "node:http";
import type { CareerTaskAccess } from "../kernel/service.js";
import type { AgentPlansService } from "./service.js";

/** Owner-authenticated HTTP handler for Dual-Horizon Agent Plans (`/api/v1/agent/plans`). */
export async function handleAgentPlans(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  plans: AgentPlansService,
  access: CareerTaskAccess,
  read: (req: IncomingMessage, maxBytes?: number) => Promise<unknown>,
  send: (res: ServerResponse, status: number, body: unknown) => void,
) {
  const root = "/api/v1/agent/plans";
  const item = /^\/api\/v1\/agent\/plans\/(ap_[a-f0-9]{32})(\/commands)?$/.exec(pathname);
  if (req.method === "GET" && pathname === `${root}/presets`) {
    return send(res, 200, { presets: await plans.listPresets(access) });
  }
  if (pathname !== root && !item) {
    return send(res, 404, { error: "plan_endpoint_not_found" });
  }
  if (req.method === "GET" && !item?.[2]) {
    return send(
      res,
      200,
      item ? { bundle: await plans.get(item[1]!, access) } : { plans: await plans.list(access) },
    );
  }
  if (req.method !== "POST" || (item && !item[2])) {
    return send(res, 405, { error: "plan_method_denied" });
  }
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
    return send(res, 415, { error: "json_required" });
  }
  let body: unknown;
  try {
    body = await read(req, 128 * 1024);
  } catch (error) {
    if (error instanceof SyntaxError) return send(res, 400, { error: "invalid_json" });
    throw error;
  }
  const bundle = item
    ? await plans.command(item[1]!, body, access)
    : await plans.create(body, access);
  return send(res, item ? 200 : 201, { bundle });
}
