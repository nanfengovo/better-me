import { inventoryDigest } from "@better-me/agent-contracts";
import { InterviewAnswerReviewSchema, type InterviewAnswerReview } from "@better-me/agent-contracts/career-studio";
import { z } from "zod";
import { captureIdentityLease, capturePrivateStorage, privateKey, privateStorageEvent, subscribeIdentityChange } from "./identity";

const PREFIX = "betterme.interview-notes.v1:";
const CHANGE = "betterme:interview-notes-updated";
const id = z.string().min(1).max(180).refine(value => !!value.trim());
const instant = z.iso.datetime({ offset: true });
const text = z.string().max(12_000);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const revision = z.number().int().positive();
const scopeSchema = z.object({ workspace: z.string().trim().min(1).max(500), jobId: id, interviewId: id });
const attemptInput = z.object({
  id, kind: z.enum(["practice", "retest"]), prompt: text.optional(), answer: text.trim().min(1),
  evidence: z.string().trim().min(1).max(4000), independent: z.boolean(), met: z.boolean(),
});
const attemptSchema = attemptInput.extend({ at: instant, criterion: z.string().max(2000).optional(), basis: digest.optional() });
const planInput = z.object({ criterion: z.string().trim().min(1).max(2000), dueAt: instant });
const planSchema = planInput.extend({
  attempts: z.array(attemptSchema).max(200), resolvedAt: instant.optional(), restoredAt: instant.optional(),
});
const reviewSchema = InterviewAnswerReviewSchema.extend({ sourceFingerprint: digest.optional() });
const questionSchema = z.object({
  id, question: text, answer: text, improve: text, claimId: z.string().trim().min(1).max(300).optional(),
  topic: z.enum(["contribution", "metrics", "architecture", "clarity"]).optional(),
  claimHash: digest.optional(), plan: planSchema.optional(),
  // An unreadable generated suggestion must not lock a person's original answer or practice history.
  review: reviewSchema.optional().catch(undefined),
}).refine(row => Boolean(row.claimId) === Boolean(row.claimHash), "请重新核对关联的简历条目。")
  .refine(row => {
    if (!row.plan?.resolvedAt) return true;
    const last = row.plan.attempts.at(-1);
    return last?.kind === "retest" && last.independent && last.met && last.at === row.plan.resolvedAt
      && last.basis === questionBasis(row, row.plan.criterion);
  }, "复测达标需要对应的独立作答和依据。");
const noteSchema = scopeSchema.extend({
  revision, status: z.enum(["draft", "committed"]), occurredAt: instant, recordedAt: instant, updatedAt: instant,
  questions: z.array(questionSchema).max(100),
}).refine(note => new Set(note.questions.map(q => q.id)).size === note.questions.length)
  .refine(note => note.status === "draft" || note.questions.length > 0 && note.questions.every(q => q.question.trim()));
const envelopeSchema = z.object({
  version: z.literal(1), revision, token: id, binding: digest,
  current: noteSchema.optional(), committed: noteSchema.optional(),
  history: z.array(noteSchema).optional(),
});

export type InterviewNoteScope = z.infer<typeof scopeSchema>;
export type InterviewNote = z.infer<typeof noteSchema>;
export type InterviewQuestion = z.infer<typeof questionSchema>;
export type InterviewPracticePlan = z.infer<typeof planSchema>;
export type InterviewAttempt = z.infer<typeof attemptSchema>;
export type InterviewAttemptInput = z.infer<typeof attemptInput>;
export type InterviewArticle = Pick<InterviewNote, "occurredAt" | "questions">;
type Envelope = z.infer<typeof envelopeSchema>;

export class InterviewNoteConflictError extends Error {
  constructor() {
    super("另一窗口已更新这轮复盘。当前输入已保留，请核对新版本后再保存。");
    this.name = "InterviewNoteConflictError";
  }
}

function workspacePrefix(workspace: string) { return PREFIX + inventoryDigest(workspace) + ":"; }
function storageKey(scope: InterviewNoteScope) {
  return workspacePrefix(scope.workspace) + inventoryDigest([scope.jobId, scope.interviewId]);
}
function binding(owner: string, key: string) { return inventoryDigest([owner, key]); }

function decode(raw: string, owner: string, key: string): Envelope {
  try {
    const data = envelopeSchema.parse(JSON.parse(raw));
    if (data.binding !== binding(owner, key) || (data.current && data.current.revision !== data.revision)
      || (data.committed && (!data.current || data.current.status !== "draft" || data.committed.status !== "committed"))) {
      throw Error("wrong revision or account");
    }
    for (const note of [data.current, data.committed, ...data.history ?? []]) {
      if (note && storageKey(note) !== key) throw Error("wrong scope");
    }
    return data;
  } catch (cause) {
    throw Error("这轮复盘的本地记录无法核对，请先保留备份，原记录已受保护。", { cause });
  }
}

