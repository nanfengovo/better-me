import type http from "node:http";
import { z } from "zod";
import { AccountModelBudgetCommand, type AccountModelBudget } from "../tasks/account-dispatch.js";
import type { ModelUsageMeter } from "../tasks/usage-meter.js";
import { usdPrice } from "./parsers.js";
import { PRICING_PROVIDERS } from "./sources.js";
import type { PricingSyncService } from "./sync-service.js";

const pricingRefreshCommand = z
  .object({
    providers: z.array(z.enum(PRICING_PROVIDERS)).max(PRICING_PROVIDERS.length).optional(),
    force: z.boolean().optional(),
    reason: z.string().max(200).optional(),
  })
  .strict()
  .optional();

const pricingOverrideCommand = z
  .object({
    provider: z.enum(["openai", "deepseek", "gemini", "anthropic", "local", "custom", "open-weights"]),
    modelId: z.string().trim().regex(/^[a-z0-9][a-z0-9._:-]{0,119}$/i),
    inputPerMillionUsd: usdPrice,
    outputPerMillionUsd: usdPrice,
    cachedInputPerMillionUsd: usdPrice.optional(),
    notes: z.string().trim().max(1000).optional(),
  })
  .strict();

export async function handleUsageAndPricingHttp(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  deps: {
    ownerId: string;
    accountBudget: AccountModelBudget;
    modelUsage: ModelUsageMeter;
    getPricing: () => PricingSyncService;
    isCurrentOwner: () => Promise<boolean>;
    canModifyGlobalPricing?: () => Promise<boolean>;
    readBody: (req: http.IncomingMessage, maxBytes?: number, allowEmpty?: boolean) => Promise<unknown>;
    sendJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  },
): Promise<boolean> {
  if (pathname === "/api/v1/agent/usage" && req.method === "GET") {
    const budget = await deps.accountBudget.snapshot();
    if (!(await deps.isCurrentOwner())) {
      deps.sendJson(res, 403, { error: "account_budget_access_invalid" });
      return true;
    }
    const pricing = deps.getPricing();
    const pricingCatalog = pricing.snapshot();
    deps.sendJson(res, 200, { ownerId: deps.ownerId, ...deps.modelUsage.snapshot(), budget, pricing: pricingCatalog });
    setImmediate(() => {
      pricing.refreshInBackground({ reason: "usage" });
    });
    return true;
  }
  if (pathname === "/api/v1/agent/usage/budget" && req.method === "PUT") {
    const command = AccountModelBudgetCommand.parse(await deps.readBody(req));
    const budget = await deps.accountBudget.setLimit(command, deps.isCurrentOwner);
    if (!(await deps.isCurrentOwner())) {
      deps.sendJson(res, 403, { error: "account_budget_access_invalid" });
      return true;
    }
    deps.sendJson(res, 200, { ownerId: deps.ownerId, budget });
    return true;
  }
  if (pathname === "/api/v1/agent/pricing" && req.method === "GET") {
    deps.sendJson(res, 200, { ownerId: deps.ownerId, pricing: deps.getPricing().snapshot() });
    return true;
  }
  if (pathname === "/api/v1/agent/pricing/refresh" && req.method === "POST") {
    const command = pricingRefreshCommand.parse(await deps.readBody(req, 4096, true));
    if (!(await deps.isCurrentOwner())) {
      deps.sendJson(res, 403, { error: "pricing_access_invalid" });
      return true;
    }
    const pricing = await deps.getPricing().refresh(command);
    if (!(await deps.isCurrentOwner())) {
      deps.sendJson(res, 403, { error: "pricing_access_invalid" });
      return true;
    }
    deps.sendJson(res, 200, { ownerId: deps.ownerId, pricing });
    return true;
  }
  if (pathname === "/api/v1/agent/pricing/override" && req.method === "PUT") {
    const { modelId, notes, ...rate } = pricingOverrideCommand.parse(await deps.readBody(req, 4096));
    if (!(await deps.isCurrentOwner())) {
      deps.sendJson(res, 403, { error: "pricing_access_invalid" });
      return true;
    }
    if (deps.canModifyGlobalPricing && !(await deps.canModifyGlobalPricing())) {
      deps.sendJson(res, 403, { error: "pricing_admin_required" });
      return true;
    }
    const pricing = deps.getPricing();
    pricing.store.setUserOverride({ ...rate, id: modelId, note: notes });
    deps.sendJson(res, 200, { ownerId: deps.ownerId, pricing: pricing.snapshot() });
    return true;
  }
  return false;
}
