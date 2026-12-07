import { memo } from "react";
import type { Experience, FactClaim, TextStyleRange } from "@better-me/core";
import { ChevronRight, GripVertical, Plus, Trash2 } from "lucide-react";
import { Button, SelectMenu, type useSortableList } from "../design-system";
import type { IssueNavigationRequest } from "../lib/issue-navigation";
import { ClaimOwnershipSelector } from "./ClaimOwnershipSelector";
import { FactClaimItem, type TranslateFn, type ViewMode } from "./FactEditorClaimItem";
import { TagListEditor } from "./TagListEditor";

const ExperienceMetadataDetails = memo(function ExperienceMetadataDetails({
  expId,
  expType,
  expOwnership,
  expOrg,
  expTitle,
  expStart,
  expEnd,
  expProjectName,
  expTechStack,
  viewMode,
  experienceTypes,
  t,
  onUpdateExperience,
}: {
  expId: string;
  expType: Experience["type"];
  expOwnership: Experience["ownership"];
  expOrg: Experience["org"];
  expTitle: Experience["title"];
  expStart: Experience["start"];
  expEnd: Experience["end"];
  expProjectName: Experience["projectName"];
  expTechStack: Experience["techStack"];
  viewMode: ViewMode;
  experienceTypes: { value: Experience["type"]; label: string }[];
  t: TranslateFn;
  onUpdateExperience: (id: string, updater: (exp: Experience) => Experience) => void;
}) {
  return (
    <details className="experience-metadata" open={!expOrg.zh.trim() || !expTitle.zh.trim() || !expStart ? true : undefined}>
      <summary><span>{t("公司、职位与任职时间", "Organization, role & dates")}</span><span className="metadata-edit">{t("编辑", "Edit")} <Plus size={13} /></span></summary>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div>
          <label htmlFor={`experience-type-${expId}`} className="mb-1.5 block text-xs font-medium text-slate-600">{t("经历类型", "Experience type")}</label>
          <SelectMenu
            id={`experience-type-${expId}`}
            fullWidth
            ariaLabel={t("经历类型", "Experience type")}
            value={expType}
            options={experienceTypes}
            onChange={(nextType) => onUpdateExperience(expId, (item) => ({ ...item, type: nextType as Experience["type"] }))}
          />
        </div>
        {expType !== "education" && (
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-600">{t("默认贡献归属度 (Ownership)", "Default contribution ownership")}</label>
            <ClaimOwnershipSelector
              fullWidth
              mode="experience"
              value={expOwnership}
              ariaLabel={t(`${expOrg.zh || expOrg.en || t("新经历", "New experience")} · 贡献归属度`, `${expOrg.zh || expOrg.en || t("New experience", "New experience")} · Ownership`)}
              onChange={(nextOwn) => onUpdateExperience(expId, (item) => ({ ...item, ownership: nextOwn }))}
            />
          </div>
        )}
        {viewMode !== "en" && (
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              {t("公司 / 机构 (中文)", "Company / organization (Chinese)")}</label>
            <input
              type="text"
              value={expOrg.zh}
              placeholder={t("填写实际机构 / 学校名称", "Enter the actual organization / school name")}
              onChange={(e) => onUpdateExperience(expId, (it) => ({ ...it, org: { ...it.org, zh: e.target.value } }))}
              className="w-full h-[34px] rounded-[9px] border border-[var(--color-line)] px-3 text-[13px] outline-none focus:border-[var(--color-accent)]"
            />
          </div>
        )}

        {(viewMode === "bilingual" || viewMode === "en") && (
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              Organization (English)
            </label>
            <input
              type="text"
              value={expOrg.en ?? ""}
              placeholder="Optional English organization"
              onChange={(e) => onUpdateExperience(expId, (it) => ({ ...it, org: { ...it.org, en: e.target.value } }))}
              className="w-full h-[34px] rounded-[9px] border border-[var(--color-line)] px-3 text-[13px] outline-none focus:border-[var(--color-accent)]"
            />
          </div>
        )}

        {viewMode !== "en" && (
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              {t("职位 / 角色 / 学位 (中文)", "Title / role / degree (Chinese)")}</label>
            <input
              type="text"
              value={expTitle.zh}
              placeholder={t("填写实际职位、角色或学位专业", "Enter your actual title, role or degree subject")}
              onChange={(e) => onUpdateExperience(expId, (it) => ({ ...it, title: { ...it.title, zh: e.target.value } }))}
              className="w-full h-[34px] rounded-[9px] border border-[var(--color-line)] px-3 text-[13px] outline-none focus:border-[var(--color-accent)]"
            />
          </div>
        )}

        {viewMode !== "zh" && (
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-600">Title / Role / Degree (English)</label>
            <input
              type="text"
              value={expTitle.en ?? ""}
              placeholder="Optional English title / degree"
              onChange={(event) => onUpdateExperience(expId, (item) => ({ ...item, title: { ...item.title, en: event.target.value } }))}
              className="w-full h-[34px] rounded-[9px] border border-[var(--color-line)] px-3 text-[13px] outline-none focus:border-[var(--color-accent)]"
            />
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1.5">
            {t("起始月份 (YYYY-MM)", "Start month (YYYY-MM)")}</label>
          <input
            type="text"
            value={expStart}
            onChange={(e) => onUpdateExperience(expId, (it) => ({ ...it, start: e.target.value }))}
            className="w-full h-[34px] rounded-[9px] border border-[var(--color-line)] px-3 text-[13px] outline-none focus:border-[var(--color-accent)]"
            placeholder={t("YYYY-MM，按实际经历填写", "YYYY-MM, based on your actual experience")}
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1.5">
            {t("结束月份 (YYYY-MM)", "End month (YYYY-MM)")}</label>
          <input
            type="text"
            value={expEnd ?? ""}
            disabled={expEnd === null}
            onChange={(e) => {
              const val = e.target.value.trim();
              onUpdateExperience(expId, (it) => ({ ...it, end: val }));
            }}
            className="w-full h-[34px] rounded-[9px] border border-[var(--color-line)] px-3 text-[13px] outline-none focus:border-[var(--color-accent)]"
            placeholder={t("填写结束月份，或勾选仍在进行", "Enter an end month or mark as ongoing")}
          />
          <label className="mt-2 flex items-center gap-1.5 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={expEnd === null}
              onChange={(event) => onUpdateExperience(expId, (item) => ({ ...item, end: event.target.checked ? null : "" }))}
            />
            {t("仍在进行 / 就读至今", "Ongoing / currently enrolled")}</label>
        </div>

        <div className="sm:col-span-2">
          <label className="block text-xs font-medium text-slate-600 mb-1.5">
            {t("项目名称 (可选)", "Project name (optional)")}</label>
          <div className="space-y-2">
            {(viewMode === "bilingual" || viewMode === "zh") && (
              <input
                type="text"
                aria-label={t("项目名称（中文）", "Project name (Chinese)")}
                placeholder={viewMode === "bilingual" ? t("中文项目名称", "Chinese project name") : undefined}
                value={expProjectName?.zh ?? ""}
                onChange={(e) =>
                  onUpdateExperience(expId, (it) => ({
                    ...it,
                    projectName: { zh: e.target.value, en: it.projectName?.en ?? "" },
                  }))
                }
                className="w-full h-[34px] rounded-[9px] border border-[var(--color-line)] px-3 text-[13px] outline-none focus:border-[var(--color-accent)]"
              />
            )}
            {(viewMode === "bilingual" || viewMode === "en") && (
              <input
                type="text"
                aria-label={t("项目名称（英文）", "Project name (English)")}
                placeholder={t("English project name", "English project name")}
                value={expProjectName?.en ?? ""}
                onChange={(e) =>
                  onUpdateExperience(expId, (it) => ({
                    ...it,
                    projectName: { zh: it.projectName?.zh ?? "", en: e.target.value },
                  }))
                }
                className="w-full h-[34px] rounded-[9px] border border-[var(--color-line)] px-3 text-[13px] outline-none focus:border-[var(--color-accent)]"
              />
            )}
          </div>
        </div>
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-600 mb-2">
          {t("技术栈标签 (Tech Stack)", "Technology tags")}</label>
        <TagListEditor
          tags={expTechStack}
          onChange={(nextTechStack) => onUpdateExperience(expId, (it) => ({ ...it, techStack: nextTechStack }))}
          variant="dopamine"
          pillShape="rounded"
          addLabel={t("标签", "Tag")}
          placeholder={t("输入技术栈名称 (例如：TypeScript, React, Go)", "Enter a technology (for example: TypeScript, React, Go)")}
          ariaLabel={t("技术栈标签", "Technology tags")}
          inputAriaLabel={t("技术栈名称", "Technology name")}
        />
      </div>
    </details>
  );
});

export interface FactExperienceCardProps {
  exp: Experience;
  index: number;
  isCollapsed: boolean;
  isAnimating: boolean;
  viewMode: ViewMode;
  experienceTypes: { value: Experience["type"]; label: string }[];
  badgeLabels: Record<Experience["type"], string>;
  textStyles: Record<string, TextStyleRange[]> | undefined;
  activeIssueClaimId: string | null;
  activeIssueField: IssueNavigationRequest["field"] | null;
  hasStylesSupport: boolean;
  hasAgentSupport: boolean;
  t: TranslateFn;
  getItemProps: ReturnType<typeof useSortableList<Experience>>["getItemProps"];
  getHandleProps: ReturnType<typeof useSortableList<Experience>>["getHandleProps"];
  onToggleCollapse: (id: string) => void;
  onDeleteExperience: (id: string) => void;
  onUpdateExperience: (id: string, updater: (exp: Experience) => Experience) => void;
  onAddClaim: (expId: string) => void;
  onUpdateClaim: (expId: string, claimId: string, updater: (c: FactClaim) => FactClaim) => void;
  onDeleteClaim: (expId: string, claimId: string) => void;
  onStylesChange: (key: string, ranges: TextStyleRange[]) => void;
  onAskClaimAgent: (sourceLabel: string, text: string) => void;
}

export const FactExperienceCard = memo(function FactExperienceCard({
  exp,
  index,
  isCollapsed,
  isAnimating,
  viewMode,
  experienceTypes,
  badgeLabels,
  textStyles,
  activeIssueClaimId,
  activeIssueField,
  hasStylesSupport,
  hasAgentSupport,
  t,
  getItemProps,
  getHandleProps,
  onToggleCollapse,
  onDeleteExperience,
  onUpdateExperience,
  onAddClaim,
  onUpdateClaim,
  onDeleteClaim,
  onStylesChange,
  onAskClaimAgent,
}: FactExperienceCardProps) {
  const sortItemProps = getItemProps(exp.id, index);
  const sortHandleProps = getHandleProps(exp.id, index);
  const showFactCount = exp.type !== "education" || exp.claims.length > 0;

  return (
    <article
      ref={sortItemProps.ref}
      style={sortItemProps.style}
      data-dragging={sortItemProps["data-dragging"]}
      data-sorting={sortItemProps["data-sorting"]}
      data-editor-anchor={`experience:${exp.id}`}
      className="bm-sortable-item rounded-xl border border-[var(--color-line)] bg-white shadow-xs"
    >
      <div className="rounded-t-[11px] flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-4 py-3">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <button
            type="button"
            className="bm-drag-handle"
            aria-label={t("拖动或按上下方向键调整顺序", "Drag or use arrow keys to reorder")}
            title={t("拖动排序（支持方向键 ↑ ↓）", "Drag to reorder (or press ↑ ↓)")}
            {...sortHandleProps}
          >
            <GripVertical size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-expanded={!isCollapsed}
            onClick={() => onToggleCollapse(exp.id)}
            className="flex items-center gap-2 text-left min-w-0 flex-1"
          >
            <ChevronRight
              data-expanded={isCollapsed ? "false" : "true"}
              className="bm-exp-chevron h-4 w-4 shrink-0 text-slate-400"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[14.5px] leading-snug text-slate-900 truncate">
                  {(viewMode === "en" ? exp.org.en || exp.org.zh : exp.org.zh || exp.org.en) || t("机构 / 学校待填写", "Organization / school not entered")}
                </span>
                <span className="bm-exp-badge" data-type={exp.type}>
                  {badgeLabels[exp.type]}
                </span>
              </div>
              <p className="mt-0.5 text-xs leading-relaxed text-slate-500 truncate">
                {(viewMode === "en" ? exp.title.en || exp.title.zh : exp.title.zh || exp.title.en) || t("职位 / 学位待填写", "Role / degree not entered")}
                {(viewMode === "en" ? exp.projectName?.en || exp.projectName?.zh : exp.projectName?.zh || exp.projectName?.en) ? ` · ${viewMode === "en" ? exp.projectName?.en || exp.projectName?.zh : exp.projectName?.zh || exp.projectName?.en}` : ""} (
                {exp.start || t("起始月份待填", "Start month not entered")} ~ {exp.end === null ? t("至今", "Present") : exp.end || t("结束月份待填", "End month not entered")})
              </p>
            </div>
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {showFactCount && (
            <span className="text-xs font-medium text-slate-500 tabular-nums">
              {exp.claims.length} {t("条事实", "facts")}
            </span>
          )}
          <Button
            variant="destructive"
            size="xs"
            iconOnly
            onClick={() => onDeleteExperience(exp.id)}
            aria-label={t("删除此经历", "Delete this experience")}
            title={t("删除此经历", "Delete this experience")}
          >
            <Trash2 size={14} aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div
        className="bm-exp-collapse"
        data-collapsed={isCollapsed ? "true" : "false"}
        data-open={isCollapsed ? "false" : "true"}
        data-animating={isAnimating ? "true" : undefined}
        inert={isCollapsed || undefined}
      >
        <div className="bm-exp-collapse-inner">
          <div className="bm-exp-collapse-body p-4 space-y-4">
            <ExperienceMetadataDetails
              expId={exp.id}
              expType={exp.type}
              expOwnership={exp.ownership}
              expOrg={exp.org}
              expTitle={exp.title}
              expStart={exp.start}
              expEnd={exp.end}
              expProjectName={exp.projectName}
              expTechStack={exp.techStack}
              viewMode={viewMode}
              experienceTypes={experienceTypes}
              t={t}
              onUpdateExperience={onUpdateExperience}
            />

            <div className="border-t border-[var(--ui-border)] pt-3">
              <div className="fact-claims-header">
                <h4 className="text-[12.5px] font-semibold text-[var(--ui-text)] tracking-tight">
                  {t("成果与职责", "Achievements & responsibilities")}</h4>
                <Button variant="secondary" size="xs" className="fact-add-claim-btn" onClick={() => onAddClaim(exp.id)}>
                  <Plus size={12} aria-hidden="true" />
                  {t("添加要点", "Add entry")}
                </Button>
              </div>

              <div className="space-y-3">
                {exp.claims.map((claim, claimIndex) => (
                  <FactClaimItem
                    key={claim.id}
                    expId={exp.id}
                    expOrgZh={exp.org.zh}
                    expOrgEn={exp.org.en}
                    expOwnership={exp.ownership}
                    claim={claim}
                    claimIndex={claimIndex}
                    viewMode={viewMode}
                    zhRanges={textStyles?.[`claim:${claim.id}:zh`]}
                    enRanges={textStyles?.[`claim:${claim.id}:en`]}
                    activeIssueField={activeIssueClaimId === claim.id ? activeIssueField : null}
                    hasStylesSupport={hasStylesSupport}
                    hasAgentSupport={hasAgentSupport}
                    t={t}
                    onUpdateClaim={onUpdateClaim}
                    onDeleteClaim={onDeleteClaim}
                    onStylesChange={onStylesChange}
                    onAskClaimAgent={onAskClaimAgent}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </article>
  );
});
