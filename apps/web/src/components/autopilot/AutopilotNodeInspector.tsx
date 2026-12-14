import { Activity, ArrowUpRight, CheckCircle2, Clock3, Cpu, FileText, Mic, PauseCircle, ShieldAlert } from "lucide-react";
import { useUiPreferences } from "../../lib/ui-preferences";
import { RunLauncher } from "../agent-runs/RunLauncher";
import type { StudioNode } from "./autopilot-nodes";
import { toSafeHttpUrl } from "../agent-workspace/safe-url";
import type { JobPipelineItem } from "./CyberJobCard3D";
import { extractActiveJobSignalSlice, taskMatchesActiveJob } from "./autopilot-stage-projector";
import { selectNodeKernelTasks, type AutopilotKernelTelemetry, type KernelTaskSummary } from "./autopilot-telemetry";

const TASK_STATUS: Record<KernelTaskSummary["status"], [string, string]> = {
  ready: ["待开始", "Ready"],
  running: ["运行中", "Running"],
  awaiting_answer: ["待回答", "Awaiting answer"],
  awaiting_review: ["待审核", "Awaiting review"],
  paused: ["已暂停", "Paused"],
  interrupted: ["已中断", "Interrupted"],
  budget_exhausted: ["预算耗尽", "Budget exhausted"],
  failed: ["失败", "Failed"],
  revoked: ["已撤回", "Revoked"],
  completed: ["已完成", "Completed"],
};

