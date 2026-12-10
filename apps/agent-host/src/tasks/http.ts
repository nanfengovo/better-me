import type http from "node:http";
import { z } from "zod";
import { AntigravityRuntimeSchema, CareerTaskBudgetSchema, AgentTaskCreateSchema, AgentTaskRunSchema, CareerTaskMutationSchema, CareerTaskReceiptSchema, CareerTaskReviewCheckSchema, ChatGptRuntimeSchema, JdMatchReviewSchema, JdOcrUploadSchema, NativeRuntimeSchema, RemoteGrantRequestSchema, isCareerTask, agentTaskSourceFingerprint, canBindPreparedProject, PROJECT_PREPARATION_RUNTIME, type AgentTask, type AgentTaskCreate } from "@better-me/agent-contracts";
import { StudioCommitteeWordingCheckSchema } from "@better-me/agent-contracts";
import { RemoteSourceError } from "../sources/errors.js";
import { ModelSettingsSchema } from "../model.js";
import type { NativeLease } from "../native-tools/service.js";
import type { UnderstandingRuntime } from "../understanding/http.js";
import { CareerTaskError, CareerTaskService, type CareerTaskRuntime } from "./service.js";
import type { TaskExecutionStreamHub } from "./execution-stream.js";
import { attachAgUiTaskStream } from "./ag-ui-stream.js";
import type { createA2aDelegationHandler } from "./a2a-delegation.js";
import { handleA2a } from "./a2a.js";
import { taskTools } from "../kernel/tools.js";
import { taskAgUiInterruptId, TaskRootScopeKeySchema, TaskScopeAssociationRequestSchema } from "@better-me/agent-contracts";

const runtimeSchema=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("model"),modelSettings:ModelSettingsSchema}).strict(),
  NativeRuntimeSchema,
  z.object({kind:z.literal("unified"),expectedRevision:z.number().int().nonnegative()}).strict(),ChatGptRuntimeSchema,
  AntigravityRuntimeSchema,
]);
const runSchema=AgentTaskRunSchema.extend({runtime:runtimeSchema}).strict();
const agUiContinueSchema = z.object({
  threadId: z.string(),
  runId: z.uuid(),
  protocolVersion: z.literal("1.0").optional(),
  messages: z.array(z.unknown()).max(500),
  resume: z.tuple([z.object({
    interruptId: z.string().max(150),
    status: z.literal("resolved"),
    payload: z.string().trim().min(1).max(12000),
  }).strict()]),
  forwardedProps: runSchema.omit({ answer: true, projectTurn: true }),
}).strict();
type Dependencies={ownerId:string;service:CareerTaskService;readBody:(req:http.IncomingMessage)=>Promise<unknown>;
  sendJson:(res:http.ServerResponse,status:number,value:unknown)=>void;
  executionStreams?:TaskExecutionStreamHub;
  serverOrigin?:()=>string;
  a2aPeerTool?: ReturnType<typeof createA2aDelegationHandler>;
  a2aDelegations?: () => Pick<import("../career-studio/storage.js").StudioArtifactStore, "get" | "put">;
  getOwnerStreams?:()=>Set<http.ServerResponse>;
  resolveReasoner:(runtime:UnderstandingRuntime,lease:NativeLease,task:AgentTask,cancel:()=>Promise<void>)=>Promise<CareerTaskRuntime>};
