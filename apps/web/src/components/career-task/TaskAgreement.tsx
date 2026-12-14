import { WritingMemoryOption, type TaskMemoryReference } from "@better-me/agent-contracts";
import { createCareerStudioClient } from "../../services/career-studio-client";
import { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { z } from "zod";
import { useUiPreferences } from "../../lib/ui-preferences";
import { CorrectionMemoryPanel } from "../CorrectionMemoryPanel";
import { MemorySkillPanel } from "../MemorySkillPanel";
import { ProjectMemoryPanel } from "../ProjectMemoryPanel";
import type { TaskSessionProps } from "./types";
import type { TaskSession } from "./useTaskSession";
import type { TaskSetup } from "./useTaskSetup";
import { JobPicker } from "./JobPicker";
import { reason } from "./messages";

type WritingMemory = z.infer<typeof WritingMemoryOption>;
const memoryClient = createCareerStudioClient();

function WritingMemoryPicker({
  workspaceKey,
  resumeId,
  sourceFingerprint,
  value,
  onSelect,
  disabled,
}: {
  workspaceKey: string;
  resumeId: string;
  sourceFingerprint: string;
  value?: TaskMemoryReference;
  onSelect: (reference: TaskMemoryReference | undefined) => void;
  disabled: boolean;
}) {
  const { t } = useUiPreferences();
  const [items, setItems] = useState<WritingMemory[]>();
  const [status, setStatus] = useState<"loading" | "error">();
  const active = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => active.current?.abort(), []);
  async function load() {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setStatus("loading");
    onSelect(undefined);
    try {
      const raw = await memoryClient.request("/memory/writing", { workspaceKey, resumeId, sourceFingerprint }, controller.signal);
      if (!controller.signal.aborted) {
        setItems(z.object({ items: z.array(WritingMemoryOption) }).parse(raw).items);
        setStatus(undefined);
      }
    } catch {
      if (!controller.signal.aborted) {
        setItems(undefined);
        setStatus("error");
      }
    }
  }
  return (
    <fieldset className="ct-material-item" disabled={disabled}>
      <legend>{t("面试复盘参考", "Interview follow-up")}</legend>
      <button type="button" className="ct-inline-btn" onClick={() => void load()} disabled={status === "loading"}>
        {status === "loading" ? t("正在核对…", "Checking…") : t("读取本简历的训练复盘", "Load reviewed practice for this resume")}
      </button>
      {status === "error" && (
        <p role="alert">{t("未能读取授权，重试前请核对当前账号。", "Could not verify access. Check the current account before retrying.")}</p>
      )}
      {items && !items.length && (
        <p>{t("当前版本暂无已授权且完成复测判断的面试记录。", "This version has no authorized, reviewed retest records.")}</p>
      )}
      {!!items?.length && (
        <>
          <p>
            {t(
              "写作将据此提示核对本人经历。简历仍引用已有材料与本人确认的事实。",
              "Writing uses this to prompt an evidence check. Resume citations come from source materials and confirmed experience.",
            )}
          </p>
          {items.map(({ receipt, quote, happenedAt }) => (
            <label className="ct-check" key={receipt.reference.id}>
              <input
                type="checkbox"
                checked={value?.id === receipt.reference.id && value?.revision === receipt.reference.revision}
                onChange={(event) => onSelect(event.target.checked ? receipt.reference : undefined)}
              />
              <span>
                {new Date(happenedAt).toLocaleDateString()} · {quote} ·{" "}
                {receipt.assessment === "met" ? t("复测达标", "Retest met target") : t("复测需再练", "Further practice needed")}
              </span>
            </label>
          ))}
        </>
      )}
    </fieldset>
  );
}

