/** @jsxRuntime automatic */
import { BookmarkCheck, Code2, ShieldCheck, Sliders } from "lucide-react";
import type { InstalledMicroApp, VerifiedStarCardProjection } from "../../lib/micro-app-registry";
import type { Opportunity } from "../../lib/opportunities";
import type { UiTranslator } from "../../lib/ui-preferences";
import { openSystemSettings } from "../../lib/settings-navigation";
import { syncStarHudSession, toggleStarHudSession } from "../../lib/star-hud-bridge";
import { StudioRuntimeIcon } from "../StudioRuntimeIcon";
import { toSafeHttpUrl } from "../agent-workspace/safe-url";
import type { AgentKernelConfig } from "./AutopilotAgentSprites";
import type { ResolvedStudioAgent } from "./autopilot-agent-resolver";
import type { StudioNode } from "./autopilot-nodes";
import type { AutopilotKernelTelemetry } from "./autopilot-telemetry";
import type { JobPipelineItem } from "./CyberJobCard3D";
import { AutopilotJdGuardPanel, AutopilotStarDrillPanel } from "./AutopilotInlinePanels";
import { AutopilotNodeInspector } from "./AutopilotNodeInspector";
import { AutopilotCompensationPanel } from "./AutopilotCompensationPanel";
import { AutopilotSandboxFactoryPanel } from "./AutopilotSandboxFactoryPanel";

export interface AutopilotNodePanelsProps {
  theme: "light" | "dark";
  t: UiTranslator;
  activeNode: StudioNode;
  currentAgent: AgentKernelConfig;
  resolvedAgent: ResolvedStudioAgent;
  runtimeReady: boolean;
  runtimeStatus: string;
  activeJob: JobPipelineItem | null;
  savedJobsCount: number;
  claimCount: number;
  resumeSectionCount: number;
  kernelTelemetry: AutopilotKernelTelemetry;
  candidateStarCards: VerifiedStarCardProjection[];
  installedMicroApps: InstalledMicroApp[];
  buildStatus: "idle" | "building" | "success" | "error";
  buildingAppId: string | null;
  buildingBannerTitle: string;
  buildingStep: string;
  onTriggerToast: (title: string, desc: string) => void;
  onOpenInstalledApp: (app: InstalledMicroApp) => void;
  onTriggerSandboxBuild: (appId: string) => void;
  onOpenOpportunitySources?: () => void;
  onAnalyzeOpportunity?: (job: Opportunity) => void;
  onOpenOpportunity?: (id: string) => void;
}

