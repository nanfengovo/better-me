import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { CareerStudio } from "../../src/career-studio/service.js";
import { EvidenceBroker } from "../../src/understanding/evidence-broker.js";
import type { LocalCompletionRequest, LocalOllamaClient } from "../../src/privacy/local-ollama.js";
import type { StudioAccess, StudioContextInput, StudioOperation } from "../../src/career-studio/contracts.js";
import type { VerifiedJobResolver } from "../../src/career-studio/verified-jobs.js";
import { createStudioCommitteeHarness, committeeSchema } from "./studio-committee.js";

export const runtime = { model: "synthetic-protocol-client", modelDigest: "a".repeat(64) };
export const access: StudioAccess = { session: "session-a", valid: async () => true };
const claimText = "实现本机单写者租约，避免并发重复接纳。";
const committeeActiveBudgetMs = 120_000;
export const input = (): StudioContextInput => ({ workspaceKey: "workspace-a", resumeId: "resume-a", sourceFingerprint: "b".repeat(64), consent: true,
  claims: [{ id: "claim-1", text: claimText, skillIds: ["sqlite"], contribution: "implementation", confirmedByUser: true, confirmedNumericTokens: [] }],
  jobs: [{ id: "job-1", title: "Synthetic Engineer", company: "Synthetic Company", description: "需要SQLite与评测。", sourceUrl: null, platform: "manual", capturedAt: new Date().toISOString(),
    firstSeenAt: "2026-01-01T00:00:00.000Z", lastSeenAt: new Date().toISOString(), publishedAt: null, availability: "unknown", verifiedAt: null,
    companyKey: "company-1", locationKey: "office-1", roleKey: "engineer", skillIds: ["sqlite", "evaluation"], salaryText: "未知" }] });
export type Fixture = Awaited<ReturnType<typeof setup>>;
export async function setup(t: TestContext, complete?: (request: LocalCompletionRequest) => Promise<string>, resolveVerifiedJob?: VerifiedJobResolver) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "betterme-studio-service-"))), sourceRoot = path.join(directory, "synthetic-project"), privateRoot = path.join(directory, "private-studio");
  await fs.mkdir(sourceRoot); const sourceFile = path.join(sourceRoot, "service.ts");
  await fs.writeFile(sourceFile, `// ${claimText}\nexport const singleWriterLease = true;\n`, { mode: 0o600 });
  const studios: CareerStudio[] = [], calls: LocalCompletionRequest[] = [];
  const client: LocalOllamaClient = { binding: async () => ({ id: "synthetic-local", version: "synthetic-v1", location: "local", endpointFingerprint: "c".repeat(64), model: runtime.model, modelDigest: runtime.modelDigest }),
    complete: async request => { calls.push(request); return complete ? complete(request) : protocolResponse(request); } };
  const broker = new EvidenceBroker({ forbiddenRoots: [privateRoot] });
  const harnesses = new Map<CareerStudio, ReturnType<typeof createStudioCommitteeHarness>>();
  const open = (ownerId = "owner-a") => {
    const harness = createStudioCommitteeHarness({ ownerId, directory: path.join(privateRoot, "tasks"), broker, studio: () => studio, complete: request => client.complete(request), activeBudgetMs: committeeActiveBudgetMs });
    const studio: CareerStudio = new CareerStudio({ ownerId, directory: privateRoot, broker, localClient: () => client, committeeTasks: harness.tasks, ...(resolveVerifiedJob ? { resolveVerifiedJob } : {}) });
    harnesses.set(studio, harness); studios.push(studio); return studio;
  };
  const studio = open();
  t.after(async () => { for (const harness of harnesses.values()) await harness.close(); for (const opened of studios) opened.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const committee = async (body: unknown, selected: StudioAccess) => {
    const { contextId, runtime: chosen } = body as { contextId: string; runtime: typeof runtime };
    if (!studio.store.get("context-runtime", contextId)) studio.store.put("context-runtime", contextId, 0, { runtime: chosen, session: selected.session });
    return harnesses.get(studio)!.start(body, selected);
  };
  return { directory, sourceRoot, sourceFile, privateRoot, open, studio, calls, broker, committee, harnesses, harness: harnesses.get(studio)! };
}
/** Exercises the actual Host prompt/tool protocol, never reads expected assertions or bypasses its citation schema. */
export function protocolResponse(request: LocalCompletionRequest): string {
  request.signal.throwIfAborted();
  const selected = JSON.parse(request.prompt.match(/^SELECTED_SNAPSHOT=(.*)$/m)![1]!) as { claims: Array<{ id: string }>; evidenceCatalog: Array<{ id: string; startLine: number; endLine: number }> };
  const role = request.prompt.match(/Role=(\w+);/)![1]!;
  const schema = committeeSchema(request);
  if (schema.properties.kind.const === "request_evidence") return JSON.stringify({ kind: "request_evidence", requests: selected.evidenceCatalog.slice(0, 8).map(item => ({ evidenceId: item.id, startLine: item.startLine, endLine: item.endLine })) });
  const citations = JSON.parse(request.prompt.match(/^HOST_CITATION_CATALOG=(.*)$/m)![1]!);
  return JSON.stringify({ kind: "assessment", role, summary: "仅核对本次授权证据；不是独立作者认证。", claims: selected.claims.map(claim => ({ claimId: claim.id, support: citations.length ? "supported" : "unknown", citations,
    counterCitations: [], risks: [], missing: [], questions: ["请解释明确认领的个人贡献与失败恢复边界。"], defense: [] })) });
}
export const committeeBody = (contextId: string, fixture: Fixture, key = "committee-1") => ({ contextId, idempotencyKey: key, consent: true, runtime, claimIds: ["claim-1"],
  statements: [{ label: "本人确认的贡献自述", kind: "user_statement", text: claimText }], code: [{ root: fixture.sourceRoot, files: [{ path: "service.ts", startLine: 1, endLine: 2 }] }] });
export async function finished({ studio, harness }: Fixture, contextId: string, operationId: string): Promise<StudioOperation> {
  if (operationId.startsWith("ct_")) {
    // The facade's detail reads share the writer queue with all 14 model
    // receipts. A dedicated fixture owns one kernel and can wait off that queue.
    assert.ok(await harness.kernel.waitForIdle(committeeActiveBudgetMs + 60_000), "committee did not settle");
    const operation = await studio.operation({ contextId, operationId }, access);
    assert.notEqual(operation.status, "running");
    return operation;
  }
  for (let turn = 0; turn < 400; turn++) {
    const operation = await studio.operation({ contextId, operationId }, access);
    if (operation.status !== "running") return operation;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("synthetic studio operation did not converge within bounded polling");
}
