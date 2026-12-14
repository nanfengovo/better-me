import {
  stateAt as retentionState,
  strengthAt,
  retention,
  takesPartInRetrieval as retained,
  type AccountSourceLibraryItem,
  type CorrectionMemoryItem,
  type MemoryEdge,
  type MemoryNode,
  type MemoryPreferencesView,
  type MemoryReviewView,
  type MemorySkillView,
  type MemoryZone,
  type ProjectMemoryItem,
} from "@better-me/agent-contracts";
import type { z } from "zod";

type Preferences = z.output<typeof MemoryPreferencesView>;

export type MemoryOriginKind =
  | "correction_source"
  | "project_file"
  | "skill_distill"
  | "source_doc"
  | "preference_log"
  | "practice_gap";

/** Exact provenance linking a distilled memory back to its original passage, file, or task. */
export interface MemoryOrigin {
  readonly kind: MemoryOriginKind;
  readonly title: string;
  readonly locator?: string;
  readonly excerpt: string;
  readonly beforeText?: string;
  readonly taskId?: string;
  readonly url?: string;
  readonly filePath?: string;
}

export type NetworkNode = MemoryNode & {
  snoozedUntil?: string;
  projectKey?: string;
  origin?: MemoryOrigin;
};

function isSnoozed(node: NetworkNode, at: Date | number) {
  return node.snoozedUntil !== undefined && Date.parse(node.snoozedUntil) > Number(at);
}

export function stateAt(node: NetworkNode, at: Date | number) {
  return isSnoozed(node, at) ? "snoozed" : retentionState(node, at);
}

function takesPartInRetrieval(node: NetworkNode, at: Date | number) {
  return !isSnoozed(node, at) && retained(node, at);
}

export type MemorySources = {
  corrections?: readonly CorrectionMemoryItem[];
  preferences?: Preferences;
  skills?: readonly MemorySkillView[];
  projects?: readonly ProjectMemoryItem[];
  review?: MemoryReviewView;
  library?: readonly AccountSourceLibraryItem[];
};

const clip = (text: string, max: number) => {
  const value = text.replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};
const focusLabel = { environment: "环境限定", ownership: "分工限定", metric: "指标口径" } as const;
const topicLabel = { cities: "目标城市", role: "目标岗位", work_mode: "工作方式" } as const;
const originActionLabel = { edit: "手改定稿", reject: "驳回候选", answer: "追问澄清" } as const;