export function AutopilotNodeInspector({
  node,
  theme,
  savedJobsCount,
  claimCount,
  telemetry,
  activeJob,
  onOpenOpportunitySources,
  onAnalyzeActiveJob,
  onOpenActiveRecord,
  onOpenStarHud,
}: {
  node: StudioNode;
  theme: "light" | "dark";
  savedJobsCount: number;
  claimCount: number;
  telemetry: AutopilotKernelTelemetry;
  activeJob?: JobPipelineItem | null;
  onOpenOpportunitySources?: () => void;
  onAnalyzeActiveJob?: () => void;
  onOpenActiveRecord?: () => void;
  onOpenStarHud?: () => void;
}) {
  const { locale, t } = useUiPreferences();
  const isLight = theme === "light";
  const matchedTasks = selectNodeKernelTasks(node, telemetry);
  const totalTokens = telemetry.usage?.models.reduce((sum, item) => sum + item.inputTokens + item.outputTokens, 0) ?? 0;
  const signalSlice = extractActiveJobSignalSlice(activeJob ?? null);
  const isEn = locale === "en";
  const safeSourceUrl = toSafeHttpUrl(activeJob?.sourceUrl);

  return (
    <div className={`p-4 rounded-xl border space-y-3 ${isLight ? "bg-slate-50 border-slate-200" : "bg-black/40 border-white/10"}`}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className={`font-bold ${isLight ? "text-slate-900" : "text-white"}`}>
          #{node.code} {node.name} {t("运行时状态", "runtime status")}
        </span>
        <div className="flex items-center gap-1.5 flex-wrap">
          <span
            className={`px-2 py-0.5 rounded text-[10px] border ${
              isLight
                ? "bg-white border-slate-300 text-slate-700 font-semibold"
                : "bg-white/5 border-white/15 text-slate-300"
            }`}
          >
            {t("监控与快捷入口", "Monitor & shortcut")}
          </span>
          <span className={`px-2 py-0.5 rounded text-[10px] ${isLight ? "bg-cyan-100 text-cyan-900 border border-cyan-300 font-bold" : "bg-cyan-400/20 text-cyan-300"}`}>
            {telemetry.authenticated
              ? t(`全局 ${telemetry.runningCount} 运行中 · ${telemetry.readyCount} 待开始`, `All tasks · ${telemetry.runningCount} running · ${telemetry.readyCount} ready`)
              : t("任务概览不可用", "Task summary unavailable")}
          </span>
        </div>
      </div>

      <div className={`text-[11px] ${isLight ? "text-slate-600" : "text-slate-300"}`}>
        {node.cmdDetail}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10.5px] font-mono tabular-nums">
        <div className={`p-2 rounded-lg border ${isLight ? "bg-white border-slate-200 text-slate-800" : "bg-black/50 border-white/10 text-slate-200"}`}>
          <div className="opacity-65">{t("求职任务总数", "All career tasks")}</div>
          <div className="font-bold mt-0.5 flex items-center gap-1">
            <Activity className="w-3 h-3 text-cyan-500" />
            <span>{telemetry.authenticated ? telemetry.totalTasks : "—"}</span>
          </div>
        </div>
        <div className={`p-2 rounded-lg border ${isLight ? "bg-white border-slate-200 text-slate-800" : "bg-black/50 border-white/10 text-slate-200"}`}>
          <div className="opacity-65">{t("全局待处理 / 暂停", "All awaiting / paused")}</div>
          <div className="font-bold mt-0.5 flex items-center gap-1">
            <Clock3 className="w-3 h-3 text-amber-500" />
            <span>{telemetry.authenticated ? telemetry.awaitingCount + telemetry.pausedCount : "—"}</span>
          </div>
        </div>
        <div className={`p-2 rounded-lg border ${isLight ? "bg-white border-slate-200 text-slate-800" : "bg-black/50 border-white/10 text-slate-200"}`}>
          <div className="opacity-65">{t("岗位 / 事实", "Jobs / facts")}</div>
          <div className="font-bold mt-0.5 flex items-center gap-1">
            <CheckCircle2 className="w-3 h-3 text-emerald-500" />
            <span>{savedJobsCount} / {claimCount}</span>
          </div>
        </div>
        <div className={`p-2 rounded-lg border ${isLight ? "bg-white border-slate-200 text-slate-800" : "bg-black/50 border-white/10 text-slate-200"}`}>
          <div className="opacity-65">{t("今日 Token", "Today tokens")}</div>
          <div className="font-bold mt-0.5 flex items-center gap-1">
            <Cpu className="w-3 h-3 text-purple-500" />
            <span>{telemetry.usage ? totalTokens.toLocaleString() : "—"}</span>
          </div>
        </div>
      </div>

      {/* Contextual Active Opportunity Slice */}
      {activeJob && ["SOURCING", "GUARD", "ANALYSIS", "TRIAGE"].includes(node.tag) && signalSlice && (
        <div className={`p-3 rounded-lg border space-y-2 text-[11px] ${isLight ? "bg-white border-slate-200 text-slate-700" : "bg-black/55 border-white/10 text-slate-200"}`}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-bold">
              {activeJob.company} · {activeJob.role}
            </span>
            <span className="font-mono text-[10px] opacity-75">
              {t(`JD 原文 ${activeJob.description.length} 字`, `JD ${activeJob.description.length} chars`)}
            </span>
          </div>
          {(signalSlice.redlinesZh.length > 0 || signalSlice.badgesZh.length > 0) ? (
            <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
              {(isEn ? signalSlice.redlinesEn : signalSlice.redlinesZh).map((flag) => (
                <span key={flag} className="px-2 py-0.5 rounded border border-rose-400/40 bg-rose-500/10 text-rose-500 font-bold inline-flex items-center gap-1">
                  <ShieldAlert size={11} />
                  {flag}
                </span>
              ))}
              {(isEn ? signalSlice.badgesEn : signalSlice.badgesZh).map((badge) => (
                <span key={badge} className={`px-2 py-0.5 rounded border font-bold ${isLight ? "bg-cyan-50 border-cyan-200 text-cyan-800" : "bg-cyan-500/15 border-cyan-400/35 text-cyan-300"}`}>
                  ✦ {badge}
                </span>
              ))}
            </div>
          ) : (
            <div className="text-[10.5px] opacity-75">
              {t("岗位正文未检出特定外企/用工修饰词，可送入顾问完成逐句要求拆解。", "No explicit MNC/work-mode signal keywords detected in raw text; send to Advisor for full breakdown.")}
            </div>
          )}
          {signalSlice.quotes.length > 0 && (
            <div className={`p-2 rounded border text-[10.5px] font-mono space-y-1 ${isLight ? "bg-slate-50 border-slate-200 text-slate-600" : "bg-white/[0.03] border-white/10 text-slate-300"}`}>
              {signalSlice.quotes.slice(0, 2).map((quote, idx) => (
                <div key={idx} className="truncate" title={quote}>
                  “{quote}”
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeJob && ["DELIVERY", "TRACKING"].includes(node.tag) && (
        <div className={`p-3 rounded-lg border space-y-1.5 text-[11px] ${isLight ? "bg-white border-slate-200 text-slate-700" : "bg-black/55 border-white/10 text-slate-200"}`}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-bold flex items-center gap-1.5">
              <FileText size={13} className="text-cyan-500" />
              <span>{activeJob.company} · {t("投递与材料快照账本", "Delivery & snapshot ledger")}</span>
            </span>
            <span className="font-mono text-[10px] text-emerald-500 font-bold">
              {t(`快照 ${activeJob.materialsCount} · 沟通 ${activeJob.communicationsCount}`, `Snapshots ${activeJob.materialsCount} · Comms ${activeJob.communicationsCount}`)}
            </span>
          </div>
          <div className="text-[10.5px] opacity-85">
            {activeJob.nextAction}
          </div>
          {safeSourceUrl && (
            <div className="pt-0.5">
              <a
                href={safeSourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[10.5px] font-mono text-cyan-500 hover:underline"
              >
                {t("打开原申请页面（仅打开链接绝不自动标记已投递）↗", "Open official posting URL (human submit only) ↗")}
              </a>
            </div>
          )}
        </div>
      )}

      {matchedTasks.length > 0 ? (
        <div className={`p-2.5 rounded-lg border space-y-1.5 text-[10.5px] font-mono ${isLight ? "bg-white border-slate-200 text-slate-700" : "bg-black/55 border-white/10 text-slate-300"}`}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-bold opacity-80">{t("此阶段近期任务（全局）", "Recent tasks by stage (all jobs)")}</span>
            {activeJob && (
              <span className="text-[9.5px] opacity-75">
                {t(
                  `当前岗位匹配 ${matchedTasks.filter((item) => taskMatchesActiveJob(item, activeJob)).length}/${matchedTasks.length}`,
                  `Matched active job: ${matchedTasks.filter((item) => taskMatchesActiveJob(item, activeJob)).length}/${matchedTasks.length}`,
                )}
              </span>
            )}
          </div>
          {matchedTasks.map((task) => {
            const isForActiveJob = taskMatchesActiveJob(task, activeJob);
            return (
              <div key={task.id} className="flex items-center justify-between gap-2">
                <span className="truncate flex items-center gap-1.5 min-w-0">
                  {isForActiveJob && (
                    <span className={`px-1 py-0.2 rounded text-[9px] font-bold shrink-0 ${
                      isLight ? "bg-emerald-100 text-emerald-800 border border-emerald-300" : "bg-emerald-500/20 text-emerald-300"
                    }`}>
                      {t("本岗", "Target")}
                    </span>
                  )}
                  <span className="truncate">{task.kind} · {task.title}</span>
                </span>
                <RunLauncher taskId={task.id}/>
                <span className={`px-1.5 py-0.5 rounded text-[9.5px] shrink-0 ${
                  task.status === "completed"
                    ? "bg-emerald-500/15 text-emerald-500"
                    : task.status === "running"
                      ? "bg-cyan-500/15 text-cyan-500"
                      : "bg-amber-500/15 text-amber-500"
                }`}>
                  {t(...TASK_STATUS[task.status])}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 text-[10.5px] font-mono ${isLight ? "bg-slate-100 text-slate-600 border-slate-200" : "bg-black/55 text-slate-400 border-white/10"}`}>
          <span className="flex items-center gap-1.5">
            <PauseCircle className="w-3.5 h-3.5 shrink-0" />
            <span>
              {telemetry.authenticated
                ? t("暂无此阶段任务", "No tasks for this stage")
                : t("暂未取得本机任务概览，请确认已登录且本机服务可用。", "Task summary is unavailable. Check that you are signed in and the local service is running.")}
            </span>
          </span>
        </div>
      )}

      {(onAnalyzeActiveJob || onOpenActiveRecord || onOpenOpportunitySources || (node.tag === "INTERVIEW" && onOpenStarHud)) && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {onAnalyzeActiveJob && (
            <button
              type="button"
              onClick={onAnalyzeActiveJob}
              className="studio-dock-pill-active px-3.5 py-1.5 rounded-full text-[11px] font-bold transition-[transform,opacity,box-shadow] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] flex items-center gap-1"
            >
              <span>{t("送入顾问执行", "Run in advisor")}</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          )}
          {node.tag === "INTERVIEW" && onOpenStarHud && (
            <button
              type="button"
              onClick={onOpenStarHud}
              className={`px-3 py-1.5 rounded-full text-[11px] font-bold border flex items-center gap-1.5 transition-transform duration-150 active:scale-[0.97] ${
                isLight ? "bg-emerald-50 border-emerald-300 text-emerald-900" : "bg-emerald-500/15 border-emerald-400/35 text-emerald-300"
              }`}
            >
              <Mic className="w-3.5 h-3.5" />
              <span>{t("呼出 STAR 实时提词 HUD", "Toggle STAR Prompter HUD")}</span>
            </button>
          )}
          {onOpenActiveRecord && (
            <button
              type="button"
              onClick={onOpenActiveRecord}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-[transform,opacity,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${isLight ? "bg-white border-slate-300 text-slate-800 hover:bg-slate-100" : "bg-white/10 border-white/15 text-slate-100 hover:bg-white/15"}`}
            >
              {t("核对岗位记录", "Open opportunity")}
            </button>
          )}
          {!onAnalyzeActiveJob && onOpenOpportunitySources && (
            <button
              type="button"
              onClick={onOpenOpportunitySources}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-[transform,opacity,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${isLight ? "bg-white border-slate-300 text-slate-800 hover:bg-slate-100" : "bg-white/10 border-white/15 text-slate-100 hover:bg-white/15"}`}
            >
              {t("打开真实岗位库", "Open opportunities")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
