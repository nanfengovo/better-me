import {
  CareerTaskCreateSchema, CareerTaskSchema, CareerTaskRunSchema, CareerTaskMutationSchema, CareerTaskReceiptSchema, CareerTaskReviewCheckSchema, CareerTaskBudgetSchema,
  CareerTaskForkSchema, CareerToolArtifactSchema, AgentTaskSchema, CorrectionMemoryCommand, CorrectionMemoryItem, ProjectMemoryCommand, ProjectMemoryItem, TaskMemoryScope, isCareerTask, type AgentTask, type CareerToolArtifact, type CareerTask, type CareerTaskBudget, type CareerTaskCreate, type CareerRuntimeBinding, type TaskAgUiProjection,
} from "@better-me/agent-contracts";
import { z } from "zod";
import { DraftFeedback, MemoryPreferencesCommand, MemoryPreferencesView, MemoryReviewCommand, MemoryReviewView, MemorySkillCommand, MemorySkillView } from "@better-me/agent-contracts";
import { DocumentSchema, type RecoveryDocument } from "@better-me/core/document";
import { agentOrigin, captureIdentityLease, IdentityBoundaryError, ownedFetch } from "../lib/identity";
import { isPetTaskRunOperation, recordPetTaskActivity } from "../lib/pet-task-activity";
import { readRuntimeConnection } from "../lib/runtime-connection";
import type { UnderstandingRuntime } from "./understanding-client";
import { observeTaskAgUi, type ProgressListener } from "./task-ag-ui-events";
import { selectTaskRoot, taskCreatePayload } from "./agent-task-scope";

type Revision = { expectedRevision: number };
export type CareerRunInput = Revision & { sourceFingerprint: string; runtimeBinding: CareerRuntimeBinding; runtime: UnderstandingRuntime; consent: true; answer?: string; interruptId?: string };
export type CareerReceiptInput = z.input<typeof CareerTaskReceiptSchema>;
type CareerDraftReviewCheck = (id: string, input: z.input<typeof CareerTaskReviewCheckSchema>, signal?: AbortSignal) => Promise<void>;
export interface CareerTaskClient {
  list(signal?: AbortSignal): Promise<CareerTask[]>;
  root?(rootScopeKey:string,signal?:AbortSignal):Promise<AgentTask|undefined>;
  get(id: string, signal?: AbortSignal): Promise<CareerTask>;
  observe?(id: string, signal: AbortSignal, onState: (state: TaskAgUiProjection) => Promise<void>, after?: number, onProgress?: ProgressListener): Promise<void>;
  fork?(id: string, input: z.input<typeof CareerTaskForkSchema>): Promise<CareerTask>;
  shareSource?(id: string, revision: number, document: RecoveryDocument): Promise<CareerTask>;
  adoptShared?(id: string, input: z.input<typeof CareerTaskReviewCheckSchema>): Promise<CareerTask>;
  readSharedSource?(id: string, signal?: AbortSignal): Promise<{ ownerId: string; document: z.infer<typeof DocumentSchema>; historyId?: string }>;
  revokeHistory?(workspaceKey: string, historyId: string): Promise<{ revoked: true }>;
  readSharedEdition?(id: string): Promise<{ document: RecoveryDocument; resumeId: string }>;
  archive?(id: string, revision: number): Promise<CareerTask>;
  pinCheckpoint?(id: string, revision: number, sequence: number, pinned: boolean): Promise<CareerTask>;
  revokeMaterial?(id: string, revision: number, materialId: string): Promise<CareerTask>;
  create(input: CareerTaskCreate): Promise<CareerTask>;
  run(id: string, action: "start" | "resume" | "answer", input: CareerRunInput): Promise<CareerTask>;
  control(id: string, action: "pause" | "revoke", input: Revision): Promise<CareerTask>;
  budget(id: string, input: Revision & { budget: CareerTaskBudget; consent: true }): Promise<CareerTask>;
  receipt(id: string, input: CareerReceiptInput): Promise<CareerTask>;
  proposeFact(id: string, input: Revision & { text: string; evidenceIds: string[] }): Promise<CareerTask>;
  fact(id: string, factId: string, decision: "approve" | "reject", input: Revision): Promise<CareerTask>;
  draftFeedback?(input: DraftFeedback): Promise<CareerTask>;
  listCorrections?(scope?: TaskMemoryScope, signal?: AbortSignal): Promise<CorrectionMemoryItem[]>;
  changeCorrection?(command: CorrectionMemoryCommand, signal?: AbortSignal): Promise<CorrectionMemoryItem>;
  projectMemory?(command?: ProjectMemoryCommand, signal?: AbortSignal): Promise<ProjectMemoryItem[]>;
  memoryPreferences?(command: MemoryPreferencesCommand, signal?: AbortSignal): Promise<z.output<typeof MemoryPreferencesView>>;
  memoryReview?(command: MemoryReviewCommand, signal?: AbortSignal): Promise<MemoryReviewView>;
  memorySkill?(command?: MemorySkillCommand, signal?: AbortSignal): Promise<MemorySkillView[]>;
  installedTools?(signal?:AbortSignal):Promise<CareerToolArtifact[]>;
  installTool?(id:string,versionId:string,input:Revision&{sourceHash:string;consent:true}):Promise<CareerTask>;
  revokeTool?(versionId:string,input:{sourceHash:string;consent:true}):Promise<CareerToolArtifact[]>;
  tools?(id:string,signal?:AbortSignal):Promise<{tool:string;description:string;arguments:string;effect:string}[]>;
}
export class CareerTaskError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string) { super(message); this.name = "CareerTaskError"; }
}

