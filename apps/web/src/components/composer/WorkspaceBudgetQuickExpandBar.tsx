/** @jsxRuntime automatic */
import { useEffect, useId, useRef, useState } from "react";
import { Check, Gauge, MessageSquarePlus, Send, Settings2 } from "lucide-react";
import {
  CareerTaskBudgetSchema,
  type AgentTask,
  type CareerTaskBudget,
} from "@better-me/agent-contracts";
import { defaultTaskLedgerClient } from "../../services/agent-task-scope";
import { currentPrincipal } from "../../lib/identity";
import { useBetterMeAgent } from "../../lib/betterme-agent/react";
import { useAgentSidebar } from "../AgentSidebar";
import { useUiPreferences } from "../../lib/ui-preferences";

type LedgerSnapshot = NonNullable<Awaited<ReturnType<typeof defaultTaskLedgerClient.read>>>;

export const TASK_LEDGER_UPDATED_EVENT = "betterme:task-ledger-updated";

export interface BudgetQuickExpandPreset {
  id: "30m" | "60m";
  deltaMinutes: number;
  deltaModelCalls: number;
  deltaToolCalls: number;
  labelZh: string;
  labelEn: string;
}

export const BUDGET_QUICK_EXPAND_PRESETS: readonly BudgetQuickExpandPreset[] = [
  {
    id: "30m",
    deltaMinutes: 30,
    deltaModelCalls: 30,
    deltaToolCalls: 60,
    labelZh: "+30 分钟 / +30 次",
    labelEn: "+30m / +30 calls",
  },
  {
    id: "60m",
    deltaMinutes: 60,
    deltaModelCalls: 60,
    deltaToolCalls: 120,
    labelZh: "+60 分钟 / +60 次",
    labelEn: "+60m / +60 calls",
  },
];

const MAX_MODEL_CALLS = 10_000;
const MAX_TOOL_CALLS = 50_000;
const MAX_ACTIVE_MS = 30 * 24 * 60 * 60_000;

export function computeExpandedBudget(
  base: CareerTaskBudget,
  preset: Pick<BudgetQuickExpandPreset, "deltaMinutes" | "deltaModelCalls" | "deltaToolCalls">,
  usage?: { modelCalls: number; toolCalls: number; activeMs: number },
): CareerTaskBudget {
  const modelFloor = Math.max(base.maxModelCalls, usage?.modelCalls ?? 0);
  const toolFloor = Math.max(base.maxToolCalls, usage?.toolCalls ?? 0);
  const activeMinutesFloor = Math.ceil(Math.max(base.maxActiveMs, usage?.activeMs ?? 0) / 60_000);
  const candidate: CareerTaskBudget = {
    maxModelCalls: Math.min(MAX_MODEL_CALLS, modelFloor + preset.deltaModelCalls),
    maxToolCalls: Math.min(MAX_TOOL_CALLS, toolFloor + preset.deltaToolCalls),
    maxActiveMs: Math.min(MAX_ACTIVE_MS, (activeMinutesFloor + preset.deltaMinutes) * 60_000),
  };
  return CareerTaskBudgetSchema.parse(candidate);
}

export function emitTaskLedgerUpdated(rootScopeKey: string, sourceId?: string) {
  if (typeof window === "undefined") return;
  const CustomEventCtor = (window as unknown as { CustomEvent?: typeof CustomEvent }).CustomEvent;
  if (typeof CustomEventCtor === "function") {
    window.dispatchEvent(new CustomEventCtor(TASK_LEDGER_UPDATED_EVENT, { detail: { rootScopeKey, sourceId } }));
    return;
  }
  const EventCtor = (window as unknown as { Event?: typeof Event }).Event ?? Event;
  window.dispatchEvent(new EventCtor(TASK_LEDGER_UPDATED_EVENT));
}

export function openSharedWorkspaceBudgetPanel(options?: {
  agent?: { setCenterOpen: (open: boolean) => void } | null;
  sidebar?: { show: (tab: "memory") => void } | null;
}) {
  if (typeof window !== "undefined") {
    (window as Window & { __bettermeOpenTaskLedgerAt?: number }).__bettermeOpenTaskLedgerAt = Date.now();
  }
  if (options?.sidebar) options.sidebar.show("memory");
  else options?.agent?.setCenterOpen(true);
  if (typeof window !== "undefined") {
    const EventCtor = (window as unknown as { Event?: typeof Event }).Event ?? Event;
    window.dispatchEvent(new EventCtor("betterme:open-task-ledger"));
  }
}

