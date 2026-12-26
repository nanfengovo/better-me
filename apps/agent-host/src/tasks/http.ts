import { ProgramUiEventRequestSchema, ProgramUiPreviewIdentitySchema, OfflineHtmlPreviewReadKeySchema } from "@better-me/agent-contracts";
import { isExplicitSourceFreeReply,isSourceFreeReplyCandidate } from "../kernel/presentation-coverage.js";
import { runProgramUiEvent } from "../capabilities/program-ui.js";
import type http from "node:http";
import { z } from "zod";
import { DocumentSchema } from "@better-me/core/document";
import { CareerTaskBudgetSchema, AgentTaskCreateSchema, CareerTaskMutationSchema, CareerTaskReceiptSchema, CareerTaskReviewCheckSchema, JdMatchReviewSchema, JdOcrUploadSchema, RecordProjectFactSchema, RemoteGrantRequestSchema, isCareerTask, agentTaskSourceFingerprint, canBindPreparedProject, PROJECT_PREPARATION_RUNTIME, type AgentTask, type AgentTaskCreate } from "@better-me/agent-contracts";
import { A2UI_CAPABILITIES, A2uiSubmissionSchema, AgentTaskReplaySchema, StudioCommitteeWordingCheckSchema } from "@better-me/agent-contracts";
import { RemoteSourceError } from "../sources/errors.js";
import { parseAgUiContinuation, runSchema, verifyAgUiContinuation } from "./ag-ui-continuation.js";
import type { NativeLease } from "../native-tools/service.js";
import type { UnderstandingRuntime } from "../understanding/http.js";
import { CareerTaskError, CareerTaskService, type CareerTaskRuntime } from "./service.js";
import type { TaskExecutionStreamHub } from "./execution-stream.js";
import { attachAgUiTaskStream } from "./ag-ui-stream.js";
import type { createA2aDelegationHandler } from "./a2a-delegation.js";
import { answerA2uiFunctions } from "../kernel/a2ui-session.js";
import { handleA2a } from "./a2a.js";
import { readableTaskKinds } from "../kernel/task-definitions.js";
import { taskTools } from "../kernel/tools.js";
import { isLocalEmployerRequest, type EmployerConnection, type EmployerSurface } from "./employer-connection.js";
import { DraftFeedback, CareerTaskForkSchema, CorrectionMemoryCommand, ProjectMemoryCommand, MemoryPreferencesCommand, MemoryReviewCommand, MemorySkillCommand,
  TaskMemoryScope, TaskRootScopeKeySchema, TaskScopeAssociationRequestSchema } from "@better-me/agent-contracts";

type Dependencies={ownerId:string;service:CareerTaskService;readBody:(req:http.IncomingMessage)=>Promise<unknown>;
  employerSurface?:EmployerSurface; employerOpenAI?:EmployerConnection;
  sendJson:(res:http.ServerResponse,status:number,value:unknown)=>void;
  executionStreams?:TaskExecutionStreamHub;
  offlineHtmlAuthorDevEnabled?:boolean;
  serverOrigin?:()=>string;
  a2aPeerTool?: ReturnType<typeof createA2aDelegationHandler>;
  a2aDelegations?: () => Pick<import("../career-studio/storage.js").StudioArtifactStore, "get" | "put">;
  getOwnerStreams?:()=>Set<http.ServerResponse>;
  resolveReasoner:(runtime:UnderstandingRuntime,lease:NativeLease,task:AgentTask,cancel:()=>Promise<void>)=>Promise<CareerTaskRuntime>};
// Reserve before reading the task or accepting a continuation. Both SSE
// endpoints share the owner's capacity. Disconnecting releases only the slot.
async function openTaskStream<T>(
  res: http.ServerResponse,
  streams: Set<http.ServerResponse> | undefined,
  prepare: () => Promise<T>,
  attach: (prepared: T) => void,
) {
  if (res.destroyed || res.writableEnded) return;
  if (streams && streams.size >= 16) throw new CareerTaskError("execution_stream_limit", 429);
  let disconnected = false;
  const disconnect = () => { disconnected = true; streams?.delete(res); };
  streams?.add(res);
  res.once("close", disconnect);
  res.once("finish", disconnect);
  let prepared: T;
  try {
    prepared = await prepare();
  } catch (error) {
    if (disconnected || res.destroyed || res.writableEnded) return;
    throw error;
  } finally {
    streams?.delete(res);
    res.off("close", disconnect);
    res.off("finish", disconnect);
  }
  // Synchronous handoff. Only a live, nonterminal observer retains a slot.
  if (!disconnected && !res.destroyed && !res.writableEnded) attach(prepared);
}