// Only known, pre-commit validation failures can be retried without reading back the draft.
const feedbackMessages: Record<string, [string, string]> = {
  one_sentence_change_per_patch: ["当前服务一次只接受一句修改。请拆开后分别提交。", "Change one sentence at a time with this Host."],
  no_editorial_change: ["只有标点或空格发生变化。请修改措辞，或保留原文。", "Only spacing or punctuation changed. Revise the wording or keep the original."],
  metric_subject_mismatch: ["指标与原文中的对象不一致，请核对每个数值对应的业务。", "Check which subject each metric describes against the source."],
  unsupported_number: ["这个数值或单位缺少依据，请对照原文修改。", "Check the number and unit against the source."],
  team_metric_not_personal: ["这是团队指标，请说明团队与个人的分工。", "Distinguish your contribution from the team metric."],
  unsupported_scope_upgrade: ["请保留原有的测试环境、参与程度和适用范围。", "Preserve the environment, contribution and scope in the source."],
  unsupported_personal_contribution: ["请核对本人实际负责的部分，保留协助或参与的限定。", "Check your role and preserve any qualifications about assisting."],
  unsupported_work_outcome: ["这项成果缺少对应依据，请核对原文。", "Check the outcome against the source."],
  unsupported_technology_or_entity: ["请核对技术名与实体名称的原始写法。", "Check the technology or entity name against the source."],
  sentence_evidence_required: ["请逐句核对来源后重新提交。", "Check the evidence for each sentence before submitting."],
  invalid_review_feedback: ["请检查修改内容和引用，移除可能包含的密钥后再试。", "Check the edit and its sources, and remove any credentials before retrying."],
};

export function feedbackValidation(error: unknown) {
  if (!(error instanceof CareerTaskError) || error.status !== 422 || !error.code) return;
  return Object.hasOwn(feedbackMessages, error.code) ? feedbackMessages[error.code] : undefined;
}
const statusText: Record<number, string> = { 400:"任务内容未通过校验，请核对资料、目录和预算。", 401:"登录或本机连接授权已过期。",
  403:"当前账号、资料或模型没有这项权限。", 404:"找不到这项任务，请刷新任务列表。", 409:"任务状态或原稿已变化。请刷新后重新核对，未自动重试。",
  413:"单次资料过大，请缩小范围。", 422:"所选底座或授权目录无法执行这项任务；未换用其他服务。", 429:"当前额度已用尽。请核对预算后再决定是否继续。" };