export interface WorkspaceBudgetQuickExpandBarProps {
  rootScopeKey?: string;
  client?: typeof defaultTaskLedgerClient;
  canRetrySend?: boolean;
  onRetrySend?: () => void | Promise<unknown>;
  onStartNewThread?: () => void;
  onOpenBudget?: () => void;
  compact?: boolean;
}

export function WorkspaceBudgetQuickExpandBar({
  rootScopeKey,
  client = defaultTaskLedgerClient,
  canRetrySend = true,
  onRetrySend,
  onStartNewThread,
  onOpenBudget,
  compact = false,
}: WorkspaceBudgetQuickExpandBarProps) {
  const { agent } = useBetterMeAgent();
  const sidebar = useAgentSidebar();
  const { t } = useUiPreferences();

  const effectiveScopeKey = rootScopeKey ?? agent?.workspaceKey ?? "";
  const sourceId = useId();
  const [ledger, setLedger] = useState<LedgerSnapshot | undefined>(undefined);
  const [loading, setLoading] = useState(Boolean(effectiveScopeKey));
  const [busyPreset, setBusyPreset] = useState<string>("");
  const [expandedBudget, setExpandedBudget] = useState<CareerTaskBudget | null>(null);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  const lockRef = useRef(false);

  useEffect(() => {
    mounted.current = true;
    if (!effectiveScopeKey || !currentPrincipal()) {
      setLoading(false);
      setLedger(undefined);
      return () => {
        mounted.current = false;
      };
    }

    let activeController: AbortController | null = null;
    const load = () => {
      activeController?.abort();
      const ctrl = new AbortController();
      activeController = ctrl;
      setLoading(true);
      void client
        .read(effectiveScopeKey, ctrl.signal)
        .then((next) => {
          if (mounted.current && !ctrl.signal.aborted) {
            setLedger(next);
            setError("");
          }
        })
        .catch(() => {
          if (mounted.current && !ctrl.signal.aborted) {
            setLedger(undefined);
          }
        })
        .finally(() => {
          if (mounted.current && !ctrl.signal.aborted) setLoading(false);
        });
    };

    load();
    const onLedgerUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ rootScopeKey?: string; sourceId?: string }>).detail;
      if (detail?.sourceId === sourceId) return;
      if (!detail?.rootScopeKey || detail.rootScopeKey === effectiveScopeKey) {
        load();
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener(TASK_LEDGER_UPDATED_EVENT, onLedgerUpdated);
    }
    return () => {
      mounted.current = false;
      activeController?.abort();
      if (typeof window !== "undefined") {
        window.removeEventListener(TASK_LEDGER_UPDATED_EVENT, onLedgerUpdated);
      }
    };
  }, [client, effectiveScopeKey, sourceId]);

  const running = Boolean(ledger?.members.some((task: AgentTask) => task.status === "running"));
  const revoked = ledger?.root.status === "revoked";
  const disabledReason = !effectiveScopeKey || !currentPrincipal() || loading || Boolean(busyPreset) || running || revoked;

  async function handleExpand(preset: BudgetQuickExpandPreset) {
    if (lockRef.current || !effectiveScopeKey || !currentPrincipal()) return;
    lockRef.current = true;
    setBusyPreset(preset.id);
    setError("");
    try {
      const snapshot = ledger ?? (await client.read(effectiveScopeKey));
      if (!snapshot) {
        if (mounted.current) {
          setError(t("尚未核对到当前工作区根账，请先打开「自定义共享额度」刷新确认。", "Root ledger not found yet. Open custom shared budget to verify."));
        }
        return;
      }
      if (snapshot.members.some((task) => task.status === "running") || snapshot.root.status === "revoked") {
        if (mounted.current) {
          setLedger(snapshot);
          setError(t("当前有运行中任务或根账已撤销，暂无法扩容。", "A task is still running or the ledger is revoked."));
        }
        return;
      }
      const usage = snapshot.root.rootLedger?.usage;
      const nextBudget = computeExpandedBudget(snapshot.root.budget, preset, usage);
      await client.budget(snapshot.root, nextBudget);
      const verified = (await client.read(effectiveScopeKey)) ?? {
        ...snapshot,
        root: { ...snapshot.root, budget: nextBudget },
      };
      if (!mounted.current) return;
      setLedger(verified);
      setExpandedBudget(verified.root.budget);
      emitTaskLedgerUpdated(effectiveScopeKey, sourceId);
    } catch (failure) {
      if (mounted.current) {
        setError(
          failure instanceof Error
            ? failure.message
            : t("调整共享预算未获确认，请打开自定义面板刷新核对。", "Budget update was not confirmed. Open custom budget to refresh."),
        );
      }
    } finally {
      lockRef.current = false;
      if (mounted.current) setBusyPreset("");
    }
  }

  function handleOpenCustom() {
    if (onOpenBudget) {
      onOpenBudget();
      return;
    }
    openSharedWorkspaceBudgetPanel({ agent, sidebar });
  }

  const root = ledger?.root;
  const totals = root?.rootLedger;
  const budgetForHead = expandedBudget ?? totals?.budget ?? root?.budget;

  return (
    <div
      className="bm-quota-switch-bar"
      data-testid="workspace-budget-quick-expand-bar"
      data-compact={compact ? "true" : undefined}
    >
      <div className="bm-quota-switch-head">
        <span>
          {expandedBudget
            ? t(
                `✓ 已扩容至 模型 ${expandedBudget.maxModelCalls} 次 · 主动 ${Math.round(expandedBudget.maxActiveMs / 60_000)} 分钟，请手动发送保留草稿（未自动重发）`,
                `✓ Expanded to ${expandedBudget.maxModelCalls} model calls · ${Math.round(expandedBudget.maxActiveMs / 60_000)}m active time. Send your preserved draft when ready (not auto-resent).`,
              )
            : totals && budgetForHead
              ? t(
                  `当前会话护栏 · 模型 ${totals.usage.modelCalls}/${budgetForHead.maxModelCalls} · 主动 ${Math.ceil(totals.usage.activeMs / 1000)}/${Math.ceil(budgetForHead.maxActiveMs / 1000)} 秒 · 可一键新建会话或直接扩容`,
                  `Session guard · Model ${totals.usage.modelCalls}/${budgetForHead.maxModelCalls} · Active ${Math.ceil(totals.usage.activeMs / 1000)}/${Math.ceil(budgetForHead.maxActiveMs / 1000)}s · Start a new chat or expand`,
                )
              : t(
                  "当前会话已达运行护栏 · 建议开启新对话获取干净上下文，或一键扩容当前会话（草稿保留）",
                  "Session guard reached · Start a new chat for clean context, or expand in 1 click (draft preserved)",
                )}
        </span>
      </div>
      <div className="bm-quota-switch-pills">
        {onStartNewThread && (
          <button
            type="button"
            data-testid="workspace-budget-new-thread-btn"
            className="bm-quota-switch-pill is-selected"
            disabled={Boolean(busyPreset)}
            onClick={onStartNewThread}
          >
            <MessageSquarePlus size={11} aria-hidden="true" />
            <span className="bm-quota-switch-pill-text">
              {t("+ 新建对话（全新会话，保留草稿）", "+ New chat (fresh session, keep draft)")}
            </span>
          </button>
        )}
        {BUDGET_QUICK_EXPAND_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            data-testid={`workspace-budget-expand-${preset.id}`}
            className={`bm-quota-switch-pill ${expandedBudget && busyPreset === "" ? "is-selected" : ""}`}
            disabled={disabledReason || !root}
            onClick={() => void handleExpand(preset)}
          >
            <Gauge size={11} aria-hidden="true" />
            <span className="bm-quota-switch-pill-text">
              {busyPreset === preset.id
                ? t("扩容中…", "Expanding…")
                : t(preset.labelZh, preset.labelEn)}
            </span>
          </button>
        ))}

        {expandedBudget && onRetrySend && canRetrySend && (
          <button
            type="button"
            data-testid="workspace-budget-retry-send"
            className="bm-quota-switch-pill is-selected"
            disabled={Boolean(busyPreset)}
            onClick={() => void onRetrySend()}
          >
            <Send size={11} aria-hidden="true" />
            <Check size={11} strokeWidth={2.4} aria-hidden="true" />
            <span className="bm-quota-switch-pill-text">
              {t("立即发送保留草稿", "Send preserved draft")}
            </span>
          </button>
        )}

        <button
          type="button"
          data-testid="workspace-budget-customize-btn"
          className="bm-quota-manage-btn"
          onClick={handleOpenCustom}
        >
          <Settings2 size={11} aria-hidden="true" style={{ display: "inline", marginRight: 4, verticalAlign: "-1px" }} />
          <span>{t("自定义共享额度", "Customize shared budget")}</span>
        </button>
      </div>
      {error && (
        <p className="mt-1 text-[11px] leading-snug text-rose-500" role="status">
          {error}
        </p>
      )}
    </div>
  );
}
