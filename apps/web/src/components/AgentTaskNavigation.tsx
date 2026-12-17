import { BookOpen, Compass, FileCheck2, MessagesSquare, ScanText, ArrowUpRight, ArrowLeft, Settings2, Pencil } from "lucide-react";
import { useUiPreferences } from "../lib/ui-preferences";
import { AgentWorkspaceCharacterStatus } from "./agent-workspace/AgentWorkspaceCharacterStatus";
import { CoveLauncher, MemoryNebulaLauncher, RunLauncher } from "./agent-runs/RunLauncher";
import "./agent-task-workspace.css";
import "./advisor-compact.css";

export type AgentTaskView = "job" | "resume" | "career" | "learning" | "practice" | "handoff";
export function AgentTaskNavigation({ active, onSelect, jobTitle, modeLabel, onBack, backLabel, onEdit, needsConfig, onConfig, onOpenArea, onTailor, tailoring }: { active: AgentTaskView | "growth" | "studio"; onSelect: (view: AgentTaskView) => void; jobTitle?: string; modeLabel?: string; onBack?: () => void; backLabel?: string; onEdit?: () => void; needsConfig?: boolean; onConfig?: () => void; onOpenArea?: (area: "growth" | "studio") => void; onTailor?: () => void; tailoring?: boolean }) {
  const { t } = useUiPreferences();
  const backTitle = backLabel ?? t("返回简历", "Back to resume");
  const tasks = [
    { id: "job", icon: ScanText, label: t("岗位研判", "Job analysis") },
    { id: "resume", icon: FileCheck2, label: t("简历与经历", "Resume & experience") },
    { id: "career", icon: Compass, label: t("职业规划", "Career direction") },
    { id: "learning", icon: BookOpen, label: t("学习提升", "Learning") },
    { id: "practice", icon: MessagesSquare, label: t("训练与面试", "Practice & interviews") },
  ] as const;
  return <header className="advisor-navigation advisor-navigation-compact">
    <h1 className="sr-only">{t("AI 顾问工作台", "AI Career Workspace")}</h1>
    <div className="advisor-nav-shell">
      {onBack && <button type="button" className="advisor-back" onClick={onBack} title={backTitle} aria-label={backTitle}><ArrowLeft size={15} /></button>}
      <select className="advisor-task-picker" aria-label={t("选择顾问任务", "Select advisor task")} value={active} onChange={event => {
        const view = event.target.value as typeof active;
        if (view === "growth" || view === "studio") onOpenArea?.(view);
        else onSelect(view);
      }}>
        {tasks.map(task => <option key={task.id} value={task.id}>{task.label}</option>)}
        {onOpenArea && <><option value="growth">{t("资料与练习", "Materials & exercises")}</option><option value="studio">{t("演练与证据", "Practice & evidence")}</option></>}
        <option value="handoff">{t("外部协作", "External collaboration")}</option>
      </select>
      <nav className="advisor-tasks" aria-label={t("顾问任务", "Advisor tasks")}>
        {tasks.map(({ id, icon: Icon, label }) => <button type="button" key={id} aria-current={active === id ? "page" : undefined} onClick={() => onSelect(id)}><Icon size={16} /><strong>{label}</strong></button>)}
        {onOpenArea && <><button type="button" aria-current={active === "growth" ? "page" : undefined} onClick={() => onOpenArea("growth")}><BookOpen size={16} /><strong>{t("资料与练习", "Materials & exercises")}</strong></button><button type="button" aria-current={active === "studio" ? "page" : undefined} onClick={() => onOpenArea("studio")}><FileCheck2 size={16} /><strong>{t("演练与证据", "Practice & evidence")}</strong></button></>}
      </nav>
      <button type="button" className="advisor-handoff" aria-label={t("外部协作", "External collaboration")} title={t("外部协作", "External collaboration")} aria-pressed={active === "handoff"} onClick={() => onSelect("handoff")}><ArrowUpRight size={14} /><span>{t("协作", "Collaborate")}</span></button>
    </div>
    <div className="advisor-context">
      <span className="advisor-target" title={jobTitle || modeLabel}>
        {!jobTitle && modeLabel && <span className="advisor-target-dot" aria-hidden="true" />}
        <span>{jobTitle || modeLabel || t("未选择目标岗位", "No target role")}</span>
      </span>
      <span className="advisor-context-spacer" />
      <AgentWorkspaceCharacterStatus />
      <RunLauncher placement="side"/>
      <CoveLauncher placement="side"/>
      <MemoryNebulaLauncher placement="side"/>
      {onEdit && <button type="button" className="advisor-context-action" onClick={onEdit}><Pencil size={12} />{t("编辑岗位", "Edit role")}</button>}
      {onTailor && <button type="button" className="advisor-context-action" aria-pressed={tailoring} onClick={onTailor}><FileCheck2 size={14} />{t("定制简历", "Resume tailoring task")}</button>}
      {needsConfig && <button type="button" className="advisor-context-action advisor-config-state" onClick={onConfig}><Settings2 size={12} />{t("配置模型", "Configure model")}</button>}
    </div>
  </header>;
}
