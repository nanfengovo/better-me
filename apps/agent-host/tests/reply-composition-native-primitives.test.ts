import assert from "node:assert/strict";
import test from "node:test";
import { CompositionBlockSchema, applyCompositionLocalButton, projectCompositionScene, isSafeCompositionPath,
  replyDocumentSemanticIssues, riskTierForReplyUiBlock } from "@better-me/agent-contracts";

const source={kind:"composition",root:"layout",inputs:[
  {id:"x",label:"Horizontal",min:0,max:100,defaultValue:20,step:1},
  {id:"y",label:"Vertical",min:0,max:100,defaultValue:40,step:1},
],nodes:[
  {id:"layout",kind:"grid",columns:2,columnWidths:[2,1],gap:"md",align:"start",justify:"between",children:["heading","controls","view","divider","status","caption"]},
  {id:"heading",kind:"heading",text:"Scene",level:2,columnSpan:2},
  {id:"controls",kind:"stack",direction:"row",gap:"sm",align:"center",children:["slider","swap","reset"]},
  {id:"slider",kind:"slider",input:"x"},
  {id:"swap",kind:"localButton",label:"Swap",updates:[{input:"x",formula:"y"},{input:"y",formula:"x"}]},
  {id:"reset",kind:"localButton",label:"Reset",updates:[{input:"x",formula:"20"},{input:"y",formula:"40"}],disabledWhen:"eq(x,20)*eq(y,40)"},
  {id:"view",kind:"scene",viewBox:[0,0,100,100],shapes:[
    {id:"rect",kind:"rect",x:0,y:0,width:"x",height:"y",tone:"info"},
    {id:"circle",kind:"circle",cx:"x",cy:"y",r:4,tone:"success"},
    {id:"line",kind:"line",x1:0,y1:0,x2:"x",y2:"y"},
    {id:"label",kind:"text",x:4,y:4,text:"Horizontal",value:"x",unit:"px"},
    {id:"poly",kind:"polygon",points:[[0,0],["x",0],["x","y"]]},
    {id:"path",kind:"path",d:"M 0 0 L 20 20 Q 25 5 50 20 Z",tone:"accent"},
  ]},
  {id:"divider",kind:"divider",columnSpan:2},
  {id:"status",kind:"badge",text:"Local",tone:"success"},
  {id:"caption",kind:"text",text:"A user-authored scene",variant:"caption"},
]};
function fixture(){return CompositionBlockSchema.parse(source);}
test("generic composition layouts, semantic primitive nodes and all safe vector shapes project from shared numeric state",()=>{
  const block=fixture();
  assert.deepEqual(replyDocumentSemanticIssues([block]),[]);
  assert.equal(riskTierForReplyUiBlock(block),"local_only");
  const scene=block.nodes.find(node=>node.kind==="scene")!;
  assert.equal(scene.kind,"scene");
  const initial=projectCompositionScene(scene,{x:20,y:40})!;
  assert.deepEqual(initial.viewBox,[0,0,100,100]);
  assert.deepEqual(initial.shapes.map(shape=>shape.kind),["rect","circle","line","text","polygon","path"]);
  assert.deepEqual(initial.shapes[0],{id:"rect",kind:"rect",x:0,y:0,width:20,height:40,tone:"info",visible:true});
  assert.deepEqual(initial.shapes[4],{id:"poly",kind:"polygon",points:[[0,0],[20,0],[20,40]],tone:"neutral",visible:true});
  const revised=projectCompositionScene(scene,{x:48,y:31})!;
  assert.equal(revised.shapes[1]?.kind==="circle"&&revised.shapes[1].cx,48);
  assert.equal(revised.shapes[3]?.kind==="text"&&revised.shapes[3].value,48);
});
test("local buttons use a single old snapshot, no permission or external action, and reject entire invalid update",()=>{
  const block=fixture();
  const swap=block.nodes.find(node=>node.id==="swap")!;
  const reset=block.nodes.find(node=>node.id==="reset")!;
  assert.equal(swap.kind,"localButton");assert.equal(reset.kind,"localButton");
  const previous={x:20,y:40};
  assert.deepEqual(applyCompositionLocalButton(block,swap,previous),{x:40,y:20});
  assert.deepEqual(previous,{x:20,y:40});
  assert.equal(applyCompositionLocalButton(block,reset,previous),null,"disabled action cannot run");
  assert.deepEqual(applyCompositionLocalButton(block,reset,{x:40,y:20}),previous);
  const invalid=CompositionBlockSchema.parse({...source,nodes:source.nodes.map(n=>n.id==="swap"?{...n,updates:[{input:"x",formula:"y"},{input:"y",formula:"1000"}]}:n)});
  const invalidButton=invalid.nodes.find(n=>n.id==="swap")!;
  assert.equal(invalidButton.kind,"localButton");
  assert.equal(applyCompositionLocalButton(invalid,invalidButton,previous),null);
  assert.deepEqual(previous,{x:20,y:40});
});
test("unsafe path, undeclared variables, duplicate shape IDs, malformed layout and network-like attributes are rejected",()=>{
  for(const d of ["<svg onload=alert(1)>","M 0 0 L 1 1 url(https://example.com)","M 0 0 L 1","M 0 0 L 100000 0","M 0 0 A 5 5 0 0 0 7 7","L 0 0","M 0 0","M 0 0 L 2 2 Z 7"])assert.equal(isSafeCompositionPath(d),false,d);
  for(const replacement of [
    {id:"view",kind:"scene",shapes:[{id:"p",kind:"path",d:"<script/>"}]},
    {id:"view",kind:"scene",shapes:[{id:"p",kind:"circle",cx:"secret",cy:0,r:2}]},
    {id:"view",kind:"scene",shapes:[{id:"p",kind:"circle",cx:0,cy:0,r:2},{id:"p",kind:"circle",cx:0,cy:0,r:2}]},
    {id:"view",kind:"scene",shapes:[{id:"p",kind:"rect",x:0,y:0,width:2,height:2,url:"https://example.invalid"}]},
    {id:"view",kind:"localButton",label:"Write",updates:[{input:"external",formula:"2"}]},
  ])assert.equal(CompositionBlockSchema.safeParse({...source,nodes:source.nodes.map(n=>n.id==="view"?replacement:n)}).success,false);
  assert.equal(CompositionBlockSchema.safeParse({...source,nodes:source.nodes.map(n=>n.id==="layout"?{...n,columnWidths:[1,2,3]}:n)}).success,false);
});

