import { useEffect, useRef, useState } from "react";
import type { CareerTask, CorrectionMemoryItem, MemorySkillCommand, MemorySkillView, TaskMemoryReference, TaskMemoryScope } from "@better-me/agent-contracts";
import { defaultCareerTaskClient, type CareerTaskClient } from "../services/career-task-client";
import { useUiPreferences } from "../lib/ui-preferences";
import { writingTargetKey } from "../lib/resume-copilot";

export function MemorySkillPreview({ item }: { item: MemorySkillView }) {
  const { t } = useUiPreferences();
  const doc = item.document;
  if (!doc) return <p>{t("来源已不可用，已停止使用这项技能。", "Source unavailable. This skill is inactive.")}</p>;
  return <details>
    <summary>{doc.description} · {item.sourceReferences ? t("查看 3 次改稿", "Review 3 edits") : doc.name}</summary>
    <p>{doc.trigger} · {doc.locale} · {doc.projectId}</p>
    <p>{doc.instructions}</p>
    {item.sourceReferences ? <>
      <p>{t("本地模型只使用检查方法。以下原句供你核对。", "Local models receive the check only. These excerpts are for your review.")}</p>
      <ol>{item.sourceReferences.map((ref, i) => <li key={ref.id}>
        <p>{t("原建议", "Proposal")} · {doc.counterexamples[i]}</p>
        <p>{t("你的修改", "Your edit")} · {doc.examples?.[i]}</p>
        <small>{ref.id.slice(0, 12)} · v{ref.revision}</small>
      </li>)}</ol>
    </> : <>
      {doc.examples?.length ? <ul>{doc.examples.map((example, i) => <li key={i}>{example}</li>)}</ul> : null}
      <ul>{doc.counterexamples.map((example, i) => <li key={i}>{example}</li>)}</ul>
    </>}
  </details>;
}

