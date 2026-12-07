/** @jsxRuntime automatic */
import { ChevronRight, Lock, Orbit } from "lucide-react";
import type { Opportunity } from "../../lib/opportunities";
import type { UiTranslator } from "../../lib/ui-preferences";
import { openSystemSettings } from "../../lib/settings-navigation";
import { StudioRuntimeIcon } from "../StudioRuntimeIcon";
import { Button, EmptyState } from "../../design-system";
import { toSafeHttpUrl } from "../agent-workspace/safe-url";
import type { AgentKernelConfig } from "./AutopilotAgentSprites";
import type { ResolvedStudioAgent } from "./autopilot-agent-resolver";
import type { StudioNode } from "./autopilot-nodes";
import type { JobPipelineItem } from "./CyberJobCard3D";
import {
  formatNodeFlowSummary,
  type ActiveJobSignalSlice,
  type AutopilotProjectionContext,
} from "./autopilot-stage-projector";

export interface AutopilotFlowViewProps {
  theme: "light" | "dark";
  t: UiTranslator;
  currentAgent: AgentKernelConfig;
  resolvedAgent: ResolvedStudioAgent;
  operatorName: string;
  operatorRole: string;
  runtimeStatus: string;
  claimCount: number;
  resumeSectionCount: number;
  opportunityError: string;
  loadingOpportunities: boolean;
  jobs: JobPipelineItem[];
  activeJob: JobPipelineItem | null;
  activeJobStageLabel: string;
  activeNode: StudioNode;
  visibleCapabilityFlow: Array<StudioNode & { isCurrent: boolean }>;
  projectionCtx: AutopilotProjectionContext;
  activeSignalSlice: ActiveJobSignalSlice | null;
  onSelectJob: (id: string) => void;
  onInspectNode: (nodeIndex: number) => void;
  onOpenInspector: () => void;
  onAnalyzeOpportunity?: (job: Opportunity) => void;
  onOpenOpportunity?: (id: string) => void;
  onOpenOpportunitySources?: () => void;
  onRefreshOpportunities?: () => void;
}

