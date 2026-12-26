import assert from "node:assert/strict";
import test from "node:test";
import { parseLibraryManifest, searchLibraryFiles, canEditLibraryFile, sourceDraftKey, createSourceDraft, parseSourceDraft, buildSourceCandidate, sourceLineDifference } from "../src/components/design-studio/library-source-model";
const fixture={version:1,sources:[{id:"shadcn",name:"shadcn/ui",repository:"https://github.com/shadcn-ui/ui",commit:"a".repeat(40),license:"MIT",status:"available",description:"Fixture only",category:"React components",files:[{path:"registry/button.tsx",kind:"source",content:"export const n = 1;\n"},{path:"docs/button.md",kind:"docs",content:"# Button"},{path:"registry/empty.tsx",kind:"source"}]},{id:"blocked",name:"Unreachable",repository:"https://github.com/example/unreachable",commit:null,license:null,status:"unavailable",description:"Fixture only",category:"Other",files:[]}]};
test("manifest preserves unavailable status and selects only exact shadcn source with actual content",()=>{
  const manifest=parseLibraryManifest(fixture);
  const [source,blocked]=manifest.sources;
  assert.equal(source!.status,"available");
  assert.equal(blocked!.commit,null);
  assert.equal(searchLibraryFiles(source!,"BUTTON").length,2);
  assert.equal(canEditLibraryFile(source!,source!.files[0]!),true);
  assert.equal(canEditLibraryFile(source!,source!.files[1]!),false);
  assert.equal(canEditLibraryFile(source!,source!.files[2]!),false);
  assert.equal(canEditLibraryFile({...source!,license:null},source!.files[0]!),false);
  assert.equal(canEditLibraryFile({...source!,id:"other"},source!.files[0]!),false);
  const unlicensed=parseLibraryManifest({...fixture,sources:[{...fixture.sources[0],license:null}]});
  assert.equal(unlicensed.sources[0]?.files[0]?.content,undefined);
  assert.throws(()=>parseLibraryManifest({...fixture,sources:[{...fixture.sources[0],files:[{path:"../../secret",kind:"source",content:"x"}]}]}));
});
test("candidate drafts bind owner storage key to exact upstream commit and path; export does not register or publish",()=>{
  const source=parseLibraryManifest(fixture).sources[0]!;const file=source.files[0]!;
  const draft=createSourceDraft(source,file,"export const n = 2;\n");
  assert.equal(sourceDraftKey(source,file),sourceDraftKey(source,file));
  assert.notEqual(sourceDraftKey(source,file),sourceDraftKey({...source,commit:"b".repeat(40)},file));
  assert.deepEqual(parseSourceDraft(JSON.stringify(draft),source,file),draft);
  assert.equal(parseSourceDraft(JSON.stringify(draft),{...source,commit:"b".repeat(40)},file),null);
  assert.equal(parseSourceDraft(JSON.stringify(draft),source,{...file,content:"changed upstream"}),null);
  const candidate=buildSourceCandidate(source,file,draft);
  assert.equal(candidate.status,"unreviewed");
  assert.equal(candidate.upstream.commit,source.commit);
  assert.equal(candidate.source,draft.content);
  assert.equal(candidate.upstream.path,file.path);
  assert.equal(candidate.upstream.license,"MIT");
  assert.equal(candidate.licenseNotice,null);
});
test("bounded review difference shows exact middle replacement including final newline",()=>{
  assert.deepEqual(sourceLineDifference("a\nb\nc\n","a\nx\nc\n"),{unchangedBefore:1,unchangedAfter:2,removed:["b"],added:["x"]});
  assert.deepEqual(sourceLineDifference("a\n","a"),{unchangedBefore:1,unchangedAfter:0,removed:[""],added:[]});
});
