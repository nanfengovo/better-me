import { careerRuntimeBinding, supportsEmployerDiscoveryRuntime } from "@better-me/agent-contracts";
import {
  EmployerSignalCapabilitiesSchema, EmployerSignalSearchInputSchema, EmployerSignalSearchResultSchema,
} from "@better-me/source-adapters/browser-contracts";
import { createAtlasToolRequest } from "../components/atlas/service-client";
import { readAtlasConnectionSession } from "../components/atlas/connection-session";
import { discoverEmployers } from "../lib/employer-discovery";
import { EmployerGoalSchema, type EmployerGoal } from "../lib/employer-evidence";
import { captureIdentityLease } from "../lib/identity";
import { requestJobSearchModelReply, type JobSearchModelSelection } from "../lib/job-search-intent";
import { resolveResumeJobConnection } from "../lib/resume-job-connection";
import { loadSensitiveTermRules } from "../lib/local-privacy-guard";

const route = "companies/employer-signals";
export type EmployerChannel = NonNullable<Awaited<ReturnType<typeof connectEmployerChannel>>>;
export class EmployerChannelChanged extends Error {
  constructor() { super("检索服务已变更，本轮已停止。请重新连接并确认检索服务。"); }
}

function isPublic(text: string) {
  const normalized = text.normalize("NFKC").toLowerCase();
  return !loadSensitiveTermRules().some(rule => normalized.includes(rule.term.normalize("NFKC").toLowerCase()));
}
function checkPublic(text: string) {
  if (!isPublic(text)) throw new Error("内容包含你设置的敏感词，请删去后再试。");
}

/** The capability check is local. No search or existing jobs are requested when the panel opens. */
export async function connectEmployerChannel(signal: AbortSignal) {
  const lease = captureIdentityLease();
  if (!lease.ownerId) return;
  const session = readAtlasConnectionSession();
  const endpoint = await resolveResumeJobConnection(AbortSignal.any([signal, lease.signal]));
  signal.throwIfAborted(); lease.assert();
  if (!endpoint) return;
  const request = createAtlasToolRequest(endpoint.endpoint, endpoint.token, lease.ownerId);
  const { provider, revision } = await request(route, EmployerSignalCapabilitiesSchema, { signal, maxBytes: 4096 });
  lease.assert(); signal.throwIfAborted();
  if (!provider) return;
  let stale = false;
  function assertCurrent() {
    lease.assert();
    const now = readAtlasConnectionSession();
    if (stale || (now ? now.dataMode !== "live" || now.endpoint !== endpoint!.endpoint || now.token !== endpoint!.token : !!session))
      throw new EmployerChannelChanged();
  }
  return {
    provider, assertCurrent,
    async search(query: string, operation: AbortSignal) {
      assertCurrent(); operation.throwIfAborted();
      const input = EmployerSignalSearchInputSchema.safeParse({ query, consent: true });
      if (!input.success) throw new Error("请使用简短的公开关键词，去掉网址、联系方式和特殊符号。");
      checkPublic(input.data.query);
      const result = await request(route, EmployerSignalSearchResultSchema, {
        signal: AbortSignal.any([operation, AbortSignal.timeout(25_000)]), maxBytes: 128 * 1024,
      }, { ...input.data, revision }).catch((e: unknown) => {
        if (e && typeof e === "object" && "code" in e && e.code === "stale-version") {
          stale = true;
          throw new EmployerChannelChanged();
        }
        throw e;
      });
      if (result.provider !== provider) stale = true;
      assertCurrent(); operation.throwIfAborted();
      return result;
    },
  };
}

export function modelIssue(model?: JobSearchModelSelection) {
  if (!model) return "请在 Agent 连接设置中选择可用模型。";
  if (!supportsEmployerDiscoveryRuntime(careerRuntimeBinding(model.runtime, model.preferredRuntimeId)))
    return "当前底座无法隔离工具权限。请选用仅处理文本的模型。";
}

/** Passing a channel is an explicit, per-run grant from the search action. Never use prior chat context. */
export async function runEmployerDiscovery(input: Omit<EmployerGoal, "priorities">, model: JobSearchModelSelection, channel: EmployerChannel | undefined,
  signal: AbortSignal, progress: (stage: string) => void) {
  const lease = captureIdentityLease();
  if (!lease.ownerId) throw new Error("请先登录 BetterMe。");
  const issue = modelIssue(model);
  if (issue) throw new Error(issue);
  // The panel keeps the original order and applies its local preferences to that snapshot.
  const parsed = EmployerGoalSchema.safeParse({ ...input, priorities: [] });
  if (!parsed.success) {
    if (parsed.error.issues.some(e => e.path[0] === "url")) throw new Error("来源请用公开的 HTTPS 地址，移除登录参数、跟踪凭据和片段。");
    throw new Error("请检查方向与摘录，只填公开文字，去掉链接、联系方式或密钥。");
  }
  const check = () => { lease.assert(); model.assertSelected?.(); channel?.assertCurrent(); };
  check();
  checkPublic([input.goal, input.excerpt].join("\n"));
  return discoverEmployers(parsed.data, {
    check, progress, search: channel?.search, allowSource: isPublic,
    decide: (prompt, operation) => requestJobSearchModelReply(prompt, model, operation, "employer_discovery_v1"),
  }, AbortSignal.any([lease.signal, signal]));
}