export function AutopilotNodePanels({
  theme,
  t,
  activeNode,
  currentAgent,
  resolvedAgent,
  runtimeReady,
  runtimeStatus,
  activeJob,
  savedJobsCount,
  claimCount,
  resumeSectionCount,
  kernelTelemetry,
  candidateStarCards,
  installedMicroApps,
  buildStatus,
  buildingAppId,
  buildingBannerTitle,
  buildingStep,
  onTriggerToast,
  onOpenInstalledApp,
  onTriggerSandboxBuild,
  onOpenOpportunitySources,
  onAnalyzeOpportunity,
  onOpenOpportunity,
}: AutopilotNodePanelsProps) {
  const safeActiveJobSourceUrl = toSafeHttpUrl(activeJob?.sourceUrl);

  return (
    <div className="space-y-4">
      {activeNode.id === 1 && (
        <div className={`p-3.5 rounded-xl border space-y-2.5 ${theme === "light" ? "bg-slate-50 border-slate-200 shadow-sm" : "bg-black/45 border-white/10"}`}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2.5 min-w-0">
              <StudioRuntimeIcon agentId={currentAgent.id} className="w-8 h-8 shrink-0" />
              <div className="min-w-0">
                <div className={`text-xs font-bold truncate ${theme === "light" ? "text-slate-900" : "text-white"}`}>{resolvedAgent.consoleTitle}</div>
                <div className={`text-[11px] truncate ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>{resolvedAgent.sourceDescription}</div>
              </div>
            </div>
            <span className={`text-[10px] px-2 py-0.5 rounded border font-bold ${runtimeReady ? (theme === "light" ? "bg-emerald-100 text-emerald-900 border-emerald-300" : "bg-emerald-500/20 text-emerald-300 border-emerald-500/30") : theme === "light" ? "bg-amber-100 text-amber-900 border-amber-300" : "bg-amber-500/20 text-amber-300 border-amber-500/30"}`}>
              {runtimeStatus}
            </span>
          </div>
          <div className={`text-[11px] font-mono ${theme === "light" ? "text-slate-700" : "text-slate-300"}`}>
            {t("当前生效规格：", "Active spec: ")}{resolvedAgent.detailSpec}
          </div>
          <div className="flex items-center gap-2 flex-wrap pt-0.5">
            <button type="button" onClick={() => openSystemSettings("tools")} className="studio-header-btn px-2.5 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1.5">
              <Sliders className="w-3 h-3 text-cyan-500" />
              <span>{t("切换统一 Agent 来源 (CLI / 底座)", "Switch Agent source (CLI / base)")}</span>
            </button>
            <button type="button" onClick={() => openSystemSettings("connections")} className="studio-header-btn px-2.5 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1.5">
              <Code2 className="w-3 h-3 text-emerald-500" />
              <span>{t("配置 API 模型 / ChatGPT 套餐", "Configure API model / ChatGPT plan")}</span>
            </button>
          </div>
        </div>
      )}

      {activeNode.id === 6 && <AutopilotJdGuardPanel theme={theme} activeJob={activeJob} />}

      {activeNode.id === 18 && (
        <AutopilotStarDrillPanel
          theme={theme}
          cards={candidateStarCards}
          onProjectToHud={(activeIdx, lang) => {
            const selectedCard = candidateStarCards[activeIdx];
            void syncStarHudSession({
              cards: candidateStarCards,
              activeCardId: selectedCard?.id,
              lang,
              open: true,
            });
            onTriggerToast(
              t("✦ 已投射至 STAR 提词 HUD", "Projected to STAR HUD"),
              t("可按 ⌘+Shift+H 随时切换置顶毛玻璃提词窗", "Press ⌘+Shift+H anytime to toggle HUD"),
            );
          }}
        />
      )}

      {activeNode.id === 11 && (
        <div className="space-y-3">
          <div className={`flex items-center justify-between pb-2 border-b gap-2 flex-wrap ${theme === "light" ? "border-slate-200" : "border-white/10"}`}>
            <h3 className={`text-sm font-bold flex items-center gap-2 ${theme === "light" ? "text-slate-900" : "text-cyan-300"}`}>
              <Code2 className="w-4 h-4 text-cyan-500" />
              <span>{t(`结构化 Diff 准备 · 绑定本地 FactBase (${claimCount} 条要点)`, `Structured diff setup · linked to local FactBase (${claimCount} claims)`)}</span>
            </h3>
            <span className={`text-[10px] px-2 py-0.5 rounded border ${theme === "light" ? "bg-emerald-100 text-emerald-900 border-emerald-300 font-bold" : "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"}`}>
              {t("0 虚构参数 · 仅保留事实锚定", "0 invented parameters · grounded in FactBase only")}
            </span>
          </div>

          {activeJob ? (
            <div className={`p-3.5 rounded-xl border space-y-2.5 ${theme === "light" ? "bg-slate-50 border-slate-200 shadow-sm" : "bg-black/50 border-white/10"}`}>
              <div className="flex items-center justify-between text-[11px] gap-2 flex-wrap">
                <span className={`font-bold ${theme === "light" ? "text-slate-900" : "text-white"}`}>{activeJob.company} · {activeJob.role}</span>
                <span className="text-cyan-500 font-mono">
                  {t(`已存档材料 ${activeJob.materialsCount} 份 · 当前简历 ${resumeSectionCount} 段经历`, `Archived materials: ${activeJob.materialsCount} · Resume entries: ${resumeSectionCount}`)}
                </span>
              </div>
              <p className={`text-[11px] leading-relaxed ${theme === "light" ? "text-slate-600" : "text-slate-300"}`}>
                {t("结构化 old -> new 改写 Diff 仅在你将此真实岗位送入本地顾问并完成 FactBase 对齐后生成，此处不预设虚构改写结果。", "Structured old -> new rewrite diffs are produced only after Advisor reviews this saved job against your FactBase; no synthetic rewrites are pre-filled.")}
              </p>
              <div className="flex items-center gap-2 flex-wrap pt-1">
                {onAnalyzeOpportunity && (
                  <button type="button" onClick={() => onAnalyzeOpportunity(activeJob.sourceJob)} className="px-3 py-1.5 rounded-lg text-xs font-bold bg-cyan-500 text-slate-950 hover:bg-cyan-400 transition-[transform,opacity,background-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]">
                    {t("送入顾问生成 Diff 建议", "Send to Advisor for rewrite diffs")}
                  </button>
                )}
                {onOpenOpportunity && (
                  <button type="button" onClick={() => onOpenOpportunity(activeJob.id)} className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-[transform,opacity,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${theme === "light" ? "bg-white border-slate-300 text-slate-700 hover:bg-slate-100" : "bg-white/10 border-white/15 text-slate-200 hover:bg-white/15"}`}>
                    {t("查看岗位与已存档材料", "View job & materials")}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className={`p-3.5 rounded-xl border text-[11px] ${theme === "light" ? "bg-slate-50 border-slate-200 text-slate-600" : "bg-black/40 border-white/10 text-slate-400"}`}>
              {t("请先保存并选择一个真实岗位，再生成基于 FactBase 的结构化简历润色 Diff。", "Save and select a real opportunity first before generating FactBase-anchored resume diffs.")}
            </div>
          )}
        </div>
      )}

      {activeNode.id === 13 && (
        <div className="space-y-3">
          <div className={`flex items-center justify-between pb-2 border-b gap-2 flex-wrap ${theme === "light" ? "border-slate-200" : "border-white/10"}`}>
            <h3 className={`text-sm font-bold flex items-center gap-2 ${theme === "light" ? "text-slate-900" : "text-cyan-300"}`}>
              <BookmarkCheck className="w-4 h-4 text-cyan-500" />
              <span>{t("简历版式与真实投递材料状态", "Resume layout and real application material status")}</span>
            </h3>
            <span className={`text-[10px] font-bold ${theme === "light" ? "text-emerald-700" : "text-emerald-400"}`}>
              {t("只展示本地真实计数 · 无预填评分", "Live local counts only · no pre-filled scores")}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-3 tabular-nums">
            <div className={`p-3 rounded-xl border text-center ${theme === "light" ? "bg-slate-50 border-slate-200" : "bg-black/40 border-white/10"}`}>
              <div className={`text-xl font-black ${theme === "light" ? "text-emerald-700" : "text-emerald-400"}`}>{resumeSectionCount}</div>
              <div className={`text-[10px] mt-1 ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>{t("当前投影简历经历", "Projected resume entries")}</div>
            </div>
            <div className={`p-3 rounded-xl border text-center ${theme === "light" ? "bg-slate-50 border-slate-200" : "bg-black/40 border-white/10"}`}>
              <div className={`text-xl font-black ${theme === "light" ? "text-cyan-700" : "text-cyan-400"}`}>{claimCount}</div>
              <div className={`text-[10px] mt-1 ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>{t("FactBase 可用事实要点", "Available FactBase claims")}</div>
            </div>
            <div className={`p-3 rounded-xl border text-center ${theme === "light" ? "bg-slate-50 border-slate-200" : "bg-black/40 border-white/10"}`}>
              <div className={`text-xl font-black ${theme === "light" ? "text-amber-700" : "text-amber-400"}`}>{activeJob ? activeJob.materialsCount : 0}</div>
              <div className={`text-[10px] mt-1 ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>{t("该岗位已存档材料快照", "Archived job snapshots")}</div>
            </div>
          </div>

          <div className={`p-3 rounded-xl border text-[11px] space-y-2 ${theme === "light" ? "bg-slate-50 border-slate-200 text-slate-700" : "bg-[#0B121C] border-[#1E2E42] text-slate-300"}`}>
            {activeJob ? (
              <>
                <div className="font-bold">{activeJob.company} · {activeJob.role}</div>
                <div>{t("如需核查该岗位的关键词覆盖与版式适配，请送入顾问运行实时比对，不要依赖预设虚假百分比。", "Run Advisor against this saved job to inspect keyword fit and formatting with real execution receipts.")}</div>
              </>
            ) : (
              <div>{t("保存真实岗位并在顾问中心执行分析后，这里会关联对应岗位的材料快照数量。", "Save a real opportunity and analyze it in Advisor to track archived material snapshots here.")}</div>
            )}
          </div>
        </div>
      )}

      {activeNode.id === 10 && (
        <div className="space-y-3">
          <div className={`flex items-center justify-between pb-2 border-b gap-2 flex-wrap ${theme === "light" ? "border-slate-200" : "border-white/10"}`}>
            <h3 className={`text-sm font-bold flex items-center gap-2 ${theme === "light" ? "text-slate-900" : "text-cyan-300"}`}>
              <ShieldCheck className="w-4 h-4 text-cyan-500" />
              <span>{activeJob ? `${activeJob.company} · ${t("来源与原始记录核对", "Source and provenance check")}` : t("企业来源与原始记录核对", "Source and provenance check")}</span>
            </h3>
            <span className={`text-[10px] font-bold ${theme === "light" ? "text-emerald-700" : "text-emerald-400"}`}>
              {t("以已保存记录与原链接为准", "Grounded in saved record & source URL")}
            </span>
          </div>

          {activeJob ? (
            <>
              <div className="grid grid-cols-2 gap-3 text-[11px]">
                <div className={`p-3 rounded-xl border ${theme === "light" ? "bg-slate-50 border-slate-200" : "bg-black/40 border-white/10"}`}>
                  <span className={theme === "light" ? "text-slate-500" : "text-slate-400"}>{t("采集来源平台：", "Source platform: ")}</span>
                  <div className={`font-bold mt-1 ${theme === "light" ? "text-slate-900" : "text-white"}`}>{activeJob.sourcePlatform}</div>
                </div>
                <div className={`p-3 rounded-xl border ${theme === "light" ? "bg-slate-50 border-slate-200" : "bg-black/40 border-white/10"}`}>
                  <span className={theme === "light" ? "text-slate-500" : "text-slate-400"}>{t("地点 / 披露薪资：", "Location / disclosed salary: ")}</span>
                  <div className={`font-bold mt-1 ${theme === "light" ? "text-slate-900" : "text-white"}`}>{activeJob.city} · {activeJob.salary}</div>
                </div>
              </div>

              <div className={`p-3 rounded-xl border text-[11px] ${theme === "light" ? "bg-cyan-50 border-cyan-200 text-cyan-950" : "bg-cyan-950/25 border-cyan-500/30 text-cyan-200"}`}>
                <div className={`font-bold mb-1 ${theme === "light" ? "text-cyan-800" : "text-cyan-400"}`}>{t("原始发布链接：", "Original posting URL: ")}</div>
                {safeActiveJobSourceUrl ? (
                  <a href={safeActiveJobSourceUrl} target="_blank" rel="noopener noreferrer" className="underline break-all">
                    {safeActiveJobSourceUrl}
                  </a>
                ) : (
                  <p>{t("未附带有效 HTTP/HTTPS 原始链接；工商信息、劳动仲裁与真伪验证需打开原站点或由用户自行补录。", "No valid HTTP/HTTPS source URL saved yet; verify company registration and original posting manually or link its URL.")}</p>
                )}
              </div>

              <div className={`p-3 rounded-xl border text-[11px] space-y-2 ${theme === "light" ? "bg-slate-50 border-slate-200 text-slate-700" : "bg-black/40 border-white/10 text-slate-300"}`}>
                <div className="font-bold">{t(`沟通记录 (${activeJob.communicationsCount}) · 下一步跟进：`, `Communications (${activeJob.communicationsCount}) · Next action:`)}</div>
                <p>{activeJob.nextAction}</p>
              </div>
            </>
          ) : (
            <div className={`p-3.5 rounded-xl border text-[11px] ${theme === "light" ? "bg-slate-50 border-slate-200 text-slate-600" : "bg-black/40 border-white/10 text-slate-400"}`}>
              {t("保存真实岗位后，此处会展示其采集来源、发布链接与沟通记录。", "Save a real opportunity to inspect its source platform, original link, and follow-up records here.")}
            </div>
          )}
        </div>
      )}

      {activeNode.id === 19 && <AutopilotCompensationPanel theme={theme} t={t} activeJob={activeJob} />}

      {activeNode.id === 20 && (
        <AutopilotSandboxFactoryPanel
          theme={theme}
          t={t}
          installedMicroApps={installedMicroApps}
          buildStatus={buildStatus}
          buildingAppId={buildingAppId}
          buildingBannerTitle={buildingBannerTitle}
          buildingStep={buildingStep}
          onOpenInstalledApp={onOpenInstalledApp}
          onTriggerSandboxBuild={onTriggerSandboxBuild}
        />
      )}

      {![10, 11, 13, 19, 20].includes(activeNode.id) && (
        <AutopilotNodeInspector
          node={activeNode}
          theme={theme}
          savedJobsCount={savedJobsCount}
          claimCount={claimCount}
          telemetry={kernelTelemetry}
          activeJob={activeJob}
          onOpenOpportunitySources={onOpenOpportunitySources}
          onAnalyzeActiveJob={activeJob && onAnalyzeOpportunity ? () => onAnalyzeOpportunity(activeJob.sourceJob) : undefined}
          onOpenActiveRecord={activeJob && onOpenOpportunity ? () => onOpenOpportunity(activeJob.id) : undefined}
          onOpenStarHud={activeNode.id === 18 ? undefined : () => toggleStarHudSession(candidateStarCards)}
        />
      )}
    </div>
  );
}