export function MemorySkillPanel({ client = defaultCareerTaskClient, scope, fields, selected, onSelect, disabled = false }: {
  client?: CareerTaskClient; scope?: TaskMemoryScope; fields?: CareerTask["resume"]["fields"]; selected?: TaskMemoryReference; disabled?: boolean;
  onSelect?: (reference: TaskMemoryReference | undefined, carryFieldId?: string) => void;
}) {
  const { t } = useUiPreferences();
  const [items, setItems] = useState<MemorySkillView[]>();
  const [candidates, setCandidates] = useState<CorrectionMemoryItem[]>([]);
  const [document, setDocument] = useState("");
  const [choice, setChoice] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState(false);
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controller.current?.abort(), []);

  async function load(command?: MemorySkillCommand) {
    if (!client.memorySkill || controller.current) return;
    const active = new AbortController();
    controller.current = active;
    setWorking(true); setError(false);
    try {
      if (command) await client.memorySkill(command, active.signal);
      const [skills, corrections] = await Promise.all([
        client.memorySkill(undefined, active.signal),
        client.listCorrections?.(scope, active.signal) ?? Promise.resolve([]),
      ]);
      if (active.signal.aborted) return;
      setItems(skills.filter(item => !scope || item.scope?.workspaceKey === scope.workspaceKey && item.scope.resumeId === scope.resumeId));
      setCandidates(corrections.filter(item => item.status === "active" && item.focus === "metric" && item.source?.target?.kind === "claim_text"));
      const selectedSkill = skills.find(item => item.reference.id === selected?.id);
      if (selectedSkill && (selectedSkill.status !== "active" || !selectedSkill.source)) onSelect?.(undefined);
    } catch {
      if (!active.signal.aborted) {
        setItems(undefined);
        setCandidates([]);
        setError(true);
      }
    } finally {
      controller.current = undefined;
      if (!active.signal.aborted) setWorking(false);
    }
  }

  if (!client.memorySkill) return null;
  const candidate = candidates.find(item => item.reference.id === choice);
  return <details className="ct-material-item" onToggle={event => {
    if (!onSelect && event.target === event.currentTarget && event.currentTarget.open) void load();
  }}>
    <summary>{t("记忆与 Skill", "Memory skills")}</summary>
    <fieldset disabled={disabled || working}>
      <legend>{t("技能版本", "Skill versions")}</legend>
      {!onSelect && <details>
        <summary>{t("导入 SKILL.md", "Import SKILL.md")}</summary>
        <input type="file" accept=".md,text/markdown" aria-label="SKILL.md" onChange={async event => {
          const file = event.target.files?.[0];
          if (file && file.size <= 24000) setDocument(await file.text());
          else setError(true);
        }} />
        <label>{t("技能文档", "Skill document")}
          <textarea rows={10} value={document} onChange={event => setDocument(event.target.value)} maxLength={8000}
            placeholder={"---\nname: modest-verbs\ndescription: Check action verbs\ntrigger: resume_tailor\nlocale: en\n---\nPreserve the contributor role.\n## Counterexamples\n- Assisted → Spearheaded"} />
        </label>
        <p>{t("触发范围可填 resume_tailor 或 mock_interview，语言可填 zh、en 或 *。可选 projectId。", "Use resume_tailor or mock_interview, locale zh, en or *, and optional projectId.")}</p>
        <button type="button" disabled={!document.trim()} onClick={() => void load({ action: "import", markdown: document, consent: true })}>
          {t("校验并生成候选", "Validate and stage")}
        </button>
      </details>}
      <button type="button" onClick={() => void load()}>{t("读取 Skill 版本", "Load skill versions")}</button>
      {!onSelect && candidates.length > 0 && <>
        <label>{t("来源更正", "Source correction")}<select value={choice} onChange={event => setChoice(event.target.value)}>
          <option value="">{t("选择指标更正", "Select metric correction")}</option>
          {candidates.map(item => <option key={item.reference.id} value={item.reference.id}>{item.source?.field}</option>)}
        </select></label>
        <button type="button" disabled={!candidate} onClick={() => {
          if (candidate) void load({ action: "prepare", reference: candidate.reference, consent: true });
        }}>{t("生成候选并运行验证", "Prepare and validate candidate")}</button>
      </>}
      {error && <p role="alert">{t("操作未确认，请重新读取版本或核对原始更正。", "Refresh versions or review the original correction.")}</p>}
      {items?.map(item => {
        const target = item.source?.target;
        const field = target && fields?.find(value => writingTargetKey(value.targetRef) === writingTargetKey(target));
        const changed = field && field.originalText !== item.source?.field;
        return <article className="ct-diff" key={item.reference.id}>
          <strong>{item.status === "active" ? t("已启用", "Active") : item.status === "archived" ? t("历史版本", "Earlier version") : t("待启用", "Candidate")}
            {" · "}{item.reference.id.slice(0, 8)}</strong>
          <MemorySkillPreview item={item} />
          {item.source && <p>{item.source.field}</p>}
          <p>{t(`校验通过 ${item.tests.filter(row => row.passed).length}/${item.tests.length}`,
            `${item.tests.filter(row => row.passed).length}/${item.tests.length} checks passed`)}</p>
          {item.status !== "active" && !onSelect && <button type="button" disabled={!item.tests.every(row => row.passed)} onClick={() => void load({
            action: "activate", reference: item.reference, expectedGroupRevision: item.groupRevision, consent: true,
          })}>{item.status === "archived" ? t("回退到此版本", "Restore this version") : t("启用此版本", "Enable this version")}</button>}
          {item.status === "active" && !onSelect && <button type="button" onClick={() => void load({
            action: "disable", reference: item.reference, expectedGroupRevision: item.groupRevision, consent: true,
          })}>{t("停用", "Disable")}</button>}
          {item.status === "active" && item.source && onSelect && field && <>
            {changed && <p>{t("当前原句", "Current text")} · {field.originalText}</p>}
            <label className="ct-check"><input type="checkbox" checked={selected?.id === item.reference.id}
              onChange={event => onSelect(event.target.checked ? item.reference : undefined, changed ? field.id : undefined)} />
              {changed ? t("确认对更新字段使用指标复核 Skill", "Confirm skill use for the updated field") : t("本任务使用此 Skill", "Use this skill in the task")}
            </label>
          </>}
        </article>;
      })}
    </fieldset>
  </details>;
}
