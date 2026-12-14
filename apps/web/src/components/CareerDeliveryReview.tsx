import { useState } from "react";
import { createPortal } from "react-dom";
import { useAgentSidebar } from "./agent-sidebar-context";
import type { ProjectedResume } from "@better-me/core";
import { deliveryChecks, matchingRequirement } from "../lib/career-delivery";
import { useUiPreferences } from "../lib/ui-preferences";
import { resolveResumeTemplate, ResumeTemplate } from "./ResumeTemplate";

export function CareerDeliveryReview({ source, preview, omitted, onOmit, disabled, jd, title, highlight }: {
  source: ProjectedResume;
  preview: ProjectedResume;
  omitted: string[];
  onOmit: (ids: string[]) => void;
  disabled: boolean;
  jd: string;
  title: string;
  highlight: string;
}) {
  const { t } = useUiPreferences();
  const [open, setOpen] = useState(false);
  const [paperVisible, setPaperVisible] = useState(true);
  const outlet = useAgentSidebar()?.slots["job-review"];
  const requirement = matchingRequirement(jd, highlight);
  const claims = source.experiences.flatMap(exp => exp.claims);
  const checks = deliveryChecks(preview, jd);
  return <>
    {outlet && paperVisible && createPortal(<article className="ct-job-paper">
      <header><strong>{title} · {preview.locale.toUpperCase()}</strong>
        <button type="button" className="studio-button" onClick={() => setPaperVisible(false)}>{t("返回岗位列表", "Back to jobs")}</button>
      </header>
      {requirement && <blockquote>{requirement}</blockquote>}
      <div className="ct-job-page"><div className="resume-preview-scale">
        <ResumeTemplate resume={preview} templateId={resolveResumeTemplate(preview.templateId)} showAvatar={false} />
      </div></div>
    </article>, outlet)}
    {outlet && !paperVisible && <button className="ct-inline-btn" type="button" onClick={() => setPaperVisible(true)}>{t("对照岗位查看成稿", "Compare with job")}</button>}
    <details className="ct-disclosure ct-delivery" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t("成稿收录与预览", "Include and preview")} · {source.locale.toUpperCase()} · {claims.length - omitted.length}/{claims.length}</summary>
    {open && <>
      <fieldset disabled={disabled}>
        <legend>{t("勾选随文件交付的要点", "Include these bullets in the file")}</legend>
        {source.experiences.filter(exp => exp.claims.length).map(exp => <div key={exp.id}>
          <strong>{exp.org} · {exp.title}</strong>
          {exp.claims.map(row => <label key={row.id} className="ct-check">
            <input type="checkbox" checked={!omitted.includes(row.id)} onChange={event => onOmit(
              event.target.checked ? omitted.filter(id => id !== row.id) : [...omitted, row.id])} />
            {preview.experiences.find(item => item.id === exp.id)?.claims.find(claim => claim.id === row.id)?.text ?? row.text}
          </label>)}
        </div>)}
      </fieldset>
      {checks.covered.length > 0 && <p>{t("岗位用词", "JD terms")} · {checks.covered.join(" · ")}</p>}
      {checks.repeated.length > 0 && <p>{t("重复开头", "Repeated openings")} · {checks.repeated.join(", ")}</p>}
      {checks.mixedVoice && <p>{t("有的要点以 I 开头，建议统一表述。", "Review the mixed first-person and action-led openings.")}</p>}
      {checks.mixedTense && <p>{t("请核对不同段落的动词时态。", "Check verb tense across entries.")}</p>}
      {!!checks.long && <p>{t(`有 ${checks.long} 条长句，请检查版面。`, `Check wrapping on ${checks.long} long bullets.`)}</p>}
      <div className="ct-delivery-paper">
        <div className="resume-preview-scale">
          <ResumeTemplate resume={preview} templateId={resolveResumeTemplate(preview.templateId)} showAvatar={false} />
        </div>
      </div>
    </>}
  </details></>;
}
