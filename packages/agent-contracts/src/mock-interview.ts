import { z } from "zod";

const text=z.string().min(1);
/** A selected defense point is untrusted interview material, never candidate evidence. */
export const MockInterviewFocusSchema=z.object({
  question:text.max(12000),gapItem:text.max(12000),corePoints:z.array(text).max(30),
}).strict();
const citations=z.array(z.string().min(1));
export const MockInterviewReceiptSchema=z.object({
  summary:text,
  answers:z.array(z.object({
    answerId:text,quote:text,assessment:z.enum(["clear","partial","unsupported"]),
    gap:text,improvedExpression:text,evidenceIds:citations,
  }).strict()),
  nextSteps:z.array(text),
}).strict();
export const MockInterviewDecisionSchema=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("read_evidence"),handle:text,offset:z.number().int().nonnegative(),length:z.number().int().positive().max(4000)}).strict(),
  z.object({kind:z.literal("question"),content:text,evidenceIds:citations}).strict(),
  z.object({kind:z.literal("receipt"),receipt:MockInterviewReceiptSchema}).strict(),
]);
export const MockInterviewLanguageSchema=z.enum(["zh","en"]);
export const MockInterviewTrackSchema=z.enum(["technical","behavioral","mixed"]);
/** Optional session mode. Absent fields mean the legacy Chinese technical interview. */
export const MockInterviewModeSchema=z.object({
  interviewLanguage:MockInterviewLanguageSchema.optional(),interviewTrack:MockInterviewTrackSchema.optional(),
}).strict();
export type MockInterviewLanguage=z.infer<typeof MockInterviewLanguageSchema>;
export type MockInterviewTrack=z.infer<typeof MockInterviewTrackSchema>;
export type MockInterviewModeInput=z.input<typeof MockInterviewModeSchema>;
export type MockInterviewMode={interviewLanguage:MockInterviewLanguage;interviewTrack:MockInterviewTrack};
export const MOCK_INTERVIEW_DEFAULT_MODE:Readonly<MockInterviewMode>=Object.freeze({interviewLanguage:"zh",interviewTrack:"technical"});
/** Resolves an optional (possibly legacy) mode to concrete values. */
export function mockInterviewMode(value?:MockInterviewModeInput|null):MockInterviewMode{
  return {interviewLanguage:value?.interviewLanguage??MOCK_INTERVIEW_DEFAULT_MODE.interviewLanguage,interviewTrack:value?.interviewTrack??MOCK_INTERVIEW_DEFAULT_MODE.interviewTrack};
}
/** Canonical identity fragment: only non-default fields, so legacy zh/technical
 * hashes, idempotency keys and persisted records stay byte-identical. */
export function mockInterviewModeIdentity(value?:MockInterviewModeInput|null):MockInterviewModeInput{
  const mode=mockInterviewMode(value);
  return {...(mode.interviewLanguage!==MOCK_INTERVIEW_DEFAULT_MODE.interviewLanguage?{interviewLanguage:mode.interviewLanguage}:{}),
    ...(mode.interviewTrack!==MOCK_INTERVIEW_DEFAULT_MODE.interviewTrack?{interviewTrack:mode.interviewTrack}:{})};
}
export function isDefaultMockInterviewMode(value?:MockInterviewModeInput|null){return Object.keys(mockInterviewModeIdentity(value)).length===0;}
export type MockInterviewFocus=z.infer<typeof MockInterviewFocusSchema>;
export type MockInterviewReceipt=z.infer<typeof MockInterviewReceiptSchema>;