/** Map the existing memory stores to nodes, preserving source excerpts so every node links back to original text. */
export function memoryNodes(sources: MemorySources, pins: ReadonlySet<string> = new Set()): NetworkNode[] {
  const nodes: NetworkNode[] = [];
  const wikiByProject = new Map((sources.review?.pages ?? []).map(page => [page.projectId, page]));
  const libItems = sources.library ?? [];

  for (const item of sources.corrections ?? []) {
    const quote = item.source?.quote ?? item.source?.field ?? "";
    const fieldName = item.source?.field ? clip(item.source.field, 42) : focusLabel[item.focus];
    nodes.push({
      id: `correction:${item.reference.id}`,
      zone: "correction",
      label: `${focusLabel[item.focus]} · ${clip(quote, 26)}`,
      text: quote || focusLabel[item.focus],
      tags: [focusLabel[item.focus], ...(item.origin ? [{ edit: "手改", reject: "驳回", answer: "回答" }[item.origin]] : [])],
      state: item.status === "revoked" ? "withdrawn" : item.status === "pending" ? "candidate" : "active",
      evidence: "explicit",
      source: item.sourceTaskId,
      projectKey: item.scope?.resumeId,
      writtenAt: item.updatedAt,
      recallCount: 0,
      pinned: true,
      origin: {
        kind: "correction_source",
        title: `${item.origin ? `${originActionLabel[item.origin]} · ` : ""}${fieldName}`,
        locator: `源任务 ${item.sourceTaskId.slice(0, 14)}… · 证据 ${item.evidenceId.slice(0, 12)}`,
        excerpt: item.source?.quote || item.source?.field || quote || focusLabel[item.focus],
        beforeText: item.source?.previousProposal,
        taskId: item.sourceTaskId,
      },
    });
  }

  for (const row of sources.preferences?.current ?? []) {
    if (!row.value) continue;
    const prev = (sources.preferences?.history ?? []).find(h => h.topic === row.topic && h.value && h.value !== row.value);
    nodes.push({
      id: `preference:${row.topic}`,
      zone: "preference",
      label: `${topicLabel[row.topic]}：${clip(row.value, 18)}`,
      text: `${topicLabel[row.topic]}：${row.value}`,
      tags: [topicLabel[row.topic]],
      evidence: "explicit",
      writtenAt: row.recordedAt,
      recallCount: 0,
      pinned: pins.has(`preference:${row.topic}`),
      origin: {
        kind: "preference_log",
        title: `偏好账本 · ${topicLabel[row.topic]}`,
        locator: `生效于 ${row.effectiveAt.slice(0, 10)}`,
        excerpt: `当前确认${topicLabel[row.topic]}为「${row.value}」。`,
        beforeText: prev?.value ? `历史偏好：${prev.value}` : undefined,
      },
    });
  }

  for (const item of sources.skills ?? []) {
    const doc = item.document;
    const triggerText = doc?.trigger === "mock_interview" ? "模拟面试" : "岗位简历";
    const counter = doc?.counterexamples?.length ? `反例禁区：${doc.counterexamples.join("；")}` : "";
    nodes.push({
      id: `skill:${item.reference.id}`,
      zone: "skill",
      label: doc?.name ?? "写作技能",
      text: doc ? `${doc.description}\n${doc.instructions}` : "",
      tags: [triggerText, ...(doc?.projectId ? ["项目"] : [])],
      state: item.status === "archived" ? "withdrawn" : item.status === "candidate" ? "candidate" : undefined,
      evidence: item.status === "active" ? "explicit" : "inferred",
      source: item.sourceReference?.id,
      projectKey: doc?.projectId ?? item.scope?.resumeId,
      recallCount: 0,
      pinned: pins.has(`skill:${item.reference.id}`),
      origin: {
        kind: "skill_distill",
        title: `技能归纳 · ${doc?.name ?? "写作技能"}（${triggerText}）`,
        locator: item.sourceReferences?.length
          ? `由 ${item.sourceReferences.length} 条同类更正归纳 · 通过 ${(item.tests ?? []).filter(t => t.passed).length}/${(item.tests ?? []).length} 项回归校验`
          : item.source?.field
            ? `源字段 · ${clip(item.source.field, 36)}`
            : `技能组版本 v${item.groupRevision ?? 1}`,
        excerpt: item.source?.quote || [doc?.instructions, counter].filter(Boolean).join("\n") || doc?.description || "写作规则切片",
        beforeText: item.source?.previousProposal,
      },
    });
  }

  for (const item of sources.projects ?? []) {
    const projKey = item.scope?.projectKey;
    const wiki = projKey ? wikiByProject.get(projKey) : undefined;
    const matchedLib = libItems.find(lib =>
      item.source?.path && (lib.url.includes(item.source.path) || item.label.toLowerCase().includes(lib.label.toLowerCase())),
    ) ?? libItems[0];
    const lineSpan = item.source ? `${item.source.path}:L${item.source.startLine}–L${item.source.endLine}` : undefined;
    nodes.push({
      id: `project:${item.reference.id}`,
      zone: "project",
      label: clip(item.label, 28),
      text: item.highlight ?? item.label,
      tags: [...(item.drift ? ["来源已变化"] : []), "项目证据"],
      state: item.status === "revoked" ? "withdrawn" : undefined,
      evidence: "explicit",
      source: item.sourceTaskId,
      projectKey: projKey,
      writtenAt: item.updatedAt,
      recallCount: 0,
      pinned: pins.has(`project:${item.reference.id}`),
      origin: {
        kind: item.source ? "project_file" : matchedLib ? "source_doc" : "project_file",
        title: item.source ? `代码/文档取证 · ${item.source.path}` : wiki ? `项目知识页 · ${wiki.projectId}` : `项目记忆 · ${clip(item.label, 34)}`,
        locator: [
          lineSpan,
          item.sourceTaskId ? `任务 ${item.sourceTaskId.slice(0, 14)}…` : undefined,
          matchedLib ? `${matchedLib.provider} · ${matchedLib.label}` : undefined,
        ].filter(Boolean).join(" · ") || undefined,
        excerpt: item.source?.excerpt || (wiki ? clip(wiki.markdown, 320) : item.highlight ?? item.label),
        taskId: item.sourceTaskId.startsWith("ct_") ? item.sourceTaskId : undefined,
        filePath: lineSpan,
        url: matchedLib?.url,
      },
    });
  }

  for (const item of sources.review?.practice ?? []) {
    nodes.push({
      id: `practice:${item.id}`,
      zone: "practice",
      label: clip(item.gap, 28),
      text: `${item.gap}\n${item.assessment}`,
      tags: ["复测盲区"],
      state: item.state === "retested" || item.state === "resolved" ? "graduated" : undefined,
      evidence: "inferred",
      snoozedUntil: item.state === "snoozed" ? item.until : undefined,
      recallCount: 0,
      pinned: pins.has(`practice:${item.id}`),
      origin: {
        kind: "practice_gap",
        title: `模拟面试/练习盲区 · ${clip(item.gap, 32)}`,
        locator: item.state === "snoozed" && item.until ? `暂缓至 ${item.until.slice(0, 10)}` : `评估状态：${item.state ?? "open"}`,
        excerpt: `${item.gap}\n复盘记录：${item.assessment}`,
      },
    });
  }
  return nodes;
}

/** Links between memories that share a source task, a skill's origin, a project scope, or a tag. */
export function memoryEdges(nodes: readonly NetworkNode[]): MemoryEdge[] {
  const edges: MemoryEdge[] = [];
  const seen = new Set<string>();
  const add = (from: string, to: string, kind: MemoryEdge["kind"]) => {
    if (from === to) return;
    const key = from < to ? `${from}|${to}` : `${to}|${from}`;
    if (!seen.has(key)) {
      seen.add(key);
      edges.push({ from, to, kind });
    }
  };
  const group = (key: (node: NetworkNode) => string | undefined, kind: MemoryEdge["kind"]) => {
    const buckets = new Map<string, NetworkNode[]>();
    for (const node of nodes) {
      const k = key(node);
      if (k) (buckets.get(k) ?? buckets.set(k, []).get(k)!).push(node);
    }
    for (const bucket of buckets.values()) {
      for (let i = 1; i < bucket.length; i++) add(bucket[i - 1]!.id, bucket[i]!.id, kind);
    }
  };
  group(node => node.source, "source");
  const byReference = new Map<string, string[]>();
  for (const node of nodes) {
    const ref = node.id.slice(node.id.indexOf(":") + 1);
    const ids = byReference.get(ref) ?? [];
    ids.push(node.id);
    byReference.set(ref, ids);
  }
  for (const node of nodes) {
    if (node.zone !== "skill" || !node.source) continue;
    for (const id of byReference.get(node.source) ?? []) add(node.id, id, "source");
  }
  group(node => node.projectKey, "project");
  group(node => node.tags[0], "topic");
  return edges;
}