const roots=["/api/v1/agent/tasks","/api/v1/agent/career-tasks"];
/** Authentication, host/origin checks and owner selection must already have happened in the host. Never bind a task's abort signal to this observer's connection. */
export function createCareerTaskHandler(deps:Dependencies){
  return async(req:http.IncomingMessage,res:http.ServerResponse,pathname:string,lease:NativeLease):Promise<boolean>=>{
    const root=roots.find(root=>pathname===root||pathname.startsWith(`${root}/`));if(!root)return false;
    res.setHeader("Cache-Control","no-store");const {service}=deps;
    const valid=async()=>{if(!await lease.valid())throw new CareerTaskError("interaction_lease_invalid",403);};
    async function dispatchTurn(id: string, op: "start" | "resume" | "answer", command: z.output<typeof runSchema>, interruptId?: string) {
      const { runtime, ...input } = command;
      const current = await service.readTask(id);
      if (interruptId !== undefined && (current.status !== "awaiting_answer" || taskAgUiInterruptId(current) !== interruptId)) {
        throw new CareerTaskError("task_revision_conflict");
      }
      if(current.kind==="project_understanding"&&input.projectTurn){const replay=await service.replayProjectTurn(id,input.projectTurn,lease);if (replay) return replay;}
      if(current.revision!==input.expectedRevision)throw new CareerTaskError("task_revision_conflict");
      if(agentTaskSourceFingerprint(current)!==input.sourceFingerprint)throw new CareerTaskError("source_changed_new_comparison_required");
      const bindPrepared=op==="start"&&current.kind==="project_understanding"&&canBindPreparedProject(current);
      if(input.runtimeBinding.id===PROJECT_PREPARATION_RUNTIME.id||!bindPrepared&&JSON.stringify(current.runtimeBinding)!==JSON.stringify(input.runtimeBinding))throw new CareerTaskError("runtime_binding_changed");
      // Resolve the explicitly consented destination. The kernel atomically
      // rechecks revision and persists the first execution binding on acceptance.
      const selected=await deps.resolveReasoner(runtime,lease,bindPrepared&&current.kind==="project_understanding"?{...current,runtimeBinding:input.runtimeBinding}:current,()=>service.cancelActive(id,input.expectedRevision+1));
      deps.executionStreams?.prepareTurn(id);
      return service.dispatch(id,{kind:op,input,runtime:selected},input.expectedRevision,lease);
    }

    try{
      await valid();
      if (root === roots[0] && pathname.startsWith(`${root}/a2a/`) &&
          await deps.a2aPeerTool?.(req, res, pathname.slice(`${root}/a2a`.length), valid)) return true;
      if (root === roots[0] && pathname.startsWith(`${root}/a2a`) && await handleA2a(req, res, pathname, root, deps, valid)) return true;
      if(pathname===`${root}/workspace-binding`&&root==="/api/v1/agent/tasks"&&req.method==="GET"){
        const scope=TaskRootScopeKeySchema.parse(new URL(req.url??"","http://localhost").searchParams.get("rootScopeKey"));
        const result=await service.workspaceBinding(scope,lease);await valid();deps.sendJson(res,200,result);return true;
      }
      if(pathname===`${root}/legacy-scopes`&&root==="/api/v1/agent/tasks"&&req.method==="GET"){
        const scope=TaskRootScopeKeySchema.parse(new URL(req.url??"","http://localhost").searchParams.get("rootScopeKey"));
        const preview=await service.previewLegacyScopes(scope,lease);await valid();deps.sendJson(res,200,preview);return true;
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
        const summary = await service.listTaskSummary();
        await valid();
        deps.sendJson(res, 200, summary);
        return true;
      }
      if (pathname === root && req.method === "GET") {
        const query = new URL(req.url ?? "", "http://localhost").searchParams;
        const kindSchema = z.enum([
          "resume_tailor",
          "interview_prep",
          "application_strategy",
          "free_chat",
          "experience_refine",
          "project_understanding",
          "jd_match",
          "mock_interview",
          "career_coach",
          "career_inventory",
          "jd_intake",
          "jd_ocr",
          "studio_analysis",
          "studio_committee",
          "growth_practice",
        ]);
        const kind = query.has("kind") ? kindSchema.parse(query.get("kind")) : undefined;
        const workspaceKey = query.has("workspaceKey") ? z.string().min(1).max(400).parse(query.get("workspaceKey")) : undefined;
        const filter = kind !== undefined || workspaceKey !== undefined
          ? { ...(kind !== undefined ? { kind } : {}), ...(workspaceKey !== undefined ? { workspaceKey } : {}) }
          : undefined;
        const tasks = root.endsWith("career-tasks") ? await service.list() : await service.listTasks(filter);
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
      const project=/^\/(ct_[a-f0-9]{32})\/project\/(source|grants|revoke-grant|rebuild-public-context|check-grant-latest|confirm|cancel)$/.exec(pathname.slice(root.length));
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
      const match=/^\/(ct_[a-f0-9]{32})(?:\/(start|resume|answer|pause|revoke|budget|update-budget|receipt|facts|events|stream|ag-ui|tools)(?:\/(fact_[a-f0-9]{24})\/(approve|reject))?)?$/.exec(pathname.slice(root.length));
      if(!match)throw new CareerTaskError("task_route_not_found",404);
      const [,rawId,op,factId,factOp]=match,id=rawId!;
      if(!op&&req.method==="GET"){const task=await service.readTask(id);await valid();deps.sendJson(res,200,{task});return true;}
      if(op==="events"&&req.method==="GET"){
        const after=new URL(req.url??"", "http://localhost").searchParams.get("after")??"0";
        if(!/^\d{1,12}$/.test(after))throw new CareerTaskError("invalid_event_cursor",422);
        const feed=await service.watch(id,Number(after));await valid();deps.sendJson(res,200,feed);return true;
      }
      if (op === "ag-ui" && (req.method === "GET" || req.method === "POST")) {
        const ownerStreams = deps.getOwnerStreams?.();
        if ((ownerStreams?.size ?? 0) >= 16) throw new CareerTaskError("execution_stream_limit", 429);
        let task: AgentTask;
        let runId: string | undefined;
        if (req.method === "POST") {
          const input = agUiContinueSchema.parse(await deps.readBody(req));
          await valid();
          if (input.threadId !== id) throw new CareerTaskError("task_route_not_found", 404);
          const [resume] = input.resume;
          task = await dispatchTurn(id, "answer", { ...input.forwardedProps, answer: resume.payload }, resume.interruptId);
          runId = input.runId;
        } else {
          task = await service.readTask(id);
        }
        await valid();
        void attachAgUiTaskStream({ res, first: task, runId, readTask: () => service.readTask(id), isValidLease: lease.valid, ownerStreams });
        return true;
      }
      if(op==="stream"&&req.method==="GET"){
        if(!deps.executionStreams)throw new CareerTaskError("execution_stream_unavailable",404);
        const queryAfter=new URL(req.url??"", "http://localhost").searchParams.get("after");
        const headerAfter=typeof req.headers["last-event-id"]==="string"?req.headers["last-event-id"].trim():undefined;
        const after=queryAfter??(headerAfter?headerAfter:"0");
        if(!/^\d{1,12}$/.test(after))throw new CareerTaskError("invalid_event_cursor",422);
        const task=await service.readTask(id);await valid();
        deps.executionStreams.attachSse({
          taskId:id,
          taskRunning:task.status==="running",
          afterSeq:Number(after),
          session:lease.session,
          res,
          isValidLease:lease.valid,
          ownerStreams:deps.getOwnerStreams?.(),
        });
        return true;
      }
      if(op==="tools"&&req.method==="GET"){const task=await service.readTask(id);await valid();deps.sendJson(res,200,{taskId:id,tools:isCareerTask(task)?taskTools(task):[]});return true;}
      if(req.method!=="POST"||!op)throw new CareerTaskError("method_not_allowed",405);
      const raw=await deps.readBody(req);await valid();let task:AgentTask;
      if(op==="start"||op==="resume"||op==="answer"){
        task = await dispatchTurn(id, op, runSchema.parse(raw));
      }else if(op==="pause"||op==="revoke"){const c=CareerTaskMutationSchema.parse(raw);task=await service.dispatch(id,{kind:op},c.expectedRevision,lease);}
      else if(op==="budget"||op==="update-budget"){const c=CareerTaskMutationSchema.extend({budget:CareerTaskBudgetSchema,consent:z.literal(true)}).parse(raw);task=await service.dispatch(id,{kind:"budget",budget:c.budget},c.expectedRevision,lease);}
      else if(op==="receipt"){task=await service.receipt(id,CareerTaskReceiptSchema.parse(raw),lease);}
      else if(op==="facts"&&factId&&factOp){const c=CareerTaskMutationSchema.parse(raw);task=await service.decideFact(id,c.expectedRevision,factId,factOp==="approve",lease);}
      else if(op==="facts"){const c=CareerTaskMutationSchema.extend({text:z.string().min(1).max(4000),evidenceIds:z.array(z.string().min(1).max(300)).min(1).max(40)}).parse(raw);task=await service.fact(id,c.expectedRevision,c.text,c.evidenceIds,lease);}
      else throw new CareerTaskError("task_route_not_found",404);
      await valid();deps.sendJson(res,["start","resume","answer"].includes(op)?202:200,{task});
    }catch(error){
      const candidate=error as {code?:unknown;status?:unknown};
      const code=typeof candidate.code==="string"&&/^[a-z][a-z0-9_]{1,100}$/.test(candidate.code)?candidate.code:error instanceof z.ZodError?"invalid_task_request":"task_request_failed";
      const status=error instanceof z.ZodError?400:typeof candidate.status==="number"&&candidate.status>=400&&candidate.status<=599?candidate.status:500;
      deps.sendJson(res,status,{error:code,...(error instanceof RemoteSourceError?{message:error.message}:{})});
    }
    return true;
  };
}
