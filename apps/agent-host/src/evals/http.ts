import type http from "node:http";
import {
  EvalNativeRuntimeIdSchema,
  EvalRunRequestSchema,
  type EvalAvailableTarget,
  type EvalCatalogResponse,
} from "@better-me/agent-contracts";
import type { PricingCatalogSnapshot } from "@better-me/core";
import type { ChatGptPlanService } from "../chatgpt/service.js";
import type { NativeAccountTools, NativeLease } from "../native-tools/service.js";
import type { ModelUsageMeter } from "../tasks/usage-meter.js";
import { invokeEvalApiDefault, validateEvalApiBaseUrl } from "./adapters.js";
import { listEvalCatalogCases } from "./datasets/index.js";
import { InvestigationRequestSchema, investigationPreflight, runInvestigationMatrix } from "./investigation-matrix.js";
import { diffEvalRuns } from "./reporter.js";
import { runEvalMatrix } from "./runner.js";
import type { SqliteEvalStore } from "./store.js";
import { EVAL_BENCHMARK_VERSION, EVAL_SUITE_METADATA, type EvalRunDependencies } from "./types.js";

export interface EvalHttpContext {
  ownerId: string;
  getStore: () => SqliteEvalStore;
  getPricingSnapshot: () => PricingCatalogSnapshot | undefined;
  chatGpt: ChatGptPlanService;
  nativeTools: NativeAccountTools;
  ensureNativeScan: () => Promise<void>;
  modelUsage: ModelUsageMeter;
  lease: NativeLease;
  readBody: (req: http.IncomingMessage, maxBytes?: number, allowEmpty?: boolean) => Promise<unknown>;
  sendJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  evalApiInvoke?: EvalRunDependencies["apiInvoke"];
  activeEvalRuns?: Map<string, { controller: AbortController; promise: Promise<void> }>;
}

const fallbackActiveEvalRuns = new Map<string, { controller: AbortController; promise: Promise<void> }>();

const RUN_ID_RE = /^\/api\/v1\/agent\/evals\/runs\/([a-zA-Z0-9_-]{4,120})$/;

async function discoverAvailableTargets(ctx: EvalHttpContext, signal: AbortSignal): Promise<EvalAvailableTarget[]> {
  const targets: EvalAvailableTarget[] = [
    {
      id: "replay:meta_verify",
      kind: "replay",
      label: "离线 Meta-Eval（正反例全检）",
      detail: "离线验证全部黄金正例和反例，检查反例是否由预期门禁拦截。",
      ready: true,
      requiresConsent: false,
    },
  ];

  // 1. Discover signed-in ChatGPT account profiles
  try {
    const state = await ctx.chatGpt.state();
    for (const profile of state.profiles) {
      const connected = profile.state === "connected";
      let models: string[] = [];
      if (connected) {
        try {
          const catalog = await ctx.chatGpt.models(profile.id, AbortSignal.any([signal, AbortSignal.timeout(8_000)]));
          models = catalog.map(item => item.slug).filter(Boolean);
        } catch {
          models = [];
        }
      }
      targets.push({
        id: `chatgpt:${profile.id}`,
        kind: "chatgpt",
        label: `ChatGPT 账号 · ${profile.label}`,
        detail: connected
          ? (models.length ? `已登录，可选 ${models.length} 个订阅模型（无 API 扣费回退）` : "已登录，请先确认可用模型")
          : `账号状态：${profile.state}，请先在「模型与推理」完成登录`,
        ready: connected && models.length > 0,
        requiresConsent: true,
        profileId: profile.id,
        models,
        ...(models[0] ? { defaultModel: models[0] } : {}),
      });
    }
  } catch {
    // Non-fatal: ChatGPT channel simply not listed if state cannot be read.
  }

  // 2. Discover local Native CLI tools
  try {
    await ctx.ensureNativeScan();
    const capabilities = await ctx.nativeTools.capabilities();
    for (const cap of capabilities) {
      const parsedId = EvalNativeRuntimeIdSchema.safeParse(cap.id);
      if (!parsedId.success) continue;
      const ready = cap.code === "ready" || cap.code === "needs_verification";
      targets.push({
        id: `native:${parsedId.data}`,
        kind: "native",
        label: `本机 CLI · ${cap.name}`,
        detail: cap.reason ?? (ready ? "已授权且隔离协议就绪" : "尚未就绪，请在「工具与授权」中完成授权"),
        ready,
        requiresConsent: true,
        runtimeId: parsedId.data,
        ...(cap.model ? { defaultModel: cap.model } : {}),
      });
    }
  } catch {
    // Non-fatal: Native CLI discovery errors shouldn't block eval catalog.
  }

  return targets;
}

