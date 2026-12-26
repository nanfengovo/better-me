import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { resolveCheckpointPath } from "../checkpointer.js";
import { assertHostFilesystemAccess, HostFilesystemUnavailableError } from "../sources/host-filesystem-access.js";
import {
  checkPublicResumeLinks,
  LocalRepoHarvesterError,
  scanLocalProjectDirectory,
} from "../local-repo-harvester/service.js";
import { ConversationIndex } from "../identity/conversation-index.js";
import { handleCapabilities } from "../capabilities/http.js";
import { discoverLocalFreeModels } from "../capabilities/local-free-models.js";
import { CareerCapabilities } from "../capabilities/service.js";
import { handleGrowthJourneys } from "../growth/http.js";
import { handleLearning } from "../growth/learning-http.js";
import type { OwnerContext } from "../host/owner-container.js";
import type { IdentityService, Principal } from "../identity/service.js";
import { handleInventory } from "../inventory/http.js";
import { handleAgentPlans } from "../plans/http.js";
import { handleUsageAndPricingHttp } from "../pricing/http.js";
import type { PricingSyncService } from "../pricing/sync-service.js";
import { handleLegacyAndRuntimeHttp } from "../runs/legacy-http.js";
import type { RuntimeRegistry } from "../runtime/registry.js";
import { CodingAutoRuns } from "../sandbox/coding-auto.js";
import { generateLocalCodingCandidate } from "../sandbox/coding-engine.js";
import { handleSandboxCoding } from "../sandbox/coding-http.js";
import type { CodingLeases } from "../sandbox/coding-leases.js";
import { CodingTaskService } from "../sandbox/coding-tasks.js";
import type { ServerOptions } from "../server.js";
import { measureToolGeneration, meteredCodingGenerator, meteredToolBuilder } from "../tasks/metered-adapters.js";
import { handleAtlasTranslation, handleAtlasTranslationStore } from "./atlas-translation-routes.js";
import { handleCoveRoutes } from "./cove-routes.js";
import { capabilitySessionDigest, jsonResponse, readBody } from "./transport.js";

export interface OwnerDomainRouteDeps {
  opts: ServerOptions;
  principal: Principal;
  owner: OwnerContext;
  identityRoot: string;
  identities: IdentityService;
  runtimeRegistry: RuntimeRegistry;
  understandingRegistry: RuntimeRegistry;
  ensureRuntimeScan: () => Promise<void>;
  getPricing: () => PricingSyncService;
  isCurrentOwner: () => Promise<boolean>;
  codingLeases: CodingLeases;
  codingOwners: Map<string, { tasks: CodingTaskService; auto: CodingAutoRuns }>;
  capabilityOwners: Map<string, CareerCapabilities>;
  ownerStreams: Map<string, Set<http.ServerResponse>>;
  activeEvalRuns: Map<string, { controller: AbortController; promise: Promise<void> }>;
}