export function TaskAgreement({
  panel,
  session,
  setup,
}: {
  panel: Pick<
    TaskSessionProps,
    | "workspaceKey"
    | "sourceResumeId"
    | "sourceFingerprint"
    | "sourceProjection"
    | "sourceResumeName"
    | "onSwitchJobLanguage"
    | "resumeFields"
    | "job"
    | "localJob"
  >;
  session: Pick<TaskSession, "busy" | "client" | "activeJob" | "setConsent" | "setError" | "openOriginalDraft">;
  setup: TaskSetup;
}) {
  const { t } = useUiPreferences();
  const { workspaceKey, sourceResumeId, sourceFingerprint, sourceProjection, sourceResumeName, onSwitchJobLanguage, resumeFields, job, localJob } =
    panel;
  const { busy, client, activeJob, setConsent, setError, openOriginalDraft } = session;
  const {
    focus,
    activeFollowUp,
    textWorkflow,
    memoryReference,
    modeGroup,
    chooseMode,
    workflowLabel,
    agentLabel,
    autoMemory,
    setAutoMemory,
    selectedFields,
    resumeSignature,
    setMemorySelection,
    setFollowUp,
    objective,
    setObjective,
    objectivePresets,
    picker,
  } = setup;
  return (
    <div className="ct-card ct-step-card">
      <div className="ct-card-head">
        <span className="ct-step-badge" aria-hidden="true">
          1
        </span>
        <h3>{t("任务约定", "Task agreement")}</h3>
      </div>
      {sourceProjection && (
        <div className="ct-delivery-target">
          <strong>{sourceResumeName}</strong>
          {onSwitchJobLanguage && activeJob?.id && sourceResumeId && (
            <select
              aria-label={t("交付语言", "Delivery language")}
              disabled={busy || !!focus || !!activeFollowUp}
              value={sourceProjection.locale}
              onChange={(event) => {
                try {
                  onSwitchJobLanguage(activeJob.id!, sourceResumeId, event.target.value === "en" ? "en" : "zh");
                } catch (issue) {
                  setError(reason(issue, t));
                }
              }}
            >
              <option value="zh">{t("中文简历", "Chinese")}</option>
              <option value="en">{t("英文简历", "English")}</option>
            </select>
          )}
        </div>
      )}
      <details className="ct-disclosure" open={!textWorkflow || !!memoryReference || undefined}>
        <summary>{t("执行方式、记忆与技能", "Workflow, memory and skills")}</summary>
        <fieldset className="ct-mode" disabled={busy}>
          <legend>{t("执行方式", "Execution mode")}</legend>
          <div className="ct-mode-options">
            <label>
              <input name={modeGroup} type="radio" checked={textWorkflow} onChange={() => chooseMode(true)} />
              <strong>{workflowLabel}</strong>
            </label>
            <label>
              <input name={modeGroup} type="radio" checked={!textWorkflow} onChange={() => chooseMode(false)} />
              <strong>{agentLabel}</strong>
            </label>
          </div>
          <small>
            {textWorkflow
              ? t(
                  "材料已齐。确认选材后起草，逐条审阅并另存岗位版。",
                  "For ready sources. Confirm the selection, review the draft, and save a separate version.",
                )
              : t(
                  "材料分散或有事实缺口。按授权查找证据，必要时向你提问。",
                  "For scattered or incomplete sources. Search within your authorization and ask when evidence is missing.",
                )}
          </small>
        </fieldset>
        {textWorkflow && client.listCorrections && (
          <label className="ct-check">
            <input
              type="checkbox"
              checked={autoMemory}
              disabled={busy}
              onChange={(event) => {
                setAutoMemory(event.target.checked);
                setConsent("");
              }}
            />
            {t("自动核对项目记忆，记住明确的审阅更正，可随时撤回", "Check project memory and remember clear corrections. Undo anytime.")}
          </label>
        )}
        {textWorkflow && sourceResumeId && sourceFingerprint && (
          <div className="ct-reference-links">
            <WritingMemoryPicker
              key={`practice:${resumeSignature}`}
              workspaceKey={workspaceKey}
              resumeId={sourceResumeId}
              sourceFingerprint={sourceFingerprint}
              value={memoryReference}
              disabled={busy}
              onSelect={(reference) => {
                setMemorySelection(reference ? { fingerprint: sourceFingerprint, resumeId: sourceResumeId, reference } : undefined);
                setConsent("");
              }}
            />
            <CorrectionMemoryPanel
              key={`correction:${resumeSignature}`}
              scope={{ workspaceKey, resumeId: sourceResumeId, sourceFingerprint }}
              client={client}
              disabled={busy}
              selected={memoryReference}
              fields={selectedFields}
              onSelect={(reference, carryFieldId) => {
                setMemorySelection(reference ? { fingerprint: sourceFingerprint, resumeId: sourceResumeId, reference, carryFieldId } : undefined);
                setConsent("");
              }}
            />
            {client.memorySkill && (
              <MemorySkillPanel
                key={`skill:${resumeSignature}`}
                scope={{ workspaceKey, resumeId: sourceResumeId, sourceFingerprint }}
                client={client}
                disabled={busy}
                selected={memoryReference}
                fields={selectedFields}
                onSelect={(reference, carryFieldId) => {
                  setMemorySelection(reference ? { fingerprint: sourceFingerprint, resumeId: sourceResumeId, reference, carryFieldId } : undefined);
                  setConsent("");
                }}
              />
            )}
            {client.projectMemory && (
              <ProjectMemoryPanel
                key={`project:${resumeSignature}:${selectedFields.map((field) => field.id).join(",")}`}
                client={client}
                disabled={busy}
                handoff={{
                  workspaceKey,
                  resumeId: sourceResumeId,
                  fields: selectedFields,
                  selected: memoryReference,
                  onSelect: (reference, projectFieldId) => {
                    setMemorySelection(
                      reference && projectFieldId
                        ? { fingerprint: sourceFingerprint, resumeId: sourceResumeId, reference, projectFieldId }
                        : undefined,
                    );
                    setConsent("");
                  },
                }}
              />
            )}
          </div>
        )}
        {activeFollowUp?.original.draft && (
          <fieldset className="ct-material-item" disabled={busy}>
            <legend>{t("本次要查的待核实项", "Questions to investigate")}</legend>
            {activeFollowUp.original.draft.unknowns.map((question, index) => {
              const selectedQuestion = activeFollowUp.indexes.includes(index);
              return (
                <label className="ct-check" key={index}>
                  <input
                    type="checkbox"
                    checked={selectedQuestion}
                    disabled={!selectedQuestion && activeFollowUp.indexes.length >= 12}
                    onChange={(e) => {
                      setFollowUp({
                        original: activeFollowUp.original,
                        indexes: e.target.checked ? [...activeFollowUp.indexes, index] : activeFollowUp.indexes.filter((item) => item !== index),
                      });
                      setConsent("");
                    }}
                  />
                  {question}
                </label>
              );
            })}
            <button type="button" className="ct-inline-btn" onClick={() => void openOriginalDraft(activeFollowUp.original.id)}>
              {t("查看原待审稿", "Open original draft")}
            </button>
          </fieldset>
        )}
      </details>
      <label className="ct-objective-field">
        <span className="ct-label-text">{t("交付目标", "Delivery objective")}</span>
        <textarea value={objective} onChange={(e) => setObjective(e.target.value)} maxLength={12000} />
      </label>
      <div className="ct-preset-chips" role="group" aria-label={t("交付目标快捷预设", "Objective presets")}>
        {objectivePresets.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="ct-chip-btn"
            data-active={objective.trim() === preset.value ? "true" : undefined}
            onClick={() => {
              setObjective(preset.value);
              setConsent("");
              if (
                preset.id === "ats" &&
                resumeFields?.locale !== "en" &&
                onSwitchJobLanguage &&
                activeJob?.id &&
                sourceResumeId &&
                !focus &&
                !activeFollowUp
              ) {
                try {
                  onSwitchJobLanguage(activeJob.id, sourceResumeId, "en");
                } catch (issue) {
                  setError(reason(issue, t));
                }
              }
            }}
          >
            <Sparkles size={11} aria-hidden="true" />
            <span>{preset.label}</span>
          </button>
        ))}
      </div>
      <JobPicker picker={picker} job={job} localJob={localJob} />
    </div>
  );
}
