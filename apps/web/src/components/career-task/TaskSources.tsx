import { type CareerTaskInput } from "@better-me/agent-contracts";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useUiPreferences } from "../../lib/ui-preferences";
import { formatWritingSourceLabel } from "../../lib/resume-copilot";
import { RemoteSourceGrantControl } from "../RemoteSourceGrantControl";
import type { TaskSessionProps } from "./types";
import type { TaskSession } from "./useTaskSession";
import type { TaskSetup } from "./useTaskSetup";
import type { TaskAuthorization } from "./useTaskAuthorization";
import { kindLabels } from "./messages";

export function TaskFocus({ setup, session }: { setup: TaskSetup; session: Pick<TaskSession, "task" | "busy" | "changeAnswer" | "setConsent"> }) {
  const { t } = useUiPreferences();
  const { focus, focusInvalid, focusInTask, statementInTask, historicalFocus, setIgnoredFocus } = setup;
  const { task, busy, changeAnswer, setConsent } = session;
  return (
    <>
      {focus && (
        <section className="ct-card ct-section" aria-label={t("当前经历交接", "Current experience handoff")}>
          <h3>
            {historicalFocus ? t("任务原句（历史）", "Task source (history)") : t("当前经历", "Current experience")} · {focus.label}
          </h3>
          {focusInvalid && !historicalFocus ? (
            <p role="alert">
              {t(
                "旁写原稿已变化或不属于当前简历，未替换字段、发送补充或启动任务。请回到原文重新选择。",
                "The writing source changed or does not belong to the current resume. No field was replaced, supplement sent, or task started. Return to the source and select it again.",
              )}
            </p>
          ) : (
            <>
              <blockquote>{focus.originalText}</blockquote>
              {focus.userStatement && (
                <p>
                  {statementInTask
                    ? t("已收到的本人陈述", "Received user statement")
                    : t("待授权的本人陈述", "User statement awaiting authorization")}
                  ：{focus.userStatement}
                </p>
              )}
              {historicalFocus && (
                <p>
                  {t(
                    "保留已完成任务当时的原句；当前新版本不继承旧任务的读取或执行许可。",
                    "The source text from the completed task is retained. The current version does not inherit the old task’s read or execution permissions.",
                  )}
                </p>
              )}
              {task ? (
                <p>
                  {t(
                    `仍是同一任务 ${task.id}；目标、证据、预算和审阅保持不变。`,
                    `This is still task ${task.id}; its objective, evidence, budget, and review remain unchanged. `,
                  )}
                  {focusInTask
                    ? t("此字段已在任务范围内。", "This field is already in scope. ")
                    : t("此字段尚不在当前任务授权内，未扩大范围。", "This field is not authorized for the current task; scope was not expanded. ")}
                  {focus.userStatement
                    ? statementInTask
                      ? t(
                          "补充已列入本任务，实际取证请看来源记录；不自动写入事实库。",
                          "The supplement is included in this task. Review source records for the evidence; it is not written to the fact base automatically.",
                        )
                      : t("新补充尚未发送，也未写入事实库。", "The new supplement has not been sent or written to the fact base.")
                    : t("此次只定位，不增加资料或调用。", "This only locates the field; it adds no sources or calls.")}
                </p>
              ) : (
                <p>
                  {t(
                    "只预选这一字段；本人补充作为单独来源列在材料中。核对岗位、模型和资料后授权启动，草稿逐条审阅后另存岗位版，不修改原稿或共享 FactBase。",
                    "Only this field is preselected, and the user supplement is listed as a separate source. Review the job, model, and sources before authorizing. Save an independently reviewed job-specific version without modifying the source or shared FactBase.",
                  )}
                </p>
              )}
              {task?.status === "awaiting_answer" && !task.workflow && focusInTask && !statementInTask && focus.userStatement && (
                <button type="button" disabled={busy} onClick={() => changeAnswer(focus.userStatement!)}>
                  {t("将这段补充放入本任务回答框（暂不发送）", "Place this supplement in the answer field (do not send yet)")}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            onClick={() => {
              setIgnoredFocus(focus.id);
              setConsent("");
            }}
          >
            {t("关闭本次经历定位", "Close this experience handoff")}
          </button>
        </section>
      )}
    </>
  );
}

export function ResumeFieldPicker({
  setup,
  onSelectionChange,
  sourceResumeName,
  resumeFields,
}: Pick<TaskSessionProps, "sourceResumeName" | "resumeFields"> & { setup: TaskSetup; onSelectionChange: () => void }) {
  const { t, locale } = useUiPreferences();
  const { fields, selected, setSelected, recommended, previewField, fieldGroups, collapsedGroups, setCollapsedGroups } = setup;

  function changeSelection(next: Parameters<typeof setSelected>[0]) {
    onSelectionChange();
    setSelected(next);
  }
  return (
    <fieldset className="ct-card ct-step-card ct-fields-card">
      <legend className="ct-fields-legend ct-fields-heading" tabIndex={-1}>
        <span className="ct-step-badge" aria-hidden="true">2</span>
        {t("选择简历材料", "Choose resume material")}
      </legend>
      <p className="ct-resume-caption">{sourceResumeName ?? t("尚未选择简历", "No resume selected")}{resumeFields ? ` · ${resumeFields.locale === "en" ? "EN" : t("中文", "ZH")}` : ""}</p>
      {fields.length > 0 && (
        <div className="ct-fields-toolbar">
          <span className="ct-selected-count" data-empty={selected.length === 0 ? "true" : undefined}>
            {t(`已选 ${selected.length} / ${fields.length}`, `${selected.length} / ${fields.length} selected`)}
          </span>
          <div className="ct-fields-toolbar-actions">
            <button type="button" className="ct-inline-btn" disabled={selected.length === 0} onClick={() => changeSelection([])}>
              {t("清空", "Clear")}
            </button>
          </div>
        </div>
      )}
      {previewField && (
        <div className="ct-preview-pick">
          <span className="ct-field-excerpt">{previewField.text}</span>
          <button type="button" className="ct-secondary-btn" disabled={selected.includes(previewField.id)} onClick={() => {
            changeSelection((old) => old.includes(previewField.id) ? old : [...old, previewField.id]);
          }}>
            {selected.includes(previewField.id) ? t("已加入本次材料", "Added to this task") : t("加入预览中的这条", "Add this preview entry")}
          </button>
        </div>
      )}
      {recommended.length > 0 && (
        <p className="ct-muted">
          {t(
            "相关条目会标记「推荐」，不会自动勾选。",
            "Suggested entries are marked, not preselected.",
          )}
        </p>
      )}
      <div className="ct-fields-scroll">
        {fieldGroups.map((group) => {
          const groupIds = group.items.map((item) => item.id);
          const selectedInGroup = groupIds.filter((id) => selected.includes(id)).length;
          const allGroupSelected = selectedInGroup === groupIds.length;
          const isCollapsed = collapsedGroups[group.key] ?? fieldGroups.length > 1;
          return (
            <div className="ct-field-group" key={group.key}>
              <div className="ct-field-group-header">
                  <button
                    type="button"
                    className="ct-group-toggle"
                    aria-expanded={!isCollapsed}
                    onClick={() => setCollapsedGroups((prev) => ({ ...prev, [group.key]: !(prev[group.key] ?? fieldGroups.length > 1) }))}
                  >
                    {isCollapsed ? <ChevronRight size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
                    <span className="ct-group-title">{group.title}</span>
                    <span className="ct-group-count">
                      {selectedInGroup}/{groupIds.length}
                    </span>
                  </button>
                  <button
                    type="button"
                    hidden={isCollapsed}
                    className="ct-inline-btn"
                    onClick={() =>
                      changeSelection((old) => (allGroupSelected ? old.filter((id) => !groupIds.includes(id)) : [...new Set([...old, ...groupIds])]))
                    }
                  >
                    {allGroupSelected ? t("取消本段", "Clear group") : t("全选本段", "Select group")}
                  </button>
              </div>
              <div className="ct-field-group-items" hidden={isCollapsed}>
                {group.items.map((field) => {
                  const isChecked = selected.includes(field.id);
                  const formattedLabel = formatWritingSourceLabel(field.label, locale);
                  return (
                    <label className="ct-check ct-field-row" data-selected={isChecked ? "true" : undefined} key={field.id} >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={(e) => changeSelection((old) => (e.target.checked ? [...old, field.id] : old.filter((v) => v !== field.id)))}
                      />
                      <span className="ct-field-copy">
                        <strong className="ct-field-label">
                          <span>{formattedLabel}</span>
                          {recommended.includes(field.id) && <small>{t("推荐", "Suggested")}</small>}
                        </strong>
                        <span className="ct-field-excerpt">{field.text}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
        {!fields.length && <p className="ct-empty-hint">{t("没有可选择的非联系资料字段。", "No non-contact fields are available.")}</p>}
      </div>
    </fieldset>
  );
}

type Material = CareerTaskInput["materials"][number];

export function TaskMaterials({
  setup,
  model,
  busy,
  setConsent,
}: Pick<TaskSession, "busy" | "setConsent"> & Pick<TaskAuthorization, "model"> & { setup: TaskSetup }) {
  const { t } = useUiPreferences();
  const kindText = kindLabels(t);
  const {
    textWorkflow,
    materials,
    setMaterials,
    directories,
    directoryLines,
    setDirectoryLines,
    setRemoteSources,
    remoteSources,
    activeRemoteSources,
  } = setup;
  const extraMaterialsCount = materials.length + directories.length + activeRemoteSources.length;
  return (
    <details className="ct-card ct-disclosure">
      <summary>
        <span>
          {textWorkflow
            ? t("可选项目资料", "Optional project materials")
            : t("可选项目资料与只读目录", "Optional project sources and read-only directories")}
        </span>
        {extraMaterialsCount > 0 && <b className="ct-pill-accent">{extraMaterialsCount}</b>}
      </summary>
      <div className="ct-disclosure-body">
        {materials.map((material) => (
          <fieldset className="ct-material-item" key={material.id}>
            <legend>{t("项目材料", "Project material")}</legend>
            <label>
              {t("材料名称", "Material name")}
              <input
                maxLength={300}
                value={material.label}
                onChange={(e) => setMaterials((old) => old.map((m) => (m.id === material.id ? { ...m, label: e.target.value } : m)))}
              />
            </label>
            <label>
              {t("来源类型", "Source type")}
              <select
                value={material.kind}
                onChange={(e) =>
                  setMaterials((old) => old.map((m) => (m.id === material.id ? { ...m, kind: e.target.value as Material["kind"] } : m)))
                }
              >
                {(["source", "design", "user_statement"] as const).map((kind) => (
                  <option key={kind} value={kind}>
                    {kindText[kind]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("材料内容", "Material content")}
              <textarea
                maxLength={64000}
                value={material.text}
                onChange={(e) => setMaterials((old) => old.map((m) => (m.id === material.id ? { ...m, text: e.target.value } : m)))}
              />
            </label>
            <button type="button" onClick={() => setMaterials((old) => old.filter((m) => m.id !== material.id))}>
              {t("移除材料", "Remove material")}
            </button>
          </fieldset>
        ))}
        <button
          type="button"
          disabled={materials.length >= 40}
          onClick={() => setMaterials((old) => [...old, { id: `material-${crypto.randomUUID()}`, label: "", text: "", kind: "source" }])}
        >
          {t("添加项目材料", "Add project material")}
        </button>
        {!textWorkflow && (
          <>
            <label>
              {t("授权的项目目录（可不填，每行一个完整路径）", "Authorized project directories (optional, one full path per line)")}
              <textarea value={directoryLines} onChange={(e) => setDirectoryLines(e.target.value)} />
            </label>
            <small>
              {t(
                "只允许读取这些目录中的受支持资料；相关摘录可能会随任务进入所选模型。",
                "Only supported sources in these directories may be read. Relevant excerpts may be sent to the selected model with this task.",
              )}
            </small>
            <RemoteSourceGrantControl
              disabled={busy}
              currentRuntimeBinding={model.binding}
              submitLabel={t("加入本次任务来源", "Add to this task")}
              onAddRemoteGrant={async (req) => {
                setRemoteSources((old) => [...old.filter((x) => !(x.url === req.url && x.branch === req.branch)), req]);
                setConsent("");
              }}
            />
            {remoteSources.length > 0 && (
              <ul className="remote-grant-library-list">
                {remoteSources.map((src, idx) => (
                  <li key={`${src.url}:${src.branch ?? ""}:${idx}`}>
                    <div>
                      <strong>{src.label ?? src.url}</strong>
                      <code>
                        {src.url}
                        {src.branch ? ` (${src.branch})` : ""}
                      </code>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setRemoteSources((old) => old.filter((_, i) => i !== idx));
                        setConsent("");
                      }}
                    >
                      {t("移除", "Remove")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </details>
  );
}
