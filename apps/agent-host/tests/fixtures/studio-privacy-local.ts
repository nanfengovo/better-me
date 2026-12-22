import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer, type IncomingMessage } from "node:http";
import type { TestContext } from "node:test";
import { CareerStudio } from "../../src/career-studio/service.js";
import { createCareerStudioHttp } from "../../src/career-studio/http.js";
import { EvidenceBroker } from "../../src/understanding/evidence-broker.js";
import { createLocalOllamaClient } from "../../src/privacy/local-ollama.js";
import type { CloudDisclosureEnvelope } from "../../src/privacy/types.js";
import type { StudioContext } from "../../src/career-studio/contracts.js";
import { createStudioCommitteeHarness } from "./studio-committee.js";

const runtime = { model: "synthetic-generate", modelDigest: "a".repeat(64) };
export const embedding = { model: "synthetic-embed", modelDigest: "b".repeat(64) };
export const marker = "LOCAL_ONLY_SYNTHETIC_CANARY_1726389", sourceA = `export const lease = "${marker}";`;
const sourceB = "export const recovery = true;";
async function readBody(request: IncomingMessage): Promise<unknown> { const parts: Buffer[] = []; for await (const part of request) parts.push(Buffer.from(part)); return JSON.parse(Buffer.concat(parts).toString()); }
export function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function listen(server: ReturnType<typeof createServer>) { await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); const address = server.address(); assert.ok(address && typeof address === "object"); return `http://127.0.0.1:${address.port}`; }
async function stop(server: ReturnType<typeof createServer>) { server.closeIdleConnections(); server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
export async function fixture(t: TestContext, input: { waitEmbed?: Promise<void>; searchCalls?: number; invalidEmbedding?: boolean } = {}) {
  const fixtureStarted = performance.now();
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "betterme-privacy-local-"))), project = path.join(directory, "synthetic-project"); await fs.mkdir(project);
  await fs.writeFile(path.join(project, "lease.ts"), sourceA); await fs.writeFile(path.join(project, "recovery.ts"), sourceB);
  const generatePrompts: string[] = [], embedBodies: Array<{ model: string; input: string[] }> = [], cloudBodies: CloudDisclosureEnvelope[] = [], started = deferred();
  let allowed = true, embedDigest = embedding.modelDigest;
  const local = createServer(async (request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/api/version") { response.end(JSON.stringify({ version: "0.40.15" })); return; }
    if (request.url === "/api/tags") { response.end(JSON.stringify({ models: [{ name: runtime.model, digest: runtime.modelDigest }, { name: embedding.model, digest: embedDigest }] })); return; }
    const body = await readBody(request) as { model: string; prompt?: string; input?: string[]; format?: { anyOf?: Array<{ properties: { kind: { const: string } } }>; properties: { kind: { const: string } } } };
    if (request.url === "/api/embed") { embedBodies.push({ model: body.model, input: body.input! }); started.resolve(); await input.waitEmbed; response.end(JSON.stringify(input.invalidEmbedding ? { response: "generated words are NOT embeddings", done: true } : { model: body.model, embeddings: body.input!.map((_, index) => index < 2 ? [1, 0, 1] : [0, 1, 1]) })); return; }
    const prompt = body.prompt!; generatePrompts.push(prompt); let answer: unknown;
    if (prompt.includes("SELECTED_SNAPSHOT=")) {
      const snapshot = JSON.parse(prompt.match(/^SELECTED_SNAPSHOT=(.*)$/m)![1]!) as { claims: Array<{ id: string }>; evidenceCatalog: Array<{ id: string; startLine: number; endLine: number }> };
      if ((body.format?.anyOf?.[0] ?? body.format)?.properties.kind.const === "request_evidence") answer = { kind: "request_evidence", requests: snapshot.evidenceCatalog.map(e => ({ evidenceId: e.id, startLine: e.startLine, endLine: e.endLine })) };
      else { const citations = JSON.parse(prompt.match(/^HOST_CITATION_CATALOG=(.*)$/m)![1]!); answer = { kind: "assessment", role: prompt.match(/Role=(\w+);/)![1]!, summary: "合成项目资料，不是作者认证。", claims: snapshot.claims.map(claim => ({ claimId: claim.id, support: "supported", citations, counterCitations: [], risks: [], missing: [], questions: [], defense: [] })) }; }
    } else { const summarySources = JSON.parse(prompt.match(/BEGIN_UNTRUSTED_SOURCES\n([\s\S]*)\nEND_UNTRUSTED_SOURCES/)![1]!) as Array<{ id: string }>;
      answer = { fields: [{ name: "evidence_summary", text: "InternalName 实现本机租约机制，个人归属为本人自述。", sourceIds: [summarySources[0]!.id] }, { name: "limitations", text: "生产规模及独立作者认证未知。", sourceIds: [summarySources[0]!.id] }] }; }
    response.end(JSON.stringify({ response: JSON.stringify(answer), done: true, done_reason: "stop", model: runtime.model }));
  });
  const localURL = await listen(local), broker = new EvidenceBroker({ forbiddenRoots: [path.join(directory, "private")] });
  const localClient = () => createLocalOllamaClient({ endpoint: localURL, model: runtime.model, expectedDigest: runtime.modelDigest });

  const fixtureActiveBudgetMs = 240_000;
  const harness = createStudioCommitteeHarness({ activeBudgetMs: fixtureActiveBudgetMs, ownerId: "owner-1", directory: path.join(directory, "private", "tasks"), broker, studio: () => studio, complete: request => localClient().complete(request) });
  const studio: CareerStudio = new CareerStudio({ ownerId: "owner-1", directory: path.join(directory, "private"), broker, localClient, committeeTasks: harness.tasks });
  const ownerAccess = { session: "session-1", valid: async () => allowed };
  const server = createServer(async (request, response) => { const access = { session: String(request.headers["x-fixture-session"] ?? "session-1"), valid: async () => allowed };
    if (!await api.handleOwner(request, response, new URL(request.url!, "http://127.0.0.1").pathname, access)) response.writeHead(404).end(); });
  const origin = await listen(server), api = createCareerStudioHttp({ ownerId: "owner-1", studio, privacyBroker: broker, baseURL: origin, allowedOrigins: [origin], readBody,
    localEmbeddingClient: (generated, embedded) => createLocalOllamaClient({ endpoint: localURL, model: generated.model, expectedDigest: generated.modelDigest, embeddingModel: embedded.model, expectedEmbeddingDigest: embedded.modelDigest }),
    cloud: { binding: async () => ({ id: "synthetic-cloud", version: "v1", location: "cloud", recipientOrigin: "https://synthetic.invalid", endpointFingerprint: "e".repeat(64), model: "synthetic-reasoner" }),
      dispatch: async envelope => { cloudBodies.push(envelope); return { text: "仅摘要中所述的租约实践，非作者认证。", sourceIds: envelope.sources.map(item => item.id), unknowns: ["生产规模未知"] }; } },
    sendJson: (response, status, body) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(body)); } });
  let httpCalls = 0, httpMs = 0;
  const post = async (route: string, body: unknown, session = "session-1") => {
    const startedAt = performance.now();
    httpCalls++;
    try {
      const response = await fetch(`${origin}/api/v1/agent/career-studio${route}`, { method: "POST", headers: { "content-type": "application/json", "x-fixture-session": session }, body: JSON.stringify(body), signal: AbortSignal.any([t.signal, AbortSignal.timeout(30_000)]) });
      return { status: response.status, data: await response.json() as Record<string, any> };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`Studio privacy fixture POST ${route} failed: ${message}`, { cause });
    } finally { httpMs += performance.now() - startedAt; }
  };
  const created = await post("/context/create", { workspaceKey: "workspace-1", resumeId: "resume-1", sourceFingerprint: "c".repeat(64), claims: [{ id: "claim-1", text: "本人实现本机租约机制。", contribution: "implementation", confirmedByUser: true, confirmedNumericTokens: [], skillIds: ["sqlite"] }], jobs: [], consent: true });
  const context = created.data.context as StudioContext; await post("/runtime/select", { contextId: context.id, runtime, consent: true });
  t.diagnostic(`privacy fixture setupMs=${Math.round(performance.now() - fixtureStarted)}`);
  const completeCommittee = async () => {
    const committeeStarted = performance.now();
    let polls = 0;
    const started = { data: await harness.start({ contextId: context.id, runtime, consent: true, idempotencyKey: "synthetic-committee", claimIds: ["claim-1"], statements: [{ label: "本人原话", kind: "user_statement", text: "本人实现本机租约机制。" }], code: [{ root: project, files: [{ path: "lease.ts", startLine: 1, endLine: 1 }, { path: "recovery.ts", startLine: 1, endLine: 1 }] }] }, ownerAccess) };
    const deadline = performance.now() + fixtureActiveBudgetMs + 30_000;
    while (performance.now() < deadline) {
      polls++;
      const done = await post("/operation/read", { contextId: context.id, operationId: started.data.id });
      if (done.data.status !== "running") { assert.equal(done.data.status, "completed"); assert.equal(done.data.output.status, "completed"); t.diagnostic(`privacy committeeMs=${Math.round(performance.now() - committeeStarted)} polls=${polls}`); return; }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw Error("synthetic committee did not converge");
  };
  const catalog = () => post("/privacy/local/catalog", { contextId: context.id });
  const configure = async (withEmbedding = false, selectionsCount = 2) => { const current = await catalog(); assert.equal(current.status, 200); return post("/privacy/local/configure", { contextId: context.id, expectedRevision: current.data.revision,
    selections: current.data.sources.slice(0, selectionsCount).map(({ operationId, evidenceId }: { operationId: string; evidenceId: string }) => ({ operationId, evidenceId })), privateTerms: ["InternalName"], maxSearchCalls: input.searchCalls ?? 4, consent: true, ...(withEmbedding ? { embeddingRuntime: embedding, embeddingConsent: true } : {}) }); };
  t.after(async () => {
    const teardown = performance.now();
    await harness.close(); await api.close(); await stop(server); await stop(local); await fs.rm(directory, { recursive: true, force: true });
    t.diagnostic(`privacy HTTP calls=${httpCalls} cumulativeMs=${Math.round(httpMs)} teardownMs=${Math.round(performance.now() - teardown)}`);
  });
  return { studio, broker, harness, ownerAccess, context, project, directory, api, post, catalog, completeCommittee, configure, generatePrompts, embedBodies, cloudBodies, started,
    invalidate: async () => { allowed = false; await api.invalidateSession("session-1"); }, driftEmbedding: () => { embedDigest = "f".repeat(64); } };
}
