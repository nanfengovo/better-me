import type { CareerTask, CareerToolArtifact } from "@better-me/agent-contracts";
import { parseArtifact, TASK_TOOL_BUILD_LIMIT, TASK_TOOL_EXECUTION_LIMIT, TOOL_QUALIFICATION_CASES, TOOL_RECIPE } from "./tool-builder.js";

type ExactVersionRecord = { artifact: CareerToolArtifact; status: "installed" | "revoked" };
type Budget = { modelCalls: number; toolCalls: number; activeMs: number };
export type ScopedCapabilityVersion = Pick<CareerToolArtifact,"versionId"|"recipeId"|"sourceHash"|"profile"|"testsPassed"|"testsTotal"> & {
  scope: "granted_installed" | "task_local";
};

/** Only the existing career-material recipe is known. Catalog metadata is
 * independent of model suggestions, does not contain source code or material
 * contents, and does not grant access to any other task or owner library. */
export const MATERIAL_LINES_CAPABILITY = Object.freeze({
  recipeId: TOOL_RECIPE,
  operation: "Organize selected career-material text into nonempty original numbered lines; never infer personal facts.",
  input: "exact materialId in this task; output page uses existing record offset/length",
  effect: "read_only_material_projection" as const,
  buildCost: { modelCalls: 1, toolCalls: 1 + TOOL_QUALIFICATION_CASES },
  reuseCost: { modelCalls: 0, toolCalls: 2 },
  costBasis: "minimum additional reservations for requested action, excluding the decision itself and later decisions; build retries cost more; no slots reserved",
});

export function capabilityVersionView(artifact: CareerToolArtifact, scope: ScopedCapabilityVersion["scope"]): ScopedCapabilityVersion {
  const {versionId,recipeId,sourceHash,profile,testsPassed,testsTotal}=artifact;
  return {versionId,recipeId,sourceHash,profile,testsPassed,testsTotal,scope};
}

export async function resolveScopedCapabilityVersions(task: CareerTask, readExact: (id: string) => Promise<ExactVersionRecord | undefined>) {
  const granted=new Set(task.toolPolicy?.installedVersionIds??[]), local=new Map((task.tools??[]).map(artifact=>[artifact.versionId,artifact]));
  const versions:ScopedCapabilityVersion[]=[], blocked:{versionId:string;reason:"revoked"|"unavailable"}[]=[];
  // Explicit approved versions take precedence over a task-local version.
  // Never enumerate the account-wide library or consult a model-supplied ID.
  for(const versionId of new Set([...granted,...local.keys()])) {
    try {
      const record=await readExact(versionId);
      if(record?.status==="revoked"){blocked.push({versionId,reason:"revoked"});continue;}
      if(granted.has(versionId)) {
        if(record?.status!=="installed"){blocked.push({versionId,reason:"unavailable"});continue;}
        const artifact=parseArtifact(record.artifact);
        if(artifact.versionId!==versionId)throw Error("version_mismatch");
        versions.push(capabilityVersionView(artifact,"granted_installed"));
      } else {
        const artifact=parseArtifact(local.get(versionId));
        if(artifact.versionId!==versionId)throw Error("version_mismatch");
        versions.push(capabilityVersionView(artifact,"task_local"));
      }
    } catch { blocked.push({versionId,reason:"unavailable"}); }
  }
  return {versions,blocked};
}

export function assessScopedCapability(task: CareerTask, resolved: Awaited<ReturnType<typeof resolveScopedCapabilityVersions>>, available: Budget) {
  const {versions,blocked}=resolved;
  const remainingBuilds=Math.max(0,TASK_TOOL_BUILD_LIMIT-(task.toolUsage?.builds??0));
  const remainingExecutions=Math.max(0,TASK_TOOL_EXECUTION_LIMIT-(task.toolUsage?.executions??0));
  const canReuse=versions.length>0, buildGranted=task.toolPolicy?.allowBuild===true;
  const within=(cost:{modelCalls:number;toolCalls:number})=>available.activeMs>0&&available.modelCalls>=cost.modelCalls&&available.toolCalls>=cost.toolCalls;
  const assessment=!task.materials.length?"missing_input":canReuse?(!remainingExecutions?"execution_limit":within(MATERIAL_LINES_CAPABILITY.reuseCost)?"ready":"budget_limited"):
    blocked.length?"unavailable":!buildGranted?"needs_grant":!remainingBuilds?"build_limit":!within(MATERIAL_LINES_CAPABILITY.buildCost)?"budget_limited":"gap";
  return {schema:"career-capability-discovery-v1" as const, capability:MATERIAL_LINES_CAPABILITY, assessment,
    selectedMaterials:task.materials.length, versions, blockedVersions:blocked, preferredVersionId:versions[0]?.versionId??null,
    buildGranted, remainingBuilds, remainingExecutions, available:{...available}, fallback:"Use already authorized read_material / read_evidence where sufficient; otherwise ask for the missing input or explicit authorization. Never request unknown recipes, install a version, or infer personal facts from this projection."};
}

export type ScopedCapabilityDiscovery = ReturnType<typeof assessScopedCapability>;
