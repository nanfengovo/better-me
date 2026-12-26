import assert from "node:assert/strict";
import test from "node:test";
import {careerTaskProtocol} from "../src/kernel/model-protocol.js";
import {COMPOSABLE_STEPPER_GUIDANCE,COMPOSABLE_SURFACE_GUIDANCE} from "../src/chat/intelligent-surface-guidance.js";
import {INTELLIGENT_UI_GUIDANCE,INTELLIGENT_UI_COMPACT_GUIDANCE} from "../src/chat/instructions.js";
import {presentationReplyGuidance} from "../src/kernel/reply-document-acceptance.js";
import {toJsonSchema} from "@langchain/core/utils/json_schema";

test("stepper capability advertised once per authoring profile; actual wire schema supports it",()=>{
 const profiles=[COMPOSABLE_SURFACE_GUIDANCE,INTELLIGENT_UI_GUIDANCE,INTELLIGENT_UI_COMPACT_GUIDANCE,presentationReplyGuidance("canvas",4096),presentationReplyGuidance("canvas",8192)];
 for(const program of [false,true]){
  const protocol=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program});profiles.push(protocol.instructions);
  const full=JSON.stringify(toJsonSchema(protocol.schema));assert.match(full,/"stepper"/);assert.match(full,/"completion"/);
  console.log({program,instructionChars:protocol.instructions.length,addedChars:COMPOSABLE_STEPPER_GUIDANCE.length+2,schemaChars:full.length});
 }
 for(const profile of profiles){assert.equal(profile.split(COMPOSABLE_STEPPER_GUIDANCE).length-1,1);assert.match(profile,/every child in matching order/);assert.match(profile,/gte\(x,2\)/);assert.match(profile,/no completion means navigation only/);assert.match(profile,/Never infer proficiency/);}
});
