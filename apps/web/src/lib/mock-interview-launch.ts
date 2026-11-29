import {z} from "zod";
import {JdMatchMaterialSchema,MockInterviewFocusSchema,MockInterviewLanguageSchema,MockInterviewTrackSchema,mockInterviewMode,mockInterviewModeIdentity,type TrainingMockInterviewSource} from "@better-me/agent-contracts";
import {captureIdentityLease} from "./identity";
import type {PersonalStatement,ProjectedResume} from "@better-me/core";
import {jdMatchResumeMaterial} from "../services/jd-match-task-client";

/** Mode fields are present only when non-default, so legacy zh/technical selections keep their id. */
export const InterviewSelectionSchema=z.object({id:z.string().regex(/^[a-f0-9]{64}$/),matching:JdMatchMaterialSchema,focus:MockInterviewFocusSchema,
  interviewLanguage:MockInterviewLanguageSchema.optional(),interviewTrack:MockInterviewTrackSchema.optional()}).strict();
export type InterviewSelection=z.infer<typeof InterviewSelectionSchema>;
export const InterviewWorkspaceStateSchema=z.object({selection:InterviewSelectionSchema.optional(),open:z.boolean()}).strict().refine(value=>!value.open||Boolean(value.selection));
export const InterviewLaunchSchema=z.object({workspaceKey:z.string().min(1),selection:InterviewSelectionSchema}).strict();
export const interviewLaunchEvent="betterme:mock-interview";
export function isInterviewSelectionCurrent(selection:InterviewSelection,resume:ProjectedResume|null,personalStatements?:readonly PersonalStatement[]){
  try{const material=jdMatchResumeMaterial(resume,personalStatements);return JSON.stringify(material.sessionClaims)===JSON.stringify(selection.matching.sessionClaims)&&JSON.stringify(material.allowedProfileEntryIds)===JSON.stringify(selection.matching.allowedProfileEntryIds);}catch{return false;}
}
export async function createInterviewSelection(input:Omit<InterviewSelection,"id">):Promise<InterviewSelection>{
  const lease=captureIdentityLease();lease.assert();
  const material={matching:JdMatchMaterialSchema.parse(input.matching),focus:MockInterviewFocusSchema.parse(input.focus),...mockInterviewModeIdentity(input)};
  const id=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(material)))),byte=>byte.toString(16).padStart(2,"0")).join("");
  lease.assert();return {...material,id};
}
/** Editable practice seed from a verified interview answer gap; English sessions seed English practice. */
export function mockInterviewPracticeSeed(source:TrainingMockInterviewSource|undefined){
  if(!source)return {goal:"",evidence:""};
  if(mockInterviewMode(source).interviewLanguage==="en")return {
    goal:`Close the gap on "${source.gapItem}": ${source.gap}`.slice(0,600),
    evidence:`Interview question: ${source.focusQuestion}\nMy original answer: "${source.quote}"\nGap exposed: ${source.gap}`.slice(0,800),
  };
  return {
    goal:`针对「${source.gapItem}」补齐：${source.gap}`.slice(0,600),
    evidence:`面试追问：${source.focusQuestion}\n我的原答：“${source.quote}”\n暴露短板：${source.gap}`.slice(0,800),
  };
}
/** Local navigation only, never a model request or a data-sharing grant. */
export function requestMockInterview(workspaceKey:string,selection:InterviewSelection){
  const event=new CustomEvent(interviewLaunchEvent,{detail:InterviewLaunchSchema.parse({workspaceKey,selection}),cancelable:true});
  window.dispatchEvent(event);return event.defaultPrevented;
}
