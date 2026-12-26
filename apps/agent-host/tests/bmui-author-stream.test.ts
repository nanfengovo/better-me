import assert from "node:assert/strict";
import test from "node:test";
import {
 BmuiAuthorStream, BMUI_GRAMMAR_VERSION, BMUI_CATALOG_VERSION,
 type BmuiAuthorUpdate
} from "../../../packages/agent-contracts/src/bmui-author-stream.js";

const scope={source:"model-presentation",grammarVersion:BMUI_GRAMMAR_VERSION,catalogVersion:BMUI_CATALOG_VERSION,responseId:"response-test",surfaceId:"surface-test"} as const;
const fenced=(content:string)=>"\x60\x60\x60bmui-view\n"+content+"\n\x60\x60\x60\n";
const logic=(content:string)=>"\x60\x60\x60bmui-js\n"+content+"\n\x60\x60\x60\n";
const parse=(chunks:string[])=>{
 const s=new BmuiAuthorStream(scope);
 return [...chunks.flatMap(chunk=>s.push(chunk)),...s.finish()];
};
const terminals=(updates:BmuiAuthorUpdate[])=>updates.filter(update=>update.kind==="unit"&&(update.status==="sealed"||update.status==="degraded"));
const semanticTerminals=(updates:BmuiAuthorUpdate[])=>terminals(updates).map(x=>{const {revision:_,...rest}=x;return rest;});
const irregular=(text:string)=>{
 const chunks:string[]=[]; let cursor=0;
 while(cursor<text.length){const width=(cursor*13)%19+1;chunks.push(text.slice(cursor,cursor+width));cursor+=width;}
 return chunks;
};

test("explicit trusted presentation version and provenance required",()=>{
 assert.throws(()=>new BmuiAuthorStream({...scope,source:"tool-content"} as never));
 assert.throws(()=>new BmuiAuthorStream({...scope,grammarVersion:"other"} as never));
});

test("complete opening tags and independent children display before parent or fence close; identity and prior snapshots unchanged",()=>{
 const s=new BmuiAuthorStream(scope);
 const start=s.push("\x60\x60\x60bmui-view\n<Stack key=\"layout.flow\"");
 assert.deepEqual(start.map(u=>u.kind==="unit"&&u.status),["declared"]);
 const opened=s.push(">");
 assert.equal(opened[0]?.kind,"unit");
 assert.equal(opened[0]?.status,"preview");
 assert.deepEqual(opened[0]?.projection?.view.nodes,[{id:"k:layout:flow",kind:"stack",direction:"column",children:[]}]);
 const child=s.push('<Heading key="headline" text="预算概览"/>');
 assert.equal(child[0]?.status,"preview");
 assert.equal(child[0]?.projection?.view.root,"k:layout:flow");
 assert.deepEqual(child[0]?.projection?.view.nodes[0],{id:"k:layout:flow",kind:"stack",direction:"column",children:["k:headline"]});
 assert.deepEqual(opened[0]?.projection?.view.nodes[0],{id:"k:layout:flow",kind:"stack",direction:"column",children:[]});
 assert.deepEqual(s.push('<Metric label="预算" value="未完'),[]);
 const appended=s.push('成的字段"/>');
 assert.equal(appended[0]?.projection?.view.nodes.length,3);
 const result=s.push("</Stack>\n\x60\x60\x60\n");
 assert.equal(result[0]?.status,"sealed");
 assert.equal(result[0]?.projection?.view.nodes.length,3);
 assert.deepEqual(s.finish(),[]);
 assert.deepEqual(s.push(fenced("<Heading text=\"late\"/>")),[]);
});

test("travel budget and engineering experiment have equivalent final projections for character, random-sized and whole chunks",()=>{
 const travel=fenced('<Stack direction="column"><Heading text="预算 👩‍💻"/><Grid columns={2}><Metric label="住宿" value="320 元"/><Text variant="caption" text="仅为假设"/></Grid></Stack>');
 const experiment=fenced('<Grid key="test" columns={3}>\n<Text text="温度 \\u00b0C"/><Metric key="pressure" label="压力" value="101.3 kPa"/><Metric label="采样" value="36"/>\n</Grid>');
 const sources="## Normal Markdown\n"+travel+"\n普通正文\n"+experiment;
 const whole=semanticTerminals(parse([sources]));
 assert.equal(whole.length,2);
 assert.equal(whole[0]?.status,"sealed");
 assert.deepEqual(semanticTerminals(parse(sources.split(""))),whole);
 assert.deepEqual(semanticTerminals(parse(irregular(sources))),whole);
 assert.notEqual(whole[0]?.unitId,whole[1]?.unitId);
 assert.ok(whole[0]?.projection?.view.nodes.some(n=>n.kind==="text"&&n.text==="预算 👩‍💻"));
});