function normalizedPrompt(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, "");
}

export function questionBasis(row: { question: string; answer: string; improve: string; claimId?: string; claimHash?: string }, criterion: string): string {
  return inventoryDigest([row.question, row.answer, row.improve, row.claimId, row.claimHash, criterion]);
}

export function answerReviewBasis(scope: InterviewNoteScope, row: InterviewQuestion, sourceFingerprint?: string) {
  return inventoryDigest(["interview-answer-v1", scope.workspace, scope.jobId, scope.interviewId,
    row.id, row.question, row.answer, row.claimId, row.claimHash, row.claimId ? sourceFingerprint : undefined]);
}

export function currentAnswerReview(scope: InterviewNoteScope, row: InterviewQuestion, sourceFingerprint?: string) {
  const review = row.review;
  if (!review || !row.answer.includes(review.quote) || !row.answer.trim() ||
    (row.claimId && (!sourceFingerprint || review.sourceFingerprint !== sourceFingerprint))) return;
  if (review.basis === answerReviewBasis(scope, row, sourceFingerprint)) return review;
}

function withOriginalPlans(scope: InterviewNoteScope, input: InterviewQuestion[], original: InterviewQuestion[], committed: boolean) {
  const prior = new Map(original.map(q => [q.id, q]));
  if (committed && original.some(row => row.plan && !input.some(item => item.id === row.id))) {
    throw Error("已有练习记录的问题需要保留，请先核对题目。");
  }
  return input.map(row => {
    // Article edits cannot create a pass, erase attempts, or move a plan to another question.
    const { plan: _submitted, review: _review, ...fields } = row;
    const before = prior.get(row.id);
    const review = currentAnswerReview(scope, { ...fields, review: before?.review }, before?.review?.sourceFingerprint);
    const restored = review ? { ...fields, review } : fields;
    if (!before?.plan) return restored;
    const plan = { ...before.plan };
    if (questionBasis(before, plan.criterion) !== questionBasis(fields, plan.criterion)) delete plan.resolvedAt;
    return { ...restored, plan };
  });
}