/** Human-readable explanation for why two memories are linked in the nebula graph. */
export function memoryEdgeReason(edge: MemoryEdge, a?: NetworkNode, b?: NetworkNode): string {
  if (edge.kind === "source") {
    if (a?.zone === "skill" || b?.zone === "skill") return "由同类更正约束归纳提炼";
    const src = a?.source ?? b?.source;
    return src ? `同源执行任务 ${src.slice(0, 12)}…` : "同源取证记录";
  }
  if (edge.kind === "project") {
    const proj = a?.projectKey ?? b?.projectKey;
    return proj ? `同一项目域 · ${clip(proj, 18)}` : "同一项目经历关联";
  }
  if (edge.kind === "scope") return "同一简历范围约束";
  const sharedTag = a?.tags.find(tag => b?.tags.includes(tag)) ?? a?.tags[0] ?? b?.tags[0];
  return sharedTag ? `共享主题「${sharedTag}」` : "语义主题关联";
}

type Positioned = NetworkNode & { x: number; y: number };
export type Placed = Positioned & { strength: number; retrievable: boolean };

// Bound main-thread work for dense graphs. Keep zones contiguous and adjacent
// items next to each other, including where a row wraps.
function densePositions(nodes: readonly NetworkNode[], size: { width: number; height: number }): Positioned[] {
  const columns = Math.max(1, Math.ceil(Math.sqrt(nodes.length * size.width / size.height)));
  const rows = Math.ceil(nodes.length / columns);
  const groups = new Map<MemoryZone, NetworkNode[]>();
  for (const node of nodes) {
    const group = groups.get(node.zone) ?? [];
    group.push(node);
    groups.set(node.zone, group);
  }
  return [...groups.values()].flat().map((node, index) => {
    const row = Math.floor(index / columns);
    const offset = index % columns;
    const col = row % 2 ? columns - offset - 1 : offset;
    return { ...node, x: (col + 0.5) * size.width / columns, y: (row + 0.5) * size.height / rows };
  });
}

/** Deterministic force layout: same memories, same picture. Zones pull towards their own anchor. */
export function memoryPositions(nodes: readonly NetworkNode[], edges: readonly MemoryEdge[], size = { width: 900, height: 640 }): Positioned[] {
  if (nodes.length > 96) return densePositions(nodes, size);
  const zones = [...new Set(nodes.map(node => node.zone))];
  const anchor = new Map<MemoryZone, { x: number; y: number }>(zones.map((zone, i) => {
    const angle = (i / Math.max(1, zones.length)) * Math.PI * 2 - Math.PI / 2;
    return [zone, { x: size.width / 2 + Math.cos(angle) * size.width * 0.22, y: size.height / 2 + Math.sin(angle) * size.height * 0.24 }];
  }));
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const state = nodes.map(node => {
    const home = anchor.get(node.zone)!;
    return { node, x: home.x + (random() - 0.5) * 90, y: home.y + (random() - 0.5) * 90, vx: 0, vy: 0 };
  });
  const index = new Map(state.map((item, i) => [item.node.id, i]));
  for (let step = 0; step < 220; step++) {
    const cool = 1 - step / 240;
    for (let i = 0; i < state.length; i++) {
      for (let j = i + 1; j < state.length; j++) {
        const a = state[i]!, b = state[j]!;
        let dx = a.x - b.x, dy = a.y - b.y;
        const d2 = Math.max(60, dx * dx + dy * dy);
        const force = 2400 / d2;
        const d = Math.sqrt(d2);
        dx /= d; dy /= d;
        a.vx += dx * force; a.vy += dy * force; b.vx -= dx * force; b.vy -= dy * force;
      }
    }
    for (const edge of edges) {
      const a = state[index.get(edge.from) ?? -1], b = state[index.get(edge.to) ?? -1];
      if (!a || !b) continue;
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.max(1, Math.hypot(dx, dy));
      const pull = (d - 70) * 0.012;
      a.vx += dx / d * pull; a.vy += dy / d * pull; b.vx -= dx / d * pull; b.vy -= dy / d * pull;
    }
    for (const item of state) {
      const home = anchor.get(item.node.zone)!;
      item.vx += (home.x - item.x) * 0.012; item.vy += (home.y - item.y) * 0.012;
      item.x += Math.max(-12, Math.min(12, item.vx)) * cool; item.y += Math.max(-12, Math.min(12, item.vy)) * cool;
      item.vx *= 0.82; item.vy *= 0.82;
    }
  }
  return state.map(({ node, x, y }) => ({ ...node, x, y }));
}

export function projectMemoryTime(positions: readonly Positioned[], at: Date | number): Placed[] {
  return positions.map(node => ({ ...node, strength: strengthAt(node, at), retrievable: takesPartInRetrieval(node, at) }));
}

export function layoutMemories(nodes: readonly NetworkNode[], edges: readonly MemoryEdge[], at: Date | number, size?: { width: number; height: number }): Placed[] {
  return projectMemoryTime(memoryPositions(nodes, edges, size), at);
}

/** Memories that would stop taking part in retrieval after `days` more days, and are not pinned. */
export function fadingBy(nodes: readonly MemoryNode[], now: number, days: number): MemoryNode[] {
  const later = now + days * 86_400_000;
  return nodes.filter(node => takesPartInRetrieval(node, now) && !takesPartInRetrieval(node, later) && !node.pinned);
}

export type Recall = { direct: MemoryNode[]; related: MemoryNode[]; read: number; total: number };

