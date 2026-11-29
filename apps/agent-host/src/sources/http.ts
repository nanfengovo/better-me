import type http from "node:http";
import { z } from "zod";
import {
  AccountSourceLibraryCreateSchema,
  ContentEgressPolicySchema,
  SourceCredentialSaveSchema,
  SourceInspectRequestSchema,
  TrustedIntranetInstanceCreateSchema,
} from "@better-me/agent-contracts";
import type { NativeLease } from "../native-tools/service.js";
import type { SourceCredentialVault } from "./credential-vault.js";
import type { TrustedIntranetRegistry } from "./intranet-registry.js";
import type { AccountSourceLibraryStore } from "./library-store.js";
import type { CompositeEvidenceBroker } from "./composite-broker.js";
import { RemoteSourceError } from "./errors.js";

type SourcesHttpDeps = {
  ownerId: string;
  broker: CompositeEvidenceBroker;
  library: AccountSourceLibraryStore;
  credentials: SourceCredentialVault;
  instances: TrustedIntranetRegistry;
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
  sendJson: (res: http.ServerResponse, status: number, value: unknown) => void;
};

/**
 * Per-owner HTTP handler for `/api/v1/agent/sources/*`:
 * - Source URL preview/inspection (`POST /inspect`)
 * - Account Source Library CRUD + egress policy update (`/library`)
 * - Encrypted Read-Only PAT Vault (`/credentials` — never returns plaintext)
 * - Explicit Trusted Enterprise Intranet Instances (`/instances`)
 */
export function createSourcesHandler(deps: SourcesHttpDeps) {
  const prefix = "/api/v1/agent/sources";
  return async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string,
    lease: NativeLease,
  ): Promise<boolean> => {
    if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return false;
    res.setHeader("Cache-Control", "no-store");
    const assertValid = async () => {
      if (!(await lease.valid())) throw new RemoteSourceError("interaction_lease_invalid", "会话身份已失效。", 403);
    };

    try {
      await assertValid();
      const sub = pathname.slice(prefix.length);

      if (sub === "/inspect" && req.method === "POST") {
        const input = SourceInspectRequestSchema.parse(await deps.readBody(req));
        await assertValid();
        const result = await deps.broker.inspectRemote(input);
        await assertValid();
        deps.sendJson(res, 200, { ownerId: deps.ownerId, preview: result });
        return true;
      }

      // ── Account Source Library ─────────────────────────────────────────────
      if (sub === "/library" && req.method === "GET") {
        const items = await deps.library.list();
        await assertValid();
        deps.sendJson(res, 200, { ownerId: deps.ownerId, items });
        return true;
      }
      if (sub === "/library" && req.method === "POST") {
        const input = AccountSourceLibraryCreateSchema.parse(await deps.readBody(req));
        await assertValid();
        const item = await deps.library.save(input);
        await assertValid();
        deps.sendJson(res, 201, { ownerId: deps.ownerId, item });
        return true;
      }
      const libPolicy = /^\/library\/(src_[a-f0-9]{24})\/policy$/.exec(sub);
      if (libPolicy && req.method === "PUT") {
        const body = z.object({ contentEgressPolicy: ContentEgressPolicySchema }).strict().parse(await deps.readBody(req));
        await assertValid();
        const item = await deps.library.updatePolicy(libPolicy[1]!, body.contentEgressPolicy);
        await assertValid();
        deps.sendJson(res, 200, { ownerId: deps.ownerId, item });
        return true;
      }
      const libItem = /^\/library\/(src_[a-f0-9]{24})$/.exec(sub);
      if (libItem && req.method === "DELETE") {
        const removed = await deps.library.remove(libItem[1]!);
        await assertValid();
        if (!removed) {
          deps.sendJson(res, 404, { error: "source_library_item_not_found" });
          return true;
        }
        deps.sendJson(res, 200, { ownerId: deps.ownerId, removed: true });
        return true;
      }

      // ── Read-Only PAT Vault (never returns plaintext tokens) ───────────────
      if (sub === "/credentials" && req.method === "GET") {
        const credentials = await deps.credentials.list();
        await assertValid();
        deps.sendJson(res, 200, { ownerId: deps.ownerId, credentials });
        return true;
      }
      if (sub === "/credentials" && req.method === "POST") {
        const input = SourceCredentialSaveSchema.parse(await deps.readBody(req));
        await assertValid();
        const credential = await deps.credentials.save(input);
        await assertValid();
        deps.sendJson(res, 201, { ownerId: deps.ownerId, credential });
        return true;
      }
      const credItem = /^\/credentials\/(cred_[a-f0-9]{24})$/.exec(sub);
      if (credItem && req.method === "DELETE") {
        const removed = await deps.credentials.remove(credItem[1]!);
        await assertValid();
        if (!removed) {
          deps.sendJson(res, 404, { error: "credential_not_found" });
          return true;
        }
        deps.sendJson(res, 200, { ownerId: deps.ownerId, removed: true });
        return true;
      }

      // ── Trusted Enterprise Intranet Instances ──────────────────────────────
      if (sub === "/instances" && req.method === "GET") {
        const instances = await deps.instances.list();
        await assertValid();
        deps.sendJson(res, 200, { ownerId: deps.ownerId, instances });
        return true;
      }
      if (sub === "/instances" && req.method === "POST") {
        const input = TrustedIntranetInstanceCreateSchema.parse(await deps.readBody(req));
        await assertValid();
        const instance = await deps.instances.register(input);
        await assertValid();
        deps.sendJson(res, 201, { ownerId: deps.ownerId, instance });
        return true;
      }
      const instItem = /^\/instances\/(inst_[a-f0-9]{24})$/.exec(sub);
      if (instItem && req.method === "DELETE") {
        const removed = await deps.instances.remove(instItem[1]!);
        await assertValid();
        if (!removed) {
          deps.sendJson(res, 404, { error: "intranet_instance_not_found" });
          return true;
        }
        deps.sendJson(res, 200, { ownerId: deps.ownerId, removed: true });
        return true;
      }

      deps.sendJson(res, 404, { error: "source_route_not_found" });
      return true;
    } catch (error) {
      if ((error as { name?: string })?.name === "PayloadTooLargeError") {
        deps.sendJson(res, 413, { error: "request_body_too_large" });
        return true;
      }
      if (error instanceof SyntaxError || (error as { name?: string })?.name === "BadJsonBodyError") {
        deps.sendJson(res, 400, { error: "invalid_source_request", message: "外部来源请求体 JSON 格式不正确。" });
        return true;
      }
      if (error instanceof RemoteSourceError) {
        deps.sendJson(res, error.status, {
          error: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        });
        return true;
      }
      if (error instanceof z.ZodError) {
        deps.sendJson(res, 400, { error: "invalid_source_request", message: "外部来源请求参数格式不正确。" });
        return true;
      }
      deps.sendJson(res, 500, { error: "source_service_error", message: "外部来源服务处理失败，未修改本地凭据或任务状态。" });
      return true;
    }
  };
}