test("atomic local actions honor declared steps, discrete options, and authoritative node ID; no forged update",()=>{
  const candidate={...source,nodes:source.nodes.map(node=>node.id==="slider"?{id:"slider",kind:"select",input:"x",options:[{label:"20",value:20},{label:"40",value:40}]}:node)};
  const selected=CompositionBlockSchema.parse(candidate);
  const swap=selected.nodes.find(node=>node.id==="swap")!;
  assert.equal(swap.kind,"localButton");
  assert.deepEqual(applyCompositionLocalButton(selected,swap,{x:20,y:40}),{x:40,y:20});
  assert.equal(applyCompositionLocalButton(selected,swap,{x:20,y:41}),null,"discrete option rejected");
  assert.equal(applyCompositionLocalButton(selected,swap,{x:20,y:40.5}),null,"fractional assignment rejected atomically");
  assert.deepEqual(applyCompositionLocalButton(selected,{...swap,updates:[{input:"x",formula:"100"}]},{x:20,y:40}),{x:40,y:20},"caller cannot replace admitted button behavior");
});

test("scene projection rejects non-finite or impossible geometry and does not silently use a zero",()=>{
  const invalid=CompositionBlockSchema.parse({...source,nodes:source.nodes.map(n=>n.id==="view"?{id:"view",kind:"scene",shapes:[{id:"p",kind:"rect",x:0,y:0,width:"10-x",height:2}]}:n)});
  const scene=invalid.nodes.find(n=>n.id==="view")!;
  assert.equal(scene.kind,"scene");
  assert.equal(projectCompositionScene(scene,{x:20,y:40}),null);
  assert.match(replyDocumentSemanticIssues([invalid]).join(" "),/scene initial geometry/);
  assert.equal(CompositionBlockSchema.safeParse({...source,nodes:source.nodes.map(n=>n.id==="view"?{id:"view",kind:"scene",shapes:[{id:"p",kind:"circle",cx:0,cy:0,r:-1}]}:n)}).success,false);
  assert.equal(CompositionBlockSchema.safeParse({...source,nodes:source.nodes.map(n=>n.id==="heading"?{...n,columnSpan:3}:n)}).success,false);
});