const kindSchema = z.enum(readableTaskKinds);
const roots=["/api/v1/agent/tasks","/api/v1/agent/career-tasks"];
/** Authentication, host/origin checks and owner selection must already have happened in the host. Never bind a task's abort signal to this observer's connection. */
let activeProgramUiEvents=0;
const ProgramSurfaceRequestSchema=ProgramUiEventRequestSchema.safeExtend({replyId:z.string().min(1).max(128),blockIndex:z.number().int().min(0).max(5)}).strict();
export function createCareerTaskHandler(deps:Dependencies){
  const activeProgramTasks=new Set<string>();
  return async(req:http.IncomingMessage,res:http.ServerResponse,pathname:string,lease:NativeLease):Promise<boolean>=>{
    const root=roots.find(root=>pathname===root||pathname.startsWith(`${root}/`));if(!root)return false;
    res.setHeader("Cache-Control","no-store");const {service}=deps;
    const valid=async()=>{if(!await lease.valid())throw new CareerTaskError("interaction_lease_invalid",403);};
    async function dispatchTurn(id: string, op: "start" | "resume" | "answer", command: z.output<typeof runSchema>, resume?: ReturnType<typeof parseAgUiContinuation>["resume"], automaticRecovery = false) {
      const { runtime, ...input } = command;
      if (runtime.kind === "model" && runtime.modelSettings.employerConnection &&
          (!deps.employerOpenAI || !isLocalEmployerRequest(req, deps.employerSurface)))
        throw new CareerTaskError("employer_connection_unavailable", 403);
      const current = await service.readTask(id);
      if (resume) verifyAgUiContinuation(current, resume);
      if(current.kind==="project_understanding"&&input.projectTurn){const replay=await service.replayProjectTurn(id,input.projectTurn,lease);if (replay) return replay;}
      if(current.revision!==input.expectedRevision)throw new CareerTaskError("task_revision_conflict");
      if(agentTaskSourceFingerprint(current)!==input.sourceFingerprint)throw new CareerTaskError("source_changed_new_comparison_required");
      const bindPrepared=op==="start"&&current.kind==="project_understanding"&&canBindPreparedProject(current);
      if(input.runtimeBinding.id===PROJECT_PREPARATION_RUNTIME.id||!bindPrepared&&JSON.stringify(current.runtimeBinding)!==JSON.stringify(input.runtimeBinding))throw new CareerTaskError("runtime_binding_changed");
      // Resolve the explicitly consented destination. The kernel atomically
      // rechecks revision and persists the first execution binding on acceptance.
      let admissionTask:AgentTask=bindPrepared&&current.kind==="project_understanding"?{...current,runtimeBinding:input.runtimeBinding}:current;
      if(runtime.kind==="native-local"){
        // Never turn a redacted historical projection into a source-free grant.
        // Only append the exact new user message; retain all prior metadata and
        // reject any context update introducing material or recovery/tool work.
        if(current.kind!=="free_chat"||automaticRecovery||op==="resume"||input.projectTurn||input.answer||
          input.contextUpdate!==undefined&&input.contextUpdate!==null&&Object.values(input.contextUpdate).some(value=>value!==undefined&&value!==null&&(Array.isArray(value)?value.length>0:typeof value==="object"?Object.keys(value).length>0:true)))
          throw new CareerTaskError("native_local_source_free_only",422);
        const message=input.message;
        const priorMatch=message?current.conversation.messages.find(item=>item.id===message.id):undefined;
        if(message&&priorMatch&&JSON.stringify(priorMatch)!==JSON.stringify(message))throw new CareerTaskError("native_local_source_free_only",422);
        const projected={...current,conversation:{...current.conversation,messages:message&&!priorMatch?[...current.conversation.messages,message]:current.conversation.messages}};
        if(!isSourceFreeReplyCandidate(projected))throw new CareerTaskError("native_local_source_free_only",422);
        admissionTask=projected;
      }
      const selected=await deps.resolveReasoner(runtime,lease,admissionTask,()=>service.cancelActive(id,input.expectedRevision+1));
      if (automaticRecovery) return service.run(id, "resume", input, selected, lease, true);
      return service.dispatch(id,{kind:op,input,runtime:selected},input.expectedRevision,lease);
    }

    try{
      await valid();
      if (root === roots[0] && req.method === "POST" && pathname === root + "/employer-openai") {
        const connection = deps.employerOpenAI && isLocalEmployerRequest(req, deps.employerSurface)
          ? await deps.employerOpenAI.describe(lease.session) : null;
        await valid();
        deps.sendJson(res, 200, { ownerId: deps.ownerId, connection });
        return true;
      }
      if (root === roots[0] && req.method === "GET" && pathname === root + "/a2ui/capabilities") {
        deps.sendJson(res, 200, { "1.0": { ...A2UI_CAPABILITIES["1.0"], acceptsInlineCatalogs: false } });
        return true;
      }
      // Separate developer-only static preview: only original local Vite
      // requests stamped before origin normalization. The stamp itself is NOT
      // authentication; require exact current owner/session/running task.
      const htmlSurface=/^\/(ct_[a-f0-9]{32})\/offline-html-preview$/.exec(pathname.slice(root.length));
      if(root===roots[0]&&htmlSurface&&req.method==="GET"){
        const unavailable=()=>new CareerTaskError("offline_html_preview_unavailable",404);
        if(deps.offlineHtmlAuthorDevEnabled!==true||req.headers["x-betterme-local-offline-html"]!=="dev"||
          !["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket?.remoteAddress??"")||
          !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/u.test(req.headers.origin??"")||
          Object.keys(req.headers).some(k=>/^(?:forwarded|x-forwarded-.+|x-real-ip)$/iu.test(k)))throw unavailable();
        const query=new URL(req.url!,"http://localhost").searchParams,entries=[...query.entries()];
        if(new Set(entries.map(([key])=>key)).size!==entries.length||query.has("taskId")||
          !/^\d+$/u.test(query.get("turn")??"")||!/^\d+$/u.test(query.get("revision")??""))
          throw new CareerTaskError("offline_html_preview_binding_mismatch",400);
        const key=OfflineHtmlPreviewReadKeySchema.parse({...Object.fromEntries(entries),taskId:htmlSurface[1],
          turn:Number(query.get("turn")),revision:Number(query.get("revision"))});
        const matches=(task:AgentTask)=>task.kind==="free_chat"&&task.status==="running"&&task.ownerId===deps.ownerId&&
          task.turn===key.turn&&task.revision===key.revision&&Boolean(task.rootScopeKey)&&isExplicitSourceFreeReply(task);
        const task=await service.readTask(key.taskId);await valid();
        if(!matches(task))throw unavailable();
        const first=await deps.executionStreams?.readOfflineHtmlPreview(key,lease.session);await valid();
        if(!first||first.authority.ownerId!==deps.ownerId||first.authority.scopeKey!==task.rootScopeKey)throw unavailable();
        const current=await service.readTask(key.taskId);await valid();
        if(!matches(current)||current.rootScopeKey!==task.rootScopeKey)throw unavailable();
        const {attemptId,artifactId,codeHash,previewHash}=first.authority;
        const exact=await deps.executionStreams?.readOfflineHtmlPreview({...key,attemptId,artifactId,codeHash,previewHash},lease.session);
        await valid();
        if(!exact||exact.authority.ownerId!==deps.ownerId||exact.authority.scopeKey!==task.rootScopeKey||
          exact.authority.previewHash!==previewHash||exact.authority.codeHash!==codeHash)throw unavailable();
        // The request lease await above can overlap retry, completion or TTL.
        // Recheck the exact attempt synchronously and bypass async compression:
        // no deferred encoder may publish a previously revoked projection.
        const live=deps.executionStreams?.snapshotOfflineHtmlPreview({...key,attemptId,artifactId,codeHash,previewHash},lease.session);
        if(!live||live.authority.ownerId!==deps.ownerId||live.authority.scopeKey!==task.rootScopeKey)throw unavailable();
        if(!res.destroyed&&!res.writableEnded){
          const body=JSON.stringify(key.attemptId===undefined?{identity:live.authority}:live);
          res.writeHead(200,{"X-Content-Type-Options":"nosniff","Content-Type":"application/json; charset=utf-8","Content-Length":Buffer.byteLength(body)});
          res.end(body);
        }
        return true;
      }

      // Discover only the identity of a live verified preview, then fetch the
      // exact codeHash. Unlike committed actions this never executes code or
      // writes task state. The volatile entry is not restored from the journal.
      const previewSurface=/^\/(ct_[a-f0-9]{32})\/program-ui-preview$/.exec(pathname.slice(root.length));
      if(root===roots[0]&&previewSurface&&req.method==="GET"){
        const query=new URL(req.url!,"http://localhost").searchParams;
        const entries=[...query.entries()];
        if(new Set(entries.map(([key])=>key)).size!==entries.length||query.has("taskId"))
          throw new CareerTaskError("program_ui_preview_binding_mismatch",400);
        const key=ProgramUiPreviewIdentitySchema.partial({codeHash:true}).parse({
          ...Object.fromEntries(entries),taskId:previewSurface[1],turn:Number(query.get("turn")),blockIndex:query.has("blockIndex")?Number(query.get("blockIndex")):undefined,
        });
        const task=await service.readTask(key.taskId);
        await valid();
        if(task.kind!=="free_chat"||task.status!=="running"||task.turn!==key.turn)
          throw new CareerTaskError("program_ui_preview_unavailable",404);
        const first=deps.executionStreams?.readProgramPreview(key,lease.session);
        if(!first)throw new CareerTaskError("program_ui_preview_unavailable",404);
        const current=await service.readTask(key.taskId);
        await valid();
        if(current.revision!==task.revision||current.kind!=="free_chat"||current.status!=="running"||current.turn!==key.turn)
          throw new CareerTaskError("program_ui_preview_unavailable",404);
        const live=deps.executionStreams?.readProgramPreview({...key,codeHash:first.identity.codeHash},lease.session);
        if(!live)throw new CareerTaskError("program_ui_preview_unavailable",404);
        if(!res.destroyed&&!res.writableEnded)deps.sendJson(res,200,key.codeHash===undefined?{identity:live.identity}:live);
        return true;
      }
      // A program action is isolated, local-state computation. Neither request
      // code nor an uncommitted model reply can become executable authority.
      const programSurface=/^\/(ct_[a-f0-9]{32})\/program-ui$/.exec(pathname.slice(root.length));
      if(root===roots[0]&&programSurface&&req.method==="POST"){
        const id=programSurface[1]!;
        const parsed=ProgramSurfaceRequestSchema.parse(await deps.readBody(req));
        // High-frequency animation/drag frames are local-only; an explicit manual seek or drag is still one verified user action.
        if((parsed.event.type==="seek"&&parsed.event.origin==="playback")||(parsed.event.type==="drag"&&parsed.event.origin==="pointer"))throw new CareerTaskError("program_ui_event_rejected",422);
        const task=await service.readTask(id);await valid();
        const block=task.kind==="free_chat"&&task.status==="awaiting_answer"&&task.reply?.id===parsed.replyId?task.reply.blocks?.[parsed.blockIndex]:undefined;
        if(block?.kind!=="program"||!block.receipt.interactionChecked||block.artifact.artifactId!==parsed.artifactId||block.artifact.revision!==parsed.revision||block.artifact.codeHash!==parsed.codeHash)throw new CareerTaskError("program_ui_binding_mismatch",409);
        if(parsed.event.type==="seek"&&(!block.receipt.timelineChecked||block.receipt.timelineId!==parsed.event.target))throw new CareerTaskError("program_ui_event_rejected",422);
        if(parsed.event.type==="toggle"&&!block.receipt.toggleIds?.includes(parsed.event.target))throw new CareerTaskError("program_ui_event_rejected",422);
        if(parsed.event.type==="drag"&&(!block.receipt.dragChecked||block.receipt.dragSceneId!==parsed.event.target||block.receipt.dragShapeId!==parsed.event.shapeId))throw new CareerTaskError("program_ui_event_rejected",422);
        if(activeProgramTasks.has(id)||activeProgramUiEvents>=4)throw new CareerTaskError("program_ui_busy",429);
        activeProgramTasks.add(id);activeProgramUiEvents++;
        const controller=new AbortController();
        const disconnect=()=>controller.abort();res.once("close",disconnect);
        try{
          const result=await runProgramUiEvent(block.artifact,parsed.snapshot,parsed.event,parsed.env,{expectedSequence:parsed.expectedSequence,signal:controller.signal});
          await valid();
          const current=await service.readTask(id);
          await valid();
          if(current.revision!==task.revision||current.kind!=="free_chat"||current.reply?.id!==parsed.replyId||current.status!=="awaiting_answer")throw new CareerTaskError("program_ui_binding_mismatch",409);
          if(!res.destroyed&&!res.writableEnded)deps.sendJson(res,200,{snapshot:result});
        }catch(error){
          if(res.destroyed||controller.signal.aborted)return true;
          if(error instanceof CareerTaskError)throw error;
          throw new CareerTaskError("program_ui_event_rejected",422);
        }finally{res.removeListener("close",disconnect);activeProgramTasks.delete(id);activeProgramUiEvents--;}
        return true;
      }
      // The progress stream is safe to observe without receiving any form
      // values. The actual envelopes require an owner lease and an exact turn.
      const surface = /^\/(ct_[a-f0-9]{32})\/a2ui$/.exec(pathname.slice(root.length));
      if (root === roots[0] && surface && req.method === "POST") {
        const input = A2uiSubmissionSchema.parse(await deps.readBody(req));
        const task = await service.readTask(surface[1]!);
        await valid();
        if (task.kind !== "free_chat" || task.status !== "awaiting_answer" || !task.reply ||
            input.replyId !== task.reply.id) throw new CareerTaskError("task_revision_conflict", 409);
        deps.sendJson(res, 200, answerA2uiFunctions(task, input));
        return true;
      }
      if (root === roots[0] && surface && req.method === "GET") {
        const query = new URL(req.url!, "http://localhost").searchParams;
        const task = await service.readTask(surface[1]!);
        await valid();
        if (task.kind !== "free_chat" || task.status !== "awaiting_answer" || !task.reply ||
          query.get("replyId") !== task.reply.id || query.get("revision") !== String(task.revision)) {
          throw new CareerTaskError("task_revision_conflict", 409);
        }
        const card = task.reply.actions?.find(action => action.type === "a2ui");
        if (!card) throw new CareerTaskError("a2ui_surface_missing", 404);
        res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
        res.setHeader("X-Content-Type-Options", "nosniff");
        for (const envelope of card.messages) res.write(JSON.stringify(envelope) + "\n");
        res.end();
        return true;
      }
      if (root === roots[0] && pathname.startsWith(`${root}/a2a/`) &&
          await deps.a2aPeerTool?.(req, res, pathname.slice(`${root}/a2a`.length), valid)) return true;
      if (root === roots[0] && pathname.startsWith(`${root}/a2a`) && await handleA2a(req, res, pathname, root, deps, valid)) return true;
      if (root === roots[0] && pathname === `${root}/draft-feedback` && req.method === "POST") {
        const task = await service.draftFeedback(DraftFeedback.parse(await deps.readBody(req)), lease);
        await valid(); deps.sendJson(res, 200, { task }); return true;
      }
      if (root === roots[0] && pathname === `${root}/correction-memory`) {
        if (req.method === "GET") {
          const query = new URL(req.url ?? "", "http://localhost").searchParams;
          const scope = query.size ? TaskMemoryScope.parse(Object.fromEntries(query)) : undefined;
          const items = await service.listCorrectionMemories(scope, lease);
          await valid(); deps.sendJson(res, 200, { ownerId: deps.ownerId, items }); return true;
        }
        if (req.method !== "POST") throw new CareerTaskError("method_not_allowed", 405);
        const item = await service.changeCorrectionMemory(CorrectionMemoryCommand.parse(await deps.readBody(req)), lease);
        await valid(); deps.sendJson(res, 200, { ownerId: deps.ownerId, item }); return true;
      }
      if (root === roots[0] && pathname === `${root}/project-memory`) {
        if (req.method !== "GET" && req.method !== "POST") throw new CareerTaskError("method_not_allowed", 405);
        const input = req.method === "POST" ? ProjectMemoryCommand.parse(await deps.readBody(req)) : undefined;
        const items = await service.projectMemory(input, lease);
        await valid(); deps.sendJson(res, 200, { ownerId: deps.ownerId, items }); return true;
      }
      if (root === roots[0] && pathname === `${root}/memory-preferences` && req.method === "POST") {
        const preferences = await service.memoryPreferences(MemoryPreferencesCommand.parse(await deps.readBody(req)), lease);
        await valid(); deps.sendJson(res, 200, { ownerId: deps.ownerId, preferences }); return true;
      }
      if (root === roots[0] && pathname === `${root}/memory-review` && req.method === "POST") {
        const review = await service.memoryReview(MemoryReviewCommand.parse(await deps.readBody(req)), lease);
        await valid(); deps.sendJson(res, 200, { ownerId: deps.ownerId, review }); return true;
      }
      if (root === roots[0] && pathname === `${root}/memory-skill` && (req.method === "GET" || req.method === "POST")) {
        const input = req.method === "POST" ? MemorySkillCommand.parse(await deps.readBody(req)) : undefined;
        const items = await service.memorySkill(input, lease);
        await valid(); deps.sendJson(res, 200, { ownerId: deps.ownerId, items }); return true;
      }
      if(pathname===`${root}/workspace-binding`&&root==="/api/v1/agent/tasks"&&req.method==="GET"){
        const scope=TaskRootScopeKeySchema.parse(new URL(req.url??"","http://localhost").searchParams.get("rootScopeKey"));
        const result=await service.workspaceBinding(scope,lease);await valid();deps.sendJson(res,200,result);return true;
      }
      if(pathname===`${root}/legacy-scopes`&&root==="/api/v1/agent/tasks"&&req.method==="GET"){
        const scope=TaskRootScopeKeySchema.parse(new URL(req.url??"","http://localhost").searchParams.get("rootScopeKey"));
        const preview=await service.previewLegacyScopes(scope,lease);await valid();deps.sendJson(res,200,preview);return true;
      }
      if (pathname === `${root}/history/revoke` && req.method === "POST") {
        const command = z.object({ workspaceKey: z.string().min(1).max(300), historyId: z.string().min(1).max(300), consent: z.literal(true) }).strict().parse(await deps.readBody(req));
        await service.revokeCareerHistory(command.workspaceKey, command.historyId, lease);
        await valid(); deps.sendJson(res, 200, { revoked: true }); return true;
      }
      const association=/^\/(ct_[a-f0-9]{32})\/associate-scope$/.exec(pathname.slice(root.length));
      if(association&&root==="/api/v1/agent/tasks"&&req.method==="POST"){
        const input=TaskScopeAssociationRequestSchema.parse(await deps.readBody(req)),result=await service.associateLegacyScope(association[1]!,input,lease);
        await valid();deps.sendJson(res,200,result);return true;
      }
      if(pathname===`${root}/tools`&&req.method==="GET"){const tools=await service.listInstalledTools();await valid();deps.sendJson(res,200,{ownerId:deps.ownerId,tools});return true;}
      const installed=/^\/tools\/(tool_[a-f0-9]{32})\/revoke$/.exec(pathname.slice(root.length));
      if(installed&&req.method==="POST"){
        const c=z.object({sourceHash:z.string().regex(/^[a-f0-9]{64}$/),consent:z.literal(true)}).strict().parse(await deps.readBody(req));
        await service.revokeTool(installed[1]!,c.sourceHash,lease);await valid();deps.sendJson(res,200,{ownerId:deps.ownerId,tools:await service.listInstalledTools()});return true;
      }
      const install=/^\/(ct_[a-f0-9]{32})\/tools\/(tool_[a-f0-9]{32})\/install$/.exec(pathname.slice(root.length));
      if(install&&req.method==="POST"){
        const c=CareerTaskMutationSchema.extend({sourceHash:z.string().regex(/^[a-f0-9]{64}$/),consent:z.literal(true)}).strict().parse(await deps.readBody(req));
        const task=await service.installTool(install[1]!,c.expectedRevision,install[2]!,c.sourceHash,lease);await valid();deps.sendJson(res,200,{task});return true;
      }
      if (pathname === "/api/v1/agent/tasks/summary" && req.method === "GET") {
        const query = new URL(req.url ?? "", "http://localhost").searchParams;
        if (query.get("view") === "investigation-folders") {
          const key = z.string().min(1).max(400);
          const page = await service.listInvestigationFolders(key.parse(query.get("workspaceKey")), key.parse(query.get("rootScopeKey")), lease);
          await valid();
          deps.sendJson(res, 200, page);
          return true;
        }
        if (query.get("view") === "runs") {
          const offset = z.coerce.number().int().min(0).max(10_000_000).parse(query.get("offset") ?? 0);
          const state = z.enum(["all", "active", "attention"]).parse(query.get("state") ?? "all");
          const search = z.string().max(160).parse(query.get("q") ?? "");
          const page = await service.listRuns(offset, search, state);
          await valid();
          deps.sendJson(res, 200, page);
          return true;
        }
        const summary = await service.listTaskSummary();
        await valid();
        deps.sendJson(res, 200, summary);
        return true;
      }
      if (pathname === root && req.method === "GET") {
        if (root.endsWith("career-tasks")) {
          await service.restoreMemorySchedule(lease);
          const tasks = await service.list();
          await valid(); deps.sendJson(res, 200, { tasks }); return true;
        }
        const query = new URL(req.url ?? "", "http://localhost").searchParams;
        const kind = query.has("kind") ? kindSchema.parse(query.get("kind")) : undefined;
        const workspaceKey = query.has("workspaceKey") ? z.string().min(1).max(400).parse(query.get("workspaceKey")) : undefined;
        const rootScopeKey = query.has("rootScopeKey") ? TaskRootScopeKeySchema.parse(query.get("rootScopeKey")) : undefined;
        const baseScopeKey = query.has("baseScopeKey") ? z.string().min(1).max(400).parse(query.get("baseScopeKey")) : undefined;
        const filter = kind !== undefined || workspaceKey !== undefined || rootScopeKey !== undefined || baseScopeKey !== undefined
          ? {
              ...(kind !== undefined ? { kind } : {}),
              ...(workspaceKey !== undefined ? { workspaceKey } : {}),
              ...(rootScopeKey !== undefined ? { rootScopeKey } : {}),
              ...(baseScopeKey !== undefined ? { baseScopeKey } : {}),
            }
          : undefined;
        await service.restoreMemorySchedule(lease);
        const tasks = await service.listTasks(filter);
        await valid(); deps.sendJson(res, 200, { tasks }); return true;
      }
      if(pathname===root&&req.method==="POST"){
        const input=await deps.readBody(req),validated=AgentTaskCreateSchema.parse(input);
        // Synthetic growth is admitted only through its owner-bound facade,
        // whose Kernel instance never scans or writes the career task directory.
        if(validated.kind==="growth_practice")throw new CareerTaskError("growth_practice_use_journey",422);
        // Kernel owns normalization: an omitted child budget must not become an
        // explicit request for the schema's fresh-root default ceiling.
        const task=await service.createTask(input as AgentTaskCreate,lease);await valid();deps.sendJson(res,201,{task});return true;
      }
      const image=/^\/(ct_[a-f0-9]{32})\/images\/(img_[a-f0-9]{32})$/.exec(pathname.slice(root.length));
      if(image&&root==="/api/v1/agent/tasks"){
        if(req.method==="POST"){
          const input=JdOcrUploadSchema.parse(await deps.readBody(req));await valid();
          const task=await service.uploadOcrImage(image[1]!,image[2]!,input,lease);await valid();deps.sendJson(res,200,{task});return true;
        }
        if(req.method==="GET"){
          const result=await service.readOcrImage(image[1]!,image[2]!,lease);await valid();deps.sendJson(res,200,result);return true;
        }
        throw new CareerTaskError("method_not_allowed",405);
      }
      const output=/^\/(ct_[a-f0-9]{32})\/outputs\/(out_[a-f0-9]{32})$/.exec(pathname.slice(root.length));
      const currentAnalysis=/^\/(ct_[a-f0-9]{32})\/analysis\/current$/.exec(pathname.slice(root.length));
      if(currentAnalysis&&req.method==="GET"){
        const task=await service.currentStudioAnalysis(currentAnalysis[1]!,lease);await valid();deps.sendJson(res,200,{task});return true;
      }
      const currentCommittee=/^\/(ct_[a-f0-9]{32})\/committee\/current$/.exec(pathname.slice(root.length));
      if(currentCommittee&&req.method==="GET"){
        const task=await service.currentStudioCommittee(currentCommittee[1]!,lease);await valid();deps.sendJson(res,200,{task});return true;
      }
      const committeeReview=/^\/(ct_[a-f0-9]{32})\/committee\/review-check$/.exec(pathname.slice(root.length));
      if(committeeReview&&req.method==="POST"){
        const input=StudioCommitteeWordingCheckSchema.parse(await deps.readBody(req));await valid();
        const result=await service.checkStudioCommitteeWording(committeeReview[1]!,input,lease);await valid();deps.sendJson(res,200,result);return true;
      }
      const draftReview=/^\/(ct_[a-f0-9]{32})\/review-check$/.exec(pathname.slice(root.length));
      if(draftReview&&req.method==="POST"){
        const input=CareerTaskReviewCheckSchema.parse(await deps.readBody(req));await valid();
        const result=await service.checkDraftSources(draftReview[1]!,input,lease);await valid();deps.sendJson(res,200,result);return true;
      }
      if(output&&req.method==="GET"){
        const result=await service.readOutput(output[1]!,output[2]!);await valid();
        res.setHeader("Content-Type","text/plain; charset=utf-8");res.setHeader("Content-Disposition",`attachment; filename="${output[2]}.txt"`);res.setHeader("X-Content-Type-Options","nosniff");res.end(result.text);return true;
      }
      const project=/^\/(ct_[a-f0-9]{32})\/project\/(source|grants|revoke-grant|rebuild-public-context|check-grant-latest|facts|confirm|cancel)$/.exec(pathname.slice(root.length));
      if(project){
        if(req.method!=="POST")throw new CareerTaskError("method_not_allowed",405);
        const raw=await deps.readBody(req);await valid();let task:AgentTask;
        if(project[2]==="source"){const c=CareerTaskMutationSchema.extend({sourceText:z.string().min(1).max(16000)}).strict().parse(raw);task=await service.updateProjectSource(project[1]!,c.expectedRevision,c.sourceText,lease);}
        else if(project[2]==="grants"){
          const grantPayload=z.union([
            CareerTaskMutationSchema.extend({path:z.string().min(1).max(3000)}).strict(),
            CareerTaskMutationSchema.extend({remote:RemoteGrantRequestSchema}).strict(),
          ]).parse(raw);
          if("remote" in grantPayload && grantPayload.remote.contentEgressPolicy?.mode==="allow_specific_cloud"){
            const authAt=grantPayload.remote.contentEgressPolicy.authorizedAt;
            if(authAt){
              const ts=Date.parse(authAt);
              if(!Number.isFinite(ts)||Math.abs(Date.now()-ts)>5*60_000){
                throw new CareerTaskError("cloud_egress_consent_expired",422);
              }
            }
          }
          task="remote" in grantPayload
            ? await service.grantProjectRemote(project[1]!,grantPayload.expectedRevision,grantPayload.remote,lease)
            : await service.grantProject(project[1]!,grantPayload.expectedRevision,grantPayload.path,lease);
        }
        else if(project[2]==="revoke-grant"){
          const c=CareerTaskMutationSchema.extend({grantId:z.string().min(1).max(300),purgeExcerpts:z.boolean().optional()}).strict().parse(raw);
          task=await service.revokeProjectGrant(project[1]!,c.expectedRevision,c.grantId,lease,{purgeExcerpts:c.purgeExcerpts});
        }
        else if(project[2]==="rebuild-public-context"){
          const c=CareerTaskMutationSchema.parse(raw);
          task=await service.rebuildProjectPublicContext(project[1]!,c.expectedRevision,lease);
        }
        else if(project[2]==="check-grant-latest"){
          const c=CareerTaskMutationSchema.extend({grantId:z.string().min(1).max(300)}).strict().parse(raw);
          const result=await service.checkProjectRemoteGrantLatest(project[1]!,c.expectedRevision,c.grantId,lease);
          await valid();deps.sendJson(res,200,result);return true;
        }
        else if(project[2]==="facts"){task=await service.recordProjectFact(project[1]!,RecordProjectFactSchema.parse(raw),lease);}
        else if(project[2]==="confirm"){const c=CareerTaskMutationSchema.extend({summaryHash:z.string().min(1).max(128)}).strict().parse(raw);task=await service.confirmProject(project[1]!,c.expectedRevision,c.summaryHash,lease);}
        else{const c=z.object({expectedTurnCount:z.number().int().nonnegative()}).strict().parse(raw);task=await service.cancelProject(project[1]!,c.expectedTurnCount,lease);}
        await valid();deps.sendJson(res,200,{task});return true;
      }
      const group=/^\/(ct_[a-f0-9]{32})\/pause-group$/.exec(pathname.slice(root.length));
      if(group&&req.method==="POST"){const c=CareerTaskMutationSchema.parse(await deps.readBody(req));const task=await service.pauseGroup(group[1]!,c.expectedRevision,lease);await valid();deps.sendJson(res,200,{task});return true;}
      const jdReview=/^\/(ct_[a-f0-9]{32})\/jd-review$/.exec(pathname.slice(root.length));
      if(jdReview&&req.method==="POST"){
        const c=CareerTaskMutationSchema.extend({decisions:JdMatchReviewSchema,consent:z.literal(true)}).strict().parse(await deps.readBody(req));
        const task=await service.reviewJdMatch(jdReview[1]!,c.expectedRevision,c.decisions,lease);await valid();deps.sendJson(res,200,{task});return true;
      }
      const shared=/^\/(ct_[a-f0-9]{32})\/shared\/(source|adopt|edition)$/.exec(pathname.slice(root.length));
      if (shared) {
        const [, id, op] = shared;
        const origin = req.headers.origin;
        if (origin && origin !== "app://-" && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname)) {
          throw new CareerTaskError("shared_workspace_local_only", 403);
        }
        if (op === "source" && req.method === "POST") {
          const input = CareerTaskMutationSchema.extend({ consent: z.literal(true), document: DocumentSchema }).parse(await deps.readBody(req));
          const task = await service.shareCareerSource(id!, input.expectedRevision, input.document, lease);
          await valid(); deps.sendJson(res, 200, { task }); return true;
        }
        if (op === "source" && req.method === "GET") {
          const source = await service.readSharedCareerSource(id!, lease);
          await valid(); deps.sendJson(res, 200, source); return true;
        }
        if (op === "adopt" && req.method === "POST") {
          const input = CareerTaskReviewCheckSchema.parse(await deps.readBody(req));
          const task = await service.adoptSharedCareerDraft(id!, input, lease);
          await valid(); deps.sendJson(res, 200, { task }); return true;
        }
        if (op === "edition" && req.method === "GET") {
          const edition = await service.readSharedCareerEdition(id!, lease);
          await valid(); deps.sendJson(res, 200, edition); return true;
        }
        throw new CareerTaskError("method_not_allowed", 405);
      }
      const match=/^\/(ct_[a-f0-9]{32})(?:\/(start|resume|recover|answer|pause|revoke|budget|update-budget|receipt|facts|events|stream|ag-ui|tools|fork|replay-node|archive|pin-checkpoint|revoke-material)(?:\/(fact_[a-f0-9]{24})\/(approve|reject))?)?$/.exec(pathname.slice(root.length));
      if(!match)throw new CareerTaskError("task_route_not_found",404);
      const [,rawId,op,factId,factOp]=match,id=rawId!;
      if(!op&&req.method==="GET"){const task=await service.readTask(id);await valid();deps.sendJson(res,200,{task});return true;}
      if (op === "replay-node" && !factId && req.method === "POST") {
        const task = await service.replayTaskNode(id, AgentTaskReplaySchema.parse(await deps.readBody(req)), lease);
        await valid(); deps.sendJson(res, 201, { task }); return true;
      }
      if (op === "fork" && !factId && req.method === "POST") {
        const task = await service.forkResumeTask(id, CareerTaskForkSchema.parse(await deps.readBody(req)), lease);
        await valid(); deps.sendJson(res, 201, { task }); return true;
      }
      if (op === "archive" && !factId && req.method === "POST") {
        const { expectedRevision } = CareerTaskMutationSchema.parse(await deps.readBody(req));
        const task = await service.archiveCareerTask(id, expectedRevision, lease);
        await valid(); deps.sendJson(res, 200, { task }); return true;
      }
      if (op === "pin-checkpoint" && !factId && req.method === "POST") {
        const input = CareerTaskMutationSchema.extend({ sequence: z.number().int().positive(), pinned: z.boolean() }).parse(await deps.readBody(req));
        const task = await service.pinCareerCheckpoint(id, input.expectedRevision, input.sequence, input.pinned, lease);
        await valid(); deps.sendJson(res, 200, { task }); return true;
      }
      if (op === "revoke-material" && !factId && req.method === "POST") {
        const input = CareerTaskMutationSchema.extend({ materialId: z.string().min(1).max(300), consent: z.literal(true) }).parse(await deps.readBody(req));
        const task = await service.revokeCareerMaterial(id, input.expectedRevision, input.materialId, lease);
        await valid(); deps.sendJson(res, 200, { task }); return true;
      }
      if(op==="events"&&req.method==="GET"){
        const after=new URL(req.url??"", "http://localhost").searchParams.get("after")??"0";
        if(!/^\d{1,12}$/.test(after))throw new CareerTaskError("invalid_event_cursor",422);
        const feed=await service.watch(id,Number(after));await valid();deps.sendJson(res,200,feed);return true;
      }
      if (op === "ag-ui" && (req.method === "GET" || req.method === "POST")) {
        const after = new URL(req.url ?? "", "http://localhost").searchParams.get("after") ?? "0";
        if (!/^\d{1,12}$/.test(after)) throw new CareerTaskError("invalid_event_cursor", 422);
        const ownerStreams = deps.getOwnerStreams?.();
        await openTaskStream(res, ownerStreams, async () => {
          let task: AgentTask;
          let runId: string | undefined;
          if (req.method === "POST") {
            const input = parseAgUiContinuation(id, await deps.readBody(req));
            await valid();
            task = await dispatchTurn(id, "answer", input.command, input.resume);
            runId = input.runId;
          } else {
            task = await service.readForObservation(id);
          }
          await valid();
          return { task, runId };
        }, ({ task, runId }) => {
          void attachAgUiTaskStream({
            res, first: task, runId, after: Number(after), isValidLease: lease.valid, ownerStreams,
            replySource: deps.executionStreams,
            readTask: () => service.readForObservation(id),
            waitForCommit: (revision, signal) => service.waitForCommit(id, revision, signal),
          });
        });
        return true;
      }
      if (op === "stream" && req.method === "GET") {
        const hub = deps.executionStreams;
        if (!hub) throw new CareerTaskError("execution_stream_unavailable", 404);
        const queryAfter = new URL(req.url ?? "", "http://localhost").searchParams.get("after");
        const headerAfter = typeof req.headers["last-event-id"] === "string" ? req.headers["last-event-id"].trim() : undefined;
        const after = queryAfter ?? (headerAfter || "0");
        if (!/^\d{1,12}$/.test(after)) throw new CareerTaskError("invalid_event_cursor", 422);
        const ownerStreams = deps.getOwnerStreams?.();
        await openTaskStream(res, ownerStreams, async () => {
          const task = await service.readTask(id);
          await valid();
          return task;
        }, task => hub.attachSse({
          taskId: id, taskRunning: task.status === "running", afterSeq: Number(after),
          session: lease.session, res, isValidLease: lease.valid, ownerStreams,
        }));
        return true;
      }
      if(op==="tools"&&req.method==="GET"){const task=await service.readTask(id);await valid();deps.sendJson(res,200,{taskId:id,tools:isCareerTask(task)?taskTools(task):[]});return true;}
      if(req.method!=="POST"||!op)throw new CareerTaskError("method_not_allowed",405);
      const raw=await deps.readBody(req);await valid();let task:AgentTask;
      if(op==="start"||op==="resume"||op==="answer"){
        task = await dispatchTurn(id, op, runSchema.parse(raw));
      }else if(op==="recover"){
        const command = runSchema.pick({expectedRevision:true,sourceFingerprint:true,runtimeBinding:true,consent:true,runtime:true}).parse(raw);
        if (command.runtime.kind !== "model" || command.runtime.modelSettings.provider !== "ollama") {
          throw new CareerTaskError("automatic_recovery_unavailable", 409);
        }
        task = await dispatchTurn(id, "resume", command, undefined, true);
      }else if(op==="pause"||op==="revoke"){const c=CareerTaskMutationSchema.parse(raw);task=await service.dispatch(id,{kind:op},c.expectedRevision,lease);}
      else if(op==="budget"||op==="update-budget"){const c=CareerTaskMutationSchema.extend({budget:CareerTaskBudgetSchema,consent:z.literal(true)}).parse(raw);task=await service.dispatch(id,{kind:"budget",budget:c.budget},c.expectedRevision,lease);}
      else if(op==="receipt"){task=await service.receipt(id,CareerTaskReceiptSchema.parse(raw),lease);}
      else if(op==="facts"&&factId&&factOp){const c=CareerTaskMutationSchema.parse(raw);task=await service.decideFact(id,c.expectedRevision,factId,factOp==="approve",lease);}
      else if(op==="facts"){const c=CareerTaskMutationSchema.extend({text:z.string().min(1).max(4000),evidenceIds:z.array(z.string().min(1).max(300)).min(1).max(40)}).parse(raw);task=await service.fact(id,c.expectedRevision,c.text,c.evidenceIds,lease);}
      else throw new CareerTaskError("task_route_not_found",404);
      await valid();deps.sendJson(res,["start","resume","recover","answer"].includes(op)?202:200,{task});
    }catch(error){
      const candidate=error as {code?:unknown;status?:unknown};
      const code=typeof candidate.code==="string"&&/^[a-z][a-z0-9_]{1,100}$/.test(candidate.code)?candidate.code:error instanceof z.ZodError?"invalid_task_request":"task_request_failed";
      const status=error instanceof z.ZodError?400:typeof candidate.status==="number"&&candidate.status>=400&&candidate.status<=599?candidate.status:500;
      deps.sendJson(res,status,{error:code,...(error instanceof RemoteSourceError?{message:error.message}:{})});
    }
    return true;
  };
}