export async function handleEvalsHttp(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  url: URL,
  ctx: EvalHttpContext,
): Promise<boolean> {
  if (!pathname.startsWith("/api/v1/agent/evals")) return false;

  if (pathname === "/api/v1/agent/evals/catalog" && req.method === "GET") {
    const controller = new AbortController();
    req.once("close", () => controller.abort());
    const availableTargets = await discoverAvailableTargets(ctx, controller.signal);
    const cases = listEvalCatalogCases();
    const response: EvalCatalogResponse = {
      ownerId: ctx.ownerId,
      version: EVAL_BENCHMARK_VERSION,
      totalCases: cases.length,
      suites: [...EVAL_SUITE_METADATA],
      cases,
      availableTargets,
    };
    ctx.sendJson(res, 200, response);
    return true;
  }

  if (pathname === "/api/v1/agent/evals/runs" && req.method === "GET") {
    const limitParam = Number(url.searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(limitParam) ? Math.max(1, Math.min(200, Math.floor(limitParam))) : 50;
    const runs = ctx.getStore().listRuns(limit);
    ctx.sendJson(res, 200, { ownerId: ctx.ownerId, runs });
    return true;
  }

  if (pathname === "/api/v1/agent/evals/diff" && req.method === "GET") {
    const baseId = url.searchParams.get("base")?.trim();
    const candidateId = url.searchParams.get("candidate")?.trim();
    if (!baseId || !candidateId) {
      ctx.sendJson(res, 400, { error: "eval_diff_ids_required" });
      return true;
    }
    const store = ctx.getStore();
    const base = store.getRun(baseId);
    const candidate = store.getRun(candidateId);
    if (!base || !candidate) {
      ctx.sendJson(res, 404, { error: "eval_run_not_found" });
      return true;
    }
    ctx.sendJson(res, 200, { ownerId: ctx.ownerId, diff: diffEvalRuns(base, candidate) });
    return true;
  }

  const runMatch = pathname.match(RUN_ID_RE);
  if (runMatch) {
    const runId = runMatch[1]!;
    if (req.method === "GET") {
      const run = ctx.getStore().getRun(runId);
      if (!run) {
        ctx.sendJson(res, 404, { error: "eval_run_not_found" });
        return true;
      }
      ctx.sendJson(res, 200, { ownerId: ctx.ownerId, run });
      return true;
    }
    if (req.method === "DELETE") {
      if (!(await ctx.lease.valid())) {
        ctx.sendJson(res, 403, { error: "eval_access_invalid" });
        return true;
      }
      const deleted = ctx.getStore().deleteRun(runId);
      if (!deleted) {
        ctx.sendJson(res, 404, { error: "eval_run_not_found" });
        return true;
      }
      ctx.sendJson(res, 200, { ownerId: ctx.ownerId, deleted: true });
      return true;
    }
  }

  const investigation = pathname === "/api/v1/agent/evals/investigation";
  if ((pathname === "/api/v1/agent/evals/run" || investigation) && req.method === "POST") {
    const body = await ctx.readBody(req, 64_000);
    if (!(await ctx.lease.valid())) {
      ctx.sendJson(res, 403, { error: "eval_access_invalid" });
      return true;
    }
    const study = investigation ? InvestigationRequestSchema.safeParse(body) : undefined;
    if (study && !study.success) {
      ctx.sendJson(res, 400, { error: "invalid_investigation_request" });
      return true;
    }
    const parsed = study?.data ?? EvalRunRequestSchema.parse(body);
    if ("maxCalls" in parsed) {
      const error = investigationPreflight(parsed);
      if (error) {
        ctx.sendJson(res, 400, { error });
        return true;
      }
    }

    const usesLiveChannel = parsed.targets.some(t => t.kind !== "replay")
      || Boolean("judge" in parsed && parsed.judge && parsed.judge.kind !== "replay");
    if (usesLiveChannel && parsed.consentToSend !== true) {
      ctx.sendJson(res, 400, {
        error: "eval_consent_required",
        message: "运行真实模型或本机 CLI 基准评测前，必须明确勾选授权确认。",
      });
      return true;
    }

    const activeRuns = ctx.activeEvalRuns ?? fallbackActiveEvalRuns;
    if (activeRuns.has(ctx.ownerId)) {
      ctx.sendJson(res, 429, { error: "eval_run_already_active" });
      return true;
    }

    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    const disconnect = investigation ? res : req;
    disconnect.once("close", onClose);

    const chatGptFingerprints = new Map<string, string>();
    const nativeReasoners = new Map<string, Awaited<ReturnType<NativeAccountTools["reasoner"]>>>();

    const deps: EvalRunDependencies = {
      pricingCatalog: ctx.getPricingSnapshot(),
      apiInvoke: async ({ target, systemPrompt, userPrompt, signal }) => {
        if (!(await ctx.lease.valid())) throw new Error("eval_identity_changed");
        return ctx.modelUsage.dispatch(
          `API · ${target.model}`,
          "model",
          signal,
          () => ctx.evalApiInvoke
            ? ctx.evalApiInvoke({ target, systemPrompt, userPrompt, signal })
            : invokeEvalApiDefault({ target, systemPrompt, userPrompt, signal }),
          result => result.usage,
        );
      },
      chatGptRespond: async ({ profileId, model, instructions, input, signal }) => {
        if (!(await ctx.lease.valid())) throw new Error("eval_identity_changed");
        let fingerprint = chatGptFingerprints.get(profileId);
        if (!fingerprint) {
          fingerprint = await ctx.chatGpt.authorizationFingerprint(profileId);
          chatGptFingerprints.set(profileId, fingerprint);
        }
        const out = await ctx.modelUsage.dispatch(
          `ChatGPT · ${model}`,
          "chatgpt",
          signal,
          () => ctx.chatGpt.respondTask(
            { profileId, model, instructions, input: [{ role: "user", content: input }] },
            signal,
            fingerprint,
          ),
          result => result.usage && typeof result.usage.inputTokens === "number" && typeof result.usage.outputTokens === "number"
            ? {
                inputTokens: result.usage.inputTokens,
                outputTokens: result.usage.outputTokens,
                ...(typeof result.usage.cachedInputTokens === "number" ? { cachedInputTokens: result.usage.cachedInputTokens } : {}),
              }
            : undefined,
        );
        if (out.finishReason === "incomplete") {
          throw new Error(out.issue?.message ?? "chatgpt_incomplete_response");
        }
        const usage = out.usage && typeof out.usage.inputTokens === "number" && typeof out.usage.outputTokens === "number"
          ? {
              inputTokens: out.usage.inputTokens,
              outputTokens: out.usage.outputTokens,
              ...(typeof out.usage.cachedInputTokens === "number" ? { cachedInputTokens: out.usage.cachedInputTokens } : {}),
            }
          : undefined;
        return { text: out.text, usage };
      },
      nativeReason: async ({ runtimeId, prompt, signal }) => {
        if (!(await ctx.lease.valid())) throw new Error("eval_identity_changed");
        await ctx.ensureNativeScan();
        let reasoner = nativeReasoners.get(runtimeId);
        if (!reasoner) {
          reasoner = await ctx.nativeTools.reasoner(runtimeId, ctx.lease);
          nativeReasoners.set(runtimeId, reasoner);
        }
        let capturedUsage: { inputTokens: number; outputTokens: number; cachedInputTokens?: number } | undefined;
        const text = await ctx.modelUsage.dispatch(
          runtimeId,
          "native",
          signal,
          () => reasoner(prompt, signal, usage => {
            capturedUsage = {
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              ...(usage.cachedInputTokens !== undefined ? { cachedInputTokens: usage.cachedInputTokens } : {}),
            };
          }),
          () => capturedUsage,
        );
        return { text, usage: capturedUsage };
      },
    };

    const runPromise = (async () => {
      try {
        for (const target of parsed.targets) {
          if (target.kind === "api") {
            await validateEvalApiBaseUrl(target, { resolveDns: !ctx.evalApiInvoke });
          }
        }
        if ("maxCalls" in parsed) {
          const report = await runInvestigationMatrix(parsed, deps, controller.signal);
          if (!(await ctx.lease.valid())) {
            ctx.sendJson(res, 403, { error: "eval_access_invalid" });
            return;
          }
          ctx.sendJson(res, 200, { report });
          return;
        }
        if (parsed.judge?.kind === "api") {
          await validateEvalApiBaseUrl(parsed.judge, { resolveDns: !ctx.evalApiInvoke });
        }
        const runs = await runEvalMatrix(parsed, {
          deps,
          store: ctx.getStore(),
          signal: controller.signal,
        });
        if (!(await ctx.lease.valid())) {
          ctx.sendJson(res, 403, { error: "eval_access_invalid" });
          return;
        }
        const diff = runs.length >= 2 ? diffEvalRuns(runs[0]!, runs[1]!) : undefined;
        ctx.sendJson(res, 200, { ownerId: ctx.ownerId, runs, ...(diff ? { diff } : {}) });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (
          message.startsWith("eval_self_judging_forbidden") ||
          message.startsWith("eval_no_matching_cases") ||
          message.startsWith("eval_target_url_forbidden")
        ) {
          ctx.sendJson(res, 400, { error: message.split(":")[0], message });
          return;
        }
        throw error;
      }
    })();

    const settledPromise = runPromise.then(() => undefined, () => undefined);
    activeRuns.set(ctx.ownerId, { controller, promise: settledPromise });
    try {
      await runPromise;
    } finally {
      disconnect.off("close", onClose);
      if (activeRuns.get(ctx.ownerId)?.promise === settledPromise) {
        activeRuns.delete(ctx.ownerId);
      }
    }
    return true;
  }

  return false;
}
