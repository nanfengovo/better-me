import { isEnglishAtsObjective, recommendCareerFields } from "../../lib/career-delivery";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  CareerTaskBudgetSchema,
  type CareerTask,
  type CareerTaskInput,
  type CareerToolArtifact,
  type RemoteGrantRequest,
} from "@better-me/agent-contracts";
import { useUiPreferences } from "../../lib/ui-preferences";
import { writingSources, writingTargetKey } from "../../lib/resume-copilot";
import { getObjectivePresets, groupCareerFields } from "../../lib/career-task-ui";
import { readCareerSetup, type CareerSetupDraft } from "../../lib/career-task-session";
import type { TaskSessionProps } from "./types";
import type { TaskSession } from "./useTaskSession";
import { reason } from "./messages";
import { jdIssue, matchesTaskSource, selectedMemory, type MemorySelection } from "./sources";
import { useShellEvent } from "../../lib/shell-bus";
import { useJobPicker } from "./JobPicker";

type Material = CareerTaskInput["materials"][number];

/** The editable agreement stays mounted while the user checks a history record. */
export function useTaskSetup(props: TaskSessionProps, session: TaskSession) {
  const {
    initialObjective,
    initialFocus,
    initialTextWorkflow = true,
    sourceProjection,
    sourceResumeId,
    sourceFingerprint,
    sourceResumeName,
    resumeFields,
    slot,
    client,
  } = props;
  const { scope, loading, task, sourceMatches, activeJob, setConsent, taskRef, lock, setNotice, uncertain } = session;
  const { setup, pending, budget, lastSetup, setDraftError } = session.drafts;
  const { t, locale } = useUiPreferences();
  const picker = useJobPicker(props, session);
  const defaultObjective =
    initialObjective?.trim() ||
    (resumeFields?.locale === "en" && activeJob?.version ? getObjectivePresets(locale).find((preset) => preset.id === "ats")!.value : undefined) ||
    t(
      "核对岗位要求与我的经历，生成逐条有依据的定制简历草稿，列出仍缺少的事实。",
      "Review the job requirements against my experience, draft an evidence-backed tailored resume item by item, and list the facts still missing.",
    );
  const [objective, setObjective] = useState(setup?.objective ?? defaultObjective);
  const [memorySelection, setMemorySelection] = useState<MemorySelection>();
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const fields = useMemo(
    () =>
      (resumeFields ? writingSources(resumeFields) : []).filter((field) => field.text.trim()).map((field, i) => ({ ...field, id: `field-${i + 1}` })),
    [resumeFields],
  );
  const fieldGroups = useMemo(() => groupCareerFields(fields, locale), [fields, locale]);
  const objectivePresets = useMemo(() => getObjectivePresets(locale), [locale]);
  const recommended = useMemo(
    () =>
      sourceProjection && activeJob && !initialFocus && !initialObjective ? recommendCareerFields(fields, activeJob.title + " " + activeJob.description) : [],
    [fields, sourceProjection, activeJob, initialFocus, initialObjective],
  );
  const restoreSelection = (draft?: CareerSetupDraft) =>
    !draft ? [] : fields.filter((field) => draft?.fieldKeys.includes(writingTargetKey(field.targetRef))).map((field) => field.id);
  const [selected, setSelected] = useState<string[]>(() => restoreSelection(setup));
  const [previewPick, setPreviewPick] = useState<{ key: string; resumeId: string; fingerprint: string }>();
  useShellEvent("betterme:resume-preview-field", (selection) => {
    if (selection?.resumeId !== sourceResumeId || selection?.fingerprint !== sourceFingerprint) return;
    setPreviewPick(selection?.key ? { key: selection.key, resumeId: selection.resumeId, fingerprint: selection.fingerprint } : undefined);
  });
  const previewField = previewPick?.resumeId === sourceResumeId && previewPick?.fingerprint === sourceFingerprint
    ? fields.find((field) => writingTargetKey(field.targetRef) === previewPick?.key)
    : undefined;
  const [materials, setMaterials] = useState<Material[]>(setup?.materials ?? []);
  const [directoryLines, setDirectoryLines] = useState("");
  const [remoteSources, setRemoteSources] = useState<RemoteGrantRequest[]>([]);
  const modeGroup = useId();
  const [autoMemory, setAutoMemory] = useState(setup?.autoMemory ?? true);
  const [textWorkflow, setTextWorkflow] = useState(setup?.textWorkflow ?? initialTextWorkflow);
  const [followUp, setFollowUp] = useState<{ original: CareerTask; indexes: number[] }>();
  const workflowLabel = t("定制工作流", "Tailoring workflow");
  const agentLabel = t("Agent 取证", "Agent investigation");
  const [ignoredFocus, setIgnoredFocus] = useState("");
  const focus = initialFocus?.id === ignoredFocus ? undefined : initialFocus;
  const focusField =
    focus && focus.sourceResumeId === sourceResumeId && focus.sourceFingerprint === sourceFingerprint
      ? fields.find((field) => writingTargetKey(field.targetRef) === writingTargetKey(focus.targetRef) && field.text === focus.originalText)
      : undefined;
  const focusInvalid = !!focus && !focusField,
    preparedFocus = useRef("");
  const focusInTask = !!(
    task &&
    focus &&
    task.resume.id === focus.sourceResumeId &&
    task.resume.sourceFingerprint === focus.sourceFingerprint &&
    task.resume.fields.some((f) => writingTargetKey(f.targetRef) === writingTargetKey(focus.targetRef) && f.originalText === focus.originalText)
  );
  const historicalFocus = task?.status === "completed" && focusInTask;
  const statementInTask = !!(
    task &&
    focus?.userStatement &&
    (task.materials.some((m) => m.kind === "user_statement" && m.text === focus.userStatement) ||
      task.evidence.some((e) => e.kind === "user_statement" && e.excerpt === focus.userStatement))
  );
  const [allowBuild, setAllowBuild] = useState(false),
    [installed, setInstalled] = useState<CareerToolArtifact[]>([]),
    [toolVersions, setToolVersions] = useState<string[]>([]),
    [installApproval, setInstallApproval] = useState("");
  const activeDirectoryLines = textWorkflow ? "" : directoryLines;
  const activeRemoteSources = textWorkflow ? [] : remoteSources;
  const toolPolicy = textWorkflow ? { allowBuild: false, installedVersionIds: [] } : { allowBuild, installedVersionIds: toolVersions };
  const activeFollowUp = textWorkflow ? undefined : followUp;
  const investigation =
    activeFollowUp && activeFollowUp.original.draft
      ? {
          workflowTaskId: activeFollowUp.original.id,
          draftHash: activeFollowUp.original.draft.hash,
          unverifiedIndexes: activeFollowUp.indexes,
        }
      : undefined;
  const followUpMatches = !activeFollowUp || matchesTaskSource(activeFollowUp.original, props, activeJob);
  const atsBlocked = isEnglishAtsObjective(objective) && !!resumeFields && resumeFields.locale !== "en";
  const previousObjective = useRef(initialObjective);
  useEffect(() => {
    if (previousObjective.current === initialObjective) return;
    previousObjective.current = initialObjective;
    if (initialObjective?.trim() && !taskRef.current && !lock.current) {
      setObjective(initialObjective.trim());
      setConsent("");
    }
  }, [initialObjective, taskRef, lock, setConsent]);
  const resumeSignature = JSON.stringify([sourceResumeId, sourceFingerprint]);
  const memory = textWorkflow ? selectedMemory(props, selected, memorySelection) : undefined;
  const memoryReference = memory?.reference;
  const carryFieldId = memory?.carryFieldId;
  useEffect(() => {
    if (loading || task || activeFollowUp || !scope.lease.ownerId || scope.lease.signal.aborted) return;
    const defaultSelection = selected.length === 0;
    const pristine = !materials.length && defaultSelection && objective === defaultObjective && autoMemory && textWorkflow === initialTextWorkflow;
    const draft: CareerSetupDraft = {
      objective,
      fieldKeys: fields.filter((field) => selected.includes(field.id)).map((field) => writingTargetKey(field.targetRef)),
      materials,
      autoMemory,
      textWorkflow,
    };
    const value = pristine ? undefined : JSON.stringify(draft);
    if (value === lastSetup.current) return;
    try {
      if (value) scope.storage.setItem(slot + ":setup", value);
      else scope.storage.removeItem(slot + ":setup");
      lastSetup.current = value;
      setDraftError(false);
    } catch {
      setDraftError(true);
    }
  }, [
    scope,
    slot,
    task,
    loading,
    activeFollowUp,
    fields,
    selected,
    objective,
    defaultObjective,
    materials,
    autoMemory,
    textWorkflow,
    initialTextWorkflow,
    lastSetup,
    setDraftError,
  ]);

  const focusSignature = JSON.stringify(focus);
  const focusFieldId = focusField?.id;
  useEffect(() => {
    if (!focus || loading || taskRef.current || preparedFocus.current === focusSignature) return;
    preparedFocus.current = focusSignature;
    setConsent("");
    if (!focusFieldId) return;
    if (materials.some((material) => material.id === `writing-focus-${focus.id}`)) return;
    setSelected([focusFieldId]);
    // Preserve other unsent materials. Project understanding, memories and old grants are NOT imported.
    if (focus.userStatement?.trim())
      setMaterials((old) => [
        ...old.filter((m) => m.id !== `writing-focus-${focus.id}`),
        {
          id: `writing-focus-${focus.id}`,
          label: t(`旁写本人补充 · ${focus.label}`, `Writing supplement · ${focus.label}`).slice(0, 300),
          kind: "user_statement",
          text: focus.userStatement!.trim(),
        },
      ]);
  }, [focusSignature, focusFieldId, loading, focus, t, materials, taskRef, setConsent]);
  useEffect(() => {
    if (!client.installedTools || !scope.lease.ownerId) return;
    const ctrl = new AbortController();
    void client
      .installedTools(ctrl.signal)
      .then((items) => {
        if (!ctrl.signal.aborted) {
          scope.lease.assert();
          setInstalled(items);
        }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted)
          setNotice(t("工具库未载入，未授权任何已安装工具。", "The tool library did not load; no installed tools were authorized. ") + reason(e, t));
      });
    return () => ctrl.abort();
  }, [client, scope, t, setNotice]);
  const selectedFields = fields
    .filter((field) => selected.includes(field.id))
    .map(({ id, targetRef, text }) => ({ id, targetRef, originalText: text }));
  const directories = activeDirectoryLines
    .split(/\r?\n/)
    .map((v) => v.trim())
    .filter(Boolean)
    .map((path) => ({ path, label: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path }));
  const hasJob = !!activeJob?.title.trim() && !jdIssue(activeJob.description, t);
  const hasValidBudget = CareerTaskBudgetSchema.safeParse(budget).success;
  const hasValidMaterials = materials.every((m) => m.text.trim() && m.label.trim());
  const validSetup =
    !atsBlocked &&
    !focusInvalid &&
    hasJob &&
    !!sourceResumeId &&
    !!sourceFingerprint &&
    !!sourceResumeName?.trim() &&
    !!objective.trim() &&
    selectedFields.length > 0 &&
    (!carryFieldId || selected.includes(carryFieldId)) &&
    hasValidBudget &&
    hasValidMaterials &&
    followUpMatches &&
    (!investigation || investigation.unverifiedIndexes.length > 0);
  const chooseMode = (workflow: boolean) => {
    setTextWorkflow(workflow);
    setConsent("");
  };

  function reset() {
    if (lock.current) return;
    session.reset();
    const draft = readCareerSetup(scope.storage, slot);
    setSelected(restoreSelection(draft));
    setMaterials(draft?.materials ?? []);
    setObjective(draft?.objective ?? defaultObjective);
    setAutoMemory(draft?.autoMemory ?? true);
    setTextWorkflow(draft?.textWorkflow ?? initialTextWorkflow);
    setMemorySelection(undefined);
    setDirectoryLines("");
    setRemoteSources([]);
    setAllowBuild(false);
    setToolVersions([]);
    setFollowUp(undefined);
    setInstallApproval("");
  }
  const prepareInvestigation = () => {
    if (lock.current || !task?.workflow || !sourceMatches || task.status !== "awaiting_review" || pending || uncertain) return;
    const confirmed = task.writingConfirmation?.selectedFieldIds;
    const originalFields = new Map(
      task.resume.fields
        .filter((field) => !confirmed || confirmed.includes(field.id))
        .map((field) => [writingTargetKey(field.targetRef), field.originalText]),
    );
    const fieldIds = fields.filter((field) => originalFields.get(writingTargetKey(field.targetRef)) === field.text).map((field) => field.id);
    reset();
    setTextWorkflow(false);
    setObjective(task.objective);
    setSelected(fieldIds);
    setFollowUp({ original: task, indexes: [] });
  };

  return {
    picker,
    objective,
    setObjective,
    objectivePresets,
    atsBlocked,
    fields,
    previewField,
    fieldGroups,
    recommended,
    selected,
    setSelected,
    selectedFields,
    collapsedGroups,
    setCollapsedGroups,
    focus,
    focusInvalid,
    focusField,
    focusInTask,
    statementInTask,
    historicalFocus,
    setIgnoredFocus,
    memoryReference,
    carryFieldId,
    setMemorySelection,
    resumeSignature,
    autoMemory,
    setAutoMemory,
    materials,
    setMaterials,
    directoryLines,
    setDirectoryLines,
    directories,
    activeDirectoryLines,
    activeRemoteSources,
    remoteSources,
    setRemoteSources,
    allowBuild,
    setAllowBuild,
    installed,
    setInstalled,
    toolPolicy,
    toolVersions,
    setToolVersions,
    installApproval,
    setInstallApproval,
    textWorkflow,
    chooseMode,
    modeGroup,
    workflowLabel,
    agentLabel,
    activeFollowUp,
    setFollowUp,
    followUpMatches,
    investigation,
    hasJob,
    hasValidBudget,
    hasValidMaterials,
    validSetup,
    reset,
    prepareInvestigation,
  };
}

export type TaskSetup = ReturnType<typeof useTaskSetup>;
