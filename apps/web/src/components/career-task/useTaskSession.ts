import { useEffect, useRef, useState } from "react";
import { type ProjectedResume } from "@better-me/core";
import { type CareerTask } from "@better-me/agent-contracts";
import { useUiPreferences } from "../../lib/ui-preferences";
import { useBetterMeAgent } from "../../lib/betterme-agent/react";
import { canRestoreCareerTask, careerJobKey } from "../../lib/career-task-session";
import { type CareerTaskClient } from "../../services/career-task-client";
import type { TaskSessionProps } from "./types";
import { reason } from "./messages";
import { taskSourceScope } from "./sources";
import { useTaskDrafts } from "./useTaskDrafts";
import { useTaskObservation } from "./useTaskObservation";

/** Coordinate one mounted account, job and resume. All commands use the same lock. */
export function useTaskSession(props: TaskSessionProps) {
  const {
    workspaceKey,
    client,
    slot,
    sourceResumeId,
    sourceFingerprint,
    sourceOpportunityId,
    job,
    localJob,
    initialTaskId,
    invalidJob,
    editionReceiver,
    onTaskChange,
    pollIntervalMs = 1500,
  } = props;
  const { t } = useUiPreferences();
  const { agent } = useBetterMeAgent();
  const rootScopeKey = agent?.workspaceKey ?? workspaceKey;
  const [sharedRoot, setSharedRoot] = useState<Awaited<ReturnType<NonNullable<CareerTaskClient["root"]>>>>();
  const [list, setList] = useState<CareerTask[]>([]),
    [task, setTask] = useState<CareerTask>(),
    [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(""),
    [error, setError] = useState(""),
    [uncertain, setUncertain] = useState(false),
    [notice, setNotice] = useState("");
  const requestedJob = job ?? localJob;
  const activeJob = requestedJob ?? task?.job;
  const sources = taskSourceScope(task, props, activeJob);
  const evidenceById = new Map<string, CareerTask["evidence"][number]>();
  for (const item of task?.evidence ?? []) {
    // If malformed history contains duplicate IDs, withdrawal always wins.
    if (!evidenceById.has(item.id) || item.revokedSource) evidenceById.set(item.id, item);
  }
  const [consent, setConsent] = useState(""),
    [budgetConsent, setBudgetConsent] = useState("");
  const [factText, setFactText] = useState(""),
    [factEvidence, setFactEvidence] = useState<string[]>([]);
  const [editionPreview, setEditionPreview] = useState<{ taskId: string; view: ProjectedResume }>();
  const busy = !!working || loading,
    alive = useRef(true),
    lock = useRef(false),
    taskRef = useRef(task);
  taskRef.current = task;
  useEffect(() => {
    onTaskChange?.(task);
  }, [task, onTaskChange]);
  const observing = useRef(0);
  const candidate = useRef<{ token: string; key: string } | undefined>(undefined);
  const drafts = useTaskDrafts(workspaceKey, slot, alive, setNotice);
  const { scope, setBudget, lastSetup } = drafts;
  const { readPending, persist } = scope;
  const adoptRef = useRef(adopt);
  adoptRef.current = adopt;
  const observation = useTaskObservation({ client, pollIntervalMs, taskRef, adoptRef, setError, setUncertain });

  function checkOwned(next: CareerTask) {
    scope.lease.assert();
    if (!scope.lease.ownerId || next.ownerId !== scope.lease.ownerId || (next.workspaceKey !== workspaceKey && !next.sharedWorkspace)) {
      throw Error("记录不属于当前账号与工作区，未载入。");
    }
  }

  function adopt(next: CareerTask): void {
    checkOwned(next);
    if (!alive.current) return;
    const before = taskRef.current;
    if (before?.id === next.id && before.revision > next.revision) return;
    observation.reconcileProgress(next);
    if (before?.id !== next.id || before.revision !== next.revision) {
      setConsent("");
      setBudgetConsent("");
      setFactEvidence([]);
    }
    if (before?.id !== next.id) {
      setFactText("");
      setEditionPreview(undefined);
    }
    const { disputed } = drafts.restore(next, before);
    taskRef.current = next;
    setTask(next);
    setList((old) => [next, ...old.filter((item) => item.id !== next.id)]);
    persist(scope.key, next.id);
    if (canRestoreCareerTask(next, { workspaceKey, job: requestedJob, sourceResumeId, sourceFingerprint })) persist(slot, next.id);
    setUncertain(disputed);
    if (disputed)
      setError(
        t(
          "工作区与宿主记录了不同的版本回执。不能标为本次保存成功，请人工核对。",
          "The workspace and Host recorded different version receipts. This save cannot be marked successful; review it manually.",
        ),
      );
  }

  // The document may switch to a newly saved edition while the original
  // controller still awaits its Host receipt. Only that edition can receive it.
  useEffect(() => {
    editionReceiver.current = (next, versionId) => {
      if (versionId !== sourceResumeId || scope.lease.signal.aborted || lock.current || lastSetup.current) return;
      if (taskRef.current && taskRef.current.id !== next.id) return;
      if (requestedJob && careerJobKey(requestedJob) !== careerJobKey(next.job)) return;
      if (sourceOpportunityId && sourceOpportunityId !== next.job.id) return;
      adoptRef.current(next);
    };
    return () => {
      editionReceiver.current = undefined;
    };
  }, [editionReceiver, scope, sourceResumeId, requestedJob, sourceOpportunityId, lastSetup]);
  const load = async (signal?: AbortSignal, pick = true) => {
    scope.lease.assert();
    if (!scope.lease.ownerId) throw Error("请先登录当前账号；不会读取匿名任务或预算。");
    const sequence = ++observing.current;
    const [allTasks, root] = await Promise.all([client.list(signal), client.root?.(rootScopeKey, signal)]);
    scope.lease.assert();
    if (signal?.aborted || !alive.current || sequence !== observing.current) return;
    const requestedKey = careerJobKey(requestedJob);
    const tasks = allTasks.filter(
      (t) =>
        (t.workspaceKey === workspaceKey || t.sharedWorkspace) &&
        (!requestedKey || careerJobKey(t.job) === requestedKey) &&
        (!sourceOpportunityId || t.job.id === sourceOpportunityId),
    );
    tasks.forEach(checkOwned);
    setList(tasks);
    setSharedRoot(root);
    if (root && !taskRef.current) setBudget(root.budget);
    let stored: string | null = null;
    try {
      if (pick && !invalidJob) stored = scope.storage.getItem(slot) ?? (lastSetup.current ? null : scope.storage.getItem(scope.key));
    } catch {
      /* Authorized host history still works without browser storage. */
    }
    const choice = taskRef.current?.id ?? (pick ? initialTaskId : undefined) ?? stored;
    const restorable = (candidate: CareerTask) =>
      canRestoreCareerTask(candidate, { workspaceKey, job: requestedJob, sourceResumeId, sourceFingerprint }, readPending(candidate.id)?.versionId);
    let matching = tasks.find((t) => t.id === choice && (taskRef.current || restorable(t)));
    if (!matching && pick && initialTaskId && !taskRef.current) {
      setNotice(t("请切回该任务绑定的简历原稿后再打开这条记录。", "Switch to the source resume before opening this run."));
      return;
    }
    if (!matching && pick && !taskRef.current && stored !== "" && requestedJob?.version && !lastSetup.current) {
      const openTasks = tasks.filter(
        (candidate) =>
          !candidate.archivedAt && !candidate.sourceHistoryRevoked && !["revoked", "completed"].includes(candidate.status) && restorable(candidate),
      );
      if (openTasks.length === 1) matching = openTasks[0];
    }
    if (matching) adoptRef.current(matching);
    else if (choice && taskRef.current) throw Error("当前任务未在本账号列表中找到；未覆盖现有状态。");
    else setUncertain(false);
  };
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    alive.current = true;
    const get = new AbortController();
    void loadRef
      .current(get.signal)
      .catch((e) => {
        if (!get.signal.aborted) {
          setError(reason(e, t));
          setUncertain(true);
        }
      })
      .finally(() => {
        if (!get.signal.aborted) setLoading(false);
      });
    return () => {
      alive.current = false;
      get.abort();
    };
  }, [scope, client, t]);

  async function act(label: string, action: (requireReconciliation: (required: boolean) => void) => Promise<void>, mutates = true) {
    if (lock.current) return;
    lock.current = true;
    let reconcileOnFailure = mutates;
    setWorking(label);
    setError("");
    setNotice("");
    try {
      scope.lease.assert();
      await action((required) => { reconcileOnFailure = required; });
    } catch (e) {
      if (alive.current) {
        setError(reason(e, t));
        if (reconcileOnFailure) setUncertain(true);
      }
    } finally {
      lock.current = false;
      if (alive.current) setWorking("");
    }
  }
  const viewRead = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => viewRead.current?.abort(), []);
  const refresh = () =>
    act(
      t("刷新", "refreshing"),
      async () => {
        const ctrl = new AbortController();
        viewRead.current?.abort();
        viewRead.current = ctrl;
        if (taskRef.current) {
          const next = await client.get(taskRef.current.id, ctrl.signal);
          if (!ctrl.signal.aborted) adopt(next);
        } else await load(ctrl.signal);
      },
      false,
    );
  async function readForReview(current: CareerTask) {
    const ctrl = new AbortController();
    viewRead.current?.abort();
    viewRead.current = ctrl;
    const next = await client.get(current.id, ctrl.signal);
    ctrl.signal.throwIfAborted();
    checkOwned(next);
    if (next.id !== current.id || taskRef.current?.id !== current.id) throw Error("任务或草稿已变化，请刷新并重新逐条核对；未写入新版本。");
    return next;
  }
  async function fresh(current: CareerTask) {
    const next = await readForReview(current);
    scope.lease.assert();
    if (next.revision !== current.revision || next.status !== current.status || next.draft?.hash !== current.draft?.hash) {
      adopt(next);
      throw Error("任务或草稿已变化，请刷新并重新逐条核对；未写入新版本。");
    }
    return next;
  }
  const choose = (next: CareerTask) => {
    if (lock.current) return;
    observing.current++;
    setError("");
    setNotice("");
    adopt(next);
  };
  const openOriginalDraft = (id: string) =>
    act(
      t("读取原待审稿", "loading original draft"),
      async () => {
        const original = await client.get(id);
        checkOwned(original);
        if (alive.current) adopt(original);
      },
      false,
    );

  function reset() {
    if (lock.current) return;
    observing.current++;
    persist(scope.key, undefined);
    persist(slot, "");
    taskRef.current = undefined;
    setTask(undefined);
    drafts.reset();
    candidate.current = undefined;
    setConsent("");
    setFactText("");
    setFactEvidence([]);
    setNotice("");
    setError("");
    setUncertain(false);
  }

  function changeAnswer(value: string) {
    setConsent("");
    drafts.writeAnswer(task, value);
  }

  return {
    client,
    alive,
    lock,
    taskRef,
    readForReview,
    candidate,
    act,
    checkOwned,
    adopt,
    fresh,
    refresh,
    reset,
    choose,
    openOriginalDraft,
    task,
    list,
    evidenceById,
    loading,
    busy,
    working,
    uncertain,
    error,
    notice,
    setError,
    setNotice,
    scope,
    rootScopeKey,
    sharedRoot,
    requestedJob,
    activeJob,
    ...sources,
    observation,
    drafts,
    consent,
    setConsent,
    budgetConsent,
    setBudgetConsent,
    changeAnswer,
    factText,
    setFactText,
    factEvidence,
    setFactEvidence,
    editionPreview,
    setEditionPreview,
  };
}

export type TaskSession = ReturnType<typeof useTaskSession>;
