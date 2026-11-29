import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { AGENT_TASK_SUMMARY_LIMIT, AGENT_TASK_STAGE_SUMMARY_LIMIT, type AgentTaskSummary, inventoryProbeTaskId, InventoryTaskCreateSchema, type AgentTaskListSummary, type InventoryTask, type InventoryTaskCreate } from "@better-me/agent-contracts";
import { DatabaseSync } from "node:sqlite";
import { CareerTaskBudgetSchema, CareerTaskCreateSchema, CareerTaskReceiptSchema, unacknowledgedSemanticPatchIds, AgentTaskRunSchema, AgentTaskSchema, FreeChatTaskCreateSchema, ExperienceRefineTaskCreateSchema, isCareerTask, agentTaskSourceFingerprint,
  ProjectUnderstandingTaskCreateSchema, ProjectUnderstandingTaskDecisionSchema, UnderstandingTurnSchema, isConversationTask,
  JdMatchTaskCreateSchema,JdMatchReviewSchema,type JdMatchTask,type JdMatchTaskCreate,
  MockInterviewTaskCreateSchema,type MockInterviewTask,type MockInterviewTaskCreate,mockInterviewModeIdentity,
  CoachGuidanceTaskCreateSchema,type CoachGuidanceTask,type CoachGuidanceTaskCreate,
  JdIntakeTaskCreateSchema,type JdIntakeTask,type JdIntakeTaskCreate,
  JdOcrTaskCreateSchema,JdOcrUploadSchema,type JdOcrTask,type JdOcrTaskCreate,type JdOcrUpload,
  StudioAnalysisTaskCreateSchema,studioAnalysisOutputSchema,type StudioAnalysisTask,type StudioAnalysisTaskCreate,
  StudioCommitteeTaskCreateSchema,type StudioCommitteeTask,type StudioCommitteeTaskCreate,
  GrowthPracticeTaskCreateSchema,GrowthPracticeStepSchema,growthPracticeVerificationHash,type GrowthPracticeTask,type GrowthPracticeTaskCreate,type GrowthPracticeStep,
  type ProjectUnderstandingTask, type ProjectUnderstandingTaskCreate, type UnderstandingTurnInput,
  type AgentTask, type AgentTaskCreate, type ConversationTask, type ExperienceRefineTask, type ExperienceRefineTaskCreate, type FreeChatTask, type FreeChatTaskCreate, type CareerTask, type CareerTaskBudget, type CareerTaskCreate, type CareerToolArtifact, type UnderstandingGrant } from "@better-me/agent-contracts";
