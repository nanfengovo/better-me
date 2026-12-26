import assert from "node:assert/strict";
import test from "node:test";
import { CompositionBlockSchema } from "@better-me/agent-contracts";
import { probeCatalogInteraction } from "../src/kernel/catalog-interaction-proof.js";
import { hasExplicitPresentationRequest, validateExplicitPresentation } from "../src/kernel/reply-document-acceptance.js";

const request = "帮我理解一个带多个参数的可视化数学函数，能拖动参数、观察曲线变化、对比不同配置，并解释规律。";
const surface = (code:string, lang="bm-ui")=>"Example\n\n\x60\x60\x60"+lang+"\n"+code+"\n\x60\x60\x60";
const validate = async (question:string,code:string) => {
  const content=surface(code);
  const proof=await probeCatalogInteraction(content,question,new AbortController().signal);
  assert.ok(proof?.valid,JSON.stringify(proof));
  return ()=>validateExplicitPresentation(question,{content},proof);
};

test("a well-formed HTML sandbox alone proves none of the requested deliverables",()=>{
  const requests=["做一个交互式计算器。","Build an interactive workbench.","做一个交互式时间轴。","请生成一个交互对比表。","请生成一个联动面板并共享参数。","展示一个折线图。"];
  const accepted:string[]=[];
  for(const question of requests){
    assert.equal(hasExplicitPresentationRequest(question),true,question);
    for(const html of ["<p>Static note</p>","<button onclick='void 0'>Try</button>","<input type=range><script>let x=1;</script>"]){
      try{validateExplicitPresentation(question,{content:surface(html,"bm-html")});accepted.push(question);}
      catch(error){assert.match(String(error),/requested_/);}
    }
  }
  assert.deepEqual(accepted,[]);
  assert.doesNotThrow(()=>validateExplicitPresentation("Explain HTML.",{content:surface("<p>Example</p>","bm-html")}));
});

test("a supplied source must not be bypassed by handing in arbitrary grading code",async()=>{
  const markup='const [x,s]=useState("");const [d,done]=useState(false);return <Stack><Radio label="Colour" value={x} options={["red","blue"]} onChange={s}/><Button label="Submit" onClick={()=>done(true)}/>{d&&<Text text={x==="blue"?"Correct":"Incorrect"}/>}</Stack>;';
  const check=await validate("材料写着旗帜是红色。给我一道可以作答的题，答完解释原文依据。",markup);
  assert.throws(check,/requested_surface_control_missing/);
});

test("parameter exploration requires observable outputs even without explicit UI terminology",()=>{
  assert.equal(hasExplicitPresentationRequest(request),true);
  assert.throws(()=>validateExplicitPresentation(request,{content:"A curve is a line."}),/requested_/);
  for(const prompt of ["只用文字解释，不能拖动参数时如何理解曲线变化？","Write sample code to adjust two inputs and watch a plot change.","Explain what the sliders on a graph do."]){
    assert.doesNotThrow(()=>validateExplicitPresentation(prompt,{content:"Explanation."}),prompt);
  }
});

const chart=(values:string,baseline=true)=>'<Chart kind="line" labels={["a","b","c"]} series={['+
  (baseline?'{label:"Baseline",data:[0,1,2]},':'')+'{label:"Changed",data:'+values+'}]}/>';
const panel=(plot:string,second="y",control=true)=>'const [x,sx]=useState(2); const [y,sy]=useState(3);'+
  'return <Stack><Slider label="Rate" min={0} max={9} value={x} onChange={sx}/>'+
  (control?'<Slider label="Base" min={0} max={9} value={'+second+'} onChange={'+(second==="x"?"sx":"sy")+'}/>':'')+
  '<Metric label="Readout" value={x+y}/>'+plot+'</Stack>;';

test("each independent requested control drives plotted values and baseline comparison",async()=>{
  const dynamic=chart("[y,x+y,2*x+y]");
  for(const code of [panel(""),panel(chart("[0,1,2]")),panel(chart("[0,x,2*x]")),panel(dynamic,"x"),panel(dynamic,"y",false),panel(chart("[y,x+y,x*2+y]",false))]){
    assert.throws(await validate(request,code),/requested_/,code);
  }
  assert.doesNotThrow(await validate(request,panel(dynamic)));
  assert.doesNotThrow(await validate("Let me drag two sliders and see the graph update.",panel(chart("[y,x+y,2*x+y]",false))));
});

test("a plot can be the only output of numeric controls without a separate computed readout",async()=>{
  const plotOnly=panel(chart("[x+y,x+2*y,x+3*y]")).replace(/<Metric[^>]+\/>/u,"");
  assert.doesNotThrow(await validate(request,plotOnly));
  assert.throws(await validate("Create an interactive calculator.",plotOnly),/requested_presentation_missing/);
});

