import {
 ProgramUiBlockSchema,ProgramUiSnapshotSchema,ProgramUiOutputSchema,ProgramUiEnvSchema,ProgramUiRegionManifestSchema,
 type ProgramUiBlock,type ProgramUiRegionManifest,type ProgramUiSnapshot,type ProgramUiOutput,
} from "./program-ui.js";
import {canonicalProgramUiJson,programUiArtifactDigest} from "./program-ui-execution.js";
import type {ProgramUiLocalEvaluator} from "./program-ui-local-session.js";

const same=(a:unknown,b:unknown)=>canonicalProgramUiJson(a)===canonicalProgramUiJson(b);

/** Correlates only trusted, content-addressed compiler lineage. The owning
 * Host or renderer must separately prove current owner, turn, attempt and
 * authorization, both before and after any async migration. */
export function isProgramUiRegionAppend(previous:ProgramUiRegionManifest,next:ProgramUiRegionManifest):boolean{
 const before=ProgramUiRegionManifestSchema.safeParse(previous),after=ProgramUiRegionManifestSchema.safeParse(next);
 if(!before.success||!after.success)return false;
 return before.data.coreHash===after.data.coreHash&&before.data.regions.length<after.data.regions.length&&
  before.data.regions.every((region,i)=>same(region,after.data.regions[i]));
}

function exactBlock(raw:unknown):ProgramUiBlock|undefined{
 const parsed=ProgramUiBlockSchema.safeParse(raw);
 if(!parsed.success)return undefined;
 const {artifactId,revision,codeHash,...draft}=parsed.data.artifact;
 if(programUiArtifactDigest(draft,{artifactId,revision})!==codeHash)return undefined;
 return parsed.data;
}
function appendLineage(before:ProgramUiBlock,after:ProgramUiBlock):boolean{
 const a=before.artifact,b=after.artifact;
 return a.artifactId===b.artifactId&&a.revision===b.revision&&a.projection==="tree-v1"&&b.projection==="tree-v1"&&
  !!a.regionManifest&&!!b.regionManifest&&isProgramUiRegionAppend(a.regionManifest,b.regionManifest)&&
  same(a.initialState,b.initialState)&&same(a.stateSlots??[],b.stateSlots??[]);
}
/** Fast admission for candidate staging; does not prove output preservation.
 * Actual migration must still evaluate and compare the old projection. */
export function canAppendProgramUiRegion(previousBlock:unknown,nextBlock:unknown):boolean{
 try{
  const before=exactBlock(previousBlock),after=exactBlock(nextBlock);
  return !!before&&!!after&&appendLineage(before,after);
 }catch{return false;}
}

function preservesProjection(previous:ProgramUiOutput,next:ProgramUiOutput):boolean{
 if(!same(previous.state,next.state)||previous.view.root!==next.view.root||
  previous.view.nodes.length>=next.view.nodes.length)return false;
 const priorRoot=previous.view.nodes.find(n=>n.id===previous.view.root);
 const nextRoot=next.view.nodes.find(n=>n.id===next.view.root);
 if(priorRoot?.kind!=="stack"||nextRoot?.kind!=="stack"||priorRoot.children.length>=nextRoot.children.length||
  !same(priorRoot.children,nextRoot.children.slice(0,priorRoot.children.length))||
  !same(priorRoot,{...nextRoot,children:priorRoot.children}))return false;
 // Canonical flat node arrays of the tree lowerer are preorder. All old
 // entries, including styling and old subtrees, remain exactly in place.
 if(!previous.view.nodes.every((node,i)=>node.id===priorRoot.id?next.view.nodes[i]?.id===node.id:same(node,next.view.nodes[i])))return false;
 if(previous.draw.length>next.draw.length||!previous.draw.every((draw,i)=>same(draw,next.draw[i])))return false;
 // ProgramUiOutputSchema additionally verifies uniqueness, reachability and
 // scene references. A new drawing must belong to a genuinely new scene.
 const oldSceneIds=new Set(previous.view.nodes.filter(n=>n.kind==="scene").map(n=>n.id));
 return next.draw.slice(previous.draw.length).every(draw=>!oldSceneIds.has(draw.sceneId));
}

/** Pure transactional staging. A fresh, caller-owned bounded evaluator runs
 * one init with the previously acknowledged JSON state. No user event is
 * replayed, no state is published here, no sequence increment occurs.
 * Failure leaves the previous session intact; callers close the staged
 * evaluator on failure and assert owner/current authority before adoption. */
export async function migrateProgramUiRegion(
 previousBlock:unknown,previousSnapshot:unknown,nextBlock:unknown,
 evaluator:ProgramUiLocalEvaluator,env:unknown,signal:AbortSignal,
):Promise<ProgramUiSnapshot>{
 signal.throwIfAborted();
 const before=exactBlock(previousBlock),after=exactBlock(nextBlock);
 if(!before||!after||!appendLineage(before,after))throw Error("program_ui_region_lineage");
 const snapshot=ProgramUiSnapshotSchema.safeParse(previousSnapshot);
 const {artifactId,revision,codeHash}=before.artifact;
 if(!snapshot.success||snapshot.data.artifactId!==artifactId||snapshot.data.revision!==revision||snapshot.data.codeHash!==codeHash)
  throw Error("program_ui_region_binding");
 const checkedEnv=ProgramUiEnvSchema.safeParse(env);
 if(!checkedEnv.success)throw Error("program_ui_region_env");
 const raw=await evaluator.evaluate(structuredClone({artifact:after.artifact,state:snapshot.data.output.state,event:{type:"init" as const},env:checkedEnv.data}),signal);
 signal.throwIfAborted();
 const output=ProgramUiOutputSchema.safeParse(raw);
 if(!output.success||!preservesProjection(snapshot.data.output,output.data))throw Error("program_ui_region_projection");
 return ProgramUiSnapshotSchema.parse({artifactId:after.artifact.artifactId,revision:after.artifact.revision,codeHash:after.artifact.codeHash,
  sequence:snapshot.data.sequence,output:output.data});
}