const codeText: Record<string,string> = { runtime_binding_changed:"底座已变化。没有换用其他模型。", runtime_authorization_changed_new_task_required:"模型端点或账号授权已变化。请新建任务，不会改用其他通道。",
  local_runtime_changed:"本机模型或其版本已变化。请重新核对模型，再授权新任务。",
  shared_english_translation_required:"英文稿仍有缺译项，请回到原工作区补齐后再保存。",
  identity_required:"请先登录当前 BetterMe 账号。", explicit_selected_runtime_required:"请选择一个明确的手动底座，本任务不允许自动切换。",
  career_runtime_not_supported:"当前底座不支持此任务，没有改用其他模型。", interaction_lease_invalid:"当前登录或其授权已失效。", task_budget_exhausted:"任务达到额度上限；没有自动加额。",
  source_changed_new_comparison_required:"原稿或项目来源已变化。请重新核对并发起新比较，未套用旧提案。", personal_statement_quote_required:"请选择本人陈述，并从原文摘录；未写入长期记录。",
  task_revision_conflict:"任务记录已变化。请刷新并重新审阅，没有覆盖新结果。", draft_changed:"当前草稿已变化，未接受旧版批准。",
  checkpoint_source_unavailable:"恢复所需的原稿、授权或执行记录已失效。请回到原稿，核对授权后从可用检查点继续。",
  checkpoint_not_found:"找不到所选检查点。请刷新执行轨迹后重新选择。",
  task_memory_invalidated:"记忆引用已失效或与所选字段不匹配。请重新核对来源，选择有效引用后建立新任务。",
  career_review_source_budget:"工具额度不足以复核本次采用引用的来源。请核对工作区共享额度后再保存。",
  career_review_source_check_timeout:"未能及时复核本次采用的来源。请核对资料是否可读，再尝试保存。",
  semantic_acknowledgement_invalid:"语义核查确认清单与当前草稿不匹配，未记录回执。",
  semantic_claim_contradicted:"草稿改写与本人原始事实矛盾，已退回模型修正。" };
const taskView=CareerTaskSchema.refine(t=>{
  if(t.status==="awaiting_answer"&&!t.question?.trim() || t.status==="awaiting_review"&&!t.draft)return false;
  if(t.status!=="completed")return !t.receipt;
  return !!t.draft && !!t.receipt && t.draft.hash===t.receipt.draftHash && !!t.receipt.approvedPatchIds.length
    && new Set(t.receipt.approvedPatchIds).size===t.receipt.approvedPatchIds.length
    && t.receipt.approvedPatchIds.every(id=>t.draft!.patches.some(p=>p.id===id));
},"A terminal label is not a business receipt");
const single = z.object({ task: taskView });
const employerModel = z.object({ model: z.string().min(1).max(100), revision: z.string().regex(/^[a-f0-9]{64}$/u) }).strict();
const many = z.object({ tasks: z.array(AgentTaskSchema.refine(task=>!isCareerTask(task)||taskView.safeParse(task).success,"A terminal label is not a business receipt")) });
const library=z.object({ownerId:z.string(),tools:z.array(CareerToolArtifactSchema)});
const pathFor = (id: string) => `/${encodeURIComponent(id)}`;