test("model-directed vector visual syntax projects bounded semantic paint, hierarchy and responsive size without legacy changes",()=>{
  const styled=CompositionBlockSchema.parse({...source,nodes:source.nodes.map(node=>node.id!=="view"?node:{
    ...node,height:340,background:"surface",shapes:[
      {id:"surface",kind:"rect",x:0,y:0,width:100,height:80,fill:"solid",fillTone:"info",stroke:"muted",strokeTone:"neutral",strokeWidth:0.5,cornerRadius:4},
      {id:"rule",kind:"line",x1:10,y1:40,x2:90,y2:40,stroke:"strong",dash:"dashed",strokeWidth:2},
      {id:"caption",kind:"text",x:50,y:18,text:"Example heading",anchor:"middle",textSize:7,weight:"bold",fillTone:"accent"},
    ]
  })});
  const node=styled.nodes.find(item=>item.kind==="scene")!;
  assert.equal(node.kind,"scene");
  const view=projectCompositionScene(node,{x:20,y:40})!;
  assert.equal(view.height,340);
  assert.equal(view.background,"surface");
  assert.deepEqual(view.shapes[0],{kind:"rect",id:"surface",x:0,y:0,width:100,height:80,tone:"neutral",visible:true,fill:"solid",fillTone:"info",stroke:"muted",strokeTone:"neutral",strokeWidth:0.5,cornerRadius:4});
  assert.equal(view.shapes[1]?.dash,"dashed");
  assert.equal(view.shapes[2]?.kind==="text"&&view.shapes[2].anchor,"middle");
  assert.equal(view.shapes[2]?.kind==="text"&&view.shapes[2].textSize,7);
  assert.equal(view.shapes[2]?.kind==="text"&&view.shapes[2].weight,"bold");
  const old=fixture().nodes.find(item=>item.kind==="scene")!;
  assert.equal(old.kind,"scene");
  const legacy=projectCompositionScene(old,{x:20,y:40})!;
  assert.equal(legacy.height,undefined);
  assert.equal(legacy.shapes[0]?.fill,undefined);
});

test("paint grammar rejects URLs, arbitrary color/CSS and excessive sizes rather than silently trusting the model",()=>{
  for(const extra of [
    {fill:"url(https://example.invalid/a.svg)"},{fillTone:"#ff0000"},{strokeTone:"currentColor"},{strokeWidth:-1},{strokeWidth:99},
    {dash:"10 20 30"},{style:{fill:"red"}},{background:"url(https://example.invalid)"},{cornerRadius:-9},{cornerRadius:1001},
  ]){
    const bad={...source,nodes:source.nodes.map(node=>node.id!=="view"?node:{
      ...node,shapes:[{id:"r",kind:"rect",x:0,y:0,width:20,height:20,...extra}]
    })};
    assert.equal(CompositionBlockSchema.safeParse(bad).success,false,JSON.stringify(extra));
  }
  for(const nodeExtra of [{height:2000},{height:0},{height:"100vh"},{background:"javascript:alert(1)"}]){
    assert.equal(CompositionBlockSchema.safeParse({...source,nodes:source.nodes.map(node=>node.id==="view"?{...node,...nodeExtra}:node)}).success,false);
  }
  assert.equal(CompositionBlockSchema.safeParse({...source,nodes:source.nodes.map(node=>node.id==="view"?{...node,shapes:[{id:"t",kind:"text",x:0,y:0,text:"T",textSize:200,weight:"900",anchor:"url(x)"}]}:node)}).success,false);
});

