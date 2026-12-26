import assert from "node:assert/strict";
import test from "node:test";
import {validateReplyDocumentCandidate,ReplyDocumentValidationError,replyWireSchemaFeedback} from "../src/kernel/reply-document-acceptance.js";
const base={kind:"composition",root:"root",inputs:[],nodes:[{id:"root",kind:"stack",children:["x"]},{id:"x",kind:"text",text:"visible prose"}]};
function feedback(block:unknown){try{validateReplyDocumentCandidate({kind:"reply",content:"example",blocks:[block]});throw Error("expected reject");}catch(error){assert.ok(error instanceof ReplyDocumentValidationError);return error.feedback;}}
test("safe node schema feedback distinguishes unknown property, enum branch and wrong primitive without leaking content",()=>{
 const unknown=feedback({...base,nodes:[base.nodes[0],{...base.nodes[1],PRIVATE_DYNAMIC_KEY:"PRIVATE_VALUE"}]});assert.match(unknown,/blocks\.0\.nodes\.1: unrecognized_keys/);assert.doesNotMatch(unknown,/PRIVATE_DYNAMIC_KEY|PRIVATE_VALUE/);
 const variant=feedback({...base,nodes:[base.nodes[0],{...base.nodes[1],variant:"PRIVATE_ENUM"}]});assert.match(variant,/blocks\.0\.nodes\.1\.variant: invalid_value/);assert.doesNotMatch(variant,/PRIVATE_ENUM/);
 const primitive=feedback({...base,nodes:[base.nodes[0],{...base.nodes[1],text:123987}]});assert.match(primitive,/blocks\.0\.nodes\.1\.text: invalid_type/);assert.doesNotMatch(primitive,/123987/);
 const kind=feedback({...base,nodes:[base.nodes[0],{...base.nodes[1],kind:"PRIVATE_KIND"}]});assert.match(kind,/invalid_union/);assert.doesNotMatch(kind,/PRIVATE_KIND/);
});
test("wire issue feedback masks dynamic column IDs even when matching safe field names",()=>{
 const detail=replyWireSchemaFeedback([{code:"invalid_type",expected:"number",path:["blocks",0,"rows",0,"values","min"],message:"DO_NOT_ECHO"}]);assert.match(detail,/values\.<field>: invalid_type/);assert.doesNotMatch(detail,/values\.min|DO_NOT_ECHO/);
 const unknown=replyWireSchemaFeedback([{code:"unrecognized_keys",keys:["SECRET_DYNAMIC"],path:["blocks",0,"nodes",5],message:"DO_NOT_ECHO"}]);assert.match(unknown,/nodes\.5: unrecognized_keys/);assert.doesNotMatch(unknown,/SECRET_DYNAMIC|DO_NOT_ECHO/);
});