/** One owner-scoped record keeps the working copy and last submitted notes together. */
export function openInterviewNotes(input: InterviewNoteScope) {
  const scope = scopeSchema.parse(input);
  const key = storageKey(scope);
  const storage = capturePrivateStorage();
  const lease = captureIdentityLease();
  const owner = lease.ownerId;
  let observed: Envelope | undefined;
  let revoked = false;
  function assertAccess() {
    lease.assert();
    if (revoked) throw Error("本轮复盘已关闭，请重新打开。");
  }
  function load() {
    assertAccess();
    const raw = owner ? storage.getItem(key) : null;
    const data = raw === null ? undefined : decode(raw, owner!, key);
    return { raw, data };
  }
  function read() {
    observed = load().data;
    return observed?.current;
  }
  function readCommitted() {
    const { data } = load();
    return data?.current?.status === "committed" ? data.current : data?.committed;
  }
  function readHistory() {
    return load().data?.history ?? [];
  }
  function mutate(expected: number, change: (data: Envelope | undefined, now: string) => Partial<Envelope>) {
    if (!owner) throw Error("请先选择本机账号，再保存面试复盘。");
    const { raw, data } = load();
    if ((data?.current?.revision ?? 0) !== expected ||
      (observed && data && observed.revision === data.revision && observed.token !== data.token)) throw new InterviewNoteConflictError();
    const now = new Date().toISOString();
    const next = change(data, now);
    if (data && next === data) return data.current;
    const number = (data?.revision ?? 0) + 1;
    const updated = envelopeSchema.safeParse({
      ...next, binding: binding(owner, key), version: 1, revision: number, token: crypto.randomUUID(),
      current: next.current && { ...next.current, revision: number, updatedAt: now },
    });
    if (!updated.success) throw Error("请核对面试时间、题目、关联条目和练习内容，确认没有重复题号或过长文本。");
    const serialized = JSON.stringify(updated.data);
    assertAccess();
    if (storage.getItem(key) !== raw) throw new InterviewNoteConflictError();
    try { storage.setItem(key, serialized); }
    catch (cause) { throw Error("本机存储空间不足，请保留当前输入并腾出空间后重试。", { cause }); }
    if (storage.getItem(key) !== serialized) throw new InterviewNoteConflictError();
    observed = updated.data;
    if (typeof window !== "undefined") window.dispatchEvent(Object.assign(new window.Event(CHANGE), { noteKey: key }));
    return updated.data.current;
  }
  function save(article: InterviewArticle, expectedRevision: number, status: InterviewNote["status"] = "draft") {
    return mutate(expectedRevision, (data, now) => {
      const current = data?.current;
      const committed = current?.status === "committed" ? current : data?.committed;
      if (status === "committed" && Date.parse(article.occurredAt) > Date.parse(now)) throw Error("面试实际时间不能晚于现在。");
      if (status === "committed" && (!article.questions.length || article.questions.some(row => !row.question.trim()))) {
        throw Error("请补全每道面试原题后保存复盘。");
      }
      const questions = withOriginalPlans(scope, article.questions, committed?.questions ?? [], status === "committed");
      const note = { ...scope, status, occurredAt: article.occurredAt, questions, revision: expectedRevision,
        recordedAt: current?.recordedAt ?? now, updatedAt: now };
      if (current && current.status === status && current.occurredAt === note.occurredAt
        && JSON.stringify(current.questions) === JSON.stringify(questions)) return data!;
      const history = data?.history ?? [];
      return {
        current: note,
        ...(status === "draft" && committed ? { committed } : {}),
        history: status === "committed" && committed ? [...history, committed] : history,
      };
    })!;
  }
  function discardDraft(expectedRevision: number) {
    return mutate(expectedRevision, data => {
      if (!data || data.current?.status !== "draft") throw Error("没有可放弃的草稿。");
      return data.committed ? { current: data.committed, history: data.history } : {};
    });
  }
  function saveAnswerReview(questionId: string, value: InterviewAnswerReview, expected: number, sourceFingerprint?: string) {
    return mutate(expected, data => {
      const note = data?.current;
      const row = note?.questions.find(item => item.id === questionId);
      if (note?.status !== "committed" || !row) throw new InterviewNoteConflictError();
      const review = reviewSchema.parse({ ...value, sourceFingerprint: row.claimId ? sourceFingerprint : undefined });
      if (!currentAnswerReview(scope, { ...row, review }, sourceFingerprint)) throw Error("引用与这道题的首答不符，请重新核对。");
      const questions = note.questions.map(item => item === row ? { ...row, review } : item);
      return { current: { ...note, questions }, history: data?.history };
    })!;
  }
  function changePlan(questionId: string, expected: number, update: (row: InterviewQuestion, now: string) => InterviewPracticePlan) {
    return mutate(expected, (data, now) => {
      const note = data?.current;
      if (note?.status !== "committed") throw Error("请先保存本轮面试复盘。");
      const target = note.questions.find(row => row.id === questionId);
      if (!target) throw Error("未找到本轮面试对应的原题。");
      const plan = update(target, now);
      if (plan === target.plan) return data!;
      const questions = note.questions.map(row => row === target ? { ...row, plan } : row);
      return { current: { ...note, questions }, history: data?.history };
    })!;
  }
  function plan(questionId: string, input: z.infer<typeof planInput>, expectedRevision: number) {
    const result = planInput.safeParse(input);
    if (!result.success) throw Error("请填写练习验收标准和带时区的计划时间。");
    return changePlan(questionId, expectedRevision, row => {
      const next = result.data;
      if (row.plan?.criterion === next.criterion && row.plan.dueAt === next.dueAt) return row.plan;
      return { ...next, attempts: row.plan?.attempts ?? [] };
    });
  }
  function attempt(questionId: string, input: InterviewAttemptInput, expectedRevision: number) {
    const parsed = attemptInput.safeParse(input);
    if (!parsed.success) throw Error("请填写本次作答和判断依据。");
    return changePlan(questionId, expectedRevision, (row, now) => {
      const plan = row.plan;
      if (!plan) throw Error("请先为原题设置验收标准。");
      const attempt = parsed.data;
      const previous = plan.attempts.find(item => item.id === attempt.id);
      if (previous) {
        if (JSON.stringify(attemptInput.parse(previous)) !== JSON.stringify(attempt)) throw new InterviewNoteConflictError();
        return plan;
      }
      if (plan.resolvedAt) throw Error("此题已达标。如需继续练习，请先重新打开。");
      const basis = questionBasis(row, plan.criterion);
      if (attempt.kind === "retest") {
        if (!plan.attempts.some(item => item.kind === "practice" && item.basis === basis)) throw Error("请先按当前标准完成一次练习。");
        const prompt = normalizedPrompt(attempt.prompt ?? "");
        const used = [row.question, ...plan.attempts.map(item => item.prompt ?? row.question)];
        if (!prompt || used.some(value => normalizedPrompt(value) === prompt)) throw Error("独立复测需要换一道未练过的新题。");
      }
      const attempts = [...plan.attempts, { ...attempt, at: now, criterion: plan.criterion, basis }];
      const passed = attempt.kind === "retest" && attempt.independent && attempt.met;
      return { ...plan, attempts, ...(passed && { resolvedAt: now }) };
    });
  }
  function restore(questionId: string, expectedRevision: number) {
    return changePlan(questionId, expectedRevision, (row, now) => {
      if (!row.plan?.resolvedAt) throw Error("此题尚未达标。");
      const { resolvedAt: _resolved, ...previous } = row.plan;
      return { ...previous, restoredAt: now };
    });
  }
  return {
    read, readCommitted, readHistory, save, discardDraft, saveAnswerReview, plan, attempt, restore,
    delete(expectedRevision: number) {
      // Retain a revision tombstone only, preventing a stale editor from replacing a newly re-created note.
      mutate(expectedRevision, () => ({}));
    },
    revoke() { revoked = true; },
  };
}