test("bound curves are reusable typed geometry driven by declared inputs, not static SVG interpolation",async()=>{
  const {inspectCompositionInteraction}=await import("../src/kernel/interactive-fulfillment.js");
  const block=CompositionBlockSchema.parse({...source,nodes:source.nodes.map(n=>n.id==="view"?{...n,shapes:[
    {id:"curve",kind:"boundPath",segments:[["M",0,0],["Q","x/2","y","x",0],["L","x","y"]],stroke:"strong"},
  ]}:n)});
  const scene=block.nodes.find(n=>n.kind==="scene")!;
  assert.equal(scene.kind,"scene");
  const initial=projectCompositionScene(scene,{x:20,y:40})?.shapes[0];
  const revised=projectCompositionScene(scene,{x:48,y:31})?.shapes[0];
  assert.equal(initial?.kind==="path"&&initial.d,"M 0 0 Q 10 40 20 0 L 20 40");
  assert.equal(revised?.kind==="path"&&revised.d,"M 0 0 Q 24 31 48 0 L 48 31");
  assert.deepEqual(replyDocumentSemanticIssues([block]),[]);
  assert.equal(inspectCompositionInteraction(block).geometryChanged,true);
  assert.equal(inspectCompositionInteraction(block).invalid,false);
});

test("bound paths reject arbitrary source, unknown coordinates, invalid commands and excessive evaluation work",()=>{
  const shape=(segments:unknown,extra:Record<string,unknown>={})=>({...source,nodes:source.nodes.map(n=>n.id==="view"?{...n,shapes:[{id:"curve",kind:"boundPath",segments,...extra}]}:n)});
  for(const bad of [
    [["L",0,0],["Q","x","y",20,20]], [["M",0,0],["Z"]],
    [["M",0,0],["A",1,1,0,0,0,10,10]], [["M",0,0],["Q","secret",0,10,10]],
    [["M",0,0],["L","Math.sin(x)",0]], [["M",0,0],["L","<svg>",0]],
    [["M",0,0],["L",1]], [["M",0,0],["L",10001,0]],
    [["M",0,0],...Array.from({length:32},()=>["L","x","y"])],
  ])assert.equal(CompositionBlockSchema.safeParse(shape(bad)).success,false,JSON.stringify(bad));
  assert.equal(CompositionBlockSchema.safeParse(shape([["M",0,0],["L","x",0]],{d:"M 0 0 L 2 2"})).success,false);
  const invalid=CompositionBlockSchema.parse(shape([["M",0,0],["L","1/(x-20)",0]]));
  const scene=invalid.nodes.find(n=>n.kind==="scene")!;
  assert.equal(scene.kind,"scene");
  assert.equal(projectCompositionScene(scene,{x:20,y:40}),null);
  assert.match(replyDocumentSemanticIssues([invalid]).join(" "),/scene initial geometry/);
});

test("aggregate path work is bounded, and unsafe intermediate user states fail the real interaction probe",async()=>{
  const {inspectCompositionInteraction}=await import("../src/kernel/interactive-fulfillment.js");
  const large={kind:"boundPath",segments:[["M",0,0],...Array.from({length:22},()=>["C","x",0,"x",0,"x",1])]};
  const over={...source,nodes:source.nodes.map(n=>n.id==="view"?{...n,shapes:[{id:"a",...large},{id:"b",...large}]}:n)};
  assert.equal(CompositionBlockSchema.safeParse(over).success,false);
  const candidate=CompositionBlockSchema.parse({...source,nodes:source.nodes.map(n=>n.id==="view"?{...n,shapes:[{id:"curve",kind:"boundPath",segments:[["M",0,0],["L","1/x","y"]]}]}:n)});
  assert.deepEqual(replyDocumentSemanticIssues([candidate]),[]);
  assert.equal(inspectCompositionInteraction(candidate).invalid,true,"slider min x=0 exposes singular geometry");
});