const tokens = (text: string) => {
  const out = new Set<string>();
  for (const word of text.toLowerCase().match(/[a-z0-9.#+]+/g) ?? []) if (word.length > 1) out.add(word);
  const han = text.match(/[\u4e00-\u9fff]/g) ?? [];
  for (let i = 0; i + 1 < han.length; i++) out.add(han[i]! + han[i + 1]!);
  return out;
};

/** Local recall: a clue matches directly by shared words, then pulls in linked neighbours. */
export function recallMemories(query: string, nodes: readonly MemoryNode[], edges: readonly MemoryEdge[], at: Date | number, limit = 5): Recall {
  const clue = tokens(query);
  if (!clue.size) return { direct: [], related: [], read: 0, total: nodes.length };
  const live = nodes.filter(node => takesPartInRetrieval(node, at));
  const scored = live.map(node => {
    const words = tokens(`${node.label} ${node.text} ${node.tags.join(" ")}`);
    let hits = 0;
    for (const word of clue) if (words.has(word)) hits++;
    return { node, score: hits * (0.6 + strengthAt(node, at) / 250) };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score);
  const direct = scored.slice(0, limit).map(item => item.node);
  const ids = new Set(direct.map(node => node.id));
  const byId = new Map(live.map(node => [node.id, node]));
  const related: MemoryNode[] = [];
  for (const edge of edges) {
    for (const [from, to] of [[edge.from, edge.to], [edge.to, edge.from]] as const) {
      if (related.length >= 3) break;
      const neighbour = byId.get(to);
      if (ids.has(from) && neighbour && !ids.has(to) && !related.includes(neighbour)) related.push(neighbour);
    }
  }
  return { direct, related, read: live.length, total: nodes.length };
}

/* ============================================================================
 * Memory Nebula V2: Zero-Dependency Local 4-Arm Recall + RRF Fusion + Grounding
 * Inspired by Nebula Memory (4-arm LEX/ACT/GRAPH/PROFILE + RRF k=60),
 * Knowledge-to-Source Grounding (连回原文), and MemSearch bounded prefix assembly.
 * ============================================================================ */

export type RecallArm = "lex" | "act" | "graph" | "profile";
export type RecallStrategy = "rrf" | "lexical" | "graph";

export const RRF_K = 60;

const ZONE_IMPORTANCE: Record<MemoryZone, number> = {
  correction: 1.0,
  preference: 0.88,
  project: 0.84,
  skill: 0.8,
  practice: 0.68,
};

const EDGE_WEIGHT: Record<MemoryEdge["kind"], number> = {
  source: 0.92,
  project: 0.85,
  scope: 0.78,
  topic: 0.68,
};

const STRATEGY_WEIGHTS: Record<RecallStrategy, Record<RecallArm, number>> = {
  rrf: { lex: 1.2, act: 0.85, graph: 1.0, profile: 0.9 },
  lexical: { lex: 1.6, act: 0.35, graph: 0.0, profile: 0.0 },
  graph: { lex: 1.05, act: 0.75, graph: 1.55, profile: 0.8 },
};

export interface NebulaRecallHit {
  readonly node: NetworkNode;
  readonly rank: number;
  readonly rrfScore: number;
  /** 0 = lexical seed, 1 = 1-hop neighbour, 2 = 2-hop neighbour, 3 = standing profile/correction guardrail */
  readonly hop: 0 | 1 | 2 | 3;
  readonly arms: readonly RecallArm[];
  /** Percentage contribution of each arm (sums to 100) for "为什么命中？" explainability */
  readonly contributions: Readonly<Record<RecallArm, number>>;
  readonly armRanks: Readonly<Partial<Record<RecallArm, number>>>;
  readonly matchedTerms: readonly string[];
  readonly viaNodeId?: string;
  readonly viaReason?: string;
}

export interface NebulaRecallResult {
  readonly query: string;
  readonly strategy: RecallStrategy;
  readonly hits: readonly NebulaRecallHit[];
  readonly armCounts: Readonly<Record<RecallArm, number>>;
  readonly scannedBodies: number;
  readonly totalNodes: number;
  readonly activeEdgeKeys: ReadonlySet<string>;
}

function edgeKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** Pure local 4-arm recall fused with Reciprocal Rank Fusion (1 / (60 + rank)). Zero LLM tokens, zero network calls. */
export function fourArmRecall(
  query: string,
  nodes: readonly NetworkNode[],
  edges: readonly MemoryEdge[],
  at: Date | number,
  options: { strategy?: RecallStrategy; limit?: number } = {},
): NebulaRecallResult {
  const strategy = options.strategy ?? "rrf";
  const limit = options.limit ?? 10;
  const trimmed = query.trim();
  const clue = tokens(trimmed);
  if (!clue.size) {
    return {
      query: trimmed,
      strategy,
      hits: [],
      armCounts: { lex: 0, act: 0, graph: 0, profile: 0 },
      scannedBodies: 0,
      totalNodes: nodes.length,
      activeEdgeKeys: new Set(),
    };
  }

  const live = nodes.filter(node => takesPartInRetrieval(node, at));
  const liveById = new Map(live.map(node => [node.id, node]));

  // Arm 1: LEX (Lexical token + phrase matching across label, text, tags, and source excerpt)
  const lexRaw = new Map<string, { score: number; matched: string[] }>();
  const lowerQuery = trimmed.toLowerCase();
  for (const node of live) {
    const corpus = `${node.label} ${node.text} ${node.tags.join(" ")} ${node.origin?.excerpt ?? ""} ${node.origin?.title ?? ""}`;
    const bag = tokens(corpus);
    const matched: string[] = [];
    for (const term of clue) {
      if (bag.has(term)) matched.push(term);
    }
    const exactBoost = lowerQuery.length >= 2 && corpus.toLowerCase().includes(lowerQuery) ? 1.5 : 0;
    if (matched.length > 0 || exactBoost > 0) {
      const labelBag = tokens(`${node.label} ${node.tags.join(" ")}`);
      const titleHits = matched.filter(term => labelBag.has(term)).length;
      lexRaw.set(node.id, {
        score: matched.length + titleHits * 0.45 + exactBoost,
        matched,
      });
    }
  }

  // Arm 3: GRAPH (1-hop & 2-hop spreading activation A(v) = Σ w * seed * γ^hop from lexical seeds)
  const adj = new Map<string, Array<{ to: string; edge: MemoryEdge }>>();
  for (const edge of edges) {
    if (!liveById.has(edge.from) || !liveById.has(edge.to)) continue;
    (adj.get(edge.from) ?? adj.set(edge.from, []).get(edge.from)!).push({ to: edge.to, edge });
    (adj.get(edge.to) ?? adj.set(edge.to, []).get(edge.to)!).push({ to: edge.from, edge });
  }

  const graphRaw = new Map<string, { score: number; hop: 1 | 2; viaId: string; reason: string; edgeKeys: string[] }>();
  const gamma = 0.65;
  if (strategy !== "lexical") {
    for (const [seedId, seedLex] of lexRaw) {
      const seedNode = liveById.get(seedId)!;
      for (const hop1 of adj.get(seedId) ?? []) {
        const target1 = liveById.get(hop1.to)!;
        const w1 = EDGE_WEIGHT[hop1.edge.kind];
        const s1 = seedLex.score * w1 * gamma;
        const reason1 = `1 跳 · 经「${clip(seedNode.label, 16)}」（${memoryEdgeReason(hop1.edge, seedNode, target1)}）`;
        const prev1 = graphRaw.get(hop1.to);
        if (!prev1 || s1 > prev1.score) {
          graphRaw.set(hop1.to, {
            score: (prev1?.score ?? 0) + s1,
            hop: 1,
            viaId: seedId,
            reason: reason1,
            edgeKeys: [edgeKey(seedId, hop1.to)],
          });
        }
        // 2-hop diffusion
        for (const hop2 of adj.get(hop1.to) ?? []) {
          if (hop2.to === seedId || lexRaw.has(hop2.to)) continue;
          const target2 = liveById.get(hop2.to)!;
          const w2 = EDGE_WEIGHT[hop2.edge.kind];
          const s2 = seedLex.score * w1 * w2 * gamma * gamma;
          const prev2 = graphRaw.get(hop2.to);
          if (!prev2) {
            graphRaw.set(hop2.to, {
              score: s2,
              hop: 2,
              viaId: hop1.to,
              reason: `2 跳 · 经「${clip(target1.label, 14)}」（${memoryEdgeReason(hop2.edge, target1, target2)}）`,
              edgeKeys: [edgeKey(seedId, hop1.to), edgeKey(hop1.to, hop2.to)],
            });
          }
        }
      }
    }
  }

  // Arm 4: PROFILE (Standing correction guardrails & active user preferences)
  const profileRaw = new Map<string, number>();
  if (strategy !== "lexical") {
    for (const node of live) {
      if (node.zone === "correction") {
        const lexBonus = (lexRaw.get(node.id)?.score ?? 0) * 0.4;
        const graphBonus = (graphRaw.get(node.id)?.score ?? 0) * 0.3;
        profileRaw.set(node.id, 1.0 + (node.pinned ? 0.25 : 0) + lexBonus + graphBonus);
      } else if (node.zone === "preference") {
        const lexBonus = (lexRaw.get(node.id)?.score ?? 0) * 0.4;
        profileRaw.set(node.id, 0.78 + (node.pinned ? 0.15 : 0) + lexBonus);
      } else if (node.pinned && (lexRaw.has(node.id) || graphRaw.has(node.id))) {
        profileRaw.set(node.id, 0.72);
      }
    }
  }

  // Arm 2: ACT (Activation & Ebbinghaus/FSRS retention dynamics over candidate pool)
  const candidateIds = new Set<string>([
    ...lexRaw.keys(),
    ...graphRaw.keys(),
    ...profileRaw.keys(),
  ]);
  const actRaw = new Map<string, number>();
  for (const id of candidateIds) {
    const node = liveById.get(id);
    if (!node) continue;
    const r = retention(node, at);
    const reinforcement = 1 + 0.12 * Math.min(5, node.recallCount);
    actRaw.set(id, r * ZONE_IMPORTANCE[node.zone] * reinforcement);
  }

  const rankMap = <T,>(entries: Iterable<[string, T]>, scoreOf: (v: T) => number): Map<string, number> => {
    const sorted = [...entries].sort((a, b) => scoreOf(b[1]) - scoreOf(a[1]) || a[0].localeCompare(b[0]));
    return new Map(sorted.map(([id], index) => [id, index + 1]));
  };

  const lexRanks = rankMap(lexRaw, v => v.score);
  const actRanks = rankMap(actRaw, v => v);
  const graphRanks = rankMap(graphRaw, v => v.score);
  const profileRanks = rankMap(profileRaw, v => v);

  const weights = STRATEGY_WEIGHTS[strategy];
  const activeEdges = new Set<string>();

  const fused = [...candidateIds].map(id => {
    const node = liveById.get(id)!;
    const armRanks: Partial<Record<RecallArm, number>> = {
      lex: lexRanks.get(id),
      act: actRanks.get(id),
      graph: graphRanks.get(id),
      profile: profileRanks.get(id),
    };
    const rawParts: Record<RecallArm, number> = {
      lex: armRanks.lex ? weights.lex / (RRF_K + armRanks.lex) : 0,
      act: armRanks.act ? weights.act / (RRF_K + armRanks.act) : 0,
      graph: armRanks.graph ? weights.graph / (RRF_K + armRanks.graph) : 0,
      profile: armRanks.profile ? weights.profile / (RRF_K + armRanks.profile) : 0,
    };
    const rrfScore = rawParts.lex + rawParts.act + rawParts.graph + rawParts.profile;
    const arms = (["lex", "act", "graph", "profile"] as const).filter(arm => rawParts[arm] > 0);
    const sum = rrfScore || 1;
    const pctLex = Math.round((rawParts.lex / sum) * 100);
    const pctAct = Math.round((rawParts.act / sum) * 100);
    const pctGraph = Math.round((rawParts.graph / sum) * 100);
    const pctProfile = Math.max(0, 100 - pctLex - pctAct - pctGraph);
    const graphInfo = graphRaw.get(id);
    const hop: 0 | 1 | 2 | 3 = lexRaw.has(id) ? 0 : graphInfo ? graphInfo.hop : 3;
    return {
      node,
      rrfScore,
      hop,
      arms,
      contributions: { lex: pctLex, act: pctAct, graph: pctGraph, profile: pctProfile },
      armRanks,
      matchedTerms: lexRaw.get(id)?.matched ?? [],
      viaNodeId: !lexRaw.has(id) ? graphInfo?.viaId : undefined,
      viaReason: !lexRaw.has(id)
        ? graphInfo?.reason ?? (node.zone === "correction" ? "常驻更正铁律（防幻觉护栏）" : "常驻职业画像偏好")
        : graphInfo
          ? `直接命中 + 图共振（${graphInfo.reason}）`
          : undefined,
      edgeKeys: graphInfo?.edgeKeys ?? [],
    };
  })
    .filter(item => item.rrfScore > 0)
    .sort((a, b) => b.rrfScore - a.rrfScore || a.hop - b.hop || a.node.id.localeCompare(b.node.id));

  const top = fused.slice(0, limit).map((item, idx): NebulaRecallHit => {
    for (const k of item.edgeKeys) activeEdges.add(k);
    return {
      node: item.node,
      rank: idx + 1,
      rrfScore: Number(item.rrfScore.toFixed(5)),
      hop: item.hop,
      arms: item.arms,
      contributions: item.contributions,
      armRanks: item.armRanks,
      matchedTerms: item.matchedTerms,
      viaNodeId: item.viaNodeId,
      viaReason: item.viaReason,
    };
  });

  // Also light direct edges between top recalled nodes
  const topIds = new Set(top.map(h => h.node.id));
  for (const edge of edges) {
    if (topIds.has(edge.from) && topIds.has(edge.to)) {
      activeEdges.add(edgeKey(edge.from, edge.to));
    }
  }

  return {
    query: trimmed,
    strategy,
    hits: top,
    armCounts: {
      lex: lexRaw.size,
      act: actRaw.size,
      graph: strategy === "lexical" ? 0 : graphRaw.size,
      profile: strategy === "lexical" ? 0 : profileRaw.size,
    },
    scannedBodies: live.length,
    totalNodes: nodes.length,
    activeEdgeKeys: activeEdges,
  };
}

/** Highlight matched clue terms inside an original source passage without HTML injection. */
export function highlightExcerpt(
  text: string,
  terms: readonly string[],
): Array<{ text: string; hit: boolean }> {
  if (!text) return [];
  const clean = [...new Set(terms.map(t => t.trim()).filter(t => t.length >= 2))].sort((a, b) => b.length - a.length);
  if (!clean.length) return [{ text, hit: false }];
  const escaped = clean.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const regex = new RegExp(`(${escaped.join("|")})`, "gi");
  const out: Array<{ text: string; hit: boolean }> = [];
  let last = 0;
  for (const match of text.matchAll(regex)) {
    const start = match.index ?? 0;
    if (start > last) out.push({ text: text.slice(last, start), hit: false });
    out.push({ text: match[0], hit: true });
    last = start + match[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out.length ? out : [{ text, hit: false }];
}

const ZONE_PREFIX_TAG: Record<MemoryZone, string> = {
  correction: "更正铁律",
  preference: "求职画像",
  project: "项目证据",
  skill: "写作技能",
  practice: "盲区提示",
};

export interface MemoryPrefixAssembly {
  readonly included: ReadonlyArray<{ hit: NebulaRecallHit; bytes: number; line: string }>;
  readonly overflowed: ReadonlyArray<{ hit: NebulaRecallHit; bytes: number }>;
  readonly usedBytes: number;
  readonly budgetBytes: number;
  readonly utilizationPct: number;
  readonly rawCorpusBytes: number;
  readonly previewText: string;
}

const utf8Encoder = new TextEncoder();
const byteLength = (text: string) => utf8Encoder.encode(text).byteLength;

/** Bounded 5,000 B pre-turn working-memory prefix assembler (MemSearch / Host working-context budget). */
export function assembleMemoryPrefix(
  hits: readonly NebulaRecallHit[],
  allNodes: readonly NetworkNode[] = [],
  budgetBytes = 5000,
): MemoryPrefixAssembly {
  const header = "# [BetterMe Memory Nebula · 本轮召回前缀 (上限 5,000 B)]\n";
  let usedBytes = hits.length ? byteLength(header) : 0;
  const included: Array<{ hit: NebulaRecallHit; bytes: number; line: string }> = [];
  const overflowed: Array<{ hit: NebulaRecallHit; bytes: number }> = [];

  for (const hit of hits) {
    const srcTag = hit.node.origin?.filePath
      ? ` [源:${hit.node.origin.filePath}]`
      : hit.node.source
        ? ` [源:${hit.node.source.slice(0, 12)}]`
        : "";
    const line = `- [${ZONE_PREFIX_TAG[hit.node.zone]}|强度${strengthAt(hit.node, Date.now())}%] ${clip(hit.node.text || hit.node.label, 140)}${srcTag}\n`;
    const bytes = byteLength(line);
    if (usedBytes + bytes <= budgetBytes) {
      included.push({ hit, bytes, line });
      usedBytes += bytes;
    } else {
      overflowed.push({ hit, bytes });
    }
  }

  const rawCorpusBytes = allNodes.reduce(
    (sum, n) => sum + byteLength(`${n.label}\n${n.text}\n${n.origin?.excerpt ?? ""}\n`),
    0,
  );
  const previewText = included.length ? header + included.map(i => i.line).join("") : "";
  return {
    included,
    overflowed,
    usedBytes: included.length ? usedBytes : 0,
    budgetBytes,
    utilizationPct: Math.min(100, Math.round(((included.length ? usedBytes : 0) / Math.max(1, budgetBytes)) * 100)),
    rawCorpusBytes,
    previewText,
  };
}

export interface MemoryHealthReport {
  readonly score: number;
  readonly total: number;
  readonly retrievable: number;
  readonly grounded: number;
  readonly pinned: number;
  readonly fading30d: number;
  readonly dormant: number;
  readonly isolated: number;
  readonly drifted: number;
  readonly conflictCount: number;
  readonly advisories: readonly string[];
}

/** Zero-Token local diagnostic audit of the memory graph's connectivity, source grounding, and decay health. */
export function memoryHealthReport(
  nodes: readonly NetworkNode[],
  edges: readonly MemoryEdge[],
  at: Date | number,
  review?: MemoryReviewView,
): MemoryHealthReport {
  const nowMs = typeof at === "number" ? at : at.getTime();
  const total = nodes.length;
  if (!total) {
    return {
      score: 100,
      total: 0,
      retrievable: 0,
      grounded: 0,
      pinned: 0,
      fading30d: 0,
      dormant: 0,
      isolated: 0,
      drifted: 0,
      conflictCount: 0,
      advisories: ["当前尚无长期记忆节点，在伴写改稿、驳回候选或确认项目取证后会自动沉淀。"],
    };
  }
  const connected = new Set<string>();
  for (const e of edges) {
    connected.add(e.from);
    connected.add(e.to);
  }
  const retrievable = nodes.filter(n => takesPartInRetrieval(n, nowMs)).length;
  const grounded = nodes.filter(n => Boolean(n.origin?.excerpt)).length;
  const pinned = nodes.filter(n => n.pinned || n.zone === "correction").length;
  const fading30d = fadingBy(nodes, nowMs, 30).length;
  const dormant = nodes.filter(n => stateAt(n, nowMs) === "dormant").length;
  const isolated = nodes.filter(n => !connected.has(n.id)).length;
  const drifted = nodes.filter(n => n.tags.includes("来源已变化")).length;
  const conflictCount = review?.suggestions?.length ?? 0;

  let penalty = 0;
  penalty += Math.min(24, conflictCount * 8);
  penalty += Math.min(18, drifted * 9);
  penalty += total > 2 ? Math.round((isolated / total) * 16) : 0;
  penalty += Math.round((fading30d / total) * 15);
  const score = Math.max(40, Math.min(100, 100 - penalty));

  const advisories: string[] = [];
  if (conflictCount > 0) advisories.push(`检测到 ${conflictCount} 项潜在重复或口径冲突建议，可在右侧「BetterMe Agent → 记忆」维护面板核对。`);
  if (drifted > 0) advisories.push(`${drifted} 条项目记忆对应的源代码/文档已发生变更（来源漂移），建议重新对齐原文。`);
  if (fading30d > 0) advisories.push(`未来 30 天内有 ${fading30d} 条记忆将跌破检索阈值（25%），重要条目可点击「固定」永驻。`);
  if (isolated > 0 && total > 2) advisories.push(`${isolated} 个孤立节点尚未与其他任务或主题形成图边，图扩散臂（GRAPH）不会跨跳唤醒它们。`);
  if (!advisories.length) advisories.push("星云连通度、原文溯源覆盖率与激活强度均处于健康区间（0 Token 本地审计通过）。");

  return {
    score,
    total,
    retrievable,
    grounded,
    pinned,
    fading30d,
    dormant,
    isolated,
    drifted,
    conflictCount,
    advisories,
  };
}

/** Read-only sandbox dataset demonstrating 4-arm RRF recall & source grounding when the user opts to preview. */
export function buildDemoMemorySources(nowMs = Date.now()): MemorySources {
  const iso = (daysAgo: number) => new Date(nowMs - daysAgo * 86_400_000).toISOString();
  const h = (ch: string) => ch.repeat(64);
  return {
    corrections: [
      {
        reference: { id: "demo_corr_agv_metric", revision: 2 },
        sourceTaskId: "ct_8a1f4c29e0b34d7195a2c6184f01b7e2",
        evidenceId: "ev_agv_bench_200",
        origin: "edit",
        activation: "direct",
        focus: "metric",
        status: "active",
        updatedAt: iso(3),
        source: {
          field: "项目经历 · AGV 集群调度引擎 · 核心指标",
          quote: "200 台 AGV 规模的数字来自离线仿真压测环境，现场实车联调规模为 38 台，简历不可混写为生产实车 200 台。",
          previousProposal: "主导生产环境 200 台 AGV 实时调度上线，峰值吞吐提升 45%。",
        },
      },
      {
        reference: { id: "demo_corr_ownership", revision: 1 },
        sourceTaskId: "ct_8a1f4c29e0b34d7195a2c6184f01b7e2",
        evidenceId: "ev_agv_deadlock_role",
        origin: "reject",
        activation: "direct",
        focus: "ownership",
        status: "active",
        updatedAt: iso(5),
        source: {
          field: "项目经历 · 死锁恢复子系统 · 本人职责边界",
          quote: "本人独立负责时间窗冲突检测与回滚状态机（C# / Orleans）；底层 PLC 急停固件由硬件组同事完成。",
          previousProposal: "独立完成从底层 PLC 急停固件到上层调度算法的全栈死锁恢复系统。",
        },
      },
      {
        reference: { id: "demo_corr_env", revision: 1 },
        sourceTaskId: "ct_3d92b71c6e404f88a12d9c3075b4e119",
        evidenceId: "ev_dotnet_aot",
        origin: "answer",
        activation: "reviewed",
        focus: "environment",
        status: "active",
        updatedAt: iso(9),
        source: {
          field: "技术栈 · .NET 8 Native AOT 网关改造",
          quote: "仅边缘采集网关启用了 Native AOT 编译以压缩冷启动至 90ms，中心调度服务仍运行于标准 CoreCLR JIT。",
        },
      },
    ],
    preferences: {
      revision: 3,
      effectiveAt: iso(2),
      knownAt: iso(2),
      current: [
        { topic: "role", value: "高级 C# / .NET 后端架构与工业智能调度工程师", effectiveAt: iso(2), recordedAt: iso(2) },
        { topic: "cities", value: "上海 / 苏州（可接受混合办公）", effectiveAt: iso(6), recordedAt: iso(6) },
        { topic: "work_mode", value: "核心架构自研团队 · 重视工程可观测性与确定性测试", effectiveAt: iso(12), recordedAt: iso(12) },
      ],
      history: [
        { topic: "cities", value: "上海", effectiveAt: iso(45), recordedAt: iso(45) },
      ],
    },
    projects: [
      {
        reference: { id: "demo_proj_recovery", revision: 3 },
        scope: { workspaceKey: "demo:resume:agv", projectKey: "agv-scheduler" },
        label: "AGV 死锁检测与人工接管一致性恢复状态机",
        highlight: "基于 Orleans Grain 事务日志实现车辆离线接管后的幂等对账，P99 恢复耗时 < 1.4s。",
        sourceTaskId: "ct_8a1f4c29e0b34d7195a2c6184f01b7e2",
        status: "active",
        updatedAt: iso(4),
        source: {
          path: "src/Scheduler.Grains/DeadlockRecoveryGrain.cs",
          startLine: 64,
          endLine: 112,
          hash: h("a"),
          excerpt: "public async Task<RecoveryReceipt> ReconcileAfterManualTakeoverAsync(VehicleLease lease, CancellationToken ct) {\n  // 核对人工接管期间的物理位姿版本号，拒绝过期路径分片回写\n  await _ledger.AppendCheckpointAsync(lease.Epoch, lease.LastConfirmedNodeId, ct);\n  return RecoveryReceipt.Consistent(lease.VehicleId, elapsedMs: _clock.ElapsedMs);\n}",
        },
      },
      {
        reference: { id: "demo_proj_replay", revision: 2 },
        scope: { workspaceKey: "demo:resume:agv", projectKey: "agv-scheduler" },
        label: "确定性仿真压测回放器（200 车并发时间轴）",
        highlight: "支持按任意事件序号分叉重放死锁现场，拦截 11 类跨分区锁升级竞态。",
        sourceTaskId: "ct_8a1f4c29e0b34d7195a2c6184f01b7e2",
        status: "active",
        updatedAt: iso(18),
        source: {
          path: "tests/Simulation.Replay/DeterministicTimelineRunner.cs",
          startLine: 28,
          endLine: 59,
          hash: h("b"),
          excerpt: "// 固定随机种子与虚拟时钟步进，200 台虚拟 AGV 压测下可 100% 复现跨走廊互锁\nvar verdict = await runner.StepUntilQuiescentAsync(fleetSize: 200, seed: 202612);",
        },
      },
      {
        reference: { id: "demo_proj_gateway", revision: 1 },
        scope: { workspaceKey: "demo:resume:agv", projectKey: "edge-gateway" },
        label: "边缘遥测网关 Native AOT 零反射序列化改造",
        highlight: "消除反射 JSON 序列化与动态库膨胀，容器镜像由 210MB 降至 38MB，冷启动 90ms。",
        drift: true,
        sourceTaskId: "ct_3d92b71c6e404f88a12d9c3075b4e119",
        status: "active",
        updatedAt: iso(42),
        source: {
          path: "src/Edge.Gateway/TelemetryJsonContext.cs",
          startLine: 11,
          endLine: 34,
          hash: h("c"),
          excerpt: "[JsonSerializable(typeof(AgvHeartbeatFrame))]\n[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]\ninternal partial class TelemetryJsonContext : JsonSerializerContext { }",
        },
      },
    ],
    skills: [
      {
        reference: { id: "demo_skill_metrics", revision: 2 },
        group: h("d"),
        groupRevision: 2,
        sourceReference: { id: "demo_corr_agv_metric", revision: 2 },
        status: "active",
        document: {
          name: "仿真与实车指标双口径分列规范",
          description: "涉及工业调度吞吐或并发规模时，强制区分仿真压测规模与现场实车规模。",
          trigger: "resume_tailor",
          locale: "zh",
          projectId: "agv-scheduler",
          instructions: "先写生产现场实车已验证规模与稳定性指标，再补充离线仿真极限压测容量，严禁合并虚增。",
          counterexamples: ["将实验室 200 台虚拟压测直接写成生产现场管理 200 台设备"],
          examples: ["现场 38 台 AGV 连续稳定运行，离线确定性仿真通过 200 台并发死锁压测"],
        },
        source: {
          field: "项目经历 · AGV 集群调度引擎 · 核心指标",
          quote: "200 台 AGV 规模的数字来自离线仿真压测环境，现场实车联调规模为 38 台。",
        },
        tests: [
          { name: "区分仿真与实车口径", passed: true },
          { name: "保留真实 P99 耗时证据", passed: true },
        ],
      },
      {
        reference: { id: "demo_skill_interview", revision: 1 },
        group: h("e"),
        groupRevision: 1,
        sourceReference: { id: "demo_corr_ownership", revision: 1 },
        status: "active",
        document: {
          name: "分布式状态机面试追问三段式回答",
          description: "回答死锁恢复与一致性追问时，先界定本人负责的软件边界，再讲故障时间线与对账回执。",
          trigger: "mock_interview",
          locale: "zh",
          projectId: "agv-scheduler",
          instructions: "明确区分 Orleans 调度状态机与硬件 PLC 急停层，重点展开 Epoch 版本号如何拦截脏写。",
          counterexamples: ["模糊认领硬件底层固件改造"],
        },
        tests: [{ name: "职责边界清晰", passed: true }],
      },
    ],
    review: {
      revision: 1,
      status: "ready",
      suggestions: [],
      practice: [
        {
          id: "demo_prac_epoch",
          gap: "Orleans Grain 失活期间人工移动车辆后的位姿围栏幂等校验细节",
          assessment: "需在 90 秒内讲清 Epoch 递增与物理扫码点重同步的先后顺序，避免只谈笼统事务。",
          state: "open",
        },
        {
          id: "demo_prac_aot",
          gap: "Native AOT 下 gRPC / OpenTelemetry 动态插桩的裁剪兼容边界",
          assessment: "补充说明为何仅边缘网关上 AOT、中心服务保留 CoreCLR JIT 的收益权衡。",
          state: "open",
        },
      ],
    },
  };
}

export { strengthAt };