/** Permanent deletion checks every document for this account, including drafts in a different workspace. */
export function hasInterviewNotesForJob(jobId: string): boolean {
  const lease = captureIdentityLease();
  lease.assert();
  if (!lease.ownerId) return false;
  const scoped = privateKey(PREFIX);
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(scoped)) continue;
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    const data = decode(raw, lease.ownerId, PREFIX + key.slice(scoped.length));
    if (data.current?.jobId === jobId) return true;
  }
  lease.assert();
  return false;
}

/** Draft edits leave the last confirmed practice deadlines in effect. */
export type InterviewActionNote = InterviewNote & { committedQuestions?: InterviewQuestion[] };

export function practiceQuestions(note: InterviewActionNote) {
  return note.status === "committed" ? note.questions : note.committedQuestions ?? [];
}

export function listInterviewNotes(workspace: string): InterviewActionNote[] {
  const lease = captureIdentityLease();
  if (!workspace || !lease.ownerId || lease.signal.aborted) return [];
  const prefix = workspacePrefix(workspace);
  const scoped = privateKey(prefix);
  const notes: InterviewActionNote[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(scoped)) continue;
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    try {
      const { current, committed } = decode(raw, lease.ownerId, prefix + key.slice(scoped.length));
      if (current) notes.push(committed ? { ...current, committedQuestions: committed.questions } : current);
    } catch { /* Corrupt entries stay protected and can be inspected from their own round. */ }
  }
  lease.assert();
  return notes;
}

export function subscribeInterviewNotes(callback: (key?: string) => void, scope?: InterviewNoteScope) {
  const target = scope && storageKey(scope);
  const notify = (key?: string) => {
    if (!target || !key || key === target) callback(key);
  };
  const onChange = (event: Event & { noteKey?: string }) => notify(event.noteKey);
  const onStorage = (event: StorageEvent) => {
    const change = privateStorageEvent(event);
    if (change && (change.key === null || change.key.startsWith(PREFIX))) notify(change.key ?? undefined);
  };
  window.addEventListener(CHANGE, onChange);
  window.addEventListener("storage", onStorage);
  const offIdentity = subscribeIdentityChange(() => callback());
  return () => {
    window.removeEventListener(CHANGE, onChange);
    window.removeEventListener("storage", onStorage);
    offIdentity();
  };
}

/** Rebuild on navigation or storage reset. An edit only re-reads the affected round. */
export function observeInterviewActions(workspace: string, publish: (notes: InterviewActionNote[]) => void) {
  const lease = captureIdentityLease();
  const prefix = workspacePrefix(workspace);
  const rounds = new Map<string, InterviewActionNote>();
  const storage = capturePrivateStorage();
  function refresh(key?: string) {
    if (lease.signal.aborted || !lease.ownerId || (key && !key.startsWith(prefix))) return;
    if (!key) {
      rounds.clear();
      for (const note of listInterviewNotes(workspace)) rounds.set(storageKey(note), note);
    } else {
      const previous = rounds.get(key);
      try {
        const raw = storage.getItem(key);
        const data = raw && decode(raw, lease.ownerId, key);
        if (data && data.current) {
          const { current, committed } = data;
          // Typing into an existing draft cannot change its last confirmed practice reminders.
          if (current.status === "draft" && previous?.status === "draft" &&
            current.revision === previous.revision + 1) {
            rounds.set(key, { ...current, committedQuestions: previous.committedQuestions });
            return;
          }
          rounds.set(key, committed ? { ...current, committedQuestions: committed.questions } : current);
        } else rounds.delete(key);
      } catch {
        rounds.delete(key);
      }
    }
    lease.assert();
    publish([...rounds.values()]);
  }
  const unsubscribe = subscribeInterviewNotes(refresh);
  return { refresh: () => refresh(), unsubscribe };
}
