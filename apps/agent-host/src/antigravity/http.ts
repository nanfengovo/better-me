import type http from "node:http";
import { z } from "zod";
import {
  AntigravityAuthMethodIdSchema,
  AntigravityProfileIdSchema,
} from "@better-me/agent-contracts";
import type { NativeLease } from "../native-tools/service.js";
import { AntigravityAcpError } from "./client.js";
import type { AntigravityAcpService } from "./service.js";

const loginBodySchema = z
  .object({
    method: AntigravityAuthMethodIdSchema.optional(),
    profileId: AntigravityProfileIdSchema.optional(),
    newProfile: z.boolean().optional(),
    label: z.string().trim().min(1).max(60).optional(),
  })
  .strict()
  .optional();

const probeOrModelsBodySchema = z
  .object({
    profileId: AntigravityProfileIdSchema.optional(),
  })
  .passthrough()
  .optional();

const createProfileBodySchema = z
  .object({
    label: z.string().trim().min(1).max(60),
  })
  .strict();

const selectProfileBodySchema = z
  .object({
    profileId: AntigravityProfileIdSchema,
  })
  .strict();

export function createAntigravityHandler(deps: {
  service: AntigravityAcpService;
  allowedOrigins: string[];
  readBody: (req: http.IncomingMessage, maxBytes?: number, allowEmpty?: boolean) => Promise<unknown>;
  sendJson: (res: http.ServerResponse, status: number, body: unknown) => void;
}) {
  const prefix = "/api/v1/agent/antigravity";
  return async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string,
    lease: NativeLease,
  ): Promise<boolean> => {
    if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return false;
    res.setHeader("Cache-Control", "no-store");
    if (req.headers.origin && deps.allowedOrigins.length > 0 && !deps.allowedOrigins.includes(req.headers.origin)) {
      deps.sendJson(res, 403, { error: "origin_rejected" });
      return true;
    }

    try {
      if (!(await lease.valid())) {
        deps.sendJson(res, 403, { error: "interaction_lease_invalid" });
        return true;
      }

      const route = pathname.slice(prefix.length);
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (req.method === "GET" && route === "/state") {
        const rawProfileId = url.searchParams.get("profileId") ?? undefined;
        const profileId =
          rawProfileId !== undefined ? AntigravityProfileIdSchema.parse(rawProfileId) : undefined;
        const state = await deps.service.state(undefined, profileId);
        if (!(await lease.valid())) {
          deps.sendJson(res, 403, { error: "interaction_lease_invalid" });
          return true;
        }
        deps.sendJson(res, 200, state);
        return true;
      }

      if (req.method === "POST" && route === "/probe") {
        const parsed = probeOrModelsBodySchema.parse(await deps.readBody(req, 4096, true));
        const state = await deps.service.probe(undefined, parsed?.profileId);
        if (!(await lease.valid())) {
          deps.sendJson(res, 403, { error: "interaction_lease_invalid" });
          return true;
        }
        deps.sendJson(res, 200, state);
        return true;
      }

      if (req.method === "POST" && route === "/models") {
        const parsed = probeOrModelsBodySchema.parse(await deps.readBody(req, 4096, true));
        const state = await deps.service.models(undefined, parsed?.profileId);
        if (!(await lease.valid())) {
          deps.sendJson(res, 403, { error: "interaction_lease_invalid" });
          return true;
        }
        deps.sendJson(res, 200, state);
        return true;
      }

      if (req.method === "POST" && route === "/profiles") {
        const parsed = createProfileBodySchema.parse(await deps.readBody(req, 4096));
        const state = await deps.service.createProfile(parsed.label);
        if (!(await lease.valid())) {
          deps.sendJson(res, 403, { error: "interaction_lease_invalid" });
          return true;
        }
        deps.sendJson(res, 201, state);
        return true;
      }

      if (req.method === "POST" && route === "/profiles/select") {
        const parsed = selectProfileBodySchema.parse(await deps.readBody(req, 4096));
        const state = await deps.service.selectProfile(parsed.profileId);
        if (!(await lease.valid())) {
          deps.sendJson(res, 403, { error: "interaction_lease_invalid" });
          return true;
        }
        deps.sendJson(res, 200, state);
        return true;
      }

      const deleteMatch = /^\/profiles\/([^/]+)$/.exec(route);
      if (req.method === "DELETE" && deleteMatch && deleteMatch[1] !== "select") {
        const rawProfileId = decodeURIComponent(deleteMatch[1]!);
        const state = await deps.service.deleteProfile(rawProfileId);
        if (!(await lease.valid())) {
          deps.sendJson(res, 403, { error: "interaction_lease_invalid" });
          return true;
        }
        deps.sendJson(res, 200, state);
        return true;
      }

      if (req.method === "POST" && route === "/login") {
        const parsed = loginBodySchema.parse(await deps.readBody(req, 4096, true));
        const result = await deps.service.login(parsed?.method, undefined, {
          profileId: parsed?.profileId,
          newProfile: parsed?.newProfile,
          label: parsed?.label,
          session: lease.session,
        });
        if (!(await lease.valid())) {
          deps.sendJson(res, 403, { error: "interaction_lease_invalid" });
          return true;
        }
        deps.sendJson(res, 200, result);
        return true;
      }

      if (req.method === "GET" && route === "/login/status") {
        const rawProfileId = url.searchParams.get("profileId") ?? undefined;
        const profileId =
          rawProfileId !== undefined ? AntigravityProfileIdSchema.parse(rawProfileId) : undefined;
        const result = await deps.service.getLoginStatus(profileId);
        if (!(await lease.valid())) {
          deps.sendJson(res, 403, { error: "interaction_lease_invalid" });
          return true;
        }
        deps.sendJson(res, 200, result);
        return true;
      }

      if (req.method === "POST" && route === "/login/cancel") {
        await deps.readBody(req, 1024, true);
        const result = await deps.service.cancelLogin();
        if (!(await lease.valid())) {
          deps.sendJson(res, 403, { error: "interaction_lease_invalid" });
          return true;
        }
        deps.sendJson(res, 200, result);
        return true;
      }

      deps.sendJson(res, 404, { error: "not_found" });
      return true;
    } catch (error) {
      if (res.destroyed || res.writableEnded) return true;
      if (error instanceof z.ZodError) {
        deps.sendJson(res, 400, {
          error: "invalid_request",
          message: "Antigravity 请求参数格式不正确。",
        });
        return true;
      }
      if (error instanceof AntigravityAcpError) {
        deps.sendJson(res, error.status, {
          error: error.code,
          message: error.message,
          retryable: error.retryable,
        });
        return true;
      }
      deps.sendJson(res, 502, {
        error: "antigravity_unavailable",
        message: "Antigravity ACP 服务暂不可用，请检查本机 agy 状态后重试。",
      });
      return true;
    }
  };
}