test("typed compositions cannot satisfy a plotted exploration by changing a counter",()=>{
  function composition(formula:string){
    return CompositionBlockSchema.parse({
      kind:"composition", root:"root", inputs:["a","b"].map(id=>({id,label:id,min:1,max:10,defaultValue:2,step:1})),
      nodes:[{kind:"stack",id:"root",children:["s","t","metric","plot"]},
        {kind:"slider",id:"s",input:"a"},{kind:"slider",id:"t",input:"b"},
        {kind:"metric",id:"metric",label:"Counter",formula:"a+b"},
        {kind:"boundChart",id:"plot",chartType:"line",series:[
          {name:"Original",data:[{label:"A",formula:"1"},{label:"B",formula:"2"}]},
          {name:"Variant",data:[{label:"A",formula:"a"},{label:"B",formula}]}]}]
    });
  }
  assert.throws(()=>validateExplicitPresentation(request,{content:"Result",blocks:[composition("a*2")]}),/requested_/);
  assert.doesNotThrow(()=>validateExplicitPresentation(request,{content:"Result",blocks:[composition("a+b")]}));
});

test("interactive visual evidence is tied to the requested output, not another button",async()=>{
  const request="Create an interactive line chart.";
  for(const code of [
    'return <Chart kind="line" labels={["a"]} data={[1]}/>;',
    'const [x,s]=useState(1);return <Stack><Button label="Next" onClick={()=>s(x+1)}/><Text text={String(x)}/><Chart kind="line" labels={["a","b"]} data={[2,3]}/></Stack>;',
    'const [x,s]=useState(1);return <Stack><Slider label="x" min={1} max={4} value={x} onChange={s}/><Chart kind="line" labels={["a","b"]} data={[2,3]}/><Chart kind="bar" labels={["a","b"]} data={[x,3]}/></Stack>;',
  ])assert.throws(await validate(request,code),/requested_/);
  assert.doesNotThrow(await validate(request,panel(chart("[y,x+y,2*x+y]"))));
});

test("an inert calculator formula is not a delivered calculator",()=>{
  const calculator={kind:"calculator" as const,inputs:[{id:"n",label:"Value",min:0,max:9,defaultValue:3}],outputs:[{label:"Cost",formula:"n-n"}]};
  assert.throws(()=>validateExplicitPresentation("Create an interactive calculator.",{content:"Result",blocks:[calculator]}),/requested_/);
});

test("independent curve controls cannot be substituted by columns or an unrelated scene",async()=>{
  const good=panel(chart("[y,x+y,2*x+y]"));
  assert.throws(await validate(request,good.replace('kind="line"','kind="bar"')),/requested_/);
  assert.doesNotThrow(await validate("让我拖动两个参数，让曲线随之变化，和初始配置对比。",good));
  for(const q of ["请让我拖动两个参数看曲线。","请用两个滑杆调节参数，观察曲线变化。"+"补充背景。".repeat(350)])
    assert.throws(()=>validateExplicitPresentation(q,{content:"Nothing here."}),/requested_/);
});

test("a control echo is not a computed output",async()=>{
  const q="Create an interactive calculator.";
  const slider='const [x,s]=useState(2);return <Stack><Slider label="x" min={0} max={10} value={x} onChange={s}/><Metric label="Echo" value={x}/></Stack>;';
  assert.throws(await validate(q,slider),/requested_/);
  assert.doesNotThrow(await validate(q,slider.replace('value={x}/>','value={x*3}/>')));
});

test("reading material mentioning interface elements does not cancel delivery of a quiz",()=>{
  const request="材料里提到了滑杆。再给我两道可作答的小题，提交后解释原文依据。";
  assert.throws(()=>validateExplicitPresentation(request,{content:"Nothing here."}),/requested_/);
});

test("an adjustment cannot silently reset a previously adjusted parameter",async()=>{
  const broken=panel(chart("[y,x+y,2*x+y]")).replace("onChange={sx}","onChange={v=>{sx(v);sy(3)}}").replace("onChange={sy}","onChange={v=>{sy(v);sx(2)}}");
  assert.throws(await validate(request,broken),/requested_/);
});

test("a display setting cannot serve as an additional question",async()=>{
  const q="Make an interactive quiz with two questions.";
  const quiz='const [m,sm]=useState(""); const [x,sx]=useState(""); const [d,sd]=useState(false);return <Stack><Radio label="Mode" value={m} options={["Light","Dark"]} onChange={sm}/><Radio label="Pick one" value={x} options={["A","B"]} onChange={sx}/><Button label="Submit" onClick={()=>sd(true)}/>{d&&<Text text={x==="B"?"Correct":"Try again"}/>}</Stack>;';
  assert.throws(await validate(q,quiz),/requested_surface_control_missing/);
  const pair=quiz.replace('label="Mode"', 'label="Night sky"').replace('</Stack>', '{d&&<Text text={m==="Dark"?"Yes":"No"}/>}</Stack>');
  assert.doesNotThrow(await validate(q,pair));
});

test("withholding hints before submission does not cancel an explicit quiz",()=>{
  for(const q of ["Make an interactive quiz with exactly three questions. Do not give me any answers beforehand.","请给我三道单选题。不要提前给我选项以外的提示。"]){
    assert.throws(()=>validateExplicitPresentation(q,{content:"Here is some prose."}),/requested_surface_control_missing/);
  }
});
