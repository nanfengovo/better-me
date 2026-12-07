import { createHash } from "node:crypto";
import { z } from "zod";
import { evidenceTerms } from "../kernel/evidence-retrieval.js";

export interface McpToolManifestEntry {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: unknown;
  deferLoading?: boolean;
}

export class McpSecurityError extends Error {
  constructor(
    readonly code:
      | "mcp_manifest_rug_pull_detected"
      | "camel_taint_egress_blocked",
    message?: string,
  ) {
    super(message ?? code);
    this.name = "McpSecurityError";
  }
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const entry = record[key];
    if (entry !== undefined) {
      sorted[key] = canonicalize(entry);
    }
  }
  return sorted;
}

function normalizeSha256(digest: string): string {
  return digest.trim().replace(/^sha256:/i, "").toLowerCase();
}

/**
 * R-05: Compute a canonical SHA-256 manifest digest over MCP tool names,
 * descriptions, schemas, and annotations so silent tool rug-pulls are detected.
 */
export function computeMcpManifestDigest(tools: readonly McpToolManifestEntry[]): string {
  const normalized = [...tools]
    .map((tool) =>
      canonicalize({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema ?? null,
        annotations: tool.annotations ?? null,
      }),
    )
    .sort((a, b) => {
      const nameA = String((a as { name?: string }).name ?? "");
      const nameB = String((b as { name?: string }).name ?? "");
      return nameA.localeCompare(nameB);
    });
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

/**
 * R-05: Verify that live MCP tool definitions still match the pinned SHA-256 digest.
 * Throws `"mcp_manifest_rug_pull_detected"` if any tool schema or description mutated.
 */
export function verifyPinnedMcpManifest(
  serverId: string,
  tools: readonly McpToolManifestEntry[],
  pinnedSha256: string,
): { ok: true; serverId: string; sha256: string } {
  const expected = normalizeSha256(pinnedSha256);
  const actual = computeMcpManifestDigest(tools);
  if (!/^[a-f0-9]{64}$/.test(expected) || actual !== expected) {
    throw new McpSecurityError(
      "mcp_manifest_rug_pull_detected",
      "mcp_manifest_rug_pull_detected",
    );
  }
  return { ok: true, serverId, sha256: actual };
}

export interface DeferredToolSearchResult {
  name: string;
  description: string;
  score: number;
  deferLoading: boolean;
  inputSchema?: unknown;
}

/**
 * R-05: BM25 catalog for `defer_loading` MCP tools, backing the lightweight
 * `search_available_tools` meta-tool without loading full schemas into every prompt.
 */
export class DeferredMcpToolCatalog {
  private readonly tools = new Map<string, McpToolManifestEntry & { deferLoading: boolean }>();

  constructor(initialTools: readonly McpToolManifestEntry[] = []) {
    for (const tool of initialTools) {
      this.register(tool);
    }
  }

  register(tool: McpToolManifestEntry): void {
    this.tools.set(tool.name, {
      ...tool,
      deferLoading: tool.deferLoading ?? true,
    });
  }

  listAll(): Array<McpToolManifestEntry & { deferLoading: boolean }> {
    return [...this.tools.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  searchTools(query: string, topK = 5): DeferredToolSearchResult[] {
    const limit = Math.max(1, Math.min(50, Math.floor(topK)));
    const allTools = this.listAll();
    if (allTools.length === 0) return [];

    const queryTokens = [...new Set(evidenceTerms(query))];
    if (queryTokens.length === 0) {
      return allTools.slice(0, limit).map((t) => ({
        name: t.name,
        description: t.description ?? "",
        score: 0,
        deferLoading: t.deferLoading,
        ...(t.inputSchema !== undefined ? { inputSchema: t.inputSchema } : {}),
      }));
    }

    const docs = allTools.map((tool) => {
      const schemaText = tool.inputSchema ? JSON.stringify(tool.inputSchema) : "";
      const text = `${tool.name.replace(/_/g, " ")} ${tool.name} ${tool.description ?? ""} ${schemaText}`;
      const tokens = evidenceTerms(text);
      const tf = new Map<string, number>();
      for (const tok of tokens) tf.set(tok, (tf.get(tok) ?? 0) + 1);
      return { tool, tf, len: tokens.length || 1 };
    });

    const avgLen = docs.reduce((sum, d) => sum + d.len, 0) / docs.length || 1;
    const df = new Map<string, number>();
    for (const term of queryTokens) {
      let count = 0;
      for (const doc of docs) if (doc.tf.has(term)) count++;
      df.set(term, count);
    }

    const k1 = 1.2;
    const b = 0.75;
    const scored = docs.map(({ tool, tf, len }) => {
      let score = 0;
      const norm = k1 * (1 - b + b * (len / avgLen));
      for (const term of queryTokens) {
        const freq = tf.get(term) ?? 0;
        if (!freq) continue;
        const count = df.get(term) ?? 0;
        const idf = Math.log(1 + (docs.length - count + 0.5) / (count + 0.5));
        score += idf * ((freq * (k1 + 1)) / (freq + norm));
      }
      return {
        name: tool.name,
        description: tool.description ?? "",
        score: Number(score.toFixed(6)),
        deferLoading: tool.deferLoading,
        ...(tool.inputSchema !== undefined ? { inputSchema: tool.inputSchema } : {}),
      };
    });

    scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    return scored.slice(0, limit);
  }

  toMetaToolDefinition() {
    return {
      name: "search_available_tools",
      description:
        "Search deferred BetterMe Career MCP tools by natural-language intent using local BM25 ranking.",
      inputSchema: z.object({
        query: z.string().min(1).max(300),
        topK: z.number().int().min(1).max(20).default(5),
      }).strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    };
  }
}

export type CaMeLTaintLabel =
  | "external_untrusted"
  | "private_factbase_contact"
  | "private_factbase_nda";

export interface TaintedDataEnvelope<T = unknown> {
  readonly data: T;
  readonly taint: readonly CaMeLTaintLabel[];
  readonly sourceId: string;
  readonly taintedAt: string;
}

export class CaMeLTaintLedger {
  private readonly labels = new Set<CaMeLTaintLabel>();
  private readonly sourcesByLabel = new Map<CaMeLTaintLabel, Set<string>>();
  private readonly approvalReceipts = new Set<string>();

  record(label: CaMeLTaintLabel, sourceId: string): void {
    this.labels.add(label);
    let set = this.sourcesByLabel.get(label);
    if (!set) {
      set = new Set();
      this.sourcesByLabel.set(label, set);
    }
    set.add(sourceId);
  }

  has(label: CaMeLTaintLabel): boolean {
    return this.labels.has(label);
  }

  labelsList(): CaMeLTaintLabel[] {
    return [...this.labels];
  }

  approveReceipt(receiptId: string): void {
    const trimmed = receiptId.trim();
    if (trimmed) this.approvalReceipts.add(trimmed);
  }

  hasApprovalReceipt(receiptId?: string): boolean {
    if (!receiptId) return false;
    return this.approvalReceipts.has(receiptId.trim());
  }

  tagExternalOutput<T>(sourceId: string, data: T): TaintedDataEnvelope<T> {
    this.record("external_untrusted", sourceId);
    return {
      data,
      taint: ["external_untrusted"],
      sourceId,
      taintedAt: new Date().toISOString(),
    };
  }

  tagPrivateFactBase<T>(
    sourceId: string,
    data: T,
    kind: "contact" | "nda" = "contact",
  ): TaintedDataEnvelope<T> {
    const label: CaMeLTaintLabel =
      kind === "nda" ? "private_factbase_nda" : "private_factbase_contact";
    this.record(label, sourceId);
    return {
      data,
      taint: [label],
      sourceId,
      taintedAt: new Date().toISOString(),
    };
  }
}

const PRIVATE_FACTBASE_KEYS = new Set([
  "email",
  "phone",
  "mobile",
  "address",
  "nda",
  "ndaconfidential",
  "confidentialnotes",
  "privatecontact",
  "privatenotes",
  "links",
]);

function inspectPayloadForTaintAndPrivateFields(
  value: unknown,
  foundLabels: Set<CaMeLTaintLabel>,
  depth = 0,
): boolean {
  if (depth > 12 || value === null || value === undefined) return false;
  if (typeof value !== "object") return false;
  if (Array.isArray(value)) {
    let hasPrivate = false;
    for (const item of value) {
      if (inspectPayloadForTaintAndPrivateFields(item, foundLabels, depth + 1)) hasPrivate = true;
    }
    return hasPrivate;
  }

  const record = value as Record<string, unknown>;
  if (Array.isArray(record.taint)) {
    for (const tag of record.taint) {
      if (
        tag === "external_untrusted" ||
        tag === "private_factbase_contact" ||
        tag === "private_factbase_nda"
      ) {
        foundLabels.add(tag);
      }
    }
  }

  let hasPrivateField = false;
  for (const [key, child] of Object.entries(record)) {
    const normKey = key.toLowerCase().replace(/[_-]/g, "");
    if (PRIVATE_FACTBASE_KEYS.has(normKey) && child !== undefined && child !== null && child !== "") {
      hasPrivateField = true;
      foundLabels.add(normKey.includes("nda") || normKey.includes("confidential") ? "private_factbase_nda" : "private_factbase_contact");
    }
    if (inspectPayloadForTaintAndPrivateFields(child, foundLabels, depth + 1)) {
      hasPrivateField = true;
    }
  }
  return hasPrivateField;
}

/**
 * R-05 (CaMeL Data-Flow Guard): Blocks outbound payloads/tool calls that mix
 * `"external_untrusted"` triggers with private FactBase contact or NDA fields
 * unless an explicit human approval receipt is present.
 */
export function assertUntaintedEgress(
  payload: unknown,
  taintLedger: CaMeLTaintLedger,
  options: { humanApprovalReceipt?: string } = {},
): void {
  const combinedLabels = new Set<CaMeLTaintLabel>(taintLedger.labelsList());
  const payloadHasPrivateField = inspectPayloadForTaintAndPrivateFields(payload, combinedLabels);

  const hasUntrustedTrigger = combinedLabels.has("external_untrusted");
  const hasPrivateFactBase =
    payloadHasPrivateField ||
    combinedLabels.has("private_factbase_contact") ||
    combinedLabels.has("private_factbase_nda");

  if (!hasUntrustedTrigger || !hasPrivateFactBase) {
    return;
  }

  if (options.humanApprovalReceipt && taintLedger.hasApprovalReceipt(options.humanApprovalReceipt)) {
    return;
  }

  throw new McpSecurityError(
    "camel_taint_egress_blocked",
    "camel_taint_egress_blocked: Refused to mix external_untrusted trigger with private FactBase contact/NDA fields without explicit human approval receipt.",
  );
}
