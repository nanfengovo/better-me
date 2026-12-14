import { resolveSpeedTier, type SpeedTitleTheme } from "@better-me/agent-contracts/agent-companion-telemetry";
import { ArrowUpRight, CheckCircle2, Clock, Loader2, PauseCircle, XCircle } from "lucide-react";
import type { AgentTask } from "../../lib/betterme-agent/storage";
import type { UiTranslator } from "../../lib/ui-preferences";
import { AgentBrandIcon } from "../AgentBrandIcon";
import { providerIconId } from "./dynamic-island-analytics";

const ORIGIN_LABELS: Record<AgentTask["origin"], [string, string]> = {
  companion: ["AI 伴侣", "Companion"],
  writing: ["简历伴写", "Writing"],
  growth: ["面试成长", "Growth"],
  understanding: ["项目理解", "Project"],
};

const STATUS_LABELS: Record<AgentTask["status"], [string, string]> = {
  running: ["运行中", "Running"],
  waiting: ["等待确认", "Waiting"],
  completed: ["已完成", "Completed"],
  failed: ["执行失败", "Failed"],
  cancelled: ["已取消", "Cancelled"],
  interrupted: ["已中断", "Interrupted"],
};

function formatElapsed(iso: string, nowMs: number, locale: "zh" | "en"): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const sec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (sec < 60) return locale === "en" ? `${sec}s` : `${sec}秒`;
  const min = Math.floor(sec / 60);
  if (min < 60) return locale === "en" ? `${min}m` : `${min}分`;
  const hr = Math.floor(min / 60);
  return locale === "en" ? `${hr}h` : `${hr}时`;
}

export function DynamicIslandTasksPanel({
  activeCalls,
  tasks,
  liveRate,
  speedTheme,
  nowMs,
  locale,
  t,
  onOpenConversation,
}: {
  activeCalls: ReadonlyArray<{ label: string; startedAt: string; source?: { provider: string; location: "local" | "cloud" | "unknown" } }>;
  tasks: readonly AgentTask[];
  liveRate?: number;
  speedTheme: SpeedTitleTheme;
  nowMs: number;
  locale: "zh" | "en";
  t: UiTranslator;
  onOpenConversation: (task?: AgentTask) => void;
}) {
  const orderedTasks = [...tasks]
    .sort((a, b) => {
      const rank = (s: AgentTask["status"]) => (s === "running" ? 0 : s === "waiting" ? 1 : s === "interrupted" ? 2 : 3);
      return rank(a.status) - rank(b.status) || b.updatedAt.localeCompare(a.updatedAt);
    })
    .slice(0, 8);

  const runningCount = tasks.filter((item) => item.status === "running").length;
  const waitingCount = tasks.filter((item) => item.status === "waiting").length;
  const completedCount = tasks.filter((item) => item.status === "completed").length;
  const tier = resolveSpeedTier(liveRate, speedTheme, locale);

  return (
    <section className="os-island-tasks-view" data-testid="os-island-tasks-view" aria-label={t("Agent 任务与会话", "Agent tasks and sessions")}>
      {activeCalls.length > 0 && (
        <div className="os-island-tasks-group">
          <header className="os-island-section-head">
            <h3>{t("正在推理", "Active dispatches")}</h3>
            <span>{activeCalls.length}</span>
          </header>
          <ul className="os-island-task-cards">
            {activeCalls.map((call, idx) => (
              <li key={`${call.label}-${call.startedAt}-${idx}`} className="os-island-task-card is-running">
                <div className="os-island-task-card-top">
                  <span className="os-island-task-orb is-running" aria-hidden="true">
                    <Loader2 size={12} className="os-island-spin" />
                  </span>
                  <div className="os-island-task-copy">
                    <strong title={call.label}>{call.label}</strong>
                    <div className="os-island-task-meta">
                      <span className="os-island-task-status is-running">{t("生成中", "Streaming")}</span>
                      {liveRate && liveRate > 0 && (
                        <span className="os-island-task-rate" style={{ color: tier.accent }}>
                          {tier.label} · {liveRate >= 10 ? Math.round(liveRate) : liveRate.toFixed(1)} tok/s
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="os-island-task-right">
                    <span className="os-island-task-elapsed">
                      <Clock size={10} aria-hidden="true" />
                      {formatElapsed(call.startedAt, nowMs, locale)}
                    </span>
                    <span className="os-island-provider-icon" aria-hidden="true">
                      <AgentBrandIcon id={providerIconId(call.label, call.source)} />
                    </span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="os-island-tasks-group">
        <header className="os-island-section-head">
          <h3>{t("最近会话与任务", "Recent sessions")}</h3>
          <span>
            {t(
              `${runningCount} 运行 · ${waitingCount} 待确认 · ${completedCount} 完成`,
              `${runningCount} active · ${waitingCount} waiting · ${completedCount} done`,
            )}
          </span>
        </header>

        {orderedTasks.length > 0 ? (
          <ul className="os-island-task-cards">
            {orderedTasks.map((task) => {
              const origin = ORIGIN_LABELS[task.origin] ?? [task.origin, task.origin];
              const statusText = STATUS_LABELS[task.status] ?? [task.status, task.status];
              return (
                <li key={task.id} className={`os-island-task-card is-${task.status}`}>
                  <div className="os-island-task-card-top">
                    <span className={`os-island-task-orb is-${task.status}`} aria-hidden="true">
                      {task.status === "running" ? (
                        <Loader2 size={12} className="os-island-spin" />
                      ) : task.status === "waiting" ? (
                        <PauseCircle size={12} />
                      ) : task.status === "completed" ? (
                        <CheckCircle2 size={12} />
                      ) : (
                        <XCircle size={12} />
                      )}
                    </span>
                    <div className="os-island-task-copy">
                      <strong title={task.label}>{task.label}</strong>
                      <div className="os-island-task-meta">
                        <span className={`os-island-task-status is-${task.status}`}>
                          {t(statusText[0], statusText[1])}
                        </span>
                        <span className="os-island-task-origin">{t(origin[0], origin[1])}</span>
                        <span className="os-island-task-elapsed">{formatElapsed(task.updatedAt, nowMs, locale)}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="os-island-task-jump"
                      onClick={() => onOpenConversation(task)}
                      title={t("打开对应对话工作区", "Open conversation")}
                    >
                      <span>{t("打开", "Open")}</span>
                      <ArrowUpRight size={11} aria-hidden="true" />
                    </button>
                  </div>
                  {task.detail && <p className="os-island-task-detail">{task.detail}</p>}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="os-island-tasks-empty">
            <p className="os-island-empty">
              {t("暂无进行中或近期 Agent 会话，发起对话或简历任务后将实时追踪。", "No active or recent Agent sessions yet.")}
            </p>
            <button type="button" className="os-island-task-jump" onClick={() => onOpenConversation()}>
              <span>{t("前往 AI 顾问", "Open AI Workspace")}</span>
              <ArrowUpRight size={11} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
