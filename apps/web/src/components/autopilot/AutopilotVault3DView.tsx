/** @jsxRuntime automatic */
import { useCallback, useState } from "react";
import { Orbit } from "lucide-react";
import type { Opportunity } from "../../lib/opportunities";
import type { UiTranslator } from "../../lib/ui-preferences";
import type { AgentKernelConfig } from "./AutopilotAgentSprites";
import { CyberJobCard3D, type JobPipelineItem } from "./CyberJobCard3D";
import { stageLabel } from "./autopilot-pipeline-mappers";

export interface AutopilotVault3DViewProps {
  theme: "light" | "dark";
  t: UiTranslator;
  jobs: JobPipelineItem[];
  currentAgent: AgentKernelConfig;
  onAnalyzeOpportunity?: (job: Opportunity) => void;
  onOpenOpportunity?: (id: string) => void;
  onOpenOpportunitySources?: () => void;
  onBackToStudio: () => void;
  onInspectInStudio: (id: string, company: string) => void;
}

export function AutopilotVault3DView({
  theme,
  t,
  jobs,
  currentAgent,
  onAnalyzeOpportunity,
  onOpenOpportunity,
  onOpenOpportunitySources,
  onBackToStudio,
  onInspectInStudio,
}: AutopilotVault3DViewProps) {
  const [flipped3DMap, setFlipped3DMap] = useState<Record<string, boolean>>({});
  const [space3DLayout, setSpace3DLayout] = useState<"grid" | "carousel">("grid");

  const handleToggleFlip = useCallback((id: string) => {
    setFlipped3DMap((p) => ({ ...p, [id]: !p[id] }));
  }, []);

  return (
    <div className="studio-vault w-full h-full max-w-[1680px] overflow-y-auto p-4 flex flex-col justify-between">
      <div className={`flex items-center justify-between pb-3 border-b gap-2 flex-wrap ${theme === "light" ? "border-slate-200" : "border-white/10"}`}>
        <div className="font-mono">
          <h2 className={`text-base font-bold flex items-center gap-2 ${theme === "light" ? "text-slate-900" : "text-white"}`}>
            <Orbit className="w-4 h-4 text-cyan-500" />
            <span>{t(`3D 机会金库 · 立体背调卡册 (${jobs.length})`, `3D opportunity vault · research card album (${jobs.length})`)}</span>
          </h2>
          <p className={`text-[11px] ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
            {t("仅展示本地机会库已保存的真实岗位；支持 3D 悬停光影、180° 翻转查看跟进与材料快照，并一键送入顾问。", "Displays only real saved opportunities; hover for 3D lighting, flip 180° for follow-up & materials, or send directly to Advisor.")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSpace3DLayout((prev) => (prev === "grid" ? "carousel" : "grid"))}
            className="studio-vault-secondary-btn px-3 py-1 rounded-lg text-xs font-mono border whitespace-nowrap"
          >
            {space3DLayout === "grid" ? t("切换 3D 环视轮播", "Switch to 3D carousel") : t("切换 2x2 网格", "Switch to 2x2 grid")}
          </button>
          <button
            type="button"
            onClick={onBackToStudio}
            className="studio-vault-primary-btn px-3 py-1 rounded-lg text-xs font-mono font-bold whitespace-nowrap shadow"
          >
            {t("返回 20-Node 工坊", "Back to the 20-Node studio")}
          </button>
        </div>
      </div>

      {jobs.length > 0 ? (
        <div className={`studio-vault-list grid gap-4 my-auto py-4 ${space3DLayout === "carousel" ? "grid-cols-1 md:grid-cols-2 max-w-[920px] mx-auto w-full" : "grid-cols-1 md:grid-cols-2 lg:grid-cols-4"}`}>
          {jobs.map((j) => (
            <CyberJobCard3D
              key={j.id}
              job={j}
              agent={currentAgent}
              isFlipped={Boolean(flipped3DMap[j.id])}
              stageLabelText={stageLabel(j.stage3D, t)}
              onToggleFlip={() => handleToggleFlip(j.id)}
              onAnalyze={onAnalyzeOpportunity}
              onOpenRecord={onOpenOpportunity}
              onInspectInStudio={(id) => onInspectInStudio(id, j.company)}
              theme={theme}
            />
          ))}
        </div>
      ) : (
        <div className={`my-auto mx-auto max-w-lg p-6 rounded-2xl border text-center space-y-3 ${theme === "light" ? "bg-white border-slate-200 shadow-sm text-slate-700" : "bg-[#0B121D] border-[#1E2E42] text-slate-300"}`}>
          <div className={`text-base font-bold ${theme === "light" ? "text-slate-900" : "text-white"}`}>
            {t("3D 机会金库暂无真实收藏岗位", "No real saved opportunities in the 3D vault yet")}
          </div>
          <p className="text-xs leading-relaxed opacity-85">
            {t("接入并保存任意真实招聘岗位后，系统会在这里生成对应 3D 机会立体卡，零虚构公司与薪资。", "Save any real job opportunity to see its 3D opportunity card here—no demo companies or fabricated pay are injected.")}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {onOpenOpportunitySources && (
              <button type="button" onClick={onOpenOpportunitySources} className="studio-vault-primary-btn px-3.5 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap">
                {t("接入真实岗位", "Connect real opportunities")}
              </button>
            )}
            <button type="button" onClick={onBackToStudio} className="studio-vault-secondary-btn px-3.5 py-1.5 rounded-lg text-xs font-bold border whitespace-nowrap">
              {t("返回 20-Node 工坊", "Back to the 20-Node studio")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
