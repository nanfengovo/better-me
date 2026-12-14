import { compactToolReceipt } from "../memory/working-context.js";
import { searchAuthorizedEvidence } from "./authorized-evidence-search.js";
import type { CareerTask, CareerTaskEvidence } from "@better-me/agent-contracts";
import { EVIDENCE_RETRIEVAL_POLICY, evidenceManifest } from "./evidence-retrieval.js";

export function evidenceIndex(items:CareerTaskEvidence[]){
  return items.map(({id,kind,sourceId,label,hash,startOffset,endOffset,sourceLength,path,startLine,endLine})=>({id,kind,sourceId,label,hash,startOffset,endOffset,sourceLength,path,startLine,endLine}));
}
export function modelObservations(recent: unknown[]) {
  return recent.filter(row => !["career_model_receipt", "career_internal_tool_result", "career_tool_progress"]
    .includes((row as { kind?: string })?.kind ?? ""));
}

/** A journal reference is meaningful only for an earlier committed tool
 * call. Keep legacy observations and the current result readable in full. */
function projectObservation(row: unknown, index: number, rows: unknown[]) {
  if (index === rows.length - 1 || !row || typeof row !== "object") return row;
  const receipt = row as { status?: string; call?: number; request?: { kind?: string } };
  if (receipt.status !== "observed" || receipt.request?.kind !== "tool" ||
    !Number.isSafeInteger(receipt.call) || (receipt.call ?? 0) < 1) return row;
  return compactToolReceipt(row);
}
/** Explicit ranked projection, not a shortened record. Full observations, personal
 * corrections and explicitly requested pages remain intact; every other source has a reread handle. */
export function taskContext(task:CareerTask,recent:unknown[]){
  // Audit receipts remain in the private journal; they are not new evidence,
  // and must not displace the last explicit evidence page in the context.
  recent=modelObservations(recent);
  const authorized = task.evidence.filter(item => !item.revokedSource);
  const retrieval=searchAuthorizedEvidence(authorized.filter(item=>item.kind!=="user_statement"),[task.job.title,task.job.description,task.objective,...(task.investigation?.questions??[])].join("\n"));
  const last=recent.at(-1) as {tool?:string;evidenceIds?:string[]}|undefined;
  const requested=last?.tool==="read_evidence"?authorized.filter(item=>last.evidenceIds?.includes(item.id)):[];
  const pinned=authorized.filter(item=>item.kind==="user_statement");
  const mounted=[...new Map([...pinned,...requested,...retrieval.selected.map(item=>item.evidence)].map(item=>[item.id,item])).values()];
  return {evidence:mounted,evidenceIndex:evidenceIndex(authorized),evidenceCount:authorized.length,indexTruncated:false,
    evidenceManifest:evidenceManifest(authorized),
    retrieval:{...EVIDENCE_RETRIEVAL_POLICY,version:retrieval.policy,totalPassages:retrieval.totalPassages,coordinateRereadRequired:retrieval.unlocatedEvidenceIds,selected:retrieval.selected.map(({evidence,...score})=>({id:evidence.id,...score})),
      pinnedPersonalEvidenceIds:pinned.map(item=>item.id),requestedPageEvidenceIds:requested.map(item=>item.id)},
    unloadedPersonalStatements:[],recentObservations:recent.map(projectObservation),
    contextPolicy:"Local lexical and vector retrieval with bilingual (EN<->ZH) concept expansion ranks exact passages. The retrieval.version field records the selected implementation. Full user statements/corrections and the latest explicit read_evidence page are additionally pinned. All collected source records and observations remain intact, with a complete evidenceManifest for read_evidence pagination; manifest handles are NOT citable evidence. Historical file records lacking character coordinates require read_evidence before ranking/citation; never invent offset zero. Offsets are end-exclusive UTF-16 code units. A range is only that range, never the whole file. No generated summary is factual evidence. Context-limit errors must be explicit; never silently trim input or output."};
}