export async function handleOwnerDomainRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  url: URL,
  deps: OwnerDomainRouteDeps,
): Promise<boolean> {
  const { opts, principal, owner, identityRoot, identities, isCurrentOwner } = deps;
  const sessionId = capabilitySessionDigest(req.headers.cookie);
  const lease = { session: sessionId, valid: isCurrentOwner };

  if (pathname === "/api/v1/agent/atlas/translate") {
    await handleAtlasTranslation(req, res, owner.modelUsage, isCurrentOwner, owner.atlasTranslations);
    return true;
  }
  if (pathname === "/api/v1/agent/atlas/translations") {
    await handleAtlasTranslationStore(req, res, url, isCurrentOwner, owner.atlasTranslations);
    return true;
  }
  if (pathname.startsWith("/api/v1/agent/cove/")) {
    await handleCoveRoutes(req, res, pathname, owner.modelUsage, isCurrentOwner);
    return true;
  }

  if (pathname.startsWith("/api/v1/agent/sandbox/coding/")) {
    let coding = deps.codingOwners.get(principal.id);
    if (!coding) {
      const tasks = new CodingTaskService({
        directory: path.join(identityRoot, "owners", principal.id, "sandbox-coding-v1"),
        ownerId: principal.id,
        resolveModel: opts.sandboxCoding?.resolveModel,
        generate: meteredCodingGenerator(owner.modelUsage, opts.sandboxCoding?.generate ?? generateLocalCodingCandidate),
      });
      coding = { tasks, auto: new CodingAutoRuns(tasks) };
      deps.codingOwners.set(principal.id, coding);
    }
    const cookie = req.headers.cookie;
    const ownerId = principal.id;
    const acquire = () =>
      deps.codingLeases.open(ownerId, sessionId, async () => (await identities.authenticate(cookie))?.id === ownerId);
    const codingLease = acquire();
    try {
      await handleSandboxCoding(
        req,
        res,
        pathname,
        coding.tasks,
        coding.auto,
        codingLease.valid,
        acquire,
        readBody,
        jsonResponse,
      );
      return true;
    } finally {
      codingLease.release();
    }
  }

  if (pathname.startsWith("/api/v1/agent/inventory/")) {
    await handleInventory(req, res, pathname, owner.store, principal.id, isCurrentOwner, readBody, jsonResponse);
    return true;
  }
  if (pathname.startsWith("/api/v1/agent/growth/learning/")) {
    await handleLearning(req, res, pathname, owner.getLearning(), lease, readBody, jsonResponse);
    return true;
  }
  if (pathname === "/api/v1/agent/plans" || pathname.startsWith("/api/v1/agent/plans/")) {
    await handleAgentPlans(req, res, pathname, owner.getAgentPlans(), lease, readBody, jsonResponse);
    return true;
  }
  if (pathname.startsWith("/api/v1/agent/growth/")) {
    await handleGrowthJourneys(req, res, pathname, owner.getGrowthJourneys(), lease, readBody, jsonResponse);
    return true;
  }
  if (
    pathname.startsWith("/api/v1/agent/career-studio/") &&
    (await owner.getStudioHttp().handleOwner(req, res, pathname, lease))
  ) {
    return true;
  }
  if (pathname.startsWith("/api/v1/agent/capabilities")) {
    let capabilities = deps.capabilityOwners.get(principal.id);
    if (!capabilities) {
      capabilities = new CareerCapabilities({
        directory: path.join(identityRoot, "owners", principal.id, "career-capabilities-v1"),
        ownerId: principal.id,
        builder: opts.capabilityBuilder && meteredToolBuilder(owner.modelUsage, opts.capabilityBuilder),
        measureGeneration: measureToolGeneration(owner.modelUsage),
      });
      deps.capabilityOwners.set(principal.id, capabilities);
    }
    if (await handleCapabilities(req, res, pathname, capabilities, lease, readBody, jsonResponse)) {
      return true;
    }
  }
  if (
    await handleUsageAndPricingHttp(req, res, pathname, {
      ownerId: principal.id,
      accountBudget: owner.accountBudget,
      modelUsage: owner.modelUsage,
      getPricing: deps.getPricing,
      isCurrentOwner,
      canModifyGlobalPricing: async () =>
        (await isCurrentOwner()) && identities.isPricingAdmin(principal.id, process.env["BETTERME_ADMIN_OWNERS"]),
      readBody,
      sendJson: jsonResponse,
    })
  ) {
    return true;
  }
  if (pathname.startsWith("/api/v1/agent/evals")) {
    const { handleEvalsHttp } = await import("../evals/http.js");
    if (
      await handleEvalsHttp(req, res, pathname, url, {
        ownerId: principal.id,
        getStore: owner.getEvalStore,
        getPricingSnapshot: () => {
          try {
            return deps.getPricing().snapshot();
          } catch {
            return undefined;
          }
        },
        chatGpt: owner.chatGpt,
        nativeTools: owner.nativeTools,
        ensureNativeScan: async () => {
          await deps.understandingRegistry.discoverExecutables();
        },
        modelUsage: owner.modelUsage,
        lease,
        readBody,
        sendJson: jsonResponse,
        evalApiInvoke: opts.evalApiInvoke,
        activeEvalRuns: deps.activeEvalRuns,
      })
    ) {
      return true;
    }
  }

  if (req.method === "GET" && pathname === "/api/v1/agent/recovery") {
    jsonResponse(res, 200, { ownerId: principal.id, archives: await owner.recovery.list() });
    return true;
  }
  const recoveryDocument = pathname.match(
    /^\/api\/v1\/agent\/recovery\/([a-f0-9]{32})\/documents\/([a-zA-Z0-9_-]{1,100})$/,
  );
  if (req.method === "GET" && recoveryDocument) {
    jsonResponse(res, 200, {
      ownerId: principal.id,
      document: await owner.recovery.document(recoveryDocument[1]!, recoveryDocument[2]!),
    });
    return true;
  }
  const recoverySession = pathname.match(
    /^\/api\/v1\/agent\/recovery\/([a-f0-9]{32})\/sessions\/([a-zA-Z0-9_-]{1,100})$/,
  );
  if (req.method === "GET" && recoverySession) {
    jsonResponse(res, 200, {
      ownerId: principal.id,
      session: await owner.recovery.archivedSession(recoverySession[1]!, recoverySession[2]!),
    });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/v1/agent/local-models") {
    const force = url.searchParams.get("refresh") === "1";
    const models = await discoverLocalFreeModels({ forceRefresh: force });
    jsonResponse(res, 200, {
      models,
      probedAt: new Date().toISOString(),
    });
    return true;
  }
  if (await owner.handleChatGpt(req, res, pathname)) return true;
  if (await owner.handleAntigravity(req, res, pathname, lease)) return true;
  if (await owner.handleModelProfiles(req, res, pathname, lease)) return true;
  if (await owner.handleSources(req, res, pathname, lease)) return true;
  if (await owner.handleRouting(req, res, pathname, lease)) return true;
  if (await owner.handleUnderstanding(req, res, pathname, lease)) return true;
  if (await owner.handleCareerTasks(req, res, pathname, lease)) return true;

  if (pathname === "/api/v1/agent/conversations") {
    const scope = { workspaceKey: url.searchParams.get("workspaceKey"), baseScopeKey: url.searchParams.get("baseScopeKey") };
    const index = new ConversationIndex(owner.store, principal.id,
      baseScopeKey => owner.careerTasks.listTasks({kind:"free_chat",baseScopeKey}), isCurrentOwner);
    if(req.method === "GET") {
      const result = await index.list(scope, Number(url.searchParams.get("offset") ?? 0), Number(url.searchParams.get("limit") ?? 30), url.searchParams.get("summary") === "1");
      jsonResponse(res,200,result);return true;
    }
    if(req.method === "POST") {
      const result = await index.change(scope, await readBody(req, 2 * 1024 * 1024));
      jsonResponse(res,200,result);return true;
    }
  }

  const recordMatch = pathname.match(/^\/api\/v1\/agent\/records\/(continuity|growth)$/);
  if (recordMatch) {
    const namespace = recordMatch[1] as "continuity" | "growth";
    const key = url.searchParams.get("key") ?? "";
    if (req.method === "GET") {
      const record = await owner.store.read(namespace, key);
      jsonResponse(res, 200, {
        ownerId: principal.id,
        revision: record?.revision ?? 0,
        value: record?.value ?? null,
      });
      return true;
    }
    if (req.method === "POST") {
      const body = z
        .object({ expectedRevision: z.number().int().nonnegative(), value: z.unknown() })
        .strict()
        .parse(await readBody(req));
      await owner.store.write(namespace, key, body.expectedRevision, body.value);
      jsonResponse(res, 200, { ownerId: principal.id, revision: body.expectedRevision + 1 });
      return true;
    }
  }

  if (req.method === "POST" && pathname === "/api/v1/agent/evidence-harvester/scan-local-dir") {
    try {
      assertHostFilesystemAccess(opts.hostFilesystemAccess);
      const body = z
        .object({
          directoryPath: z.string().trim().min(1).max(1024),
          redactTerms: z.array(z.string().trim().max(120)).max(40).optional(),
        })
        .strict()
        .parse(await readBody(req, 32 * 1024));
      const explicitAllowedRoot =
        opts.allowedLocalRepoRoot ?? (process.env["BETTERME_LOCAL_REPO_ALLOWED_ROOT"]?.trim() || undefined);
      const multiTenant =
        Boolean(opts.oidc) ||
        process.env["BETTERME_AUTH_MODE"] === "unified" ||
        process.env["BETTERME_AUTH_MODE"] === "sessionAuth";
      const forbiddenRoots = [
        ...owner.forbiddenRoots,
        identityRoot,
        path.join(identityRoot, "owners"),
        path.dirname(resolveCheckpointPath()),
        path.join(os.homedir(), ".ssh"),
        path.join(os.homedir(), ".aws"),
        path.join(os.homedir(), ".gnupg"),
      ];
      jsonResponse(
        res,
        200,
        await scanLocalProjectDirectory({
          ...body,
          ...(explicitAllowedRoot ? { allowedRootOverride: explicitAllowedRoot } : {}),
          forbiddenRoots,
          requireExplicitAllowedRoot: multiTenant && !explicitAllowedRoot,
        }),
      );
      return true;
    } catch (err) {
      if (err instanceof HostFilesystemUnavailableError) {
        jsonResponse(res, err.status, { error: err.code, message: err.message });
        return true;
      }
      if (err instanceof LocalRepoHarvesterError) {
        jsonResponse(res, err.status, { error: err.message, code: err.code });
        return true;
      }
      throw err;
    }
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/evidence-harvester/check-links") {
    const body = z
      .object({
        urls: z.array(z.string().trim().min(1).max(1024)).max(10),
      })
      .strict()
      .parse(await readBody(req, 32 * 1024));
    jsonResponse(
      res,
      200,
      {
        results: await checkPublicResumeLinks(body.urls, {
          ...(opts.sourceTransportResolveDns
            ? {
                resolveDns: async (hostname) =>
                  (await opts.sourceTransportResolveDns!(hostname)).map((entry) => ({ address: entry.address })),
              }
            : {}),
        }),
      },
    );
    return true;
  }

  if (
    await handleLegacyAndRuntimeHttp(req, res, pathname, url, {
      ownerId: principal.id,
      checkpointer: opts.checkpointer,
      runtimeRegistry: deps.runtimeRegistry,
      trustedSingleUserRuntimeExecution: opts.trustedSingleUserRuntimeExecution === true,
      ensureRuntimeScan: deps.ensureRuntimeScan,
      getRunManager: owner.getRunManager,
      ownerStreams: deps.ownerStreams,
      isCurrentOwner,
      sendJson: jsonResponse,
    })
  ) {
    return true;
  }

  return false;
}
