import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Box,
  Brain,
  Check,
  Copy,
  FileCode2,
  GitBranch,
  Layers,
  Link2,
  Lock,
  Pin,
  PinOff,
  RotateCcw,
  Search,
  Sparkles,
  Stethoscope,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { MEMORY_ZONES, type AccountSourceLibraryItem, type MemoryZone } from "@better-me/agent-contracts";
import { useUiPreferences } from "../../lib/ui-preferences";
import { safeHref } from "../../lib/safe-href";
import { defaultCareerTaskClient, type CareerTaskClient } from "../../services/career-task-client";
import { sourcesClient } from "../../services/sources-client";
import { captureDocumentStorage } from "../../lib/private-storage";
import { inspectAgent } from "../agent-runs/RunLauncher";
import {
  assembleMemoryPrefix,
  buildDemoMemorySources,
  fadingBy,
  fourArmRecall,
  highlightExcerpt,
  memoryEdgeReason,
  memoryEdges,
  memoryHealthReport,
  memoryNodes,
  memoryPositions,
  projectMemoryTime,
  stateAt,
  type MemorySources,
  type NebulaRecallHit,
  type Placed,
  type RecallArm,
  type RecallStrategy,
} from "./memory-model";
import "./memory-network.css";

const PIN_KEY = "bm.memoryPins";
const WIDTH = 920;
const HEIGHT = 560;
const steps = [0, 30, 180, 365] as const;