import type { StudioContext } from "@better-me/agent-contracts/career-studio";
import { providerJournalFields } from "../tasks/provider-observation.js";
import type { z } from "zod";
import { privateDirectory, readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import { EvidenceBroker } from "../understanding/evidence-broker.js";
import { CompositeEvidenceBroker, isRemoteGrant } from "../sources/composite-broker.js";
import {
  bindGrantsForTaskEgress,
  createTaskCloudEgressConsent,
  type TaskCloudEgressConsent,
} from "../sources/egress-policy.js";
import { projectSourceHistory, RemoteGrantRequestSchema, type RemoteGrantRequest } from "@better-me/agent-contracts";
import { CareerTaskError, digest, evidence, requireEvidence, safeCode } from "../tasks/evidence.js";
import { parseArtifact } from "./tool-builder.js";
import { assessScopedCapability, resolveScopedCapabilityVersions, type ScopedCapabilityDiscovery } from "./capability-discovery.js";
import { freeChatImages } from "./free-chat.js";
import { beginProjectTurn, invalidateProject, projectExecution, projectPrivate, projectProtocol, projectReplay, protocolState, resumeProjectTurn, syncProjectCheckpoint, understandingHash } from "./project-understanding.js";
import { revokeQuotedExcerpts } from "../understanding/protocol.js";
import { availableBudget, decisionBudgetShortfall, decisionTimeEstimate, pagedDecisionPlan, protectedBudget, usesDecisionReservation, type ClosingReservation, type BudgetShortfall, type DecisionLoopKind } from "./budget-controller.js";
import { defineTask, taskDefinition, type TaskDefinitions } from "./task-definitions.js";
import type { AccountModelBudget } from "../tasks/account-dispatch.js";
import type { EvidenceResult } from "../understanding/evidence-broker.js";
import { jdMatchEvidence,jdMatchItems,structureMatchJd } from "./jd-match.js";
import { interviewSources } from "./mock-interview.js";
import { bindTaskExecution, type TaskExecutionContext } from "./task-execution-context.js";
import { executeJdOcr as runJdOcr, executeJdIntake as runJdIntake, executeCoachGuidance as runCoachGuidance, executeStudioAnalysis as runStudioAnalysis, type BoundedModelHost, type BoundedModelTask } from "./bounded-model-executor.js";
import { executeJdMatch as runJdMatch, executeMockInterview as runMockInterview, type PagedDecisionHost, type PageAdmission } from "./paged-decision-executor.js";
import { executeInventoryTask } from "./inventory-executor.js";
import { executeConversationTask, resolveRefinementProject } from "./conversation-executor.js";
import { executeProjectTask, projectFiles, recordProjectVerification } from "./project-executor.js";
import { executeCareerTailorTask } from "./career-tailor-executor.js";
import { validChatMaterial,canBindPreparedProject,PROJECT_PREPARATION_RUNTIME } from "@better-me/agent-contracts";
import { validateCoachRequest } from "@better-me/agent-contracts/career-coach-protocol";
import { JdOcrImageStore } from "./jd-ocr-images.js";
import { TaskScopeAssociationRequestSchema, TaskRootScopeKeySchema, type LegacyTaskScopeCandidate, type TaskScopeAssociationRequest, type TaskScopeAssociation } from "@better-me/agent-contracts";
import { TaskScopeAssociations } from "./task-scope-associations.js";
import { sameTaskFile, statTaskFile, type TaskFileMetadata } from "./task-archive-index.js";
import { TaskJournalStore, summarizeTask, type TaskStorageMode } from "./task-journal-store.js";
import { TaskRunLifecycle, type Active } from "./task-run-lifecycle.js";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import { validateCommitteeSnapshot } from "@better-me/core/career-intelligence";
import { revalidateCommitteeSources } from "./studio-committee.js";
import { executeStudioCommittee as runStudioCommittee } from "./studio-committee-executor.js";
import { growthPracticeInput, isVerifiedGrowthPractice, lookupGrowthPracticeSource, runGrowthPracticeDecision, verifyGrowthPractice } from "./growth-practice.js";
import { writingEvidence, writingConfirmation, writingAnswerEvidence } from "./resume-text.js";
import type { SemanticVerifier } from "../verification/semantic-verifier.js";
import {
  careerStore,
  charge,
  checkRevision,
  collectEvidence,
  committeeStore,
  date,
  event,
  fail,
  growthPracticeStore,
  hold,
  interviewStore,
  jdStore,
  nextAction,
  projectStore,
  stage,
  stoppable,
  type AgentTaskCommand,
  type AnyChange,
  type AnyStore,
  type CareerTaskAccess,
  type CareerTaskRun,
  type CareerTaskRuntime,
  type Change,
  type Store,
} from "./kernel-helpers.js";
export { CareerTaskError };
export type { AgentTaskCommand, CareerTaskAccess, CareerTaskRun, CareerTaskRuntime };

type TaskSummaryEntry = { meta: TaskFileMetadata | null; task: AgentTaskSummary };

/** One instance per authenticated owner (never per tab). Operations serialize before publication; no credential is part of Store. */
export class AgentTaskKernel{
  private readonly lifecycle:TaskRunLifecycle;
  private readonly taskJournal:TaskJournalStore;
  // Only used by the explicit legacy archive adapter.
  private readonly summaryIndex = new Map<string, TaskSummaryEntry>();
  private summaryRefresh?: Promise<AgentTaskListSummary>;
  private writes:Promise<unknown>=Promise.resolve();
  private writer?:DatabaseSync;
  private broker:EvidenceBroker;
  private images:JdOcrImageStore;
  private scopes:TaskScopeAssociations;
  private rootLineageMemo?: Map<string, { root: AnyStore; members: Map<string, AnyStore>; scope: string | undefined }>;
  private memberMemo?: Map<string, AnyStore>;
  private readonly definitions:TaskDefinitions={
    resume_tailor:defineTask("resume_tailor",(input,access)=>this.create(input,access),{execution:"agent",execute:(id,a,continuing)=>this.execute(id,a,continuing)}),
    project_understanding:defineTask("project_understanding",(input,access)=>this.createProject(input,access),{execution:"agent",execute:(id,a)=>this.executeProject(id,a)}),
    jd_match:defineTask("jd_match",(input,access)=>this.createJdMatch(input,access),{execution:"agent",execute:(id,a)=>this.executeJdMatch(id,a)}),
    free_chat:defineTask("free_chat",(input,access)=>this.createConversation(input,access),{execution:"bounded-model",execute:(id,a)=>this.executeConversation(id,a)}),
    experience_refine:defineTask("experience_refine",(input,access)=>this.createConversation(input,access),{execution:"bounded-model",execute:(id,a)=>this.executeConversation(id,a)}),
    mock_interview:defineTask("mock_interview",(input,access)=>this.createInterview(input,access),{execution:"bounded-model",execute:(id,a)=>this.executeInterview(id,a)}),
    career_coach:defineTask("career_coach",(input,access)=>this.createCoach(input,access),{execution:"bounded-model",execute:(id,a)=>this.executeCoach(id,a)}),
    career_inventory:defineTask("career_inventory",(input,access)=>this.createInventory(input,access),{execution:"bounded-model",execute:(id,a)=>this.executeInventory(id,a)}),
    jd_intake:defineTask("jd_intake",(input,access)=>this.createIntake(input,access),{execution:"bounded-model",execute:(id,a)=>this.executeIntake(id,a)}),
    jd_ocr:defineTask("jd_ocr",(input,access)=>this.createOcr(input,access),{execution:"bounded-model",execute:(id,a)=>this.executeOcr(id,a)}),
    studio_analysis:defineTask("studio_analysis",(input,access)=>this.createStudioAnalysis(input,access),{execution:"bounded-model",execute:(id,a)=>this.executeStudioAnalysis(id,a)}),
    studio_committee:defineTask("studio_committee",(input,access)=>this.createStudioCommittee(input,access),{execution:"bounded-model",execute:(id,a)=>this.executeStudioCommittee(id,a)}),
    growth_practice:defineTask("growth_practice",(input,access)=>this.createGrowthPractice(input,access),{execution:"explicit-step"}),
  };
  constructor(private opts:{ownerId:string;directory:string;storageMode?:TaskStorageMode;broker?:EvidenceBroker;accountBudget?:AccountModelBudget;validateStudioAnalysis?:(task:StudioAnalysisTask,access:CareerTaskAccess)=>Promise<void>;
    validateStudioCommittee?:(task:StudioCommitteeTask,access:CareerTaskAccess)=>Promise<StudioContext>;
    growthPracticeLookup?:(input:{taskId:string;sourceId:string;sourceText:string;sourceHash:string})=>Promise<string>;
    /** Optional local second opinion after the deterministic draft guards; each check is a charged task tool call. */
    semanticVerifier?:SemanticVerifier}){
    this.broker=opts.broker??new EvidenceBroker({forbiddenRoots:[opts.directory]});
    this.images=new JdOcrImageStore(opts.directory,opts.ownerId);
    this.scopes=new TaskScopeAssociations(opts.directory,opts.ownerId);
    this.taskJournal=new TaskJournalStore(opts.directory,opts.ownerId,(id,raw)=>this.checkedPrivateStore(id,raw),opts.storageMode);
    this.lifecycle=new TaskRunLifecycle({
      serial:(fn,draining)=>this.atomic(fn,draining),load:id=>this.loadAny(id),save:s=>this.save(s),root:s=>this.rootState(s),
      heartbeat:async s=>{if(s.accountClosingId)await this.opts.accountBudget?.refreshClosing(s.accountClosingId).catch(()=>{});
        // Only activity fields are hot; all admissions and observations continue to commit complete checkpoints.
        if(this.taskJournal.mode==="legacy-json")await this.save(s,true);else await this.taskJournal.heartbeat(s);},
      beforeStop:(s,code)=>{if(code.startsWith("account_budget_")||code==="account_model_budget_exhausted"||code==="account_tool_budget_exhausted"){
        if(s.task.kind==="project_understanding"){projectExecution(projectStore(s)).modelPending=false;syncProjectCheckpoint(projectStore(s));}
        event(s.task,"budget","Account admission denied before dispatch; any already reserved task attempt is retained, no provider response is pending.");}},
      dispose:async()=>{try{await this.writes;this.taskJournal.close();}finally{const writer=this.writer;this.writer=undefined;writer?.close();}},
    });
  }
  private async lockWriter(){
    if(this.writer)return;
    if(this.lifecycle.closed)fail("host_stopped",503);
    await privateDirectory(this.opts.directory);
    const file=path.join(this.opts.directory,"career-task-writer.sqlite");
    try{const h=await fs.open(file,"wx",0o600);await h.close();}catch(e){if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;}
    const st=await fs.lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)fail("unsafe_task_lock",503);
    await fs.chmod(file,0o600);const db=new DatabaseSync(file);
    try{db.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE;");this.writer=db;}catch{db.close();fail("task_single_writer_required",503);}
  }
  private atomic<T>(fn:()=>Promise<T>,draining=false):Promise<T>{
    if(this.lifecycle.closed&&!draining)return Promise.reject(new CareerTaskError("host_stopped",503));
    const run=async()=>{
      if(this.lifecycle.closed&&!draining)fail("host_stopped",503);
      await this.lockWriter();
      this.rootLineageMemo=new Map();
      this.memberMemo=new Map();
      try{return await fn();}
      finally{this.rootLineageMemo=undefined;this.memberMemo=undefined;}
    };
    const q=this.writes.then(run,run);this.writes=q.catch(()=>{});return q;}
  private assertAccess(access?:CareerTaskAccess){return this.lifecycle.assertAccess(access);}
  private file(id:string){if(!/^ct_[a-f0-9]{32}$/.test(id))fail("task_not_found",404);return path.join(this.opts.directory,`${id}.json`);}
  private statPrivateStore(filePath:string){return statTaskFile(filePath);}
  private async save(s:AnyStore,privateJournalOnly=false){delete s.task.rootLedger;
    this.rootLineageMemo?.clear();
    this.memberMemo?.clear();
    const released=s.task.status!=="running"?s.accountClosingId:undefined;
    if(s.task.status!=="running"){delete s.careerClosingReserve;delete s.accountClosingId;}
    if(!privateJournalOnly){s.task.updatedAt=date();s.task.revision++;}
    if(s.task.kind==="project_understanding"){s.task.project.revision=s.task.revision;s.task.project.updatedAt=s.task.updatedAt;s.task.project.grants=structuredClone(s.grants);}
    const meta=await this.taskJournal.write(s);
    // A stopped task releases only unused slots: actual admissions never refund.
    // Expiry is the fail-safe if the account store is temporarily unavailable.
    if(released)await this.opts.accountBudget?.releaseClosing(released).catch(()=>{});
    if(this.taskJournal.mode==="legacy-json")this.summaryIndex.set(s.task.id, { meta, task: summarizeTask(s.task) });
  }
  private checkedPrivateStore(id:string,raw:unknown):AnyStore{
    if(!raw||typeof raw!=="object")fail("invalid_private_task",503);
    const s=raw as AnyStore;
    if(s.schema!==1||s.task?.id!==id||s.task?.ownerId!==this.opts.ownerId||!Array.isArray(s.recent)||!Array.isArray(s.grants)||!AgentTaskSchema.safeParse(s.task).success)fail("invalid_private_task",503);
    if(s.careerClosingReserve&&(!usesDecisionReservation(s.task.kind)||![s.careerClosingReserve.modelCalls,s.careerClosingReserve.toolCalls].every(n=>Number.isSafeInteger(n)&&n>=0)))fail("invalid_private_task",503);
    if(s.accountClosingId!==undefined&&(typeof s.accountClosingId!=="string"||!s.accountClosingId||s.accountClosingId.length>300))fail("invalid_private_task",503);
    if(s.task.kind==="project_understanding"){
      const metaState=s.projectState,session=s.task.project;
      if(session.id!==id||session.workspaceKey!==s.task.workspaceKey||session.revision!==s.task.revision||digest(session.grants)!==digest(s.grants)||!metaState||!Number.isSafeInteger(metaState.agentContextFloor)||metaState.agentContextFloor<0||metaState.agentContextFloor>session.messages.length||!Number.isSafeInteger(metaState.recentContextFloor)||metaState.recentContextFloor<0||metaState.recentContextFloor>s.recent.length||!metaState.receipts||typeof metaState.receipts!=="object")fail("invalid_private_task",503);
      const execution=metaState.execution;
      if(metaState.investigationStart!==undefined&&(!Number.isSafeInteger(metaState.investigationStart)||metaState.investigationStart<0||metaState.investigationStart>s.recent.length))fail("invalid_private_task",503);
      if(execution){const batch=execution.batch;
        if(typeof execution.forceSynthesis!=="boolean"||!Number.isSafeInteger(execution.repairs)||execution.repairs<0||execution.modelPending!==undefined&&typeof execution.modelPending!=="boolean"||batch&&(!ProjectUnderstandingTaskDecisionSchema.safeParse({kind:"read",requests:batch.requests}).success||!Number.isSafeInteger(batch.cursor)||batch.cursor<0||batch.cursor>batch.requests.length||!Number.isSafeInteger(batch.unchangedReads)||batch.unchangedReads<0||batch.unchangedReads>batch.cursor||batch.inFlight!==undefined&&(batch.inFlight!==batch.cursor||batch.cursor>=batch.requests.length)))fail("invalid_private_task",503);
      }
    }
    return s;
  }
  private async loadAny(id:string, mode:"recover"|"inspect"="recover"):Promise<AnyStore>{
    if(mode==="recover"){
      const memoized=this.memberMemo?.get(id);
      if(memoized)return structuredClone(memoized);
    }
    const s=await this.taskJournal.read(id);if(!s)fail("task_not_found",404);
    if(mode==="recover"){
      if(this.lifecycle.recover(s))await this.save(s);
      this.memberMemo?.set(id,structuredClone(s));
    }
    return s;
  }
  private async load(id:string):Promise<Store>{return careerStore(await this.loadAny(id));}
  /** Called only under the owner writer lock. Durable per-task charges are the single
   * journal; derive totals instead of maintaining a second crash-inconsistent counter. */
  private async rootState(current:AnyStore){
    const rootId=current.task.rootTaskId??current.task.id;
    let cached=this.rootLineageMemo?.get(rootId);
    let root:AnyStore;
    let members:Map<string,AnyStore>;
    let scope:string|undefined;
    if(cached){
      members=cached.members;
      members.set(current.task.id,current);
      if(current.task.id===rootId)cached.root=current;
      root=cached.root;
      scope=cached.scope;
    }else{
      root=rootId===current.task.id?current:await this.loadAny(rootId);
      const associations=await this.scopes.read();
      scope=this.scopes.scope(root.task,associations);
      if(root.task.parentTaskId||(root.task.rootTaskId??root.task.id)!==rootId)fail("invalid_task_lineage",503);
      members=new Map<string,AnyStore>([[rootId,root],[current.task.id,current]]);
      for(const memberId of await this.taskJournal.members(rootId)){
        if(members.has(memberId))continue;
        const member=await this.loadAny(memberId);
        if((member.task.rootTaskId??member.task.id)!==rootId)fail("invalid_task_lineage",503);
        members.set(memberId,member);
      }
      for(const member of members.values()){
        if(this.scopes.scope(member.task,associations)!==scope)fail("invalid_task_lineage",503);
        const seen=new Set<string>();let ancestor=member;
        while(ancestor.task.id!==rootId){
          if(seen.has(ancestor.task.id)||!ancestor.task.parentTaskId)fail("invalid_task_lineage",503);
          seen.add(ancestor.task.id);const parent=members.get(ancestor.task.parentTaskId!);if(!parent)fail("invalid_task_lineage",503);ancestor=parent!;
        }
      }
      cached={root,members,scope};
      this.rootLineageMemo?.set(rootId,cached);
    }
    const usage={modelCalls:0,toolCalls:0,activeMs:0},time=Date.now();
    for(const member of members.values()){
      usage.modelCalls+=member.task.usage.modelCalls;usage.toolCalls+=member.task.usage.toolCalls;
      usage.activeMs+=member.task.usage.activeMs+(member.lastActiveAt===undefined?0:Math.max(0,time-member.lastActiveAt));
    }
    return {root,members,scope,ledger:{rootTaskId:rootId,budget:structuredClone(root.task.budget),usage,memberCount:members.size}};
  }
  private async view<T extends AgentTask>(s:Store<T>,root?:Awaited<ReturnType<AgentTaskKernel["rootState"]>>):Promise<T>{
    const {ledger,scope}=root??await this.rootState(s);return structuredClone({...s.task,rootTaskId:ledger.rootTaskId,...(scope?{rootScopeKey:scope}:{}),budget:ledger.budget,rootLedger:ledger});
  }
  private async lineage(id:string,parentId:string|undefined,requestedBudget?:CareerTaskBudget,rootScopeKey?:string,preparationOnly=false){
    // Scope selection and creation share the owner writer. Concurrent views cannot
    // both observe an empty scope and create separate fresh-budget roots.
    if(rootScopeKey){
      const associations=await this.scopes.read();
      const existing=await this.scopedRoots(rootScopeKey);
      if(parentId){const parent=await this.loadAny(parentId);if(this.scopes.scope(parent.task,associations)!==rootScopeKey||existing&&(parent.task.rootTaskId??parent.task.id)!==existing)fail("root_scope_changed");}
      else parentId=existing;
    }
    if(!parentId)return {rootTaskId:id,...(rootScopeKey?{rootScopeKey}:{})};
    const parent=await this.loadAny(parentId),{root,members,ledger,scope}=await this.rootState(parent);
    if(preparationOnly){let ancestor=parent;while(ancestor.task.parentTaskId){ancestor=members.get(ancestor.task.parentTaskId)!;if(ancestor.task.status==="revoked")fail("root_task_revoked",403);}}
    else await this.checkRoot(parent);
    if(members.size>=100)fail("root_task_capacity",422);
    if(root.task.status==="revoked"||parent.task.status==="revoked")fail("root_task_revoked",403);
    if(requestedBudget&&digest(requestedBudget)!==digest(root.task.budget))fail("child_budget_must_inherit_root");
    if(!preparationOnly)nextAction({budget:ledger.budget,usage:ledger.usage});
    return {rootTaskId:root.task.id,parentTaskId:parentId,...(scope?{rootScopeKey:scope}:{}),budget:structuredClone(root.task.budget)};
  }
  private async scopedRoots(rootScopeKey:string, mode:"recover"|"inspect"="recover"){
    const associations=await this.scopes.read(),roots=new Set<string>();
    const ids=new Set(await this.taskJournal.scoped(rootScopeKey));
    for(const association of associations.associations.filter(item=>item.rootScopeKey===rootScopeKey)){
      ids.add(association.rootTaskId);for(const id of await this.taskJournal.members(association.rootTaskId))ids.add(id);
    }
    for(const id of ids){
      const stored=await this.loadAny(id,mode);
      if(this.scopes.scope(stored.task,associations)===rootScopeKey)roots.add(stored.task.rootTaskId??stored.task.id);
    }
    if(roots.size>1)fail("root_scope_ambiguous",503);
    return [...roots][0];
  }
  /** Settings needs the public model identity only, never task contents or grants.
   * Inspecting the selection must not reconcile an interrupted run or create a task. */
  async workspaceBinding(scope:string,access:CareerTaskAccess){
    const rootScopeKey=TaskRootScopeKeySchema.parse(scope);
    return this.atomic(async()=>{
      await this.assertAccess(access);
      const rootId=await this.scopedRoots(rootScopeKey,"inspect");
      const root=rootId?(await this.loadAny(rootId,"inspect")).task:undefined;
      if(root&&(root.parentTaskId||(root.rootTaskId??root.id)!==root.id||this.scopes.scope(root,await this.scopes.read())!==rootScopeKey))fail("invalid_task_lineage",503);
      await this.assertAccess(access);
      return {ownerId:this.opts.ownerId,rootScopeKey,binding:root?.runtimeBinding??null};
    });
  }
  private async legacyCandidate(current:AnyStore,rootScopeKey:string,existingRootTaskId?:string):Promise<LegacyTaskScopeCandidate>{
    const state=await this.rootState(current),{root,members,ledger}=state;
    if(root.task.id!==current.task.id||state.scope!==undefined)fail("legacy_root_scope_required");
    const blockedBy=existingRootTaskId?"root_scope_occupied":[...members.values()].some(member=>member.task.status==="revoked")?"root_task_revoked":[...members.values()].some(member=>this.lifecycle.has(member.task.id)||member.task.status==="running")?"pause_before_scope_association":undefined;
    // The full original stores (not just root revision) pin every member, source,
    // grant, receipt, runtime generation and charge shown by this preview.
    const previewToken=blockedBy?undefined:digest({ownerId:this.opts.ownerId,rootScopeKey,members:[...members.values()].sort((a,b)=>a.task.id.localeCompare(b.task.id))});
    return {rootTaskId:root.task.id,objective:root.task.objective,workspaceKey:root.task.workspaceKey,status:root.task.status,updatedAt:root.task.updatedAt,runtimeBinding:root.task.runtimeBinding,ledger,...(blockedBy?{blockedBy}:{}),...(previewToken?{previewToken}:{})};
  }
  async previewLegacyScopes(scope:string,access?:CareerTaskAccess){const rootScopeKey=TaskRootScopeKeySchema.parse(scope);return this.atomic(async()=>{
    await this.assertAccess(access);const existingRootTaskId=await this.scopedRoots(rootScopeKey),associations=await this.scopes.read(),candidates:LegacyTaskScopeCandidate[]=[];
    for(const id of await this.taskJournal.legacyRoots()){
      const stored=await this.loadAny(id);
      if(!stored.task.parentTaskId&&(stored.task.rootTaskId??stored.task.id)===stored.task.id&&this.scopes.scope(stored.task,associations)===undefined)candidates.push(await this.legacyCandidate(stored,rootScopeKey,existingRootTaskId));
    }
    await this.assertAccess(access);return {ownerId:this.opts.ownerId,rootScopeKey,...(existingRootTaskId?{existingRootTaskId}:{}),candidates:candidates.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.rootTaskId.localeCompare(b.rootTaskId))};
  });}
  async associateLegacyScope(id:string,input:TaskScopeAssociationRequest,access?:CareerTaskAccess){const data=TaskScopeAssociationRequestSchema.parse(input);return this.atomic(async()=>{
    await this.assertAccess(access);const registry=await this.scopes.read(),saved=registry.associations.find(item=>item.rootTaskId===id);
    if(saved){
      if(saved.rootScopeKey!==data.rootScopeKey||saved.previewToken!==data.previewToken)fail("task_scope_already_associated");
      const task=await this.view(await this.loadAny(id));await this.assertAccess(access);return {association:saved,task};
    }
    const current=await this.loadAny(id),candidate=await this.legacyCandidate(current,data.rootScopeKey,await this.scopedRoots(data.rootScopeKey));
    if(candidate.blockedBy)fail(candidate.blockedBy,candidate.blockedBy==="root_task_revoked"?403:409);
    if(candidate.previewToken!==data.previewToken)fail("scope_association_preview_changed");
    const {members}=await this.rootState(current);
    if(members.size>100)fail("root_task_capacity",422);
    const association:TaskScopeAssociation={ownerId:this.opts.ownerId,rootTaskId:id,rootScopeKey:data.rootScopeKey,previewToken:data.previewToken,associatedAt:date(),memberIds:[...members.keys()].sort(),effect:"records_and_usage_only"};
    await this.assertAccess(access);await this.scopes.append(registry,association);
    this.rootLineageMemo?.clear();
    return {association,task:await this.view(current)};
  });}
  private async checkRoot(s:AnyStore,runtimeHash?:string,admission=false){
    const state=await this.rootState(s);let ancestor=s;
    while(ancestor.task.parentTaskId){ancestor=state.members.get(ancestor.task.parentTaskId)!;if(ancestor.task.status==="revoked")fail("root_task_revoked",403);}
    if(runtimeHash&&s.runtimeHash&&s.runtimeHash!==runtimeHash)fail("runtime_authorization_changed_new_task_required");
    s.task.budget=state.ledger.budget;
    if(admission){nextAction({budget:state.ledger.budget,usage:state.ledger.usage});
      if(availableBudget(state.ledger.budget,state.ledger.usage,protectedBudget(state.members.values(),s.task.id)).modelCalls<1)fail("model_call_budget");}
    else if(state.ledger.usage.activeMs>=state.ledger.budget.maxActiveMs)fail("active_time_budget");
    return state;
  }
  private async reserve(s:AnyStore,kind:"model"|"tool"){
    const available=await this.available(s);
    if(kind==="model"&&available.modelCalls<1)fail("model_call_budget");
    if(kind==="tool"&&available.toolCalls<1)fail("tool_call_budget");
    if(kind==="model")await this.opts.accountBudget?.assertAvailable(s.accountClosingId);
    if(kind==="tool")await this.opts.accountBudget?.reserveTool(s.accountClosingId);
    s.task.usage[kind==="model"?"modelCalls":"toolCalls"]++;
    if(s.careerClosingReserve){const key=kind==="model"?"modelCalls":"toolCalls";s.careerClosingReserve[key]=Math.max(0,s.careerClosingReserve[key]-1);}
    if(s.task.kind==="project_understanding"&&s.task.project.checkpoint){const checkpoint=s.task.project.checkpoint,key=kind==="model"?"modelCalls":"toolCalls";
      if(checkpoint.closingReserve)checkpoint.closingReserve[key]=Math.max(0,checkpoint.closingReserve[key]-1);
      if(kind==="tool")checkpoint.used=s.task.usage.toolCalls-projectPrivate(projectStore(s)).turnToolStart;}
  }
  private async available(s:AnyStore){
    const {ledger,members}=await this.checkRoot(s);
    return {...availableBudget(ledger.budget,ledger.usage,protectedBudget(members.values(),s.task.id)),rootLedger:ledger};
  }
  /** Planning sees the tighter of root and account ceilings. Actual dispatch
   * still rechecks them atomically; this snapshot is not an account reservation. */
  private async effectiveAvailable(s:AnyStore){
    const root=await this.available(s),account=await this.opts.accountBudget?.available(s.accountClosingId);
    return {...root,modelCalls:Math.min(root.modelCalls,account?.remainingCalls??Infinity),toolCalls:Math.min(root.toolCalls,account?.remainingToolCalls??Infinity),account};
  }
  private async holdAccountResources(s:AnyStore,slots:ClosingReservation){
    if(s.accountClosingId)await this.opts.accountBudget?.holdClosing(s.accountClosingId,slots);
  }
  private async holdDecisionResources(s:AnyStore,slots:ClosingReservation){
    await this.holdAccountResources(s,slots);
    s.careerClosingReserve=slots;
  }
  private decisionBudgetCode(available:Awaited<ReturnType<AgentTaskKernel["effectiveAvailable"]>>,missing:BudgetShortfall,cost:ClosingReservation){
    return missing==="model"?((available.account?.remainingCalls??Infinity)<cost.modelCalls?"account_model_budget_exhausted":"model_call_budget")
      :missing==="tool"?((available.account?.remainingToolCalls??Infinity)<cost.toolCalls?"account_tool_budget_exhausted":"tool_call_budget"):"active_time_budget_estimate";
  }
  private async planPagedDecision(s:AnyStore,kind:DecisionLoopKind){
    const available=await this.effectiveAvailable(s),plan=pagedDecisionPlan(available,decisionTimeEstimate(s.recent,kind));
    if(plan.missing)fail(this.decisionBudgetCode(available,plan.missing,{modelCalls:1,toolCalls:0}));
    await this.holdDecisionResources(s,plan.reserve);return plan.hint;
  }
  private async planRequiredDecision(s:AnyStore,kind:DecisionLoopKind,minimum:ClosingReservation,withExploration?:ClosingReservation){
    const available=await this.effectiveAvailable(s),estimate=decisionTimeEstimate(s.recent,kind),missing=decisionBudgetShortfall(available,minimum,estimate);
    if(missing)fail(this.decisionBudgetCode(available,missing,minimum));
    const explore=withExploration!==undefined&&!decisionBudgetShortfall(available,withExploration,estimate);
    await this.holdDecisionResources(s,explore?withExploration!:minimum);return {available,estimate,explore};
  }
  private async planPagedRead(s:AnyStore,kind:DecisionLoopKind,request:unknown):Promise<"read"|"retry"|"stop">{
    const available=await this.effectiveAvailable(s),estimate=decisionTimeEstimate(s.recent,kind),cost={modelCalls:1,toolCalls:1},missing=decisionBudgetShortfall(available,cost,estimate);
    if(!missing){await this.holdDecisionResources(s,cost);await this.reserve(s,"tool");return "read";}
    const code=this.decisionBudgetCode(available,missing,cost),tag=`${kind}_read_deferred`;
    const alreadyDeferred=s.recent.some(row=>{const prior=row as {kind?:string;runGeneration?:number}|null;return prior?.kind===tag&&prior?.runGeneration===s.runGeneration;});
    s.recent.push({kind:tag,request,code,runGeneration:s.runGeneration});event(s.task,"budget",`Evidence page deferred before tool admission (${code}); retained the exact request and all prior observations.`);
    // One closing correction is useful if the only shortage is the page itself.
    // A repeated request or unaffordable next decision must wait for explicit resume.
    if(missing==="tool"&&!alreadyDeferred&&!decisionBudgetShortfall(available,{modelCalls:1,toolCalls:0},estimate)){
      await this.holdDecisionResources(s,{modelCalls:1,toolCalls:0});return "retry";
    }
    hold(s,"budget_exhausted",code);event(s.task,"stopped",code);return "stop";
  }
  private async changeAny(id:string,fn:AnyChange,access?:CareerTaskAccess){
    return this.atomic(async()=>{
      await this.assertAccess(access);
      const s=await this.loadAny(id),generation=s.runGeneration;
      const change=await fn(s);await this.assertAccess(access);
      if(change!==false)await this.save(s);
      const root=await this.rootState(s);
      if(change!==false&&s.runGeneration!==generation)this.lifecycle.arm(root);
      return this.view(s,root);
    });
  }
  private async change(id:string,fn:Change,access?:CareerTaskAccess){return this.atomic(async()=>{await this.assertAccess(access);const s=await this.load(id);const change=await fn(s);await this.assertAccess(access);if(change!==false)await this.save(s);return this.view(s);});}
  async get(id:string){return this.atomic(async()=>this.view(await this.load(id)));}
  createTask(input:CareerTaskCreate,access?:CareerTaskAccess):Promise<CareerTask>;
  createTask(input:FreeChatTaskCreate,access?:CareerTaskAccess):Promise<FreeChatTask>;
  createTask(input:ExperienceRefineTaskCreate,access?:CareerTaskAccess):Promise<ExperienceRefineTask>;
  createTask(input:ProjectUnderstandingTaskCreate,access?:CareerTaskAccess):Promise<ProjectUnderstandingTask>;
  createTask(input:JdMatchTaskCreate,access?:CareerTaskAccess):Promise<JdMatchTask>;
  createTask(input:MockInterviewTaskCreate,access?:CareerTaskAccess):Promise<MockInterviewTask>;
  createTask(input:CoachGuidanceTaskCreate,access?:CareerTaskAccess):Promise<CoachGuidanceTask>;
  createTask(input:InventoryTaskCreate,access?:CareerTaskAccess):Promise<InventoryTask>;
  createTask(input:JdIntakeTaskCreate,access?:CareerTaskAccess):Promise<JdIntakeTask>;
  createTask(input:JdOcrTaskCreate,access?:CareerTaskAccess):Promise<JdOcrTask>;
  createTask(input:StudioCommitteeTaskCreate,access?:CareerTaskAccess):Promise<StudioCommitteeTask>;
  createTask(input:GrowthPracticeTaskCreate,access?:CareerTaskAccess):Promise<GrowthPracticeTask>;
  createTask(input:AgentTaskCreate,access?:CareerTaskAccess):Promise<AgentTask>;
  createTask(input:AgentTaskCreate,access?:CareerTaskAccess){
    return taskDefinition(this.definitions,input.kind).create(input,access);}
  private async createInventory(input:InventoryTaskCreate,access?:CareerTaskAccess){
    const data=InventoryTaskCreateSchema.parse(input), id=inventoryProbeTaskId(this.opts.ownerId,data.idempotencyKey), inputHash=digest(data);
    return this.atomic(async()=>{
      await this.assertAccess(access);const prior=await this.taskJournal.read(id);
      if(prior){const s=await this.loadAny(id);if(s.inputHash!==inputHash || s.task.kind!=="career_inventory")fail("idempotency_conflict");return this.view(s as Store<InventoryTask>);}
      const lineage=await this.lineage(id,data.parentTaskId,input.budget,data.rootScopeKey),at=date();
      const task:InventoryTask={kind:"career_inventory",id,ownerId:this.opts.ownerId,workspaceKey:data.workspaceKey,objective:data.objective,
        revision:0,status:"ready",createdAt:at,updatedAt:at,request:data.request,sourceFingerprint:digest(data.request),runtimeBinding:data.runtimeBinding,
        budget:data.budget,...lineage,turn:1,events:[],usage:{modelCalls:0,toolCalls:0,activeMs:0}};
      event(task,"created","One selected question and draft response only; no ledger, resume write or tools.");
      const s:Store<InventoryTask>={schema:1,task,grants:[],inputHash,recent:[],runGeneration:0};await this.save(s);return this.view(s);
    });
  }
  private async validateCommittee(task:StudioCommitteeTask,access?:CareerTaskAccess){
    if(!access||!this.opts.validateStudioCommittee)fail("studio_committee_authority_required",422);
    const context=await this.opts.validateStudioCommittee(task,access);await this.assertAccess(access);return context;
  }
  private async createStudioCommittee(input:StudioCommitteeTaskCreate,access?:CareerTaskAccess){
    const data=StudioCommitteeTaskCreateSchema.parse(input),id=`ct_${digest([this.opts.ownerId,data.idempotencyKey]).slice(0,32)}`,inputHash=digest(data);
    if(Buffer.byteLength(JSON.stringify(data.request))>600_000||containsGitEvidenceSecret(JSON.stringify(data.request)))fail("studio_sensitive_or_large_model_input",400);
    return this.atomic(async()=>{
      await this.assertAccess(access);const previous=await this.taskJournal.read(id);
      if(previous){if(previous.inputHash!==inputHash)fail("idempotency_conflict");const stored=await this.loadAny(id);if(stored.task.kind!=="studio_committee")fail("task_kind_not_supported_by_operation",422);return this.view(stored as Store<StudioCommitteeTask>);}
      const at=date(),task:StudioCommitteeTask={id,ownerId:this.opts.ownerId,kind:"studio_committee",workspaceKey:data.workspaceKey,rootScopeKey:data.rootScopeKey,objective:data.objective,status:"ready",revision:0,createdAt:at,updatedAt:at,
        request:data.request,turn:1,sourceFingerprint:digest(data.request),runtimeBinding:data.runtimeBinding,budget:data.budget,usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[]};
      await this.validateCommittee(task,access);Object.assign(task,await this.lineage(id,data.parentTaskId,input.budget,data.rootScopeKey));
      event(task,"created","Frozen committee selection; every role, repair, grant and evidence read belongs to the existing root ledger. No review or adoption yet.");
      const stored:Store<StudioCommitteeTask>={schema:1,task,grants:[],inputHash,recent:[],runGeneration:0};await this.save(stored);return this.view(stored);
    });
  }
  private async committeeCurrent(id:string,access:CareerTaskAccess,requireCompleted:boolean,readSources=true){return this.atomic(async()=>{
    await this.assertAccess(access);const stored=await this.loadAny(id);
    if(stored.task.kind!=="studio_committee")fail("task_kind_not_supported_by_operation",422);
    const context=await this.validateCommittee(stored.task,access);
    if(requireCompleted&&(stored.task.status!=="completed"||stored.task.result?.status!=="completed"||!stored.committeeState))fail("studio_committee_completed_required",409);
    const prepared=stored.committeeState;
    let reads:Awaited<ReturnType<typeof revalidateCommitteeSources>>=[];
    if(prepared){await validateCommitteeSnapshot(prepared.snapshot);
      const snapshot=prepared.snapshot;
      if(snapshot.binding.ownerId!==stored.task.ownerId||snapshot.binding.workspaceId!==context.workspaceKey||snapshot.binding.resumeId!==context.resumeId
        ||snapshot.binding.resumeRevision!==context.sourceFingerprint||snapshot.binding.sessionGeneration!==context.session||snapshot.authorization.grantId!==id
        ||Date.parse(snapshot.authorization.expiresAt)<=Date.now()||stored.task.result&&(stored.task.result.snapshotFingerprint!==snapshot.fingerprint||digest(stored.task.result.binding)!==digest(snapshot.binding)))fail("invalid_committee_checkpoint",503);
      if(readSources)reads=await revalidateCommitteeSources(prepared.sources,this.broker,new AbortController().signal,async detail=>{
        await this.reserve(stored,"tool");event(stored.task,"tool_call",detail);await this.save(stored);
      });}
    await this.validateCommittee(stored.task,access);return {task:await this.view(stored as Store<StudioCommitteeTask>),snapshot:prepared?.snapshot,reads};
  });}
  async currentStudioCommittee(id:string,access:CareerTaskAccess){return (await this.committeeCurrent(id,access,false)).task;}
  /** Authorized frozen catalog, not a source reread or an adoption receipt. */
  async describeStudioCommittee(id:string,access:CareerTaskAccess){const current=await this.committeeCurrent(id,access,true,false);return {task:current.task,snapshot:current.snapshot!};}
  /** Trusted in-process handoff; no copied SQLite record can authorize adoption. */
  async reviewStudioCommittee(id:string,access:CareerTaskAccess){const current=await this.committeeCurrent(id,access,true);return {...current,snapshot:current.snapshot!};}
  private async validateStudio(task:StudioAnalysisTask,access?:CareerTaskAccess){
    if(!access||!this.opts.validateStudioAnalysis)fail("studio_analysis_authority_required",422);
    await this.opts.validateStudioAnalysis(task,access);await this.assertAccess(access);
  }
  async currentStudioAnalysis(id:string,access:CareerTaskAccess){return this.atomic(async()=>{
    await this.assertAccess(access);const stored=await this.loadAny(id);
    if(stored.task.kind!=="studio_analysis")fail("task_kind_not_supported_by_operation",422);
    await this.validateStudio(stored.task,access);return this.view(stored);
  });}
  private async createStudioAnalysis(input:StudioAnalysisTaskCreate,access?:CareerTaskAccess){
    const data=StudioAnalysisTaskCreateSchema.parse(input),id=`ct_${digest([this.opts.ownerId,data.idempotencyKey]).slice(0,32)}`,inputHash=digest(data);
    if(Buffer.byteLength(JSON.stringify(data.request.payload))>96_000||containsGitEvidenceSecret(JSON.stringify(data.request.payload)))fail("studio_sensitive_or_large_model_input",400);
    try{studioAnalysisOutputSchema(data.request.payload.contract);}catch{fail("invalid_studio_output_contract",400);}
    return this.atomic(async()=>{
      await this.assertAccess(access);const previous=await this.taskJournal.read(id);
      if(previous){if(previous.inputHash!==inputHash)fail("idempotency_conflict");const stored=await this.loadAny(id);if(stored.task.kind!=="studio_analysis")fail("task_kind_not_supported_by_operation",422);return this.view(stored as Store<StudioAnalysisTask>);}
      const at=date(),task:StudioAnalysisTask={id,ownerId:this.opts.ownerId,kind:"studio_analysis",workspaceKey:data.workspaceKey,rootScopeKey:data.rootScopeKey,objective:data.objective,status:"ready",revision:0,createdAt:at,updatedAt:at,
        request:data.request,turn:1,sourceFingerprint:digest(data.request),runtimeBinding:data.runtimeBinding,budget:data.budget,usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[]};
      await this.validateStudio(task,access);
      Object.assign(task,await this.lineage(id,data.parentTaskId,input.budget,data.rootScopeKey));
      event(task,"created","Frozen Studio purpose, complete data and output contract; original workspace root owns all execution charges. No analysis or business adoption.");
      const stored:Store<StudioAnalysisTask>={schema:1,task,grants:[],inputHash,recent:[],runGeneration:0};await this.save(stored);return this.view(stored);
    });
  }
  readTask(id:string){return this.atomic(async()=>this.view(await this.loadAny(id)));}
  dispatch(id:string,command:AgentTaskCommand,expectedRevision:number,access:CareerTaskAccess){
    if(command.kind==="pause"||command.kind==="revoke")return this.stop(id,expectedRevision,command.kind==="revoke",access);
    if(command.kind==="budget")return this.budget(id,expectedRevision,command.budget,access);
    if("input" in command)return this.run(id,command.kind,{...command.input,expectedRevision},command.runtime,access);
    return fail("invalid_task_command",422);
  }
  async watch(id:string,afterSequence=0){
    if(!Number.isSafeInteger(afterSequence)||afterSequence<0)fail("invalid_event_cursor",422);
    const task=await this.readTask(id);return {task,taskId:id,cursor:task.events.at(-1)?.sequence??0,events:task.events.filter(e=>e.sequence>afterSequence)};
  }
  async list(){return this.atomic(async()=>{
    const tasks:CareerTask[]=[];for(const id of await this.taskJournal.careerIds()){const s=await this.loadAny(id);if(isCareerTask(s.task))tasks.push(await this.view(s as Store));}
    return tasks.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));});}
  async listTasks(filter?: { kind: string; workspaceKey: string }) {
    return this.atomic(async () => {
      const ids = filter ? await this.taskJournal.matchingWorkspace(filter.kind, filter.workspaceKey) : await this.taskJournal.ids();
      const tasks: AgentTask[] = [];
      for (const id of ids) {
        const store = await this.loadAny(id);
        if (!filter || (store.task.kind === filter.kind && store.task.workspaceKey === filter.workspaceKey)) tasks.push(await this.view(store));
      }
      return tasks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }
  private async readSummaryEntry(id: string, cached?: TaskSummaryEntry): Promise<TaskSummaryEntry | undefined> {
    const filename = this.file(id);
    let meta = await this.statPrivateStore(filename);
    if (cached && sameTaskFile(cached.meta, meta)) return cached;
    // A write replaces the file atomically. If the file changed while it was
    // being read, refresh once. The writer's committed index entry wins below.
    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = await readPrivateJson(filename);
      if (raw === undefined) return undefined;
      const row = summarizeTask(this.checkedPrivateStore(id, raw).task);
      const observed = await this.statPrivateStore(filename);
      if (sameTaskFile(meta, observed) || !meta && !observed) return { meta: observed, task: row };
      const committed = this.summaryIndex.get(id);
      if (committed && sameTaskFile(committed.meta, observed)) return committed;
      meta = observed;
    }
    fail("task_summary_changed", 503);
  }
  private async refreshTaskSummary(): Promise<AgentTaskListSummary> {
    if (this.lifecycle.closed) fail("host_stopped", 503);
    let source=this.taskJournal.summaryRows();
    if(this.taskJournal.mode==="sqlite"){
      if(!source){await this.atomic(()=>this.taskJournal.prepareSummary());source=this.taskJournal.summaryRows();}
    }else{
      // Keep the non-blocking compatibility scan only for legacy archives.
      if(!this.writer)await this.atomic(()=>this.taskJournal.prepareSummary());
      const baseline = new Map(this.summaryIndex);
      const names = (await fs.readdir(this.opts.directory)).filter(name => /^ct_[a-f0-9]{32}\.json$/.test(name));
      const seen = new Set<string>();
      for (const name of names) {
        const id = name.slice(0, -5);
        seen.add(id);
        const entry = await this.readSummaryEntry(id, this.summaryIndex.get(id));
        if (this.lifecycle.closed) fail("host_stopped", 503);
        if (this.summaryIndex.get(id) === baseline.get(id)) {
          if (entry) this.summaryIndex.set(id, entry);
          else this.summaryIndex.delete(id);
        }
      }
      for (const [id, previous] of baseline) {
        if (!seen.has(id) && this.summaryIndex.get(id) === previous) this.summaryIndex.delete(id);
      }
      source=[...this.summaryIndex.values()].map(({task})=>task);
    }
    if (this.lifecycle.closed) fail("host_stopped", 503);
    const summary: AgentTaskListSummary = {
      ownerId: this.opts.ownerId, totalTasks: 0, readyCount: 0, runningCount: 0, awaitingCount: 0,
      completedCount: 0, pausedCount: 0, failedCount: 0, tasks: [], recentByKind: [],
    };
    const rows = (source??[]).map(task => ({
      ...task,
      status: task.status === "running" && !this.lifecycle.has(task.id) ? "interrupted" as const : task.status,
    })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    const kindCounts = new Map<AgentTaskSummary["kind"], number>();
    for (const row of rows) {
      summary.totalTasks++;
      if (row.status === "ready") summary.readyCount++;
      else if (row.status === "running") summary.runningCount++;
      else if (row.status === "awaiting_answer" || row.status === "awaiting_review") summary.awaitingCount++;
      else if (row.status === "completed") summary.completedCount++;
      else if (row.status === "paused") summary.pausedCount++;
      else summary.failedCount++;
      const count = kindCounts.get(row.kind) ?? 0;
      if (count < AGENT_TASK_STAGE_SUMMARY_LIMIT) {
        summary.recentByKind.push(row);
        kindCounts.set(row.kind, count + 1);
      }
    }
    summary.tasks = rows.slice(0, AGENT_TASK_SUMMARY_LIMIT);
    return summary;
  }
  listTaskSummary(): Promise<AgentTaskListSummary> {
    if (this.summaryRefresh) return this.summaryRefresh;
    const result = this.refreshTaskSummary().finally(() => { this.summaryRefresh = undefined; });
    this.summaryRefresh = result;
    return result;
  }
  private async createOcr(input:JdOcrTaskCreate,access?:CareerTaskAccess){
    const data=JdOcrTaskCreateSchema.parse(input),id=`ct_${digest([this.opts.ownerId,data.idempotencyKey]).slice(0,32)}`,inputHash=digest(data);
    return this.atomic(async()=>{
      await this.assertAccess(access);const previous=await this.taskJournal.read(id);
      if(previous){if(previous.inputHash!==inputHash)fail("idempotency_conflict");const stored=await this.loadAny(id);if(stored.task.kind!=="jd_ocr")fail("task_kind_not_supported_by_operation",422);return this.view(stored as Store<JdOcrTask>);}
      const lineage=await this.lineage(id,data.parentTaskId,input.budget,data.rootScopeKey),at=date();
      const task:JdOcrTask={id,ownerId:this.opts.ownerId,kind:"jd_ocr",workspaceKey:data.workspaceKey,objective:data.objective,status:"ready",revision:0,createdAt:at,updatedAt:at,
        request:data.request,uploadedImageIds:[],turn:1,sourceFingerprint:digest(data.request),runtimeBinding:data.runtimeBinding,budget:data.budget,...lineage,usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[]};
      event(task,"created","Frozen complete screenshot manifest; private task-owned uploads required before inference. No source or business record is adopted.");
      const stored:Store<JdOcrTask>={schema:1,task,grants:[],inputHash,recent:[],runGeneration:0};await this.save(stored);return this.view(stored);
    });
  }
  async uploadOcrImage(id:string,imageId:string,input:JdOcrUpload,access:CareerTaskAccess){
    const data=JdOcrUploadSchema.parse(input);
    return this.changeAny(id,async s=>{
      const task=s.task;if(task.kind!=="jd_ocr")fail("task_kind_not_supported_by_operation",422);
      checkRevision(s,data.expectedRevision);if(task.sourceFingerprint!==data.sourceFingerprint)fail("source_changed_new_comparison_required");
      if(this.lifecycle.has(id)||!["ready","paused","interrupted","failed","budget_exhausted"].includes(task.status))fail("task_image_upload_not_allowed");
      const image=task.request.images.find(item=>item.id===imageId);if(!image)fail("task_image_not_found",404);
      if(task.uploadedImageIds.includes(imageId)){
        if((await this.images.read(id,image!)).dataUrl!==data.dataUrl)fail("task_image_manifest_mismatch",422);
        return false;
      }
      await this.images.put(id,image!,data.dataUrl);await this.assertAccess(access);
      task.uploadedImageIds.push(imageId);event(task,"decision",`Verified immutable original image ${imageId}; no inference or model charge.`);
    },access);
  }
  async readOcrImage(id:string,imageId:string,access:CareerTaskAccess){return this.atomic(async()=>{
    await this.assertAccess(access);const task=(await this.loadAny(id)).task;
    if(task.kind!=="jd_ocr")fail("task_kind_not_supported_by_operation",422);
    const image=task.request.images.find(item=>item.id===imageId);if(!image||!task.uploadedImageIds.includes(imageId))fail("task_image_not_found",404);
    const input=await this.images.read(id,image!);await this.assertAccess(access);return {image:image!,dataUrl:input.dataUrl};
  });}
  private async createGrowthPractice(input:GrowthPracticeTaskCreate,access?:CareerTaskAccess){
    const data=GrowthPracticeTaskCreateSchema.parse(input),id=`ct_${digest([this.opts.ownerId,data.idempotencyKey]).slice(0,32)}`,inputHash=digest(data);
    return this.atomic(async()=>{
      await this.assertAccess(access);const previous=await this.taskJournal.read(id);
      if(previous){if(previous.inputHash!==inputHash)fail("idempotency_conflict");return this.view(growthPracticeStore(await this.loadAny(id)));}
      const lineage=await this.lineage(id,data.parentTaskId,input.budget,data.rootScopeKey),at=date();
      const task:GrowthPracticeTask={id,ownerId:this.opts.ownerId,kind:"growth_practice",workspaceKey:data.workspaceKey,objective:data.objective,status:"ready",revision:0,createdAt:at,updatedAt:at,
        request:data.request,sourceFingerprint:digest(data.request),runtimeBinding:data.runtimeBinding,budget:data.budget,...lineage,
        usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[],practice:{phase:"ready"}};
      event(task,"created","Frozen synthetic source, learner answer, code and acceptance contract; no model, career data or lookup executed.");
      const stored:Store<GrowthPracticeTask>={schema:1,task,grants:[],inputHash,recent:[],runGeneration:0};await this.save(stored);return this.view(stored);
    });
  }
  async stepGrowthPractice(id:string,input:GrowthPracticeStep,access?:CareerTaskAccess){
    const data=GrowthPracticeStepSchema.parse(input);
    return this.atomic(async()=>{
      await this.assertAccess(access);const s=growthPracticeStore(await this.loadAny(id)),task=s.task;
      checkRevision(s,data.expectedRevision);if(data.sourceFingerprint!==task.sourceFingerprint)fail("source_changed_new_comparison_required");
      if(task.practice.phase==="outcome_unknown")fail("growth_practice_lookup_outcome_unknown",409);
      const failed=async(code:string,status:"failed"|"budget_exhausted"="failed")=>{charge(s);delete s.lastActiveAt;task.practice.phase="failed";task.practice.error=code;stage(task,status,code);event(task,"stopped",code);await this.save(s);return this.view(s);};
      const interrupted=async(error:unknown):Promise<never>=>{const code=safeCode(error);charge(s);delete s.lastActiveAt;task.practice.error=code;
        stage(task,"interrupted",code);event(task,"stopped","Authorization ended before the bounded synthetic step could be committed; no later result was adopted.");await this.save(s);throw error;};
      try{
      if(task.practice.phase==="ready"){
        if(!["ready","paused","interrupted"].includes(task.status))fail("growth_practice_not_runnable");
        await this.checkRoot(s,undefined,true);s.runGeneration++;s.lastActiveAt=Date.now();stage(task,"running");delete task.practice.error;
        event(task,"started","Synthetic practice decision started in QuickJS; no model, filesystem, network or career source is available.");
        await this.reserve(s,"tool");event(task,"tool_call","Evaluate the frozen learner source in the bounded QuickJS profile.");await this.save(s);
        try{await this.assertAccess(access);}catch(error){return interrupted(error);}
        let decision;
        try{decision=await runGrowthPracticeDecision(task.request.sourceCode,growthPracticeInput(task,null));}
        catch{return failed("growth_practice_source_rejected");}
        if(decision.kind!=="lookup"||decision.noteId!==task.request.sourceId)return failed("growth_practice_lookup_required");
        try{await this.assertAccess(access);}catch(error){return interrupted(error);}
        task.practice.phase="outcome_unknown";
        await this.reserve(s,"tool");event(task,"tool_call",`Dispatch the one allowlisted read-only lookup ${task.request.sourceId}; an unconfirmed outcome is never retried automatically.`);await this.save(s);
        let result:string,dispatched=false;
        try{await this.assertAccess(access);dispatched=true;
          result=await (this.opts.growthPracticeLookup?.({taskId:task.id,sourceId:task.request.sourceId,sourceText:task.request.sourceText,sourceHash:task.request.sourceHash})??Promise.resolve(lookupGrowthPracticeSource(task,decision.noteId)));await this.assertAccess(access);}
        catch(error){if(!dispatched){task.practice.phase="ready";return interrupted(error);}
          charge(s);delete s.lastActiveAt;task.practice.error="growth_practice_lookup_outcome_unknown";stage(task,"interrupted","growth_practice_lookup_outcome_unknown");event(task,"stopped","Lookup was dispatched but no durable result was confirmed; retained as unknown and not retried.");await this.save(s);return this.view(s);}
        if(result!==task.request.sourceText||digest(result)!==task.request.sourceHash)return failed("growth_practice_lookup_result_mismatch");
        task.practice={phase:"lookup_saved",checkpoint:{stepId:"lookup-note-v1",noteId:task.request.sourceId,result,resultHash:digest(result),lookupCalls:1,savedAt:date()}};
        charge(s);delete s.lastActiveAt;stage(task,"awaiting_review");event(task,"tool_result","Exact synthetic note and hash saved as a checkpoint; reopening performs GET only and cannot dispatch lookup again.");await this.save(s);return this.view(s);
      }
      if(task.practice.phase!=="lookup_saved"||!["awaiting_review","interrupted"].includes(task.status)||!task.practice.checkpoint)fail("growth_practice_not_runnable");
      const checkpoint=structuredClone(task.practice.checkpoint);s.runGeneration++;s.lastActiveAt=Date.now();stage(task,"running");
      event(task,"started","Independent frozen verification started from the saved checkpoint; the original lookup is not available to this phase.");await this.save(s);
      try{
        const verification=await verifyGrowthPractice(task,checkpoint,async(decisionInput,label)=>{
          await this.assertAccess(access);
          await this.reserve(s,"tool");event(task,"tool_call",`QuickJS frozen check: ${label}`);await this.save(s);
          await this.assertAccess(access);
          return runGrowthPracticeDecision(task.request.sourceCode,decisionInput);
        });
        await this.assertAccess(access);charge(s);delete s.lastActiveAt;task.practice.verification=verification;task.practice.verificationHash=growthPracticeVerificationHash(verification);
        if(isVerifiedGrowthPractice(verification)){task.practice.phase="verified";delete task.practice.error;stage(task,"completed");event(task,"receipt","All four frozen checks passed against the exact code, answer, source and checkpoint; this is practice evidence, not production experience.");}
        else{task.practice.phase="failed";task.practice.error="growth_practice_verification_failed";stage(task,"failed","growth_practice_verification_failed");event(task,"receipt","Frozen verification failed; no competency or project acceptance may be claimed.");}
        await this.save(s);return this.view(s);
      }catch(error){const code=safeCode(error);if(["tool_call_budget","model_call_budget","active_time_budget"].includes(code))throw error;
        return code==="interaction_lease_invalid"?interrupted(error):failed("growth_practice_verifier_failed");}
      }catch(error){const code=safeCode(error);if(["tool_call_budget","model_call_budget","active_time_budget"].includes(code))return failed(code,"budget_exhausted");throw error;}
    });
  }
  private async createIntake(input:JdIntakeTaskCreate,access?:CareerTaskAccess){
    const data=JdIntakeTaskCreateSchema.parse(input),id=`ct_${digest([this.opts.ownerId,data.idempotencyKey]).slice(0,32)}`,inputHash=digest(data);
    return this.atomic(async()=>{
      await this.assertAccess(access);const previous=await this.taskJournal.read(id);
      if(previous){if(previous.inputHash!==inputHash)fail("idempotency_conflict");const stored=await this.loadAny(id);if(stored.task.kind!=="jd_intake")fail("task_kind_not_supported_by_operation",422);return this.view(stored as Store<JdIntakeTask>);}
      const lineage=await this.lineage(id,data.parentTaskId,input.budget,data.rootScopeKey),at=date();
      const task:JdIntakeTask={id,ownerId:this.opts.ownerId,kind:"jd_intake",workspaceKey:data.workspaceKey,objective:data.objective,status:"ready",revision:0,createdAt:at,updatedAt:at,
        request:data.request,turn:1,sourceFingerprint:digest(data.request),runtimeBinding:data.runtimeBinding,budget:data.budget,...lineage,usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[]};
      event(task,"created","Frozen complete job source; no inference, browser access or business adoption.");
      const stored:Store<JdIntakeTask>={schema:1,task,grants:[],inputHash,recent:[],runGeneration:0};await this.save(stored);return this.view(stored);
    });
  }
  private async createCoach(input:CoachGuidanceTaskCreate,access?:CareerTaskAccess){
    const data=CoachGuidanceTaskCreateSchema.parse(input),id=`ct_${digest([this.opts.ownerId,data.idempotencyKey]).slice(0,32)}`,inputHash=digest(data);
    try{data.request=validateCoachRequest(data.request);}catch{fail("invalid_coach_request",422);}
    if(!data.request.settings.goal.trim())fail("coach_goal_required",422);
    if(data.request.mode==="plan"&&!data.request.confirmedGoal)fail("coach_goal_confirmation_required",422);
    return this.atomic(async()=>{
      await this.assertAccess(access);const previous=await this.taskJournal.read(id);
      if(previous){if(previous.inputHash!==inputHash)fail("idempotency_conflict");const stored=await this.loadAny(id);if(stored.task.kind!=="career_coach")fail("task_kind_not_supported_by_operation",422);return this.view(stored as Store<CoachGuidanceTask>);}
      const lineage=await this.lineage(id,data.parentTaskId,input.budget,data.rootScopeKey),at=date();
      const task:CoachGuidanceTask={id,ownerId:this.opts.ownerId,kind:"career_coach",workspaceKey:data.workspaceKey,objective:data.objective,status:"ready",revision:0,createdAt:at,updatedAt:at,
        request:data.request,turn:1,sourceFingerprint:digest(data.request),runtimeBinding:data.runtimeBinding,budget:data.budget,...lineage,usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[]};
      event(task,"created","Frozen coaching operation and explicitly shared material; no inference, tools, certification or business adoption.");
      const stored:Store<CoachGuidanceTask>={schema:1,task,grants:[],inputHash,recent:[],runGeneration:0};await this.save(stored);return this.view(stored);
    });
  }
  private async createProject(input:ProjectUnderstandingTaskCreate,access?:CareerTaskAccess){
    const data=ProjectUnderstandingTaskCreateSchema.parse(input),id=`ct_${digest([this.opts.ownerId,data.idempotencyKey]).slice(0,32)}`,inputHash=digest(data);
    return this.atomic(async()=>{
      await this.assertAccess(access);const previous=await this.taskJournal.read(id);
      if(previous){if(previous.inputHash!==inputHash)fail("idempotency_conflict");return this.view(projectStore(await this.loadAny(id)));}
      const lineage=await this.lineage(id,data.parentTaskId,input.budget,data.rootScopeKey,true),at=date();
      const task:ProjectUnderstandingTask={id,ownerId:this.opts.ownerId,kind:"project_understanding",workspaceKey:data.workspaceKey,objective:data.objective,status:"ready",revision:0,createdAt:at,updatedAt:at,
        sourceFingerprint:digest(data.project),runtimeBinding:data.runtimeBinding,budget:data.budget,...lineage,usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[],
        project:{version:1,id,workspaceKey:data.workspaceKey,...data.project,revision:0,phase:"idle",turnCount:0,createdAt:at,updatedAt:at,grants:[],evidence:[],events:[],messages:[{id:`msg_${randomUUID()}`,role:"user",text:data.project.sourceText,at}]}};
      event(task,"created","Exact project source granted; no filesystem read, model send or personal claim confirmed.");
      const stored:Store<ProjectUnderstandingTask>={schema:1,task,grants:[],inputHash,recent:[],runGeneration:0};projectPrivate(stored);await this.save(stored);return this.view(stored);
    });
  }
  private async createJdMatch(input:JdMatchTaskCreate,access?:CareerTaskAccess){
    const data=JdMatchTaskCreateSchema.parse(input),id=`ct_${digest([this.opts.ownerId,data.idempotencyKey]).slice(0,32)}`,inputHash=digest(data);
    return this.atomic(async()=>{
      await this.assertAccess(access);const previous=await this.taskJournal.read(id);
      if(previous){if(previous.inputHash!==inputHash)fail("idempotency_conflict");return this.view(jdStore(await this.loadAny(id)));}
      const lineage=await this.lineage(id,data.parentTaskId,input.budget,data.rootScopeKey),at=date();
      const task:JdMatchTask={id,ownerId:this.opts.ownerId,kind:"jd_match",workspaceKey:data.workspaceKey,objective:data.objective,status:"ready",revision:0,createdAt:at,updatedAt:at,
        matching:data.matching,structuredJd:structureMatchJd(data.matching.rawJd),evidence:jdMatchEvidence(data.matching),sourceFingerprint:digest(data.matching),
        runtimeBinding:data.runtimeBinding,budget:data.budget,...lineage,usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[]};
      if(!jdMatchItems(task).length)fail("jd_body_required",422);
      event(task,"created","Exact JD and self-reported claims granted. Deterministic decomposition, no model call or independent verification.");
      const s:Store<JdMatchTask>={schema:1,task,grants:[],inputHash,recent:[],runGeneration:0};await this.save(s);return this.view(s);
    });
  }
  private async createInterview(input:MockInterviewTaskCreate,access?:CareerTaskAccess){
    // Explicit defaults canonicalize to absent fields so legacy zh/technical input hashes and fingerprints never change.
    const {interviewLanguage,interviewTrack,...parsed}=MockInterviewTaskCreateSchema.parse(input),mode=mockInterviewModeIdentity({interviewLanguage,interviewTrack});
    const data={...parsed,...mode},id=`ct_${digest([this.opts.ownerId,data.idempotencyKey]).slice(0,32)}`,inputHash=digest(data);
    return this.atomic(async()=>{
      await this.assertAccess(access);const previous=await this.taskJournal.read(id);
      if(previous){if(previous.inputHash!==inputHash)fail("idempotency_conflict");return this.view(interviewStore(await this.loadAny(id)));}
      const parent=jdStore(await this.loadAny(data.parentTaskId));
      if(parent.task.sourceFingerprint!==data.parentSourceFingerprint)fail("interview_parent_source_changed");
      const lineage=await this.lineage(id,parent.task.id,input.budget,data.rootScopeKey),at=date();
      const matching=structuredClone(parent.task.matching),focus=structuredClone(data.focus);
      const task:MockInterviewTask={id,ownerId:this.opts.ownerId,kind:"mock_interview",workspaceKey:data.workspaceKey,objective:data.objective,status:"ready",revision:0,createdAt:at,updatedAt:at,
        runtimeBinding:data.runtimeBinding,budget:data.budget,...lineage,usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[],
        matching,sourceFingerprint:digest(Object.keys(mode).length?[parent.task.id,parent.task.sourceFingerprint,focus,mode]:[parent.task.id,parent.task.sourceFingerprint,focus]),conversation:{messages:[]},turn:1,evidence:jdMatchEvidence(matching),
        interview:{focus,parentSourceFingerprint:parent.task.sourceFingerprint,phase:"interview",...mode}};
      event(task,"created","Explicit interview grant copied the exact parent JD/self-report material; no model call, new root, fact or resume write.");
      const s:Store<MockInterviewTask>={schema:1,task,grants:[],inputHash,recent:[],runGeneration:0};await this.save(s);return this.view(s);
    });
  }
  async reviewJdMatch(id:string,revision:number,decisions:z.infer<typeof JdMatchReviewSchema>,access?:CareerTaskAccess){
    const parsed=JdMatchReviewSchema.parse(decisions);
    return this.changeAny(id,raw=>{const s=jdStore(raw);checkRevision(s,revision);
      if(s.task.status!=="awaiting_review"||!s.task.result)fail("jd_review_not_ready");
      const ids=s.task.result!.proposals.map(item=>item.id);
      if(ids.length!==Object.keys(parsed).length||ids.some(id=>!Object.hasOwn(parsed,id)))fail("review_decisions_must_match_proposals",422);
      s.task.review=parsed;hold(s,"completed");event(s.task,"receipt","User reviewed all JD proposals; no resume or FactBase write, inference, or automatic adoption.");
    },access);
  }
  async replayProjectTurn(id:string,input:UnderstandingTurnInput,access?:CareerTaskAccess){
    const turn=UnderstandingTurnSchema.parse(input);return this.atomic(async()=>{await this.assertAccess(access);const s=projectStore(await this.loadAny(id));return projectReplay(s,turn)?this.view(s):undefined;});
  }
  private fenceProject(s:Store<ProjectUnderstandingTask>){
    this.lifecycle.fenceContext(s);
  }
  async updateProjectSource(id:string,revision:number,sourceText:string,access?:CareerTaskAccess){
    if(typeof sourceText!=="string"||!sourceText.trim()||sourceText.length>16000)fail("invalid_project_source",422);
    return this.changeAny(id,raw=>{const s=projectStore(raw);checkRevision(s,revision);if(s.task.status==="revoked")fail("task_revoked",403);
      if(s.task.project.sourceText===sourceText)return false;
      this.fenceProject(s);projectProtocol(s).replaceSource(s.task.project,sourceText);
      invalidateProject(s);s.task.sourceFingerprint=digest({projectKey:s.task.project.projectKey,label:s.task.project.label,sourceText});stage(s.task,"ready");event(s.task,"answer","User explicitly replaced project source on the same ledger; previous confirmation invalidated.");
    },access);
  }
  async grantProject(id:string,revision:number,explicitPath:string,access?:CareerTaskAccess){
    await this.assertAccess(access);const grant=await this.broker.grant(explicitPath);
    return this.changeAny(id,raw=>{const s=projectStore(raw);checkRevision(s,revision);if(s.task.status==="revoked")fail("task_revoked",403);
      if(s.grants.some(item=>!item.revokedAt&&item.path===grant.path))return false;
      this.fenceProject(s);s.grants.push(grant);s.task.project.grants=structuredClone(s.grants);invalidateProject(s);stage(s.task,"ready");event(s.task,"decision","User granted an exact source scope; no source content read or model dispatched.");
    },access);
  }
  private cloudConsentFile(){return path.join(this.opts.directory,"cloud-egress-consents.json");}
  private async readCloudConsents():Promise<Record<string,TaskCloudEgressConsent>>{
    const raw=await readPrivateJson(this.cloudConsentFile()).catch(()=>undefined);
    if(!raw||typeof raw!=="object"||Array.isArray(raw))return {};
    return raw as Record<string,TaskCloudEgressConsent>;
  }
  private async saveCloudConsents(map:Record<string,TaskCloudEgressConsent>):Promise<void>{
    await privateDirectory(this.opts.directory);
    await writePrivateJson(this.cloudConsentFile(),map);
  }
  private async consentsForTask(taskId:string):Promise<Record<string,TaskCloudEgressConsent>>{
    const all=await this.readCloudConsents();
    const out:Record<string,TaskCloudEgressConsent>={};
    for(const entry of Object.values(all)){
      if(entry&&entry.taskId===taskId)out[entry.grantId]=entry;
    }
    return out;
  }
  private async recordTaskCloudConsent(taskId:string,grant:UnderstandingGrant):Promise<void>{
    if((grant.visibility!=="private"&&grant.visibility!=="intranet")||grant.contentEgressPolicy?.mode!=="allow_specific_cloud")return;
    const consent=createTaskCloudEgressConsent({taskId,grantId:grant.id,allowedRuntimeIds:grant.contentEgressPolicy.allowedRuntimeIds});
    grant.contentEgressPolicy={mode:"allow_specific_cloud",allowedRuntimeIds:consent.allowedRuntimeIds,authorizedAt:consent.authorizedAt};
    const all=await this.readCloudConsents();
    const now=Date.now();
    for(const [k,v] of Object.entries(all)){
      if(!v||Date.parse(v.expiresAt)<=now)delete all[k];
    }
    all[`${taskId}:${grant.id}`]=consent;
    await this.saveCloudConsents(all);
  }
  private async revokeTaskCloudConsent(taskId:string,grantId:string):Promise<void>{
    const all=await this.readCloudConsents();
    const key=`${taskId}:${grantId}`;
    if(Object.hasOwn(all,key)){delete all[key];await this.saveCloudConsents(all);}
  }
  async grantProjectRemote(id:string,revision:number,remoteInput:RemoteGrantRequest,access?:CareerTaskAccess){
    await this.assertAccess(access);
    if(!(this.broker instanceof CompositeEvidenceBroker))fail("remote_sources_unavailable",501);
    const parsed=RemoteGrantRequestSchema.parse(remoteInput);
    const grant=await (this.broker as CompositeEvidenceBroker).grantRemote(parsed);
    return this.changeAny(id,async raw=>{const s=projectStore(raw);checkRevision(s,revision);if(s.task.status==="revoked")fail("task_revoked",403);
      if(s.grants.some(item=>!item.revokedAt&&item.path===grant.path&&item.scope?.branch===grant.scope?.branch))return false;
      await this.recordTaskCloudConsent(s.task.id,grant);
      this.fenceProject(s);s.grants.push(grant);s.task.project.grants=structuredClone(s.grants);invalidateProject(s);stage(s.task,"ready");
      event(s.task,"decision",`User granted remote source ${grant.label}${grant.scope?.pinnedCommitSha?` @ ${grant.scope.pinnedCommitSha.slice(0,10)}`:""}; no source content read or model dispatched.`);
    },access);
  }
  async revokeProjectGrant(id:string,revision:number,grantId:string,access?:CareerTaskAccess,options:{purgeExcerpts?:boolean}={}):Promise<AgentTask>{
    const purgeExcerpts=options.purgeExcerpts===true;
    const updated=await this.changeAny(id,async raw=>{const s=projectStore(raw);checkRevision(s,revision);const grant=s.grants.find(item=>item.id===grantId);if(!grant)fail("grant_unavailable",404);
      if(grant!.revokedAt&&(!purgeExcerpts||grant!.purgedAt))return false;
      await this.revokeTaskCloudConsent(s.task.id,grantId);
      this.fenceProject(s);
      const revokedNow=date();
      if(!grant!.revokedAt)grant!.revokedAt=revokedNow;
      if(purgeExcerpts)grant!.purgedAt=revokedNow;
      const revokedExcerpts = s.task.project.evidence.filter(ev => ev.grantId === grantId).map(ev => ev.excerpt);
      projectPrivate(s).revokedQuoteRanges = revokeQuotedExcerpts(protocolState(s), revokedExcerpts);
      for(const ev of s.task.project.evidence){
        if(ev.grantId===grantId){
          ev.revokedSource=true;
          if(purgeExcerpts)ev.excerpt="";
        }
      }
      s.task.project.grants=structuredClone(s.grants);
      invalidateProject(s);
      if (s.task.status !== "revoked") stage(s.task, "ready");
      event(s.task,"stopped",purgeExcerpts
        ?"Source revoked and saved excerpts/snapshots purged. Future reasoning cannot access this source."
        :"Source revoked. Complete private audit retained for local read-only viewing, but revoked evidence and derived agent/tool/model context excluded from future reasoning.");
    },access);
    if(this.broker instanceof CompositeEvidenceBroker){
      await this.broker.revokeGrantResources(grantId,{purgeExcerpts});
    }
    return updated;
  }
  /**
   * Rebuilds a clean public-only context when a session mounted both private and public
   * sources (AC-3): strips all private/intranet grants, excludes historical messages,
   * tool outputs, and derived summaries tainted by private sources, and unbinds the
   * runtime so the user can immediately switch to a cloud model to analyze remaining
   * public sources with 0 bytes of private content.
   */
  async rebuildProjectPublicContext(id:string,revision:number,access?:CareerTaskAccess):Promise<AgentTask>{
    const removedGrantIds:string[]=[];
    const updated=await this.changeAny(id,raw=>{
      const s=projectStore(raw);checkRevision(s,revision);if(s.task.status==="revoked")fail("task_revoked",403);
      const privateGrants=s.grants.filter(g=>!g.revokedAt&&(g.visibility==="private"||g.visibility==="intranet"));
      if(!privateGrants.length)fail("no_private_sources_to_strip",409);
      this.fenceProject(s);
      const now=date();
      for(const g of privateGrants){g.revokedAt=now;removedGrantIds.push(g.id);}
      for(const ev of s.task.project.evidence){
        if(removedGrantIds.includes(ev.grantId))ev.revokedSource=true;
      }
      const { currentId } = projectSourceHistory(s.task.project.messages);
      const meta=projectPrivate(s);
      const excluded=new Set(meta.excludedMessageIds??[]);
      for(const msg of s.task.project.messages){
        if(msg.id!==currentId)excluded.add(msg.id);
      }
      meta.excludedMessageIds=[...excluded];
      s.task.project.grants=structuredClone(s.grants);
      invalidateProject(s,true);
      delete s.runtimeHash;
      s.task.runtimeBinding=structuredClone(PROJECT_PREPARATION_RUNTIME);
      s.allowRuntimeRebind=true;
      stage(s.task,"ready");
      event(s.task,"decision","Rebuilt public-only context: private sources, tainted history, tool results and derived summaries excluded; runtime unbound so you may continue public analysis with a cloud model.");
    },access);
    if(this.broker instanceof CompositeEvidenceBroker){
      for(const grantId of removedGrantIds){
        await this.broker.revokeGrantResources(grantId,{purgeExcerpts:false});
      }
    }
    return updated;
  }
  async checkProjectRemoteGrantLatest(id:string,revision:number,grantId:string,access?:CareerTaskAccess){
    await this.assertAccess(access);
    if(!(this.broker instanceof CompositeEvidenceBroker))fail("remote_sources_unavailable",501);
    const snapshot=await this.atomic(async()=>{await this.assertAccess(access);const s=projectStore(await this.loadAny(id));checkRevision(s,revision);const grant=s.grants.find(g=>g.id===grantId&&!g.revokedAt);if(!grant)fail("grant_unavailable",404);return structuredClone(grant!);});
    const check=await (this.broker as CompositeEvidenceBroker).checkRemoteLatest(snapshot);
    const task=await this.changeAny(id,raw=>{
      const s=projectStore(raw);checkRevision(s,revision);
      const grant=s.grants.find(g=>g.id===grantId&&!g.revokedAt);if(!grant)fail("grant_unavailable",404);
      grant!.lastOnlineCheckedAt=check.checkedAt;
      s.task.project.grants=structuredClone(s.grants);
      event(s.task,"receipt",check.note);
    },access);
    return {task,check};
  }
  async cancelProject(id:string,expectedTurnCount:number,access?:CareerTaskAccess){
    return this.changeAny(id,raw=>{const s=projectStore(raw);if(s.task.project.turnCount!==expectedTurnCount)fail("stale_project_turn");
      if(s.task.status!=="running")return false;this.fenceProject(s);stage(s.task,"paused");event(s.task,"stopped","Project turn explicitly stopped; late output fenced and root usage retained.");
    },access);
  }
  async confirmProject(id:string,revision:number,summaryHash:string,access?:CareerTaskAccess){
    return this.changeAny(id,async raw=>{
      const s=projectStore(raw),session=s.task.project;checkRevision(s,revision);await this.checkRoot(s);
      if(s.task.status!=="awaiting_review"||session.phase!=="awaiting-confirmation"||session.question||!session.understanding||session.summaryHash!==summaryHash||understandingHash(session.understanding)!==summaryHash)fail("project_confirmation_changed");
      // Confirmation is also a source-sensitive boundary. Each verification is
      // durably charged before I/O, even if it fails or the owner signs out.
      const files=projectFiles(s),available=await this.effectiveAvailable(s);if(available.toolCalls<files.length)fail((available.account?.remainingToolCalls??Infinity)<files.length?"account_tool_budget_exhausted":"tool_call_budget");
      for(const item of files){
        const grant=s.grants.find(grant=>grant.id===item.grantId&&!grant.revokedAt);if(!grant)fail("source_changed_new_comparison_required");
        await this.reserve(s,"tool");event(s.task,"tool_call","Revalidate project source before human confirmation.");await this.save(s);
        let result:EvidenceResult|undefined;
        try{result=await this.broker.execute(grant!,{operation:"read",path:item.path,startLine:item.startLine,endLine:item.startLine});}catch{/* A missing or inaccessible source cannot be confirmed. */}
        await this.assertAccess(access);
        const verified=Boolean(result?.evidence.some(value=>value.hash===item.hash));
        recordProjectVerification(s,item,s.task.usage.toolCalls,"human_confirmation",verified);
        if(!verified){
          invalidateProject(s);hold(s,"paused","source_changed_new_comparison_required");await this.save(s);fail("source_changed_new_comparison_required");
        }
      }
      // Protect confirmed remote snapshots from 4 MiB LRU eviction so Day 2 offline recheck stays reliable.
      if(this.broker instanceof CompositeEvidenceBroker){
        const byGrant=new Map<string,string[]>();
        for(const item of files){
          const grant=s.grants.find(g=>g.id===item.grantId);
          if(grant&&isRemoteGrant(grant)){
            const list=byGrant.get(grant.id)??[];list.push(item.path);byGrant.set(grant.id,list);
          }
        }
        for(const [grantId,paths] of byGrant){
          await (this.broker as CompositeEvidenceBroker).markConfirmedCitations(grantId,paths);
        }
      }
      // Internal verification revisions never bypass the submitted human token;
      // the complete summary has not changed during these serialized checks.
      session.confirmation={revision:s.task.revision+1,summaryHash,confirmedAt:date()};hold(s,"completed");event(s.task,"receipt","User confirmed this exact complete project understanding, not personal contribution or production adoption.");
    },access);
  }
  private async createConversation(input:FreeChatTaskCreate|ExperienceRefineTaskCreate,access?:CareerTaskAccess){
    const data=input.kind==="experience_refine"?ExperienceRefineTaskCreateSchema.parse(input):FreeChatTaskCreateSchema.parse(input),id=`ct_${digest([this.opts.ownerId,data.idempotencyKey]).slice(0,32)}`,inputHash=digest(data);
    return this.atomic(async()=>{
      await this.assertAccess(access);const previous=await this.taskJournal.read(id);
      if(previous){if(previous.inputHash!==inputHash)fail("idempotency_conflict");const stored=await this.loadAny(id);if(!isConversationTask(stored.task))return fail("idempotency_conflict");return this.view(stored as Store<ConversationTask>);}
      const lineage=await this.lineage(id,data.parentTaskId,input.budget,data.rootScopeKey);
      const contract=data.kind==="free_chat"?data.responseContract:undefined;
      const candidateSource=data.kind==="free_chat"?data.candidateSource:undefined;
      const contractData={...(contract?{responseContract:contract}:{}),...(candidateSource?{candidateSource}:{})};
      const now=date(),task:ConversationTask={id,ownerId:this.opts.ownerId,...(data.kind==="experience_refine"?{kind:data.kind,refinement:data.refinement}:{kind:data.kind,...contractData}),workspaceKey:data.workspaceKey,objective:data.objective,status:"ready",revision:0,createdAt:now,updatedAt:now,
        conversation:data.conversation,sourceFingerprint:digest(data.kind==="experience_refine"?data.refinement:contract?{conversation:data.conversation,...contractData}:data.conversation),turn:1,runtimeBinding:data.runtimeBinding,budget:data.budget,...lineage,usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[]};
      event(task,"created","Conversation and exact context granted; no fabricated JD, model request, tool or record write.");
      const stored={schema:1 as const,task,grants:[],inputHash,recent:[],runGeneration:0};await this.save(stored);return this.view(stored);
    });
  }
  async create(input:CareerTaskCreate,access?:CareerTaskAccess){
    const data=CareerTaskCreateSchema.parse(input),id=`ct_${digest([this.opts.ownerId,data.idempotencyKey]).slice(0,32)}`,inputHash=digest(data);
    if(data.workflow&&(data.directories.length||(data.remoteSources?.length??0)>0))fail("writing_text_only_no_directory",422);
    return this.atomic(async()=>{
      await this.assertAccess(access);
      const previous=await this.taskJournal.read(id) as Store|undefined;
      if(previous){if(previous.inputHash!==inputHash)fail("idempotency_conflict");return this.view(await this.load(id));}
      const lineage=await this.lineage(id,data.parentTaskId,input.budget,data.rootScopeKey);
      const grants:UnderstandingGrant[]=[];
      for(const versionId of data.toolPolicy.installedVersionIds)if((await this.toolRecord(versionId))?.status!=="installed")fail("tool_not_installed",403);
      for(const folder of data.directories){const grant=await this.broker.grant(folder.path);grants.push({...grant,label:folder.label});}
      if(data.remoteSources?.length){
        if(!(this.broker instanceof CompositeEvidenceBroker))fail("remote_sources_unavailable",501);
        for(const remote of data.remoteSources){
          const grant=await (this.broker as CompositeEvidenceBroker).grantRemote(remote);
          grants.push(grant);
        }
      }
      await this.assertAccess(access);
      const now=date(), task:CareerTask={id,ownerId:this.opts.ownerId,kind:"resume_tailor",workspaceKey:data.workspaceKey,objective:data.objective,status:"ready",revision:0,createdAt:now,updatedAt:now,
        job:data.job,resume:data.resume,materials:data.materials,directories:grants.map(g=>({id:g.id,label:g.label,...(g.sourceKind?{sourceKind:g.sourceKind}:{}),...(g.provider?{provider:g.provider}:{}),...(g.visibility?{visibility:g.visibility}:{}),...(g.scope?.pinnedCommitSha?{pinnedCommitSha:g.scope.pinnedCommitSha}:{}),...(g.scope?.branch?{branch:g.scope.branch}:{})})),runtimeBinding:data.runtimeBinding,budget:data.budget,...lineage,
        usage:{modelCalls:0,toolCalls:0,activeMs:0},evidence:[],events:[],facts:[],toolPolicy:data.toolPolicy,tools:[],toolUsage:{builds:0,executions:0},...(data.workflow?{workflow:data.workflow}:{})};
      if(task.workflow)task.evidence=writingEvidence(task);
      event(task,"created","Task and exact material scope granted. No model call yet.");const stored={schema:1 as const,task,grants,inputHash,recent:[],runGeneration:0};await this.save(stored);return this.view(stored);
    });
  }
  private async checkedAny(id:string,a:Active,fn:AnyChange){
    return this.atomic(async()=>{const s=await this.loadAny(id);this.lifecycle.assertOwned(s,a);await this.assertAccess(a.access);this.lifecycle.assertOwned(s,a);charge(s);
      await this.checkRoot(s,digest(a.runtime.runtimeFingerprint));this.lifecycle.assertOwned(s,a);
      await fn(s);this.lifecycle.assertOwned(s,a,true);await this.save(s);const root=await this.rootState(s);s.task.rootLedger=root.ledger;this.lifecycle.arm(root);this.lifecycle.assertOwned(s,a,true);return s;});
  }
  private async checked(id:string,a:Active,fn:Change){return careerStore(await this.checkedAny(id,a,s=>fn(careerStore(s))));}
  async run(id:string,op:"start"|"resume"|"answer",input:CareerTaskRun,runtime:CareerTaskRuntime,access:CareerTaskAccess){
    let a:Active|undefined;let accepted=false;
    try{
      const data=AgentTaskRunSchema.parse(input);
      const task=await this.atomic(async()=>{
        const s=await this.loadAny(id),t=s.task;
        await this.assertAccess(access);
        if(taskDefinition(this.definitions,t.kind).execution==="explicit-step")fail("growth_practice_use_step",422);
        if(t.kind==="project_understanding"&&data.projectTurn&&projectReplay(projectStore(s),data.projectTurn))return this.view(s);
        checkRevision(s,data.expectedRevision);
        const bindPrepared=(op==="start"&&canBindPreparedProject(t)&&!s.runtimeHash)||Boolean(s.allowRuntimeRebind&&t.kind==="project_understanding"&&op==="start");
        if(data.runtimeBinding.id===PROJECT_PREPARATION_RUNTIME.id||!bindPrepared&&JSON.stringify(data.runtimeBinding)!==JSON.stringify(t.runtimeBinding))fail("runtime_binding_changed");
        if(!runtime.runtimeFingerprint || (s.runtimeHash&&s.runtimeHash!==digest(runtime.runtimeFingerprint)))fail("runtime_authorization_changed_new_task_required");
        // Enforce private source content egress policy BEFORE claiming/dispatching any model turn!
        if(runtime.checkEgress){
          let egressGrants:readonly UnderstandingGrant[]=s.grants;
          if(t.kind==="experience_refine"&&t.refinement.projectContext&&/^ct_[a-f0-9]{32}$/.test(t.refinement.projectContext.sessionId)){
            const linked=await resolveRefinementProject(s,{loadAny:pid=>this.loadAny(pid),checkRoot:ps=>this.checkRoot(ps)});
            if(linked)egressGrants=linked.grants;
          }
          const taskConsents=await this.consentsForTask(t.id);
          await runtime.checkEgress(bindGrantsForTaskEgress(t.id,egressGrants,taskConsents));
        }
        if(data.sourceFingerprint!==agentTaskSourceFingerprint(t))fail("source_changed_new_comparison_required");
        if(this.lifecycle.has(id)||op==="start"&&t.status!=="ready"||op==="answer"&&t.status!=="awaiting_answer"||
          op==="resume"&&!(["paused","interrupted","budget_exhausted","failed",...(t.kind==="project_understanding"?["awaiting_review","completed"]:[])] as string[]).includes(t.status))fail("task_not_runnable");
        if(t.kind!=="project_understanding"&&data.projectTurn)fail("task_kind_not_supported_by_operation",422);
        if(t.kind!=="mock_interview"&&data.interviewAction)fail("task_kind_not_supported_by_operation",422);
        if(t.kind==="free_chat" && (t.responseContract==="resume_replacement_v1" || t.responseContract==="job_search_comparison_v1") && (op==="answer" || data.message || data.answer))
          fail("task_kind_not_supported_by_operation",422);
        if(t.kind==="career_inventory" && (op!=="start" || data.answer || data.message || t.usage.modelCalls>0))fail("inventory_single_dispatch_only",422);
        if(t.kind==="jd_match"&&(data.message||data.answer||op==="answer"))fail("task_kind_not_supported_by_operation",422);
        if((t.kind==="career_coach"||t.kind==="jd_intake"||t.kind==="jd_ocr"||t.kind==="studio_analysis"||t.kind==="studio_committee")&&(data.message||data.answer||op==="answer"))fail("task_kind_not_supported_by_operation",422);
        if(t.kind==="studio_analysis")await this.validateStudio(t,access);
        if(t.kind==="studio_committee")await this.validateCommittee(t,access);
        if(t.kind==="project_understanding"&&(!data.projectTurn||data.answer||data.message))fail("project_turn_required",422);
        if(isCareerTask(t)&&data.message)fail("task_kind_not_supported_by_operation",422);
        if(t.kind!=="project_understanding"&&t.kind!=="mock_interview"&&(op==="answer")!==Boolean(isCareerTask(t)?data.answer?.trim():data.message))fail("answer_required_or_unexpected",422);
        if(!isCareerTask(t)&&data.answer)fail("use_conversation_message",422);
        if(!isCareerTask(t)&&t.kind==="experience_refine"&&data.message&&(!data.supplementConfirmed||data.message.attachments?.length||data.message.references?.length))fail("confirmed_supplement_required",422);
        if(isConversationTask(t)&&!runtime.supportsImages&&(freeChatImages(t).length||data.message?.attachments?.length))fail("task_images_not_supported",422);
        if(t.kind==="jd_ocr"){
          if(!runtime.supportsImages)fail("task_images_not_supported",422);
          if(t.uploadedImageIds.length!==t.request.images.length||t.request.images.some(image=>!t.uploadedImageIds.includes(image.id)))fail("task_images_not_ready",422);
        }
        await this.checkRoot(s,digest(runtime.runtimeFingerprint),true);
        if(t.kind==="mock_interview"){
          if(op!=="answer"&&(data.message||data.interviewAction))fail("interview_action_unexpected",422);
          if(op==="answer"){
            if(t.interview.phase!=="interview"||!data.interviewAction)fail("interview_action_required",422);
            if(data.interviewAction==="finish"){
              if(data.message)fail("interview_finish_has_no_answer",422);
              t.interview.phase="evaluation";event(t,"answer","User explicitly ended this interview and requested a coaching receipt; no career fact is adopted.");
            }else{
              const message=data.message;
              if(!message||message.role!=="user"||!message.id.trim()||!message.content.trim()||message.attachments?.length||message.references?.length||message.actions?.length||message.meta)fail("interview_plain_answer_required",422);
              if(t.conversation.messages.some(previous=>previous.id===message!.id))fail("duplicate_message_identity",422);
              if(!validChatMaterial({messages:[...t.conversation.messages,message!]}))fail("conversation_material_budget",422);
              t.conversation.messages.push(message!);t.turn++;delete t.reply;
              t.evidence=Array.from(new Map([...t.evidence,...interviewSources(t)].map(item=>[item.id,item])).values());
              event(t,"answer","Complete answer recorded as unverified interview self-report; shared root usage retained.");
            }
          }
        }
        if(t.kind==="project_understanding"){
          if(data.projectTurn!.resumeCheckpoint){
            if(op!=="resume"||!["paused","interrupted","budget_exhausted","failed"].includes(t.status))fail("project_checkpoint_changed");
            const interruptedRead=projectPrivate(projectStore(s)).execution?.batch?.inFlight;
            resumeProjectTurn(projectStore(s),data.projectTurn!);event(t,"decision",`恢复第 ${t.project.turnCount} 轮检查点 · ${data.projectTurn!.resumeCheckpoint.mode==="summarize"?"仅整理已取得证据":"继续未完成操作"}；已提交输入与累计用量保留。`);
            if(interruptedRead!==undefined&&data.projectTurn!.resumeCheckpoint.mode==="continue")event(t,"decision",`第 ${interruptedRead+1} 项只读操作上次未提交结果；本次明确恢复时重新读取并按真实调用入账。`);
          }else beginProjectTurn(projectStore(s),data.projectTurn!);
        }
        if(isConversationTask(t)&&data.message){
          if(data.message.role!=="user"||t.kind!=="experience_refine"&&!data.message.content.trim()&&!data.message.references?.length&&!data.message.attachments?.length)fail("invalid_conversation_message",422);
          if(t.conversation.messages.some(message=>message.id===data.message!.id))fail("duplicate_message_identity",422);
          if(!validChatMaterial({...t.conversation,messages:[...t.conversation.messages,data.message]}))fail("conversation_material_budget",422);
          t.conversation.messages.push(data.message);t.turn++;delete t.reply;if(t.kind==="experience_refine")delete t.refinementReply;event(t,"answer","User explicitly continued this same conversation; root usage retained.");
        }
        if(isCareerTask(t)&&data.answer&&t.workflow){
          const confirmed=writingConfirmation(t,data.answer);t.writingConfirmation=confirmed;
          for(const item of writingAnswerEvidence(t,confirmed))collectEvidence(t,item);
          delete t.question;delete t.questionEvidenceIds;event(t,"answer","Exact plan, selection and personal answers explicitly confirmed for this task only; no long-term fact adopted.");
        }else if(isCareerTask(t)&&data.answer){const item=evidence("user_statement",`answer:${randomUUID()}`,"本人本次回答（未经独立核验）",data.answer);
          (s.statements??={})[item.sourceId]=data.answer;t.evidence.push(item);s.recent.push({question:t.question,answerEvidence:item.id});delete t.question;delete t.questionEvidenceIds;event(t,"answer","User statement recorded for this task only.");}
        await this.assertAccess(access);
        if(isCareerTask(t))s.careerResumeHistory=op==="resume";
        if((isCareerTask(t)&&!t.workflow||t.kind==="project_understanding"||t.kind==="jd_match"||t.kind==="mock_interview"||t.kind==="studio_committee")&&runtime.accountClosingId)s.accountClosingId=runtime.accountClosingId;
        if(bindPrepared){t.runtimeBinding=structuredClone(data.runtimeBinding);delete s.allowRuntimeRebind;}
        s.runtimeHash=digest(runtime.runtimeFingerprint);stage(t,"running");
        event(t,"started",op==="start"?"Bounded execution started.":"Runtime, source fingerprint and consent checked before continuing.");
        a=this.lifecycle.claim(s,runtime,access);
        await this.save(s);const root=await this.rootState(s);this.lifecycle.arm(root);return this.view(s);
      });
      if(!a)return task;
      const current=a!,definition=taskDefinition(this.definitions,task.kind);
      if(definition.execution==="explicit-step")fail("growth_practice_use_step",422);
      accepted=true;
      this.lifecycle.launch(id,current,task.kind,()=>definition.execute(id,current,op!=="start"));return task;
    }finally{if(!accepted){if(a)this.lifecycle.release(id,a);else this.lifecycle.discard(runtime);}}
  }
  cancelActive(id:string,expectedStartRevision?:number){return this.lifecycle.cancel(id,expectedStartRevision);}
  invalidateSession(session:string){return this.lifecycle.invalidateSession(session);}
  close(){return this.lifecycle.close();}
  private async preserveOverflowOutput(s:AnyStore,text:string,runGeneration=s.runGeneration,providerFields:ReturnType<typeof providerJournalFields>={}){
    if(isCareerTask(s.task)||s.task.kind==="growth_practice")fail("task_kind_not_supported_by_operation",422);
    const task=s.task,hash=digest(text),outputId=`out_${digest([task.id,runGeneration,task.usage.modelCalls,hash]).slice(0,32)}`;
    const directory=path.join(this.opts.directory,"outputs",task.id);await privateDirectory(directory);
    const handle=await fs.open(path.join(directory,`${outputId}.txt`),"wx",0o600);
    try{await handle.writeFile(text);await handle.sync();}finally{await handle.close();}
    const artifact={id:outputId,bytes:Buffer.byteLength(text),hash,createdAt:date()};(task.outputArtifacts??=[]).push(artifact);
    s.recent.push({kind:`${task.kind}_output_artifact`,turn:task.kind==="project_understanding"?task.project.turnCount:task.kind==="jd_match"?1:task.turn,artifact,...providerFields});event(task,"decision",`Complete oversized output preserved as ${outputId}; no clipped success or automatic retry.`);
  }
  async readOutput(id:string,outputId:string){return this.atomic(async()=>{
    const task=(await this.loadAny(id)).task;
    if(isCareerTask(task)||task.kind==="growth_practice"||!/^out_[a-f0-9]{32}$/.test(outputId)||!task.outputArtifacts?.some(item=>item.id===outputId))fail("task_output_not_found",404);
    const artifact=task.outputArtifacts!.find(item=>item.id===outputId)!;
    const file=path.join(this.opts.directory,"outputs",id,`${outputId}.txt`),stat=await fs.lstat(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size!==artifact.bytes||process.platform!=="win32"&&(stat.mode&0o077)!==0)fail("unsafe_task_output",503);
    const text=await fs.readFile(file,"utf8");if(digest(text)!==artifact.hash)fail("task_output_changed",409);return {artifact,text};
  });}
  private executeOcr(id:string,a:Active){
    return runJdOcr({...this.boundedExecution(id,a,"jd_ocr"),readImages:async task=>{
      const images:import("./model-protocol.js").TaskImage[]=[];
      for(const image of task.request.images)images.push(await this.images.read(id,image));
      await this.assertAccess(a.access);return images;
    }});
  }
  private executeStudioAnalysis(id:string,a:Active){
    return runStudioAnalysis({...this.boundedExecution(id,a,"studio_analysis"),validate:task=>this.validateStudio(task,a.access)});
  }
  private executeStudioCommittee(id:string,a:Active){
    return runStudioCommittee({
      ...this.executionContext(id,a,"studio_committee",committeeStore),
      broker:this.broker,validate:task=>this.validateCommittee(task,a.access),
      planRequired:(s,minimum,withExploration)=>this.planRequiredDecision(s,"studio_committee",minimum,withExploration),
      archiveReturned:receipt=>this.atomic(async()=>{
        const s=committeeStore(await this.loadAny(id)),current=!receipt.rejected&&this.lifecycle.owns(s,a)&&!receipt.signal.aborted;
        if(receipt.output.length>126000)await this.preserveOverflowOutput(s,receipt.output,a.token,receipt.providerFields);
        else s.recent.push({kind:"studio_committee_output",key:receipt.key,output:receipt.output,finishReason:receipt.finishReason,runGeneration:a.token,late:!current,observedWallMs:receipt.observedWallMs,...receipt.providerFields});
        if(current&&receipt.incomplete)s.task.partialOutput={text:receipt.output,finishReason:receipt.finishReason};
        await this.save(s,!current);
      }),
    });
  }
  private executeIntake(id:string,a:Active){return runJdIntake(this.boundedExecution(id,a,"jd_intake"));}
  private executeInventory(id:string,a:Active){
    return executeInventoryTask({
      checkedAny:fn=>this.checkedAny(id,a,fn),
      reserveModel:s=>this.reserve(s,"model"),
      preserveOverflow:(s,output)=>this.preserveOverflowOutput(s,output),
      invokeReasoner:promptText=>a.runtime.reasoner(promptText,a.controller.signal,"career_inventory"),
    });
  }
  private executeCoach(id:string,a:Active){return runCoachGuidance(this.boundedExecution(id,a,"career_coach"));}
  private boundedExecution<K extends BoundedModelTask["kind"]>(id:string,a:Active,kind:K):BoundedModelHost<Extract<BoundedModelTask,{kind:K}>>{
    type Task=Extract<BoundedModelTask,{kind:K}>;
    const cast=(s:AnyStore):Store<Task>=>{
      if(s.task.kind!==kind)fail("task_kind_not_supported_by_operation",422);
      return s as Store<Task>;
    };
    const exec=this.executionContext(id,a,kind,cast);
    return {checkpoint:exec.checkpoint,admitModel:exec.admitModel,
      preserveOverflow:(s,output)=>this.preserveOverflowOutput(s,output),
    };
  }
  private executionContext<T extends AgentTask>(id:string,a:Active,phase:"jd_match"|"mock_interview"|"studio_committee"|BoundedModelTask["kind"],cast:(s:AnyStore)=>Store<T>):TaskExecutionContext<T>{
    return bindTaskExecution<T>({
      signal:a.controller.signal,phase,
      checkpoint:async fn=>cast(await this.checkedAny(id,a,raw=>fn(cast(raw)))),
      reserve:(s,kind)=>this.reserve(s,kind),reasoner:(...args)=>a.runtime.reasoner(...args),
    });
  }
  private pagedExecution<T extends JdMatchTask|MockInterviewTask>(id:string,a:Active,kind:T["kind"],cast:(s:AnyStore)=>Store<T>):PagedDecisionHost<T>{
    const exec=this.executionContext(id,a,kind,cast);
    return {checkpoint:exec.checkpoint,admitModel:exec.admitModel,
      planDecision:s=>this.planPagedDecision(s,kind),
      admitPage:async(request,detail)=>{
        const planned:{admission:PageAdmission}={admission:"stop"};
        await exec.checkpoint(async s=>{planned.admission=await this.planPagedRead(s,kind,request);if(planned.admission==="read")event(s.task,"tool_call",detail);});
        return planned.admission;
      },
      preserveOverflow:(s,output,providerFields)=>this.preserveOverflowOutput(s,output,a.token,providerFields),
    };
  }
  private executeInterview(id:string,a:Active){return runMockInterview(this.pagedExecution(id,a,"mock_interview",interviewStore));}
  private executeJdMatch(id:string,a:Active){return runJdMatch(this.pagedExecution(id,a,"jd_match",jdStore));}
  private executeConversation(id:string,a:Active){
    return executeConversationTask(id,{
      signal:a.controller.signal,
      broker:this.broker,
      loadAny:pid=>this.loadAny(pid),
      checkRoot:ps=>this.checkRoot(ps),
      checkedAny:fn=>this.checkedAny(id,a,fn),
      reserve:(s,kind)=>this.reserve(s,kind),
      requireTools:async(s,toolCalls)=>{
        const available=await this.effectiveAvailable(s);
        if(available.toolCalls<toolCalls)fail(this.decisionBudgetCode(available,"tool",{modelCalls:0,toolCalls}));
      },
      checkEgress:a.runtime.checkEgress?async(grants,sig)=>{const consents=await this.consentsForTask(id);return a.runtime.checkEgress!(bindGrantsForTaskEgress(id,grants,consents),sig);}:undefined,
      preserveOverflow:(s,output,runGeneration,providerFields)=>this.preserveOverflowOutput(s,output,runGeneration,providerFields),
      reasoner:(...args)=>a.runtime.reasoner(...args),
    });
  }
  private executeProject(id:string,a:Active){
    return executeProjectTask({
      token:a.token,
      signal:a.controller.signal,
      broker:this.broker,
      projectContextBudget:a.runtime.projectContextBudget,
      checkedProject:async fn=>projectStore(await this.checkedAny(id,a,s=>fn(projectStore(s)))),
      effectiveAvailable:s=>this.effectiveAvailable(s),
      holdAccountResources:(s,slots)=>this.holdAccountResources(s,slots),
      reserve:(s,kind)=>this.reserve(s,kind),
      checkEgress:a.runtime.checkEgress?async(grants,sig)=>{const consents=await this.consentsForTask(id);return a.runtime.checkEgress!(bindGrantsForTaskEgress(id,grants,consents),sig);}:undefined,
      preserveOverflow:(s,output,runGeneration,providerFields)=>this.preserveOverflowOutput(s,output,runGeneration,providerFields),
      reasoner:(...args)=>a.runtime.reasoner(...args),
    });
  }
  private toolFile(versionId:string){if(!/^tool_[a-f0-9]{32}$/.test(versionId))fail("invalid_tool_version",422);return path.join(this.opts.directory,"tool-library",`${versionId}.json`);}
  private async toolRecord(versionId:string){
    const raw=await readPrivateJson(this.toolFile(versionId));if(!raw)return undefined;
    const record=raw as {artifact:CareerToolArtifact;status:"installed"|"revoked";sourceTaskId:string;approvedAt:string};
    const artifact=parseArtifact(record.artifact);if(artifact.versionId!==versionId||!["installed","revoked"].includes(record.status))fail("invalid_tool_artifact",503);
    return {...record,artifact};
  }
  /** Trusted planning snapshot under the current task lease. Only read exact
   * granted/local IDs, never the account library or another task's artifacts. */
  private async capabilityDiscovery(s:Store,pendingModelDispatch=false,pendingToolReservation=false):Promise<ScopedCapabilityDiscovery>{
    const versions=await resolveScopedCapabilityVersions(s.task,id=>this.toolRecord(id));
    const {modelCalls,toolCalls,activeMs,account}=await this.effectiveAvailable(s);
    // The root is already charged before prompt assembly; the owner model
    // meter reserves at actual dispatch. Don't advertise its pending slot as
    // additional ability to build. This is still a snapshot, not a reservation.
    const accountAfterPending=account?.remainingCalls==null?Infinity:Math.max(0,account.remainingCalls-(pendingModelDispatch?1:0));
    return assessScopedCapability(s.task,versions,{modelCalls:Math.min(modelCalls,accountAfterPending),toolCalls:Math.max(0,toolCalls-(pendingToolReservation?1:0)),activeMs});
  }
  private async authorizedToolArtifact(s:Store,versionId:string){
    const local=s.task.tools?.find(t=>t.versionId===versionId),granted=s.task.toolPolicy?.installedVersionIds.includes(versionId);
    if(!local&&!granted)fail("tool_not_granted",403);
    const installed=await this.toolRecord(versionId);if(installed?.status==="revoked")fail("tool_version_revoked",403);
    if(granted&&installed?.status!=="installed")fail("tool_not_granted",403);
    const artifact=parseArtifact(granted?installed!.artifact:local);
    if(artifact.versionId!==versionId)fail("invalid_tool_artifact",503);
    return artifact;
  }
  async listInstalledTools(){return this.atomic(async()=>{
    const directory=path.join(this.opts.directory,"tool-library");const names=await fs.readdir(directory).catch((e:NodeJS.ErrnoException)=>{if(e.code==="ENOENT")return [];throw e;});
    const result:CareerToolArtifact[]=[];for(const file of names.filter(n=>/^tool_[a-f0-9]{32}\.json$/.test(n))){const record=await this.toolRecord(file.slice(0,-5));if(record?.status==="installed")result.push(record.artifact);}return result;
  });}
  async installTool(id:string,revision:number,versionId:string,sourceHash:string,access:CareerTaskAccess){
    return this.change(id,async s=>{checkRevision(s,revision);if(!["awaiting_review","paused","completed"].includes(s.task.status))fail("tool_review_required");
      const artifact=s.task.tools?.find(t=>t.versionId===versionId&&t.sourceHash===sourceHash);if(!artifact)fail("tool_artifact_changed");parseArtifact(artifact!);
      await this.assertAccess(access);await privateDirectory(path.dirname(this.toolFile(versionId)));
      await writePrivateJson(this.toolFile(versionId),{artifact,status:"installed",sourceTaskId:id,approvedAt:date()});
      event(s.task,"decision",`User separately installed ${versionId} (${sourceHash}). New tasks still require an explicit version grant.`);
    },access);
  }
  async revokeTool(versionId:string,sourceHash:string,access:CareerTaskAccess){
    await this.atomic(async()=>{await this.assertAccess(access);const record=await this.toolRecord(versionId);if(!record||record.artifact.sourceHash!==sourceHash)fail("tool_artifact_changed");
      await this.assertAccess(access);await writePrivateJson(this.toolFile(versionId),{...record,status:"revoked"});});
    for(const [id,a] of this.lifecycle.entries()){const task=await this.readTask(id);if(isCareerTask(task)&&(task.toolPolicy?.installedVersionIds.includes(versionId)||task.tools?.some(t=>t.versionId===versionId)))await this.lifecycle.stop(id,a,"paused","tool_version_revoked");}
  }
  private execute(id:string,a:Active,recheck:boolean){
    return executeCareerTailorTask({
      token:a.token,
      signal:a.controller.signal,
      broker:this.broker,
      semanticVerifier:this.opts.semanticVerifier,
      loadTask:()=>this.atomic(()=>this.load(id)),
      checked:fn=>this.checked(id,a,fn),
      archivePrivate:(fn,rejected,mode)=>this.atomic(async()=>{
        const stored=await this.load(id),current=!rejected&&this.lifecycle.owns(stored,a);
        await fn(stored,current);
        await this.save(stored,mode==="always_private"?true:!current);
      }),
      effectiveAvailable:s=>this.effectiveAvailable(s),
      holdDecisionResources:(s,slots)=>this.holdDecisionResources(s,slots),
      reserve:(s,kind)=>this.reserve(s,kind),
      checkEgress:a.runtime.checkEgress?async(grants,sig)=>{const consents=await this.consentsForTask(id);return a.runtime.checkEgress!(bindGrantsForTaskEgress(id,grants,consents),sig);}:undefined,
      capabilityDiscovery:(s,pendingModel,pendingTool)=>this.capabilityDiscovery(s,pendingModel,pendingTool),
      toolRecord:versionId=>this.toolRecord(versionId),
      authorizedToolArtifact:(s,versionId)=>this.authorizedToolArtifact(s,versionId),
      reasoner:(...args)=>a.runtime.reasoner(...args),
    },recheck);
  }
  async stop(id:string,revision:number,revoke=false,access?:CareerTaskAccess){
    return this.atomic(async()=>{
      await this.assertAccess(access);const s=await this.loadAny(id),a=this.lifecycle.get(id),t=s.task;
      if(t.revision!==revision&&!(a&&revision>=a.startRevision&&revision<=t.revision))fail("task_revision_conflict");
      if(!stoppable.includes(t.status))fail("task_already_terminal");
      if(!revoke&&t.status!=="running"&&t.status!=="ready")fail("task_not_running");
      const state=await this.rootState(s),descendants=[...state.members.values()].filter(member=>{
        if(member.task.status!=="running"||!this.lifecycle.has(member.task.id))return false;
        let parentId=member.task.parentTaskId;while(parentId){if(parentId===id)return true;parentId=state.members.get(parentId)?.task.parentTaskId;}return false;
      });
      await this.assertAccess(access);
      const status=revoke?"revoked":"paused",reason=revoke?"root_task_revoked":"root_task_paused";
      await this.lifecycle.commitStops([{store:s,reason:status,change:()=>{
        if(revoke)s.grants.forEach(g=>{g.revokedAt=date();});hold(s,status);
        event(t,"stopped",revoke?"Material scope and pending decisions revoked.":"Paused by user; no result from the previous decision will be adopted.");
      }},...descendants.map(member=>({store:member,reason,change:()=>{hold(member,status,reason);event(member.task,"stopped",reason);}}))]);
      if(revoke&&this.broker instanceof CompositeEvidenceBroker){
        for(const g of s.grants)if(isRemoteGrant(g))await (this.broker as CompositeEvidenceBroker).revokeGrantResources(g.id,{purgeExcerpts:false});
      }
      this.lifecycle.arm(await this.rootState(s));return this.view(s);
    });
  }
  async pauseGroup(id:string,revision:number,access?:CareerTaskAccess){return this.atomic(async()=>{
    await this.assertAccess(access);const current=await this.loadAny(id);checkRevision(current,revision);
    const {root,members}=await this.rootState(current);if(root.task.id!==id)fail("root_task_required");
    await this.assertAccess(access);
    await this.lifecycle.commitStops([...members.values()].filter(member=>member.task.status==="running"&&this.lifecycle.has(member.task.id)).map(member=>({store:member,reason:"root_task_paused",change:()=>{
      member.runGeneration++;hold(member,"paused");event(member.task,"stopped","User explicitly stopped the workspace group; cumulative usage and complete history retained.");
    }})));
    // A completed/confirmed or waiting root need not lose its receipt merely
    // because a different running descendant was explicitly stopped.
    return this.view(await this.loadAny(id));
  });}
  async budget(id:string,revision:number,budget:CareerTaskBudget,access?:CareerTaskAccess){const next=CareerTaskBudgetSchema.parse(budget);
    return this.changeAny(id,async s=>{checkRevision(s,revision);const {root,members,ledger}=await this.rootState(s);
      if(root.task.id!==id)fail("adjust_root_budget_only");
      if(s.task.status==="revoked"||[...members.keys()].some(memberId=>this.lifecycle.has(memberId)))fail("pause_before_adjusting_budget");
      for(const [key,used] of [["maxModelCalls","modelCalls"],["maxToolCalls","toolCalls"],["maxActiveMs","activeMs"]] as const)
        if(next[key]<ledger.usage[used])fail("budget_below_usage");
      s.task.budget=next;
      if(s.task.kind==="project_understanding"&&s.task.project.confirmation){delete s.task.project.confirmation;stage(s.task,"awaiting_review");}
      event(s.task,"budget","User explicitly set root-wide ceilings. All descendant usage retained; no child receives a fresh budget. A changed project revision requires fresh human confirmation.");},access);}
  async receipt(id:string,input:z.infer<typeof CareerTaskReceiptSchema>,access?:CareerTaskAccess){const data=CareerTaskReceiptSchema.parse(input);
    return this.change(id,s=>{const t=s.task;
      if(t.receipt&&t.receipt.draftHash===data.draftHash&&t.receipt.versionId===data.versionId&&t.receipt.receiptId===data.receiptId&&JSON.stringify(t.receipt.approvedPatchIds)===JSON.stringify(data.approvedPatchIds))return false;
      checkRevision(s,data.expectedRevision);if(t.status!=="awaiting_review"||t.draft?.hash!==data.draftHash)fail("draft_changed");
      if(new Set(data.approvedPatchIds).size!==data.approvedPatchIds.length||!data.approvedPatchIds.every(id=>t.draft!.patches.some(p=>p.id===id)))fail("approved_patch_invalid");
      // The browser gates adoption before its business write; the Host records
      // which flagged items were acknowledged, and refuses acknowledgements
      // that do not belong to this draft's flagged and approved items.
      const acknowledged=data.acknowledgedSemanticPatchIds??[],flaggedIds=t.draft!.semanticReview?.flaggedPatchIds??[];
      if(new Set(acknowledged).size!==acknowledged.length||!acknowledged.every(id=>data.approvedPatchIds.includes(id)&&flaggedIds.includes(id)))fail("semantic_acknowledgement_invalid",422);
      const missing=unacknowledgedSemanticPatchIds(t.draft!.semanticReview,data.approvedPatchIds,acknowledged);
      t.receipt={versionId:data.versionId,...(data.receiptId?{receiptId:data.receiptId}:{}),draftHash:data.draftHash,approvedPatchIds:data.approvedPatchIds,...(acknowledged.length?{acknowledgedSemanticPatchIds:acknowledged}:{}),at:date()};stage(t,"completed");
      event(t,"receipt",`Browser reports approved version saved; not independent platform verification.${acknowledged.length?` ${acknowledged.length} semantically flagged item(s) acknowledged by the person.`:""}${missing.length?` ${missing.length} flagged item(s) reported without acknowledgement.`:""}`);},access);}
  async fact(id:string,revision:number,text:string,refs:string[],access?:CareerTaskAccess){
    return this.change(id,s=>{checkRevision(s,revision);if(["revoked","running"].includes(s.task.status))fail("task_fact_unavailable");
      const cited=requireEvidence(s.task,refs);if(!text.trim()||text.length>4000||!cited.length||!cited.some(e=>e.kind==="user_statement"&&e.excerpt.includes(text.trim())))fail("personal_statement_quote_required",422);
      const factId=`fact_${digest([id,text,refs]).slice(0,24)}`;if(s.task.facts.some(f=>f.id===factId))return false;
      s.task.facts.push({id:factId,text:text.trim(),evidenceIds:refs,status:"proposed"});event(s.task,"fact","Separate user-statement fact proposal; no shared record changed.");},access);}
  async decideFact(id:string,revision:number,factId:string,approve:boolean,access?:CareerTaskAccess){
    return this.change(id,s=>{checkRevision(s,revision);if(s.task.status==="revoked")fail("task_revoked");const f=s.task.facts.find(v=>v.id===factId);if(!f||f.status!=="proposed")fail("fact_not_pending");f!.status=approve?"approved":"rejected";event(s.task,"fact",approve?"User confirmed this separate statement (not independent verification).":"User rejected the separate fact proposal.");},access);}
}