/** Only this same-origin/paired Agent host receives credentials. No browser persistence or automatic retry. */
export function createCareerTaskClient(fetcher?: typeof fetch): CareerTaskClient & {
  checkDraftSources: CareerDraftReviewCheck;
  employerOpenAI(signal: AbortSignal): Promise<z.infer<typeof employerModel> | null>;
} {
  let listInFlight: { key: string; promise: Promise<z.output<typeof many>> } | null = null;
  async function request<S extends z.ZodTypeAny>(path: string, schema: S, body?: unknown, signal?: AbortSignal): Promise<z.output<S>> {
    if (body !== undefined) listInFlight = null;
    const lease = captureIdentityLease(); lease.assert();
    if (!lease.ownerId) throw new CareerTaskError("请先登录当前 BetterMe 账号。", 401, "identity_required");
    const timer = AbortSignal.timeout(path === "/memory-review" ? 120_000 : 15_000);
    let res: Response;
    try {
      res = await ownedFetch(`${agentOrigin()}/api/v1/agent/tasks${path}`, { method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type":"application/json", Authorization:`Bearer ${readRuntimeConnection()?.agentToken ?? "better-me-agent-token"}` },
        signal: signal ? AbortSignal.any([signal,timer]) : timer, ...(body === undefined ? {} : {body:JSON.stringify(body)}),
      }, fetcher ?? fetch);
    } catch(failure) {
      if (signal?.aborted || failure instanceof IdentityBoundaryError) throw failure;
      throw new CareerTaskError("未收到本机任务服务的回执。请先刷新任务状态；没有自动重试或切换模型。",undefined,"outcome_unknown");
    }
    const raw: unknown = await res.json().catch((error:unknown) => { if (error instanceof IdentityBoundaryError) throw error; return undefined; });
    lease.assert();
    if (!res.ok) { const issue=z.object({error:z.string()}).safeParse(raw); const code=issue.success?issue.data.error:undefined;
      throw new CareerTaskError((code && codeText[code]) || statusText[res.status] || "本机任务操作未确认；请先刷新状态，没有自动重试。",res.status,code); }
    const parsed=schema.safeParse(raw);
    if (!parsed.success) throw new CareerTaskError("任务回执格式不完整，未采用，也未自动重试。请先刷新状态。",res.status,"invalid_response");
    const view=parsed.data as {task?:AgentTask;tasks?:AgentTask[];ownerId?:string};
    if(view.ownerId!==undefined&&view.ownerId!==lease.ownerId)throw new IdentityBoundaryError();
    if ((view.tasks ?? (view.task ? [view.task] : [])).some(task=>task.ownerId!==lease.ownerId)) throw new IdentityBoundaryError();
    return parsed.data;
  }
  const one=async(id:string,suffix="",body?:unknown,signal?:AbortSignal) => {
    const {task}=await request(pathFor(id)+suffix,single,body,signal);
    if(task.id!==id) throw new CareerTaskError("任务标识不匹配，未载入。",409,"wrong_task");
    recordPetTaskActivity(task, body !== undefined && isPetTaskRunOperation(suffix));
    return task;
  };
  const correctionItem = z.object({ ownerId: z.string(), item: CorrectionMemoryItem });
  const correctionList = z.object({ ownerId: z.string(), items: z.array(CorrectionMemoryItem) });
  function listAllShared(signal?: AbortSignal): Promise<z.output<typeof many>> {
    const lease = captureIdentityLease();
    lease.assert();
    const key = `${lease.ownerId ?? "anon"}|${agentOrigin()}`;
    if (!signal && listInFlight && listInFlight.key === key) {
      return listInFlight.promise;
    }
    if (listInFlight && listInFlight.key === key && signal && !signal.aborted) {
      return new Promise<z.output<typeof many>>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
        signal.addEventListener("abort", onAbort, { once: true });
        listInFlight!.promise.then(
          val => {
            signal.removeEventListener("abort", onAbort);
            lease.assert();
            resolve(val);
          },
          err => {
            signal.removeEventListener("abort", onAbort);
            reject(err);
          },
        );
      });
    }
    const promise = request("", many, undefined).finally(() => {
      if (listInFlight?.promise === promise) listInFlight = null;
    });
    void promise.catch(() => undefined);
    listInFlight = { key, promise };
    if (!signal) return promise;
    if (signal.aborted) {
      return Promise.reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    }
    return new Promise<z.output<typeof many>>((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        val => {
          signal.removeEventListener("abort", onAbort);
          lease.assert();
          resolve(val);
        },
        err => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  }
  async function agUiFetch(id: string, signal: AbortSignal, body?: unknown, after?: number) {
    const lease = captureIdentityLease();
    lease.assert();
    if (!lease.ownerId) throw new IdentityBoundaryError();
    const cursor = after === undefined ? "" : `?after=${encodeURIComponent(after)}`;
    const response = await ownedFetch(`${agentOrigin()}/api/v1/agent/tasks${pathFor(id)}/ag-ui${cursor}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Accept: "text/event-stream", "Content-Type": "application/json",
        Authorization: `Bearer ${readRuntimeConnection()?.agentToken ?? "better-me-agent-token"}` },
      signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, fetcher ?? fetch);
    lease.assert();
    return { response, assertCurrent: lease.assert };
  }

  async function continueFromInterrupt(id: string, interruptId: string, input: CareerRunInput) {
    const { runtime, answer, interruptId: _interruptId, ...binding } = input;
    const forwardedProps = { ...CareerTaskRunSchema.parse(binding), runtime };
    listInFlight = null;
    try {
      const runId = crypto.randomUUID();
      const { response, assertCurrent } = await agUiFetch(id, AbortSignal.timeout(15_000), {
        threadId: id, runId, protocolVersion: "1.0", messages: [], forwardedProps,
        resume: [{ interruptId, status: "resolved", payload: answer }],
      });
      if (!response.ok) {
        const issue = z.object({ error: z.string() }).safeParse(await response.json());
        const code = issue.success ? issue.data.error : undefined;
        throw new CareerTaskError((code && codeText[code]) || statusText[response.status] || "任务续跑未确认。", response.status, code);
      }
      if (!response.headers.get("content-type")?.startsWith("text/event-stream")) throw Error("invalid_ag_ui_transport");
      assertCurrent();
      void response.body?.cancel().catch(() => undefined);
      return await one(id);
    } catch (error) {
      if (error instanceof CareerTaskError || error instanceof IdentityBoundaryError) throw error;
      throw new CareerTaskError("未收到任务续跑回执。请先刷新任务状态。", undefined, "outcome_unknown");
    }
  }
  return {
    employerOpenAI: async signal => (await request("/employer-openai",
      z.object({ ownerId: z.string(), connection: employerModel.nullable() }).strict(), {}, signal)).connection,
    list:async signal=>(await listAllShared(signal)).tasks.filter(isCareerTask),
    root:async(rootScopeKey,signal)=>selectTaskRoot((await listAllShared(signal)).tasks,rootScopeKey)?.root,
    get:(id,signal)=>one(id,"",undefined,signal),
    create:async input=>(await request("",single,taskCreatePayload(CareerTaskCreateSchema.parse(input),input.budget))).task,
    observe: async (id, signal, onState, after, onProgress) => {
      const { response, assertCurrent } = await agUiFetch(id, signal, undefined, after);
      if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
        void response.body?.cancel().catch(() => undefined);
        return;
      }
      await observeTaskAgUi(response.body, id, assertCurrent, onState, onProgress && { after: after ?? 0, onProgress });
    },
    fork: async (id, input) => {
      const { task } = await request(pathFor(id) + "/fork", single, CareerTaskForkSchema.parse(input));
      if (task.parentTaskId !== id || task.branch?.checkpointSequence !== input.checkpointSequence ||
          task.branch.eventSequence !== input.eventSequence) {
        throw new CareerTaskError("断点分支回执与当前任务不匹配。", 409, "wrong_task");
      }
      return task;
    },
    shareSource: (id, expectedRevision, document) => one(id, "/shared/source", { expectedRevision, consent: true, document }),
    adoptShared: (id, input) => one(id, "/shared/adopt", CareerTaskReviewCheckSchema.parse(input)),
    readSharedSource: (id, signal) => request(pathFor(id) + "/shared/source", z.object({ ownerId: z.string(), document: DocumentSchema, historyId: z.string().optional() }), undefined, signal),
    revokeHistory: (workspaceKey, historyId) => request("/history/revoke", z.object({ revoked: z.literal(true) }), { workspaceKey, historyId, consent: true }),
    readSharedEdition: id => request(pathFor(id) + "/shared/edition", z.object({ ownerId: z.string(), document: DocumentSchema, resumeId: z.string() })),
    archive: (id, expectedRevision) => one(id, "/archive", { expectedRevision }),
    pinCheckpoint: (id, expectedRevision, sequence, pinned) => one(id, "/pin-checkpoint", { expectedRevision, sequence, pinned }),
    revokeMaterial: (id, expectedRevision, materialId) => one(id, "/revoke-material", { expectedRevision, materialId, consent: true }),
    run: (id, action, input) => {
      const { interruptId, runtime, ...command } = input;
      if (action === "answer" && interruptId) return continueFromInterrupt(id, interruptId, input);
      return one(id, `/${action}`, { ...CareerTaskRunSchema.parse(command), runtime });
    },
    control:(id,action,input)=>one(id,`/${action}`,CareerTaskMutationSchema.parse(input)),
    budget:(id,input)=>one(id,"/budget",CareerTaskMutationSchema.extend({budget:CareerTaskBudgetSchema,consent:z.literal(true)}).parse(input)),
    checkDraftSources: async (id, input, signal) => { await request(pathFor(id) + "/review-check", z.object({ checked: z.literal(true) }).strict(), CareerTaskReviewCheckSchema.parse(input), signal); },
    receipt:(id,input)=>one(id,"/receipt",CareerTaskReceiptSchema.parse(input)),
    draftFeedback: async input => {
      const { task } = await request("/draft-feedback", single, DraftFeedback.parse(input));
      if (task.id !== input.taskId) throw new CareerTaskError("任务标识不匹配，未载入。", 409, "wrong_task");
      return task;
    },
    listCorrections: async (scope, signal) => (await request(
      "/correction-memory" + (scope ? "?" + new URLSearchParams(TaskMemoryScope.parse(scope)).toString() : ""), correctionList, undefined, signal,
    )).items,
    changeCorrection: async (command, signal) => (await request(
      "/correction-memory", correctionItem, CorrectionMemoryCommand.parse(command), signal,
    )).item,
    projectMemory: async (command, signal) => (await request("/project-memory",
      z.object({ ownerId: z.string(), items: z.array(ProjectMemoryItem) }),
      command ? ProjectMemoryCommand.parse(command) : undefined, signal,
    )).items,
    memoryPreferences: async (command, signal) => (await request("/memory-preferences",
      z.object({ ownerId: z.string(), preferences: MemoryPreferencesView }), MemoryPreferencesCommand.parse(command), signal)).preferences,
    memoryReview: async (command, signal) => (await request("/memory-review",
      z.object({ ownerId: z.string(), review: MemoryReviewView }), MemoryReviewCommand.parse(command), signal)).review,
    memorySkill: async (command, signal) => (await request("/memory-skill",
      z.object({ ownerId: z.string(), items: z.array(MemorySkillView) }), command ? MemorySkillCommand.parse(command) : undefined, signal)).items,
    proposeFact:(id,input)=>one(id,"/facts",CareerTaskMutationSchema.extend({text:z.string().trim().min(1).max(4000),evidenceIds:z.array(z.string().min(1)).min(1).max(40)}).parse(input)),
    fact:(id,factId,decision,input)=>one(id,`/facts/${encodeURIComponent(factId)}/${decision}`,CareerTaskMutationSchema.parse(input)),
    installedTools:async signal=>(await request("/tools",library,undefined,signal)).tools,
    installTool:(id,versionId,input)=>one(id,`/tools/${encodeURIComponent(versionId)}/install`,CareerTaskMutationSchema.extend({sourceHash:z.string().regex(/^[a-f0-9]{64}$/),consent:z.literal(true)}).parse(input)),
    revokeTool:async(versionId,input)=>(await request(`/tools/${encodeURIComponent(versionId)}/revoke`,library,z.object({sourceHash:z.string().regex(/^[a-f0-9]{64}$/),consent:z.literal(true)}).strict().parse(input))).tools,
    tools:async(id,signal)=>{const out=await request(pathFor(id)+"/tools",z.object({taskId:z.literal(id),tools:z.array(z.object({tool:z.string(),description:z.string(),arguments:z.string(),effect:z.string()}))}),undefined,signal);return out.tools;},
  };
}
export const defaultCareerTaskClient = createCareerTaskClient();