export function AutopilotFlowView({
  theme,
  t,
  currentAgent,
  resolvedAgent,
  operatorName,
  operatorRole,
  runtimeStatus,
  claimCount,
  resumeSectionCount,
  opportunityError,
  loadingOpportunities,
  jobs,
  activeJob,
  activeJobStageLabel,
  activeNode,
  visibleCapabilityFlow,
  projectionCtx,
  activeSignalSlice,
  onSelectJob,
  onInspectNode,
  onOpenInspector,
  onAnalyzeOpportunity,
  onOpenOpportunity,
  onOpenOpportunitySources,
  onRefreshOpportunities,
}: AutopilotFlowViewProps) {
  const safeSourceUrl = toSafeHttpUrl(activeJob?.sourceUrl);

  return (
    <div className="space-y-3">
      <div
        style={{
          backgroundColor: "var(--ap-tone-37)",
          borderColor: "var(--ap-tone-36)",
        }}
        className={`px-3.5 py-2.5 rounded-2xl border flex items-center gap-3 ${
          theme === "light"
            ? "shadow-[0_2px_10px_-4px_rgba(15,23,42,0.05),inset_0_1px_0_rgba(255,255,255,0.96)]"
            : "shadow-[0_8px_22px_-8px_rgba(4,8,18,0.45),inset_0_1px_0_rgba(255,255,255,0.12)]"
        }`}
      >
        <div className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 p-1.5 ${theme === "light" ? "bg-white border-slate-200/80 shadow-xs" : "bg-white/[0.04] border-white/10"}`}>
          <StudioRuntimeIcon agentId={currentAgent.id} className="w-7 h-7" />
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className={`text-[13px] font-semibold tracking-[-0.015em] flex items-center gap-2 m-0 ${theme === "light" ? "text-slate-900" : "text-white"}`}>
              <span>{t("BetterMe Autopilot 工作台", "BetterMe Autopilot workbench")} · {operatorName}</span>
              <span className={`text-[10.5px] px-2 py-[1px] rounded-full border font-medium ${theme === "light" ? "bg-sky-50 text-sky-800 border-sky-200/90" : "bg-cyan-500/15 text-cyan-300 border-cyan-500/30"}`}>
                {t("真实数据模式", "Real data")} · {runtimeStatus}
              </span>
            </h2>
            <div className={`flex items-center gap-1 text-[10.5px] font-mono tabular-nums font-semibold ${theme === "light" ? "text-emerald-700 bg-emerald-50/90 px-2 py-[1px] rounded-full border border-emerald-200/80" : "text-emerald-300 bg-emerald-500/10 px-2 py-[1px] rounded-full border border-emerald-500/25"}`}>
              <Lock className="w-2.5 h-2.5" />
              <span>{t(`FactBase ${claimCount} 要点 · ${resumeSectionCount} 段经历`, `FactBase ${claimCount} · ${resumeSectionCount} entries`)}</span>
            </div>
          </div>

          <div className={`text-[11px] flex items-center justify-between gap-2 flex-wrap ${theme === "light" ? "text-slate-500" : "text-slate-400"}`}>
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              <span className={theme === "light" ? "text-slate-700 font-medium" : "text-slate-200"}>{operatorRole}</span>
              <span className="opacity-40">·</span>
              <span className="font-mono text-[10.5px] truncate">{resolvedAgent.detailSpec}</span>
              <button
                type="button"
                onClick={() => openSystemSettings(resolvedAgent.settingsSection)}
                className={`text-[10.5px] font-medium hover:underline inline-flex items-center gap-1 ${theme === "light" ? "text-[#0B5CAB]" : "text-cyan-400"}`}
              >
                <span>{t("切换 Agent", "Switch Agent")} ›</span>
              </button>
            </div>
            <span className="text-[10.5px] opacity-80">{t("沙箱边界受控 · 本人确认投递", "Sandboxed · Human-confirmed delivery")}</span>
          </div>
        </div>
      </div>

      {opportunityError && (
        <div role="alert" className={`p-3 rounded-xl border text-xs font-mono ${theme === "light" ? "bg-rose-50 border-rose-200 text-rose-800" : "bg-rose-950/30 border-rose-500/35 text-rose-200"}`}>
          <strong>{t("读取本地机会库失败：", "Failed to read local opportunity library: ")}</strong>
          <span>{opportunityError}</span>
        </div>
      )}

      {activeJob ? (
        <div className="space-y-2.5">
          <div className={`p-3 rounded-xl border flex items-center justify-between gap-2 flex-wrap ${theme === "light" ? "bg-slate-50 border-slate-200 text-slate-800" : "bg-black/40 border-white/10 text-cyan-300"}`}>
            <div className={`flex items-center gap-2 font-mono min-w-0 ${theme === "light" ? "text-slate-900 font-semibold" : "text-cyan-300"}`}>
              <span className="font-bold text-cyan-600">&gt;</span>
              <span className="truncate">/autopilot --target="{activeJob.company}" --pipeline=real</span>
            </div>
            <button
              type="button"
              onClick={onOpenInspector}
              className={`text-[10px] hover:underline flex items-center gap-1 font-mono font-bold shrink-0 ${theme === "light" ? "text-amber-700" : "text-amber-300"}`}
            >
              <span>{t(`[展开 #${activeNode.code} 工件]`, `[Expand #${activeNode.code} artifact]`)}</span>
              <ChevronRight className="w-3 h-3" />
            </button>
          </div>

          {jobs.length > 1 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              {jobs.map((j) => (
                <button
                  key={j.id}
                  type="button"
                  onClick={() => onSelectJob(j.id)}
                  className={`px-2 py-1 rounded-lg border text-[10.5px] font-mono transition-[transform,opacity,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${
                    activeJob.id === j.id
                      ? "bg-cyan-500 text-slate-950 border-cyan-400 font-bold"
                      : theme === "light"
                        ? "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
                        : "bg-white/[0.04] border-white/10 text-slate-300 hover:bg-white/[0.08]"
                  }`}
                >
                  {j.company} · {j.role}
                </button>
              ))}
            </div>
          )}

          <div
            data-job-id={activeJob.id}
            className={`p-3.5 rounded-xl border space-y-2 ${theme === "light" ? "bg-white border-slate-200 shadow-sm text-slate-800" : "bg-black/45 border-white/10 text-slate-200"}`}
          >
            <div className="flex items-start justify-between gap-2 flex-wrap">
              <div className="min-w-0">
                <div className={`text-sm font-bold truncate ${theme === "light" ? "text-slate-900" : "text-white"}`}>{activeJob.role}</div>
                <div className={`text-[11px] ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>{activeJob.company} · {activeJob.sourcePlatform}</div>
              </div>
              <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${theme === "light" ? "bg-emerald-50 text-emerald-800 border-emerald-200" : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"}`}>
                {activeJobStageLabel}
              </span>
            </div>

            <div className={`flex flex-wrap gap-2 text-[10.5px] font-mono ${theme === "light" ? "text-slate-600" : "text-slate-300"}`}>
              <span>{t("地点: ", "Location: ")}{activeJob.city}</span>
              <span>•</span>
              <span>{t("薪资: ", "Salary: ")}{activeJob.salary}</span>
              <span>•</span>
              <span>{activeJob.workHours}</span>
              <span>•</span>
              <span>{t(`材料 ${activeJob.materialsCount} · 沟通 ${activeJob.communicationsCount}`, `Materials ${activeJob.materialsCount} · Comms ${activeJob.communicationsCount}`)}</span>
            </div>

            <div className={`text-[11px] ${theme === "light" ? "text-slate-700" : "text-slate-300"}`}>{activeJob.nextAction}</div>

            <div className="pt-1 flex items-center gap-2 flex-wrap">
              {onAnalyzeOpportunity && (
                <button
                  type="button"
                  onClick={() => onAnalyzeOpportunity(activeJob.sourceJob)}
                  className="studio-dock-pill-active px-3.5 py-1.5 rounded-full text-[11px] font-bold transition-[transform,opacity,box-shadow] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
                >
                  {t("送入顾问核验", "Run Advisor review")} ➔
                </button>
              )}
              {onOpenOpportunity && (
                <button
                  type="button"
                  onClick={() => onOpenOpportunity(activeJob.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-[transform,opacity,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${
                    theme === "light" ? "bg-slate-100 border-slate-300 text-slate-800 hover:bg-slate-200" : "bg-white/10 border-white/15 text-slate-100 hover:bg-white/15"
                  }`}
                >
                  {t("核对岗位记录", "Open saved record")}
                </button>
              )}
              {safeSourceUrl && (
                <a href={safeSourceUrl} target="_blank" rel="noopener noreferrer" className="text-[11px] text-cyan-500 hover:underline font-mono ml-auto">
                  {t("查看原始发布链接", "Original source URL")} ↗
                </a>
              )}
            </div>
          </div>
        </div>
      ) : loadingOpportunities ? (
        <div className={`p-4 rounded-xl border text-xs font-mono ${theme === "light" ? "bg-slate-50 border-slate-200 text-slate-600" : "bg-black/40 border-white/10 text-slate-400"}`}>
          {t("正在读取本地已保存的真实岗位…", "Loading locally saved opportunities…")}
        </div>
      ) : (
        <EmptyState
          compact
          align="start"
          icon={<Orbit size={18} />}
          title={t("当前还没有接入真实岗位", "No real opportunities saved yet")}
          description={t("本工坊严格只绑定本地真实机会库与 FactBase 事实经历；在保存首批岗位前，不注入任何模拟公司、薪资、ATS 分数或背调结论。", "This studio binds strictly to your saved opportunities and local FactBase—no demo companies, salaries, ATS scores, or synthetic checks are generated.")}
          actions={
            <>
              {onOpenOpportunitySources && <Button variant="primary" size="xs" onClick={onOpenOpportunitySources}>{t("接入真实岗位", "Connect real opportunities")}</Button>}
              {onRefreshOpportunities && <Button variant="secondary" size="xs" onClick={onRefreshOpportunities}>{t("刷新机会库", "Refresh library")}</Button>}
            </>
          }
        />
      )}

      <div className="space-y-2 pt-1 font-mono">
        {visibleCapabilityFlow.map((item) => (
          <div key={item.id} className="space-y-0.5">
            <div className={`flex items-center justify-between ${theme === "light" ? "text-slate-800" : "text-slate-200"}`}>
              <div className="flex items-center gap-2">
                <span style={{ color: item.isCurrent ? currentAgent.primaryHex : "#64748B" }} className="font-bold">●</span>
                <span className={`font-bold ${theme === "light" ? "text-slate-900" : "text-white"}`}>#{item.code} {item.name}</span>
                <span className={`text-[11px] ${theme === "light" ? "text-slate-500" : "text-slate-400"}`}>({item.cmdTitle})</span>
              </div>
            </div>
            <div className={`pl-4 flex items-center justify-between gap-2 text-[11px] ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
              <span className="truncate">⎿ {formatNodeFlowSummary(item, projectionCtx, activeSignalSlice, t)}</span>
              <button
                type="button"
                onClick={() => onInspectNode(item.id - 1)}
                className={`hover:underline font-bold shrink-0 ${theme === "light" ? "text-cyan-700 hover:text-cyan-900" : "text-cyan-400"}`}
              >
                {t("[查看工件 ➔]", "[Inspect node ➔]")}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