test("ordinary markdown code samples and quoted fences never enter the view parser",()=>{
 const source="\x60\x60\x60\x60markdown\n"+fenced('<Heading text="quoted"/>')+"\x60\x60\x60\x60\n"+
 "~~~ts\n"+fenced('<Heading text="ordinary"/>')+"~~~\n"+
 "> \x60\x60\x60bmui-view\n> <Heading text=\"quote\"/>\n> \x60\x60\x60\n"+
 fenced('<Heading text="actually authored"/>');
 const updates=terminals(parse(irregular(source)));
 assert.equal(updates.length,1);
 assert.equal(updates[0]?.status,"sealed");
 assert.ok(updates[0]?.projection?.view.nodes.some(n=>n.kind==="text"&&n.text==="actually authored"));
});

test("unknown tags, props, duplicate keys and mismatched close fail closed; subsequent independent units survive",()=>{
 const cases=[
 '<Stack><script text="bad"/></Stack>',
 '<Heading text="bad" onclick="run"/>',
 '<Metric label="bad" value={globalThis.fetch("secret")}/>',
 '<Stack><Text key="same" text="first"/><Text key="same" text="duplicate"/></Stack>',
 '<Stack><Grid columns={2}></Stack></Grid>',
 '<Grid columns={7}/>',
 '<Heading text="x" text="y"/>',
 '<Stack {...anything}/>',
 '<Text text="x"/><Text text="second root"/>',
 '<Stack>raw executable code</Stack>',
 '<Heading text="not finished/>',
 ];
 for(const content of cases){
  const s=new BmuiAuthorStream(scope);
  const updates=[...s.push(fenced(content)),...s.push(fenced('<Text text="independent"/>')),...s.finish()];
  const final=terminals(updates);
  assert.deepEqual(final.map(u=>u.status),["degraded","sealed"],content);
  assert.equal(final[0]?.projection,undefined,content);
  assert.ok(!JSON.stringify(final[0]).includes("secret"));
 }
});

test("visible provisional unit is explicitly revoked on corrupt append or EOF truncation",()=>{
 const s=new BmuiAuthorStream(scope);
 const early=s.push("\x60\x60\x60bmui-view\n<Stack><Text text=\"validated\"/>");
 assert.equal(early[0]?.status,"preview");
 const invalid=s.push("<Unknown/>");
 assert.equal(invalid[0]?.status,"degraded");
 assert.equal(invalid[0]?.projection,undefined);
 assert.deepEqual(s.push("\n\x60\x60\x60\n"),[]);
 const t=new BmuiAuthorStream(scope);
 assert.equal(t.push("\x60\x60\x60bmui-view\n<Stack>")[0]?.status,"preview");
 assert.equal(t.finish()[0]?.status,"degraded");
});

test("JS is neither compiled nor emitted: complete and truncated logic is isolated from safe static sibling views",()=>{
 const dangerous="const secret = globalThis.fetch('private-token');";
 const response=logic(dangerous)+fenced('<Text text="safe static"/>');
 const updates=parse(response.split(""));
 assert.deepEqual(terminals(updates).map(u=>u.status),["degraded","sealed"]);
 assert.equal(JSON.stringify(updates).includes("private-token"),false);
 assert.deepEqual(terminals(parse(["\x60\x60\x60bmui-js\n"+dangerous])).map(x=>x.status),["degraded"]);
});

test("budget, depth and malformed literal prevent partial unsafe promotion",()=>{
 const depth="<Stack>".repeat(18)+"</Stack>".repeat(18);
 for(const input of [depth,'<Text text="'+("a".repeat(5000))+'"/>','<Metric label="bad" value="\u0000"/>','<Text key="__proto__" text="bad"/>']){
  assert.equal(terminals(parse([fenced(input)]))[0]?.status,"degraded");
 }
});

test("oversized ordinary Markdown fence cannot hide nested author syntax",()=>{
 const source="\x60\x60\x60\x60"+("a".repeat(4500))+"\n"+fenced('<Heading text="should not parse"/>')+"\x60\x60\x60\x60\n";
 const updates=parse(irregular(source));
 assert.ok(updates.some(u=>u.kind==="stream_error"&&u.status==="degraded"));
 assert.equal(updates.some(u=>u.status==="sealed"),false);
});

test("literal escaping, CRLF and explicit key identity across reordering",()=>{
 const first='<Stack key="same.root"><Text key="a" text="a > b \\"quote\\""/><Metric key="b" label="value" value={123}/></Stack>';
 const next='<Stack key="same.root"><Metric key="b" label="value" value={456}/><Text key="a" text="a > b \\"quote\\""/></Stack>';
 const a=terminals(parse(irregular(fenced(first).replaceAll("\n","\r\n"))))[0]?.projection;
 const b=terminals(parse([fenced(next)]))[0]?.projection;
 assert.ok(a&&b);
 assert.equal(a.view.root,b.view.root);
 assert.deepEqual(a.view.nodes.map(n=>n.id).sort(),b.view.nodes.map(n=>n.id).sort());
 assert.ok(a.view.nodes.some(n=>n.kind==="text"&&n.text==='a > b "quote"'));
});