function readPins(storage: Storage): Set<string> {
  try {
    const saved: unknown = JSON.parse(storage.getItem(PIN_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter(id => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

interface SourceAnchor {
  readonly key: string;
  readonly label: string;
  readonly sub: string;
  readonly kind: string;
  readonly nodeIds: readonly string[];
  readonly x: number;
  readonly y: number;
  readonly taskId?: string;
  readonly url?: string;
}

function buildSourceAnchors(nodes: readonly Placed[]): SourceAnchor[] {
  const groups = new Map<string, { label: string; sub: string; kind: string; nodeIds: string[]; taskId?: string; url?: string }>();
  for (const node of nodes) {
    const orig = node.origin;
    if (!orig) continue;
    const key = orig.filePath
      ? `file:${orig.filePath}`
      : orig.taskId
        ? `task:${orig.taskId}`
        : orig.url
          ? `url:${orig.url}`
          : `origin:${orig.kind}:${node.zone}`;
    const existing = groups.get(key);
    if (existing) {
      existing.nodeIds.push(node.id);
    } else {
      const shortFile = orig.filePath ? orig.filePath.split("/").slice(-1)[0] ?? orig.filePath : undefined;
      const label = shortFile
        ? shortFile
        : orig.taskId
          ? `任务 ${orig.taskId.slice(0, 10)}…`
          : orig.title.slice(0, 18);
      const sub = orig.kind === "project_file"
        ? "代码/文档原文"
        : orig.kind === "correction_source"
          ? "改稿/驳回出处"
          : orig.kind === "skill_distill"
            ? "更正归纳来源"
            : orig.kind === "preference_log"
              ? "偏好确认账本"
              : "练习复盘记录";
      groups.set(key, {
        label,
        sub,
        kind: orig.kind,
        nodeIds: [node.id],
        taskId: orig.taskId,
        url: orig.url,
      });
    }
  }
  const entries = [...groups.entries()].slice(0, 10);
  const leftCount = Math.ceil(entries.length / 2);
  const rightCount = entries.length - leftCount;
  return entries.map(([key, item], index) => {
    const isLeft = index < leftCount;
    const slot = isLeft ? index : index - leftCount;
    const totalSlots = Math.max(1, isLeft ? leftCount : rightCount);
    const spanY = Math.min(380, totalSlots * 74);
    const startY = HEIGHT / 2 - spanY / 2 + (totalSlots === 1 ? 0 : (slot / (totalSlots - 1)) * spanY);
    const curveOffset = Math.sin(((slot + 0.5) / totalSlots) * Math.PI) * 26;
    return {
      key,
      label: item.label,
      sub: item.sub,
      kind: item.kind,
      nodeIds: item.nodeIds,
      x: isLeft ? 88 + curveOffset : WIDTH - 88 - curveOffset,
      y: Number.isFinite(startY) ? startY : HEIGHT / 2,
      taskId: item.taskId,
      url: item.url,
    };
  });
}

function edgePairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function shortCanvasLabel(label: string): string {
  const stripped = label.replace(/^(环境限定|分工限定|指标口径)\s*·\s*/, "").trim();
  return stripped.length > 14 ? `${stripped.slice(0, 13)}…` : stripped;
}

export function MemoryNetworkPage({
  client = defaultCareerTaskClient,
  workspaceKey = "default",
  standalone = false,
  onClose,
}: {
  workspaceKey?: string;
  standalone?: boolean;
  client?: CareerTaskClient;
  onClose: () => void;
}) {
  const { t } = useUiPreferences();
  const [sources, setSources] = useState<MemorySources>();
  const [library, setLibrary] = useState<AccountSourceLibraryItem[]>([]);
  const [failed, setFailed] = useState(false);
  const [sandbox, setSandbox] = useState(false);
  const [pinStorage] = useState(() => captureDocumentStorage(workspaceKey));
  const [pins, setPins] = useState(() => readPins(pinStorage));
  const [days, setDays] = useState<number>(0);
  const [zone, setZone] = useState<MemoryZone>();
  const [selected, setSelected] = useState<string>();
  const [selectedAnchor, setSelectedAnchor] = useState<string>();
  const [strategy, setStrategy] = useState<RecallStrategy>("rrf");
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");
  const [healthOpen, setHealthOpen] = useState(false);
  const [prefixExpanded, setPrefixExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | undefined>(undefined);
  const root = useRef<HTMLDivElement | HTMLDialogElement | null>(null);
  const bindSurface = useCallback((node: HTMLDivElement | HTMLDialogElement | null) => { root.current = node; }, []);
  const Surface = standalone ? "dialog" : "div";
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [corrections, skills, projects, preferences, review] = await Promise.allSettled([
        client.listCorrections?.() ?? Promise.resolve([]),
        client.memorySkill?.() ?? Promise.resolve([]),
        client.projectMemory?.() ?? Promise.resolve([]),
        client.memoryPreferences?.({ action: "read" }) ?? Promise.resolve(undefined),
        client.memoryReview?.({ action: "read" }) ?? Promise.resolve(undefined),
      ]);
      if (!alive) return;
      const ok = <T,>(result: PromiseSettledResult<T>) => (result.status === "fulfilled" ? result.value : undefined);
      setSources({
        corrections: ok(corrections) ?? [],
        skills: ok(skills) ?? [],
        projects: ok(projects) ?? [],
        preferences: ok(preferences),
        review: ok(review),
      });
      setFailed([corrections, skills, projects, preferences, review].every(result => result.status === "rejected"));
    })();
    void sourcesClient
      .listLibrary()
      .then(items => {
        if (alive && items.length) setLibrary(items);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client]);

  useLayoutEffect(() => {
    const surface = root.current;
    if (!surface) return;
    if ("showModal" in surface) {
      surface.showModal();
      return () => surface.close();
    }
    surface.focus({ preventScroll: true });
  }, []);

  const activeSources = useMemo<MemorySources | undefined>(() => {
    if (sandbox) return buildDemoMemorySources(now);
    if (!sources) return undefined;
    return library.length ? { ...sources, library } : sources;
  }, [sandbox, sources, library, now]);

  const nodes = useMemo(() => memoryNodes(activeSources ?? {}, pins), [activeSources, pins]);
  const edges = useMemo(() => memoryEdges(nodes), [nodes]);
  const at = now + days * 86_400_000;
  const positions = useMemo(() => memoryPositions(nodes, edges, { width: WIDTH - 200, height: HEIGHT - 40 }).map(n => ({ ...n, x: n.x + 100, y: n.y + 20 })), [nodes, edges]);
  const placed = useMemo(() => projectMemoryTime(positions, at), [positions, at]);

  useEffect(() => {
    const next = nodes.reduce((earliest, node) => {
      const until = Date.parse(node.snoozedUntil ?? "");
      return until > now ? Math.min(earliest, until) : earliest;
    }, Infinity);
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, Math.max(1, next - Date.now())));
    return () => window.clearTimeout(timer);
  }, [nodes, now]);

  const byId = useMemo(() => new Map(placed.map(node => [node.id, node])), [placed]);
  const sourceAnchors = useMemo(() => buildSourceAnchors(placed), [placed]);
  const anchorByNodeId = useMemo(() => {
    const map = new Map<string, SourceAnchor>();
    for (const anchor of sourceAnchors) {
      for (const id of anchor.nodeIds) map.set(id, anchor);
    }
    return map;
  }, [sourceAnchors]);

  const nebulaRecall = useMemo(
    () => (asked ? fourArmRecall(asked, nodes, edges, at, { strategy, limit: 10 }) : undefined),
    [asked, nodes, edges, at, strategy],
  );

  const hitById = useMemo(() => new Map((nebulaRecall?.hits ?? []).map(h => [h.node.id, h])), [nebulaRecall]);
  const lit = useMemo(() => {
    if (selectedAnchor) {
      const anchor = sourceAnchors.find(a => a.key === selectedAnchor);
      return new Set(anchor?.nodeIds ?? []);
    }
    return new Set((nebulaRecall?.hits ?? []).map(h => h.node.id));
  }, [nebulaRecall, selectedAnchor, sourceAnchors]);

  const assemblyHits = useMemo<readonly NebulaRecallHit[]>(() => {
    if (nebulaRecall?.hits.length) return nebulaRecall.hits;
    // When idle without an active query, preview standing active guardrails & top memories in the prefix bar
    return placed
      .filter(n => n.retrievable)
      .slice(0, 5)
      .map((node, index) => ({
        node,
        rank: index + 1,
        rrfScore: Number((1 / (60 + index + 1)).toFixed(4)),
        hop: node.zone === "correction" || node.zone === "preference" ? 3 : 0,
        arms: node.zone === "correction" || node.zone === "preference" ? (["profile", "act"] as const) : (["act"] as const),
        contributions: node.zone === "correction" || node.zone === "preference"
          ? { lex: 0, act: 45, graph: 0, profile: 55 }
          : { lex: 0, act: 100, graph: 0, profile: 0 },
        armRanks: { act: index + 1 },
        matchedTerms: [],
      }));
  }, [nebulaRecall, placed]);

  const assembly = useMemo(() => assembleMemoryPrefix(assemblyHits, nodes, 5000), [assemblyHits, nodes]);
  const health = useMemo(() => memoryHealthReport(nodes, edges, at, activeSources?.review), [nodes, edges, at, activeSources]);
  const fading = useMemo(() => fadingBy(nodes, now, days), [nodes, now, days]);
  const active = selected ? byId.get(selected) : undefined;
  const activeHit = selected ? hitById.get(selected) : undefined;

  const activeNeighbours = useMemo(() => {
    if (!active) return [];
    const list: Array<{ node: Placed; reason: string; kind: string }> = [];
    for (const edge of edges) {
      const otherId = edge.from === active.id ? edge.to : edge.to === active.id ? edge.from : undefined;
      if (!otherId) continue;
      const other = byId.get(otherId);
      if (other) list.push({ node: other, reason: memoryEdgeReason(edge, active, other), kind: edge.kind });
    }
    return list;
  }, [active, edges, byId]);

  const quickClues = useMemo(() => {
    if (sandbox) {
      return ["死锁 状态机", "200台 仿真 实车", "Native AOT 边缘网关"];
    }
    const candidates: string[] = [];
    for (const node of nodes) {
      const clean = node.label.replace(/[：:·]/g, " ").trim().slice(0, 14);
      if (clean.length >= 2 && !candidates.includes(clean)) candidates.push(clean);
      if (candidates.length >= 3) break;
    }
    return candidates;
  }, [sandbox, nodes]);

  const names: Record<MemoryZone, string> = {
    correction: t("更正约束", "Corrections"),
    preference: t("求职偏好", "Preferences"),
    skill: t("写作技能", "Skills"),
    project: t("项目证据", "Projects"),
    practice: t("练习线索", "Practice"),
  };
  const armLabels: Record<RecallArm, { code: string; zh: string; desc: string }> = {
    lex: { code: "LEX", zh: t("词法匹配", "Lexical"), desc: t("标题 · 正文 · 原文摘录词元", "Title, body & source tokens") },
    act: { code: "ACT", zh: t("激活衰减", "Activation"), desc: t("R = exp(-Δt/S) × 区重要度", "Retention × zone weight") },
    graph: { code: "GRAPH", zh: t("图扩散", "Spreading"), desc: t("1–2 跳同源/项目/主题边", "1–2 hop edge diffusion") },
    profile: { code: "PROFILE", zh: t("画像铁律", "Profile"), desc: t("常驻更正护栏与求职偏好", "Corrections & preferences") },
  };
  const counts = (key: MemoryZone) => nodes.filter(node => node.zone === key).length;
  const stateNames = {
    snoozed: t("已暂缓", "Snoozed"),
    active: t("生效中", "Active"),
    fading: t("正在淡出", "Fading"),
    dormant: t("休眠不检索", "Dormant"),
    candidate: t("待启用", "Candidate"),
    withdrawn: t("已撤回", "Withdrawn"),
    graduated: t("已毕业", "Graduated"),
  };

  const hopCounts = useMemo(() => {
    const out = { 0: 0, 1: 0, 2: 0, 3: 0 };
    for (const h of nebulaRecall?.hits ?? []) out[h.hop]++;
    return out;
  }, [nebulaRecall]);
  const dormantCount = useMemo(() => placed.filter(n => !n.retrievable).length, [placed]);
  const uniqueTasksCount = useMemo(() => new Set(nodes.map(n => n.origin?.taskId ?? n.source).filter(Boolean)).size, [nodes]);
  const explicitCount = useMemo(() => nodes.filter(n => n.evidence === "explicit").length, [nodes]);

  const togglePin = useCallback((id: string) => {
    setPins(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        pinStorage.setItem(PIN_KEY, JSON.stringify([...next]));
      } catch {
        /* A pin that cannot persist still works for this session. */
      }
      return next;
    });
  }, [pinStorage]);

  const enterSandbox = () => {
    setSandbox(true);
    setZone(undefined);
    setSelected(undefined);
    setSelectedAnchor(undefined);
    const defaultClue = "死锁 状态机";
    setQuery(defaultClue);
    setAsked(defaultClue);
  };

  const exitSandbox = () => {
    setSandbox(false);
    setSelected(undefined);
    setSelectedAnchor(undefined);
    setQuery("");
    setAsked("");
  };

  const runClue = (clue: string) => {
    const clean = clue.trim();
    setQuery(clean);
    setAsked(clean);
    setSelectedAnchor(undefined);
    setSelected(undefined);
  };

  const copyPrefix = async () => {
    if (!assembly.previewText) return;
    try {
      await navigator.clipboard?.writeText(assembly.previewText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* Clipboard unavailable in headless contexts */
    }
  };

  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if ((event.target as Element).closest("[data-node],[data-anchor]")) return;
    drag.current = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const start = drag.current;
    if (!start) return;
    setView(value => ({
      ...value,
      x: start.vx + (event.clientX - start.x) / value.k,
      y: start.vy + (event.clientY - start.y) / value.k,
    }));
  };
  const zoom = (factor: number) => setView(value => ({ ...value, k: Math.max(0.55, Math.min(2.6, value.k * factor)) }));

  const draw = (node: Placed) => {
    const dormant = !node.retrievable;
    const hit = hitById.get(node.id);
    const isSelected = selected === node.id;
    const isLit = lit.has(node.id);
    const radius = 7.5 + Math.min(8, node.recallCount * 2) + (hit?.hop === 0 ? 2 : 0);
    const dim = (Boolean(nebulaRecall) || Boolean(selectedAnchor)) && !isLit && !isSelected;
    return (
      <g
        key={node.id}
        data-node={node.id}
        data-zone={node.zone}
        data-dormant={dormant}
        data-selected={isSelected}
        data-lit={isLit}
        data-direct={hit?.hop === 0}
        data-hop={hit?.hop}
        transform={`translate(${node.x} ${node.y})`}
        style={{ opacity: dim ? 0.17 : 0.3 + (0.7 * node.strength) / 100 }}
        tabIndex={0}
        role="button"
        aria-label={`${names[node.zone]} · ${node.label} · ${node.strength}%`}
        onClick={() => {
          setSelectedAnchor(undefined);
          setSelected(node.id);
        }}
        onKeyDown={event => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setSelectedAnchor(undefined);
            setSelected(node.id);
          }
        }}
      >
        <title>{`${names[node.zone]} · ${node.label} (${node.strength}%)`}</title>
        <circle className="mn-halo" r={radius * 2.5} />
        {hit && <circle className="mn-hop-ring" data-hop={hit.hop} r={radius + 5.5} />}
        <circle className="mn-dot" r={radius} />
        {node.pinned && <circle className="mn-pin" r={radius + 3} />}
        {node.evidence === "inferred" && <circle className="mn-infer" r={radius + 6} />}
        {(isSelected || hit?.hop === 0 || hit?.hop === 1 || view.k > 1.3 || (!nebulaRecall && placed.length <= 14)) && (
          <text y={radius + 15} textAnchor="middle">
            {shortCanvasLabel(node.label)}
          </text>
        )}
      </g>
    );
  };

  const highlightTerms = useMemo(() => {
    if (activeHit?.matchedTerms.length) return activeHit.matchedTerms;
    return asked ? asked.split(/\s+/).filter(w => w.length >= 2) : [];
  }, [activeHit, asked]);

  const armCounts = nebulaRecall?.armCounts ?? {
    lex: 0,
    act: placed.filter(n => n.retrievable).length,
    graph: edges.length,
    profile: nodes.filter(n => n.zone === "correction" || n.zone === "preference").length,
  };

  return (
    <Surface className="mn" ref={bindSurface} tabIndex={standalone ? undefined : -1} role="dialog" aria-modal="true" aria-label={t("记忆星云", "Memory Nebula")}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}>
      {/* Top OS-grade Nebula Bar */}
      <header className="mn-topbar">
        <div className="mn-brand">
          <Brain size={17} className="mn-brand-icon" />
          <strong>{t("记忆星云", "记忆星云")}</strong>
          <span className="mn-brand-en">MEMORY NEBULA</span>
          <span className="mn-badge">v2.0</span>
          <span className="mn-badge is-accent">{t("纯本地四臂 RRF", "Local 4-Arm RRF")}</span>
          <span className="mn-badge">{t("0 Token · 离线溯源", "0 Token · Offline")}</span>
          {sandbox && (
            <span className="mn-badge is-sandbox" role="status">
              <Sparkles size={11} />
              {t("只读示例沙盒 · 不写入真实账号", "Read-only Demo Sandbox")}
            </span>
          )}
        </div>
        <div className="mn-top-actions">
          <button
            type="button"
            className="mn-top-btn"
            aria-pressed={healthOpen}
            onClick={() => setHealthOpen(v => !v)}
          >
            <Stethoscope size={13} />
            <span>{t(`健康诊断 ${health.score}`, `Health ${health.score}`)}</span>
          </button>
          <button
            type="button"
            className="mn-top-btn is-sandbox-toggle"
            aria-pressed={sandbox}
            onClick={() => (sandbox ? exitSandbox() : enterSandbox())}
          >
            <Sparkles size={13} />
            <span>{sandbox ? t("退出示例沙盒", "Exit demo") : t("体验示例星云", "Load demo nebula")}</span>
          </button>
          <button
            type="button"
            className="mn-top-btn is-cove"
            onClick={() => {
              onClose();
              inspectAgent({ coveMode: "roundtable" });
            }}
          >
            <Box size={13} />
            <span>{t("3D 工位 · 圆桌", "3D Cove")}</span>
          </button>
          <button type="button" className="mn-close" onClick={onClose} aria-label={t("关闭", "Close")}>
            <X size={15} />
          </button>
        </div>
      </header>

      {/* Left Rail: 6-Layer Architecture Funnel + Zones + Forgetting Time Slider */}
      <aside className="mn-rail">
        <section aria-label={t("架构分层", "Architecture layers")} className="mn-layers-section">
          <div className="mn-sec-head">
            <h3>{t("架构分层 · MEMORY LAYERS", "ARCHITECTURE LAYERS")}</h3>
            <small>{t("实时", "LIVE")}</small>
          </div>
          <ol className="mn-layer-stack">
            <li className="mn-layer-card">
              <header><span>{t("取证来源库", "Sources")}</span><em>SOURCES</em></header>
              <strong>{sourceAnchors.length} <small>{t("处原文锚点", "anchors")}</small></strong>
              <p>{library.length ? t(`已连接 ${library.length} 个登记来源库`, `${library.length} registered sources`) : t("代码行号 · 简历原句 · 取证摘录", "Code lines & exact quotes")}</p>
            </li>
            <li className="mn-layer-card">
              <header><span>{t("任务与对话流", "Task ledger")}</span><em>TASKS</em></header>
              <strong>{uniqueTasksCount} <small>{t("个源任务", "tasks")}</small></strong>
              <p>{t("伴写改稿 · 岗位定制 · 追问澄清", "Writing edits & job runs")}</p>
            </li>
            <li className="mn-layer-card">
              <header><span>{t("抽取与技能归纳", "Extraction")}</span><em>EXTRACT</em></header>
              <strong>{explicitCount} <small>{t("条明示证据", "explicit")}</small></strong>
              <p>{t(`已提炼 ${counts("skill")} 项可复用写作技能`, `${counts("skill")} distilled skills`)}</p>
            </li>
            <li className="mn-layer-card is-highlight">
              <header><span>{t("五区长期记忆", "Memory graph")}</span><em>MEMORY</em></header>
              <strong>{nodes.length} <small>{t(`节点 · ${edges.length} 边`, `nodes · ${edges.length} edges`)}</small></strong>
              <p>{t(`可检索 ${health.retrievable} · 永驻护栏 ${health.pinned}`, `${health.retrievable} live · ${health.pinned} pinned`)}</p>
            </li>
            <li className="mn-layer-card">
              <header><span>{t("四臂 RRF 召回", "4-Arm RRF")}</span><em>RETRIEVE</em></header>
              <strong>{nebulaRecall ? nebulaRecall.hits.length : "4"} <small>{nebulaRecall ? t("条命中融合", "fused hits") : t("臂并行待命", "arms ready")}</small></strong>
              <p>LEX · ACT · GRAPH · PROFILE</p>
            </li>
            <li className="mn-layer-card">
              <header><span>{t("工作记忆前缀", "Prefix budget")}</span><em>5,000 B</em></header>
              <strong>{assembly.usedBytes.toLocaleString()} <small>/ 5,000 B</small></strong>
              <p>{t(`装入 ${assembly.included.length} 条 · 不撑爆上下文窗口`, `${assembly.included.length} packed · bounded context`)}</p>
            </li>
          </ol>
        </section>

        <section aria-label={t("记忆区域", "Zones")}>
          <h3>{t("五区记忆筛选", "MEMORY ZONES")}</h3>
          {MEMORY_ZONES.map(key => (
            <button
              key={key}
              type="button"
              className="mn-zone"
              data-zone={key}
              aria-pressed={zone === key}
              onClick={() => setZone(zone === key ? undefined : key)}
            >
              <i />
              <span>{names[key]}</span>
              <b>{counts(key)}</b>
            </button>
          ))}
        </section>

        <section aria-label={t("时间与遗忘", "Time and forgetting")}>
          <h3>{t("遗忘动力学 · R = exp(-Δt/S)", "FORGETTING DYNAMICS")}</h3>
          <div className="mn-time">
            <span>{t("模拟时间推演", "Simulated time")}</span>
            <b>+{days} {t("天", "d")}</b>
          </div>
          <input
            type="range"
            min={0}
            max={365}
            step={5}
            value={days}
            onChange={event => setDays(Number(event.target.value))}
            aria-label={t("模拟时间", "Simulated time")}
          />
          <div className="mn-steps">
            {steps.map(step => (
              <button key={step} type="button" aria-pressed={days === step} onClick={() => setDays(step)}>
                {step === 0 ? t("现在", "Now") : `+${step}${t("天", "d")}`}
              </button>
            ))}
          </div>
          {days > 0 && (
            <div className="mn-fade-note">
              <p>{t(`${fading.length} 条记忆将跌破 25% 阈值转入休眠`, `${fading.length} memories will drop into dormancy`)}</p>
              <small>{t("更正铁律与被固定的记忆永不衰减；点击下方条目可一键固定。", "Corrections and pinned memories never fade. Click below to pin.")}</small>
              {fading.slice(0, 4).map(node => (
                <button key={node.id} type="button" className="mn-fade-item" onClick={() => togglePin(node.id)}>
                  <Pin size={11} />
                  <span>{node.label}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      </aside>

      {/* Center Workbench: 4-Arm Retrieval Layer + Nebula Dynamics Canvas + 5KB Context Bar */}
      <main className="mn-center">
        {healthOpen && (
          <section className="mn-health-drawer" aria-label={t("零 Token 记忆健康诊断", "Zero-Token memory health report")}>
            <div className="mn-health-head">
              <strong><Stethoscope size={14} /> {t(`记忆星云健康诊断 · ${health.score} / 100（0 Token 本地审计）`, `Memory Health Audit · ${health.score}/100`)}</strong>
              <button type="button" onClick={() => setHealthOpen(false)}>{t("收起", "Hide")}</button>
            </div>
            <div className="mn-health-metrics">
              <div><span>{t("可检索/总计", "Live / Total")}</span><b>{health.retrievable} / {health.total}</b></div>
              <div><span>{t("原文溯源覆盖", "Source grounded")}</span><b>{health.grounded} / {health.total}</b></div>
              <div><span>{t("30天内淡出", "Fading 30d")}</span><b>{health.fading30d}</b></div>
              <div><span>{t("孤立无边节点", "Isolated")}</span><b>{health.isolated}</b></div>
              <div><span>{t("来源变更漂移", "Source drift")}</span><b>{health.drifted}</b></div>
              <div><span>{t("潜在冲突建议", "Conflicts")}</span><b>{health.conflictCount}</b></div>
            </div>
            <ul className="mn-health-list">
              {health.advisories.map((line, idx) => <li key={idx}>{line}</li>)}
            </ul>
          </section>
        )}

        {/* Top-Center: 4-Arm Parallel Retrieval + RRF Fusion */}
        <section className="mn-retrieval-card" aria-label={t("四臂检索层", "4-Arm Retrieval Layer")}>
          <div className="mn-ret-head">
            <div className="mn-ret-title">
              <span className="mn-dot-live" />
              <strong>{t("检索层 RETRIEVAL", "RETRIEVAL")}</strong>
              <small>{t("本地四臂并行 + RRF 倒数秩融合", "Local 4-Arm + RRF Fusion")}</small>
            </div>
            <div className="mn-strategy-group" role="group" aria-label={t("召回融合策略", "Recall fusion strategy")}>
              {([
                ["rrf", t("四臂 RRF 融合", "4-Arm RRF")],
                ["lexical", t("纯词法对照", "Lexical only")],
                ["graph", t("图扩散增强", "Graph boost")],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={strategy === id}
                  onClick={() => setStrategy(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <form
            className="mn-recall"
            onSubmit={event => {
              event.preventDefault();
              setAsked(query.trim());
              setSelectedAnchor(undefined);
              setSelected(undefined);
            }}
          >
            <label htmlFor="mn-clue-input">
              <Search size={13} />
              {t("唤起线索", "Recall clue")}
            </label>
            <input
              id="mn-clue-input"
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder={t("输入问题或关键词，观测四臂召回、两跳图扩散与原文连线…", "Enter a clue to inspect 4-arm recall, graph hops & source links…")}
            />
            {asked && (
              <button
                type="button"
                className="mn-recall-clear"
                onClick={() => {
                  setQuery("");
                  setAsked("");
                  setSelectedAnchor(undefined);
                }}
              >
                <RotateCcw size={12} />
                {t("重置", "Reset")}
              </button>
            )}
            <button type="submit" disabled={!query.trim()}>
              {t("试一次召回", "Run recall")}
            </button>
          </form>

          {quickClues.length > 0 && (
            <div className="mn-quick-clues">
              <span>{t("一键试召回：", "Try clue:")}</span>
              {quickClues.map(clue => (
                <button
                  key={clue}
                  type="button"
                  data-active={asked === clue}
                  onClick={() => runClue(clue)}
                >
                  {clue}
                </button>
              ))}
            </div>
          )}

          <div className="mn-arms-grid">
            {(["lex", "act", "graph", "profile"] as const).map(arm => (
              <div key={arm} className="mn-arm-box" data-arm={arm} data-hit={armCounts[arm] > 0}>
                <div className="mn-arm-top">
                  <code>{armLabels[arm].code}</code>
                  <span>{armLabels[arm].zh}</span>
                  <strong>{armCounts[arm]} <small>{nebulaRecall ? t("命中", "hits") : t("就绪", "ready")}</small></strong>
                </div>
                <p>{armLabels[arm].desc}</p>
              </div>
            ))}
          </div>

          <div className="mn-rrf-bar">
            <span className="mn-rrf-pill">RRF 融合</span>
            <span className="mn-rrf-stat">
              {nebulaRecall
                ? t(
                    `本地扫描 ${nebulaRecall.scannedBodies}/${nebulaRecall.totalNodes} 条 · 融合入选 ${nebulaRecall.hits.length} 条 · 前缀装入 ${assembly.included.length} 条（0 Token 零外发）`,
                    `Scanned ${nebulaRecall.scannedBodies}/${nebulaRecall.totalNodes} · Fused ${nebulaRecall.hits.length} · Packed ${assembly.included.length}`,
                  )
                : t(
                    `当前图谱就绪 ${placed.filter(n => n.retrievable).length}/${nodes.length} 条可检索记忆 · 输入上方线索或点击示例词触发四臂融合`,
                    `${placed.filter(n => n.retrievable).length}/${nodes.length} retrievable memories ready`,
                  )}
            </span>
            <code className="mn-rrf-formula">1 / (k + rank), k = 60</code>
          </div>
        </section>

        {/* Middle-Center: Dynamics Nebula Graph + Source Provenance Anchors */}
        <section className="mn-stage" aria-label={t("动力学星云拓扑", "Dynamics Nebula Graph")}>
          <div className="mn-stage-hud">
            <div className="mn-hop-legend">
              <span className="mn-dot-live" />
              <strong>{t("动力学层 DYNAMICS", "DYNAMICS")}</strong>
              <span data-hop="0">● {t(`种子 ${hopCounts[0]}`, `Seed ${hopCounts[0]}`)}</span>
              <span data-hop="1">● {t(`1 跳 ${hopCounts[1]}`, `1-hop ${hopCounts[1]}`)}</span>
              <span data-hop="2">● {t(`2 跳 ${hopCounts[2]}`, `2-hop ${hopCounts[2]}`)}</span>
              <span data-hop="3">◆ {t(`护栏 ${hopCounts[3]}`, `Guard ${hopCounts[3]}`)}</span>
              <span data-hop="dormant">○ {t(`休眠 ${dormantCount}`, `Dormant ${dormantCount}`)}</span>
              <span data-hop="anchor">◈ {t(`原文锚点 ${sourceAnchors.length}`, `Sources ${sourceAnchors.length}`)}</span>
            </div>
            <div className="mn-zoom">
              <button type="button" onClick={() => zoom(1.2)} aria-label={t("放大", "Zoom in")}><ZoomIn size={13} /></button>
              <button type="button" onClick={() => zoom(1 / 1.2)} aria-label={t("缩小", "Zoom out")}><ZoomOut size={13} /></button>
              <button type="button" onClick={() => setView({ x: 0, y: 0, k: 1 })}>{t("复位", "Reset")}</button>
            </div>
          </div>

          {!activeSources ? (
            <div className="mn-empty">{t("正在读取本地记忆图谱…", "Loading local memory graph…")}</div>
          ) : !nodes.length ? (
            <div className="mn-empty">
              <Brain size={30} />
              <b>{failed ? t("暂时读不到本机记忆", "Memory store unavailable") : t("当前账号还没有沉淀长期记忆", "No memories recorded yet")}</b>
              <span>
                {failed
                  ? t("请确认 Agent Host 服务正在运行，或先载入只读示例星云体验完整能力。", "Check Agent Host or load the read-only demo nebula.")
                  : t("在简历伴写中改稿、驳回候选或确认项目代码取证后，记忆会自动生长并连回原文。", "Memories grow automatically when you edit drafts, reject proposals, or confirm project evidence.")}
              </span>
              <button type="button" className="mn-demo-cta" onClick={enterSandbox}>
                <Sparkles size={14} />
                {t("一键载入 10 节点示例星云（体验四臂 RRF 召回与连回原文）", "Load 10-node Demo Nebula (4-Arm RRF & Source Grounding)")}
              </button>
            </div>
          ) : (
            <svg
              viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
              className="mn-canvas"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={() => {
                drag.current = undefined;
              }}
              onWheel={event => {
                event.preventDefault();
                zoom(event.deltaY < 0 ? 1.1 : 0.91);
              }}
            >
              <g transform={`translate(${WIDTH / 2} ${HEIGHT / 2}) scale(${view.k}) translate(${view.x - WIDTH / 2} ${view.y - HEIGHT / 2})`}>
                {/* Cosmic orbit guide rings */}
                <circle className="mn-orbit" cx={WIDTH / 2} cy={HEIGHT / 2} r={115} />
                <circle className="mn-orbit" cx={WIDTH / 2} cy={HEIGHT / 2} r={205} />

                {/* Provenance tendrils connecting recalled/selected memories back to original source anchors */}
                {placed
                  .filter(node => !zone || node.zone === zone)
                  .map(node => {
                    const anchor = anchorByNodeId.get(node.id);
                    if (!anchor) return null;
                    const isFocused = selected === node.id || selectedAnchor === anchor.key || (Boolean(nebulaRecall) && lit.has(node.id));
                    const midX = (anchor.x + node.x) / 2;
                    const ctrlX = anchor.x < WIDTH / 2 ? anchor.x + 80 : anchor.x - 80;
                    const path = `M ${anchor.x} ${anchor.y} Q ${ctrlX} ${(anchor.y + node.y) / 2}, ${midX} ${(anchor.y + node.y) / 2} T ${node.x} ${node.y}`;
                    return (
                      <path
                        key={`prov-${node.id}`}
                        className="mn-provenance-link"
                        data-lit={isFocused}
                        d={path}
                      />
                    );
                  })}

                {/* Memory-to-Memory edges */}
                {edges.map((edge, index) => {
                  const a = byId.get(edge.from);
                  const b = byId.get(edge.to);
                  if (!a || !b || (zone && a.zone !== zone && b.zone !== zone)) return null;
                  const edgeLit =
                    (selected && (a.id === selected || b.id === selected)) ||
                    Boolean(nebulaRecall?.activeEdgeKeys.has(edgePairKey(a.id, b.id)));
                  return (
                    <line
                      key={index}
                      className="mn-edge"
                      data-kind={edge.kind}
                      data-lit={edgeLit}
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                    />
                  );
                })}

                {/* Outer Source Provenance Anchors (连回原文锚点) */}
                {sourceAnchors.map(anchor => {
                  const activeAnchor =
                    selectedAnchor === anchor.key ||
                    (selected ? anchor.nodeIds.includes(selected) : false) ||
                    (Boolean(nebulaRecall) && anchor.nodeIds.some(id => lit.has(id)));
                  const isLeft = anchor.x < WIDTH / 2;
                  return (
                    <g
                      key={anchor.key}
                      data-anchor={anchor.key}
                      className="mn-anchor"
                      data-lit={activeAnchor}
                      transform={`translate(${anchor.x} ${anchor.y})`}
                      onClick={() => {
                        setSelectedAnchor(prev => (prev === anchor.key ? undefined : anchor.key));
                        if (anchor.nodeIds[0]) setSelected(anchor.nodeIds[0]);
                      }}
                    >
                      <rect x={-7} y={-7} width={14} height={14} rx={3} transform="rotate(45)" className="mn-anchor-diamond" />
                      <text x={isLeft ? -14 : 14} y={-2} textAnchor={isLeft ? "end" : "start"} className="mn-anchor-title">
                        {anchor.label}
                      </text>
                      <text x={isLeft ? -14 : 14} y={11} textAnchor={isLeft ? "end" : "start"} className="mn-anchor-sub">
                        {anchor.sub} · {anchor.nodeIds.length}
                      </text>
                    </g>
                  );
                })}

                {/* Memory light nodes */}
                {placed.filter(node => !zone || node.zone === zone).map(draw)}
              </g>
            </svg>
          )}
          <footer className="mn-stage-foot">
            <span>{t("点击任意星点查看「为什么命中」与「连回原文」出处；点击左右菱形原文锚点反查派生的全部记忆。", "Click any star to inspect Why-Hit & Original Source; click outer diamonds to trace derived memories.")}</span>
            <code>A(v) = Σ ( w · a · γ^hop ), γ = 0.65</code>
          </footer>
        </section>

        {/* Bottom-Center: Bounded 5,000 B Working-Memory Prefix Assembler (拼上下文) */}
        <section className="mn-context-bar" aria-label={t("拼上下文前缀预算装配器", "Working-memory prefix assembler")}>
          <div className="mn-ctx-head">
            <div className="mn-ctx-title">
              <strong>{t("拼上下文", "CONTEXT ASSEMBLY")}</strong>
              <span>
                {t(
                  `入选 ${assembly.included.length} 条 · ${assembly.usedBytes.toLocaleString()} / ${assembly.budgetBytes.toLocaleString()} B (${assembly.utilizationPct}%)`,
                  `${assembly.included.length} packed · ${assembly.usedBytes.toLocaleString()} / ${assembly.budgetBytes.toLocaleString()} B (${assembly.utilizationPct}%)`,
                )}
              </span>
              {assembly.overflowed.length > 0 && (
                <em className="mn-ctx-overflow">{t(`预算保护折返 ${assembly.overflowed.length} 条`, `${assembly.overflowed.length} deferred`)}</em>
              )}
              {assembly.rawCorpusBytes > 0 && (
                <small className="mn-ctx-saving">
                  {t(
                    `全库原文 ${(assembly.rawCorpusBytes / 1024).toFixed(1)} KB → 按需注入 ${(assembly.usedBytes / 1024).toFixed(1)} KB（告别上下文窗口爆炸）`,
                    `Raw ${(assembly.rawCorpusBytes / 1024).toFixed(1)} KB → Prefix ${(assembly.usedBytes / 1024).toFixed(1)} KB`,
                  )}
                </small>
              )}
            </div>
            <div className="mn-ctx-actions">
              <button type="button" onClick={() => setPrefixExpanded(v => !v)} disabled={!assembly.included.length}>
                <Layers size={12} />
                {prefixExpanded ? t("收起预览", "Hide prompt") : t("查看注入前缀", "Inspect prefix")}
              </button>
              <button type="button" onClick={() => void copyPrefix()} disabled={!assembly.previewText}>
                {copied ? <Check size={12} /> : <Copy size={12} />}
                {copied ? t("已复制", "Copied") : t("复制", "Copy")}
              </button>
            </div>
          </div>

          <div className="mn-ctx-track" role="list" aria-label={t("已装配记忆切片", "Assembled memory slices")}>
            {assembly.included.length === 0 ? (
              <div className="mn-ctx-empty">{t("暂无装入切片", "No slices packed")}</div>
            ) : (
              assembly.included.map(({ hit, bytes }) => (
                <button
                  key={hit.node.id}
                  type="button"
                  role="listitem"
                  className="mn-ctx-seg"
                  data-zone={hit.node.zone}
                  data-selected={selected === hit.node.id}
                  style={{ flexGrow: Math.max(1, bytes) }}
                  onClick={() => setSelected(hit.node.id)}
                  title={`${hit.node.label} (${bytes} B)`}
                >
                  <span className="mn-ctx-seg-tag">#{hit.rank} {names[hit.node.zone]}</span>
                  <strong>{hit.node.label}</strong>
                  <em>{hit.rrfScore.toFixed(3)}</em>
                </button>
              ))
            )}
          </div>

          {prefixExpanded && assembly.previewText ? (
            <pre className="mn-prefix-pre">{assembly.previewText}</pre>
          ) : (
            <div className="mn-ctx-out">
              <code>OUT</code>
              <span>
                {assembly.included[0]?.line.trim() ??
                  t("对话或定制前仅将命中的高价值记忆蒸馏为 ≤5KB 前缀注入模型，历史再长也不怕上下文限制。", "Only top RRF hits are packed into a bounded ≤5KB pre-turn prefix.")}
              </span>
            </div>
          )}
        </section>
      </main>

      {/* Right Column: Explainable Recall ("为什么命中？") & Source Grounding ("连回原文") */}
      <aside className="mn-inspector" aria-label={t("原文溯源与召回详情", "Source grounding & recall inspector")}>
        {active ? (
          <>
            <div className="mn-insp-nav">
              {nebulaRecall && (
                <button type="button" className="mn-back-btn" onClick={() => setSelected(undefined)}>
                  <ArrowLeft size={13} />
                  {t(`返回召回列表 (${nebulaRecall.hits.length})`, `Back to hits (${nebulaRecall.hits.length})`)}
                </button>
              )}
              <span className="mn-kind-pill" data-zone={active.zone}>
                <i />
                {names[active.zone]} · {stateNames[stateAt(active, at)]}
              </span>
            </div>

            <h3 className="mn-slice-title">{active.label}</h3>

            {/* Explainable Recall Card: Why did this hit? */}
            {activeHit && (
              <section className="mn-why-card" aria-label={t("为什么命中", "Why this matched")}>
                <header>
                  <strong>{t("为什么命中？", "Why did this hit?")}</strong>
                  <span className="mn-hop-badge" data-hop={activeHit.hop}>
                    {activeHit.hop === 0
                      ? t("种子直接命中", "Direct seed")
                      : activeHit.hop === 1
                        ? t("1 跳图扩散", "1-hop graph")
                        : activeHit.hop === 2
                          ? t("2 跳图扩散", "2-hop graph")
                          : t("常驻画像护栏", "Standing guardrail")}
                  </span>
                  <code>RRF {activeHit.rrfScore.toFixed(4)}</code>
                </header>
                <div className="mn-contrib-bar" aria-label={t("四臂贡献比例", "4-arm contribution ratio")}>
                  {(["lex", "act", "graph", "profile"] as const).map(arm =>
                    activeHit.contributions[arm] > 0 ? (
                      <i
                        key={arm}
                        data-arm={arm}
                        style={{ width: `${activeHit.contributions[arm]}%` }}
                        title={`${arm.toUpperCase()} ${activeHit.contributions[arm]}%`}
                      />
                    ) : null,
                  )}
                </div>
                <div className="mn-contrib-legend">
                  {(["lex", "act", "graph", "profile"] as const).map(arm => (
                    <span key={arm} data-arm={arm} data-zero={activeHit.contributions[arm] === 0}>
                      <b>{arm.toUpperCase()}</b> {activeHit.contributions[arm]}%
                    </span>
                  ))}
                </div>
                {activeHit.viaReason && <p className="mn-via-reason"><GitBranch size={12} /> {activeHit.viaReason}</p>}
                {activeHit.matchedTerms.length > 0 && (
                  <div className="mn-hit-terms">
                    <span>{t("命中词元：", "Matched:")}</span>
                    {activeHit.matchedTerms.map(term => <mark key={term}>{term}</mark>)}
                  </div>
                )}
              </section>
            )}

            {/* Distilled Memory Slice */}
            <section className="mn-distilled-box">
              <div className="mn-sec-sub">{t("蒸馏记忆内容", "DISTILLED MEMORY")}</div>
              <blockquote>{active.text || active.label}</blockquote>
              {active.tags.length > 0 && (
                <div className="mn-tags">
                  {active.tags.map(tag => <span key={tag}>{tag}</span>)}
                </div>
              )}
              <div className="mn-strength">
                <span>{t("当前记忆强度", "Retention strength")}</span>
                <b>{active.strength}%</b>
              </div>
              <div className="mn-meter"><i style={{ width: `${active.strength}%` }} /></div>
            </section>

            {/* Pin / Correction Lock */}
            {active.zone === "correction" ? (
              <p className="mn-note is-lock">
                <Lock size={13} />
                {t("更正约束属于防幻觉硬护栏，强度恒为 100% 永不遗忘；如需撤回请在右侧 Agent 记忆面板操作。", "Corrections are permanent guardrails (100% strength) and never fade.")}
              </p>
            ) : (
              <button type="button" className="mn-pin-btn" onClick={() => togglePin(active.id)}>
                {active.pinned ? (
                  <><PinOff size={13} />{t("取消固定", "Unpin")}</>
                ) : (
                  <><Pin size={13} />{t("在本机视图中固定（免于遗忘衰减）", "Pin in this local view")}</>
                )}
              </button>
            )}

            {/* Source Grounding Card: 把检索结果连回原文 */}
            {active.origin && (
              <section className="mn-origin-card" aria-label={t("连回原文出处核验", "Original source grounding")}>
                <header>
                  <Link2 size={13} />
                  <strong>{t("连回原文 · 原始出处对照", "Linked Original Source")}</strong>
                </header>
                <div className="mn-origin-meta">
                  <span className="mn-origin-title">
                    <FileCode2 size={12} />
                    {active.origin.title}
                  </span>
                  {active.origin.locator && <small className="mn-origin-loc">{active.origin.locator}</small>}
                </div>

                {active.origin.beforeText && (
                  <div className="mn-origin-before">
                    <span>{t("驳回 / 改前原提案：", "Rejected / prior draft:")}</span>
                    <del>{active.origin.beforeText}</del>
                  </div>
                )}

                <div className="mn-origin-excerpt">
                  <span>{t("原文依据摘录：", "Original passage:")}</span>
                  <p>
                    {highlightExcerpt(active.origin.excerpt, highlightTerms).map((seg, idx) =>
                      seg.hit ? <mark key={idx}>{seg.text}</mark> : <span key={idx}>{seg.text}</span>,
                    )}
                  </p>
                </div>

                <div className="mn-origin-actions">
                  {active.origin.taskId && !sandbox && (
                    <button
                      type="button"
                      className="mn-jump-btn"
                      onClick={() => {
                        onClose();
                        inspectAgent({ taskId: active.origin?.taskId, tab: "workflow" });
                      }}
                    >
                      <Activity size={13} />
                      {t("连回源任务工作流轨迹", "Open source task workflow")}
                      <ArrowUpRight size={13} />
                    </button>
                  )}
                  {active.origin.taskId && sandbox && (
                    <span className="mn-sandbox-origin-hint">
                      {t(`源任务锚点 ${active.origin.taskId.slice(0, 14)}…（真实任务可一键打开透视工作流）`, `Source task ${active.origin.taskId.slice(0, 14)}…`)}
                    </span>
                  )}
                  {(() => {
                    const url = active.origin?.url ? safeHref(active.origin.url) : null;
                    return url ? (
                      <a href={url} target="_blank" rel="noopener noreferrer" className="mn-jump-btn is-link">
                        {t("打开登记原文地址", "Open source URL")}
                        <ArrowUpRight size={13} />
                      </a>
                    ) : null;
                  })()}
                </div>
              </section>
            )}

            {/* Graph Neighbours & Edge Reasons */}
            {activeNeighbours.length > 0 && (
              <section className="mn-neighbours">
                <div className="mn-sec-sub">{t(`关联记忆与连边成因 (${activeNeighbours.length})`, `LINKED MEMORIES (${activeNeighbours.length})`)}</div>
                <ul>
                  {activeNeighbours.slice(0, 6).map(({ node: other, reason }) => (
                    <li key={other.id}>
                      <button type="button" onClick={() => setSelected(other.id)} data-zone={other.zone}>
                        <div className="mn-nb-top">
                          <i />
                          <strong>{other.label}</strong>
                        </div>
                        <small>{reason}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <dl className="mn-facts">
              <div><dt>{t("证据级别", "Evidence")}</dt><dd>{active.evidence === "explicit" ? t("用户明示确认", "Explicit") : t("归纳/推断候选", "Inferred")}</dd></div>
              {active.writtenAt && <div><dt>{t("记录时间", "Recorded")}</dt><dd>{new Date(active.writtenAt).toLocaleDateString()}</dd></div>}
              {active.snoozedUntil && stateAt(active, at) === "snoozed" && (
                <div><dt>{t("暂缓至", "Snoozed until")}</dt><dd>{new Date(active.snoozedUntil).toLocaleDateString()}</dd></div>
              )}
            </dl>
          </>
        ) : (
          <>
            <div className="mn-insp-head">
              <h3>
                {nebulaRecall
                  ? t(`召回片段 · ${nebulaRecall.hits.length} 条入选`, `Recalled Fragments · ${nebulaRecall.hits.length}`)
                  : t("星云片段 · 点击连回原文", "Nebula Fragments · Click for Source")}
              </h3>
              <small>
                {nebulaRecall
                  ? t(`命中: 词${armCounts.lex} · 激${armCounts.act} · 图${armCounts.graph} · 像${armCounts.profile}`, `LEX ${armCounts.lex} · ACT ${armCounts.act} · GRAPH ${armCounts.graph}`)
                  : t(`共 ${nodes.length} 条记忆 · ${sourceAnchors.length} 处原文锚点`, `${nodes.length} memories · ${sourceAnchors.length} sources`)}
              </small>
            </div>

            {nebulaRecall ? (
              nebulaRecall.hits.length > 0 ? (
                <ol className="mn-hit-list">
                  {nebulaRecall.hits.map(hit => (
                    <li key={hit.node.id}>
                      <button type="button" className="mn-hit-card" data-zone={hit.node.zone} onClick={() => setSelected(hit.node.id)}>
                        <div className="mn-hit-top">
                          <span className="mn-hit-rank">#{hit.rank}</span>
                          <span className="mn-hit-hop" data-hop={hit.hop}>
                            {hit.hop === 0 ? t("命中", "SEED") : hit.hop === 1 ? "1-HOP" : hit.hop === 2 ? "2-HOP" : "GUARD"}
                          </span>
                          <span className="mn-hit-zone">{names[hit.node.zone]}</span>
                          <code className="mn-hit-score">{hit.rrfScore.toFixed(4)}</code>
                        </div>
                        <strong className="mn-hit-title">{hit.node.label}</strong>
                        <p className="mn-hit-snippet">
                          {highlightExcerpt(hit.node.origin?.excerpt ?? hit.node.text, hit.matchedTerms).map((seg, i) =>
                            seg.hit ? <mark key={i}>{seg.text}</mark> : <span key={i}>{seg.text}</span>,
                          )}
                        </p>
                        <div className="mn-contrib-bar is-mini">
                          {(["lex", "act", "graph", "profile"] as const).map(arm =>
                            hit.contributions[arm] > 0 ? (
                              <i key={arm} data-arm={arm} style={{ width: `${hit.contributions[arm]}%` }} />
                            ) : null,
                          )}
                        </div>
                        <div className="mn-hit-foot">
                          <span className="mn-hit-arms">
                            {hit.arms.map(a => <em key={a} data-arm={a}>{a.toUpperCase()}</em>)}
                          </span>
                          <span className="mn-hit-link">
                            <Link2 size={11} />
                            {hit.node.origin?.filePath ? hit.node.origin.filePath.split("/").slice(-1)[0] : t("查看原文对照", "View source")}
                          </span>
                        </div>
                      </button>
                    </li>
                  ))}
                </ol>
              ) : (
                <div className="mn-none-box">
                  <p>{t("当前线索未命中可检索记忆。", "No retrievable memories matched this clue.")}</p>
                  <small>{t("可尝试切换「四臂 RRF 融合」或将模拟时间调回「现在」。", "Try 4-Arm RRF mode or reset simulated time to Now.")}</small>
                </div>
              )
            ) : nodes.length > 0 ? (
              <ol className="mn-hit-list">
                {placed.slice(0, 8).map((node, index) => (
                  <li key={node.id}>
                    <button type="button" className="mn-hit-card" data-zone={node.zone} onClick={() => setSelected(node.id)}>
                      <div className="mn-hit-top">
                        <span className="mn-hit-rank">#{index + 1}</span>
                        <span className="mn-hit-zone"><i /> {names[node.zone]}</span>
                        <code className="mn-hit-score">{node.strength}%</code>
                      </div>
                      <strong className="mn-hit-title">{node.label}</strong>
                      <p className="mn-hit-snippet">{node.origin?.excerpt ?? node.text}</p>
                      {node.origin && (
                        <div className="mn-hit-foot">
                          <span className="mn-hit-origin-tag">{node.origin.title}</span>
                          <span className="mn-hit-link"><Link2 size={11} /> {t("连回原文", "Source")}</span>
                        </div>
                      )}
                    </button>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mn-note">
                {t("点击中央「体验示例星云」可立即观察四臂 RRF 召回、两跳图扩散与代码/简历原文溯源。", "Load the demo nebula to explore 4-arm RRF recall and source grounding.")}
              </p>
            )}
          </>
        )}
      </aside>
    </Surface>
  );
}
