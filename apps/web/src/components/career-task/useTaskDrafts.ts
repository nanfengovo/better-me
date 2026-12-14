import { useRef, useState, type RefObject } from "react";
import { type CareerTask, type CareerTaskBudget } from "@better-me/agent-contracts";
import { z } from "zod";
import { useUiPreferences } from "../../lib/ui-preferences";
import { careerAnswerKey, readCareerSetup } from "../../lib/career-task-session";
import { readReview, reconcileReview, reviewStorageKey, serializeReview, type ReviewChoice } from "../../lib/career-task-review";
import { createTaskStorage, readJson, receiptMatches, type PendingReceipt } from "./taskStorage";

/** Editable browser drafts and local delivery pointers never grant execution. */
export function useTaskDrafts(workspaceKey: string, slot: string, alive: RefObject<boolean>, setNotice: (message: string) => void) {
  const { t } = useUiPreferences();
  const translator = useRef(t);
  translator.current = t;
  const [scope] = useState(() =>
    createTaskStorage(workspaceKey, () => {
      if (alive.current)
        setNotice(
          translator.current(
            "浏览器记录未保存；可在本账号的宿主任务列表中找回。",
            "Browser state was not saved. You can recover the task from this account’s Host task list.",
          ),
        );
    }),
  );
  const [setup] = useState(() => (scope.lease.ownerId && !scope.lease.signal.aborted ? readCareerSetup(scope.storage, slot) : undefined));
  const [draftError, setDraftError] = useState(false);
  const lastSetup = useRef(setup ? JSON.stringify(setup) : undefined);
  const [budget, setBudget] = useState<CareerTaskBudget>(scope.defaultBudget);
  const [answer, setAnswer] = useState("");
  const [reviewChoices, setReviewChoices] = useState<ReviewChoice[]>([]);
  const latestReview = useRef<ReviewChoice[]>([]);
  const [omitted, setOmitted] = useState<string[]>([]);
  const [pending, setPending] = useState<PendingReceipt>();
  const [pendingFacts, setPendingFacts] = useState<string[]>([]);

  function writePending(id: string, record?: PendingReceipt) {
    scope.writePending(id, record);
    if (alive.current) setPending(record);
  }

  function writeFacts(id: string, ids: string[]) {
    scope.writeFacts(id, ids);
    if (alive.current) setPendingFacts(ids);
  }

  function writeAnswer(task: CareerTask | undefined, value: string) {
    setAnswer(value);
    if (!task || !scope.lease.ownerId || scope.lease.signal.aborted) return;
    try {
      if (value) scope.storage.setItem(careerAnswerKey(task), value);
      else scope.storage.removeItem(careerAnswerKey(task));
      setDraftError(false);
    } catch {
      setDraftError(true);
    }
  }
  function restoreAnswer(next: CareerTask) {
    if (next.status !== "awaiting_answer" || next.writingPlan) return "";
    try {
      return scope.storage.getItem(careerAnswerKey(next)) ?? "";
    } catch {
      return "";
    }
  }

  function writeReview(current: CareerTask, choices: ReviewChoice[]) {
    latestReview.current = choices;
    setReviewChoices(choices);
    if (scope.lease.signal.aborted || !scope.lease.ownerId) return;
    const key = reviewStorageKey(workspaceKey, current);
    try {
      if (readReview(readJson(scope.storage, key), current) === undefined) {
        setNotice(t("另一窗口已有更新的审阅进度，请刷新任务。", "A different window has newer review progress. Refresh the task."));
        return;
      }
      const saved = serializeReview(choices, current);
      if (saved) scope.storage.setItem(key, saved);
      else scope.storage.removeItem(key);
      setDraftError(false);
    } catch {
      setDraftError(true);
    }
  }

  function restore(next: CareerTask, before?: CareerTask) {
    const previous = before?.id === next.id ? latestReview.current : readReview(readJson(scope.storage, reviewStorageKey(workspaceKey, next)), next);
    writeReview(next, reconcileReview(next, previous ?? []));
    if (before?.id !== next.id || before.question !== next.question || before.revision !== next.revision) setAnswer(restoreAnswer(next));
    if (
      before?.id !== next.id ||
      before.budget.maxActiveMs !== next.budget.maxActiveMs ||
      before.budget.maxModelCalls !== next.budget.maxModelCalls ||
      before.budget.maxToolCalls !== next.budget.maxToolCalls
    )
      setBudget(next.budget);
    if (before?.id !== next.id) {
      const exclusions = z.array(z.string()).safeParse(readJson(scope.storage, reviewStorageKey(workspaceKey, next) + ":omitted"));
      setOmitted(exclusions.success ? [...new Set(exclusions.data)] : []);
    }
    const local = scope.readPending(next.id);
    if (local && receiptMatches(next.receipt, local)) writePending(next.id, undefined);
    else setPending(local);
    const facts = scope.readFacts(next.id);
    const open = facts.filter((id) => !next.facts.some((f) => f.id === id && f.status === "approved"));
    if (open.length !== facts.length) writeFacts(next.id, open);
    else setPendingFacts(open);
    return { disputed: !!(local && next.receipt && !receiptMatches(next.receipt, local)) };
  }

  function reset() {
    setPending(undefined);
    setPendingFacts([]);
    setAnswer("");
    setReviewChoices([]);
    latestReview.current = [];
    setOmitted([]);
  }

  return {
    scope,
    setup,
    lastSetup,
    draftError,
    setDraftError,
    reset,
    restore,
    budget,
    setBudget,
    answer,
    setAnswer,
    writeAnswer,
    reviewChoices,
    latestReview,
    writeReview,
    omitted,
    setOmitted,
    pending,
    writePending,
    pendingFacts,
    writeFacts,
  };
}
