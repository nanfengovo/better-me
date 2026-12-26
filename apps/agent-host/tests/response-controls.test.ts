import assert from "node:assert/strict";
import test from "node:test";
import {evaluateInteractiveUiInQuickJs,scanInteractiveUiMarkdown} from "@better-me/agent-contracts";
import {getQuickJS} from "quickjs-emscripten";
import {probeCatalogInteraction} from "../src/kernel/catalog-interaction-proof.js";
import {distinctChoiceFeedback} from "../src/kernel/choice-feedback.js";
import {parseSourceFreeMarkdownReply} from "../src/kernel/markdown-reply-wire.js";
import {careerTaskProtocol,PlainChatReplySchema} from "../src/kernel/model-protocol.js";
import {normalizeControlWire,requestedChoiceCount,requestedResponseControl} from "../src/kernel/response-controls.js";
import {validateExplicitPresentation} from "../src/kernel/reply-document-acceptance.js";

const choice = "帮我读一下这份虚构通知，出两道可以作答的题，答完再解释原文依据。";
const draft = "给一个可编辑的小练习，让我先写再给反馈。";
const passage = "The exhibit opens Monday. Tickets are free on Tuesday.";
const first = {prompt:"When does the exhibit open?", options:["Monday","Tuesday"], answer:"Monday", explanation:"This is the opening day.", evidence:"opens Monday"};
const second = {prompt:"When are tickets free?", options:["Sunday","Tuesday"], answer:"Tuesday", explanation:"This concerns the ticket price.", evidence:"free on Tuesday"};
const wire=(data:unknown)=>passage+"\n\n\x60\x60\x60bm-form\n"+JSON.stringify(data)+"\n\x60\x60\x60";
const signal = new AbortController().signal;

test("an explicit refusal or discussion of a quiz does not request a control",()=>{
  for(const request of [
    "不要出单选题，只讲解例句。","请不要给我单选题。","只解释答案，不要给交互题。","‘出两道单选题’是什么意思？",
    "Do not make an interactive quiz.","No multiple-choice quiz, just explain.","Don't give me an interactive quiz.",
    "Explain how an interactive quiz works.","I reviewed an interactive quiz yesterday.","出两题。",
  ]){
    assert.equal(requestedResponseControl(request),undefined,request);
    assert.doesNotThrow(()=>validateExplicitPresentation(request,{content:"Explanation."}),request);
  }
});

test("a direct request to click answers carries the requested count through acceptance",()=>{
  for(const request of [
    "出两道可以点击作答的选择题。","出两道可点击的选择题，选完再给出解释。",
    "出两道可以直接点选答案的题，不要提前揭晓答案。","Create two multiple-choice questions I can answer.",
  ]){
    assert.equal(requestedResponseControl(request),"choice",request);
    assert.equal(requestedChoiceCount(request),2,request);
    assert.throws(()=>validateExplicitPresentation(request,{content:"Here is your quiz."}),/requested_surface_control_missing/);
  }
});

test("English requests for an editable writing exercise are distinct from a discussion or a supplied solution",()=>{
  for(const request of [
    "Give me a fictional incident and an editable practice response. Let me write first.",
    "Please provide an editable writing exercise with feedback after I submit.",
    "I want an editable response field for practice.",
  ])assert.equal(requestedResponseControl(request),"draft",request);
  for(const request of [
    "What is an editable writing exercise?",
    "I reviewed an editable writing exercise yesterday.",
    "Don't give me an editable writing exercise.",
    "Give me a story but no editable writing exercise.",
    "Don't provide an editable response field for practice.",
    "Give me an editable sample response to copy.",
    "Explain the phrase ‘give me an editable writing exercise’.",
    "Give me an editable writing exercise. Text only.",
  ])assert.equal(requestedResponseControl(request),undefined,request);
});

test("definitions, discussions and fenced examples never activate a practice editor",()=>{
  for(const request of [
    "Give me a definition of an editable writing exercise.",
    "I need an explanation of an editable response field.",
    "Please provide a short description of an editable practice response.",
    "I want a discussion about an editable answer field.",
    "Give me an example of an editable writing exercise.",
    "Give me tips on how to build an editable response field.",
    "~~~text\nGive me an editable writing exercise.\n~~~",
    "~~~~md\n~~~\nGive me an editable writing exercise.\n~~~\n~~~~",
    "\x60\x60\x60\x60md\n\x60\x60\x60\nI want an editable practice draft.\n\x60\x60\x60\n\x60\x60\x60\x60",
    "Explain this example.\n~~~markdown\nGive me an editable writing exercise.",
    "~~~\nGive me an editable writing exercise.\n\x60\x60\x60\nI want an editable practice answer.",
  ]){
    assert.equal(requestedResponseControl(request),undefined,request);
    assert.doesNotThrow(()=>validateExplicitPresentation(request,{content:"Here is an explanation."}),request);
  }
  for(const request of [
    "Give me a fictional incident and an editable practice response. Let me write first.",
    "Give me a short explanation and an editable response field.",
    "I need an example of a status report. Give me an editable writing exercise.",
    "~~~text\nI need an explanation of an editable response field.\n~~~\nGive me an editable writing exercise.",
  ])assert.equal(requestedResponseControl(request),"draft",request);
});

test("an unrelated legacy block cannot replace an answer sheet or an editable draft",()=>{
  const reply=PlainChatReplySchema.parse({kind:"reply",content:"Look at these numbers.",blocks:[
    {kind:"calculator",title:"Unrelated",inputs:[{id:"x",label:"X",min:0,max:5,defaultValue:2}],outputs:[{label:"Y",formula:"x*2"}]},
  ]});
  for(const request of [choice,draft,"Make an interactive quiz.","Let me edit my draft and get feedback."]){
    assert.throws(()=>validateExplicitPresentation(request,reply),/requested_(?:surface|text)_control_missing/);
  }
});

test("formatting an option ID or display name does not add feedback",()=>{
  const options=[{value:"a",label:"Morning"},{value:"b",label:"Evening"}];
  const distinct=(a:string,b:string)=>distinctChoiceFeedback([a],[b],options,"a","b");
  assert.equal(distinct("You selected “Morning”", "You selected ‘Evening’"),false);
  assert.equal(distinct("已提交　Ａ", "已提交 B"),false);
  assert.equal(distinct("Morning — correct", "Evening — please try again"),true);
  assert.equal(distinctChoiceFeedback(["You chose .*"], ["You chose [x]"], [".*","[x]"], ".*", "[x]"),false);
});
test("only feedback that depends on the submitted choice counts as a result",async()=>{
  const request="Make a short quiz. Let me choose an answer and show feedback after I submit.";
  const render=(body:string)=>"Answer here.\n\x60\x60\x60bm-ui\n"+
    'const [x,setX]=useState(""); const [done,setDone]=useState(false);'+
    'return <Stack><Radio label="Day" value={x} options={["A","B"]} onChange={setX}/>'+
    '<Button label="Check" onClick={()=>setDone(true)}/>'+body+'</Stack>;\n\x60\x60\x60';
  for(const body of [
    '<Text text={done?"Dark":"Light"}/>','{done&&<Text text="Thanks!"/>}',
    '{done&&<Text text={"You selected "+x}/>}','{done&&<Callout title={"你选了 “"+x+"”"}>已提交</Callout>}',
  ]){
    const content=render(body);
    const proof=await probeCatalogInteraction(content,request,signal);
    assert.ok(proof?.valid&&proof.selection,JSON.stringify(proof));
    assert.throws(()=>validateExplicitPresentation(request,{content},proof),/requested_surface_control_missing/,body);
  }
  const content=render('{done&&<Text text={x==="A"?"Correct.":"Try again."}/>}');
  const proof=await probeCatalogInteraction(content,request,signal);
  assert.doesNotThrow(()=>validateExplicitPresentation(request,{content},proof));
});

test("a form that grades just its last selector cannot stand in for two answers",async()=>{
  const request="Make an interactive quiz with two questions.";
  const render=(feedback:string)=>"Answer both.\n\x60\x60\x60bm-ui\n"+
    'const [x,setX]=useState("");const [y,setY]=useState("");const [done,setDone]=useState(false);'+
    'return <Stack><Radio label="First" value={x} options={["A","B"]} onChange={setX}/>'+
    '<Radio label="Second" value={y} options={["A","B"]} onChange={setY}/>'+
    '<Button label="Check" disabled={!x||!y} onClick={()=>setDone(true)}/>'+
    '{done&&<Text text={'+feedback+'}/>}</Stack>;\n\x60\x60\x60';
  const secondOnly=render('y==="A"?"Correct.":"Try again."');
  const incomplete=await probeCatalogInteraction(secondOnly,request,signal);
  assert.equal(incomplete?.answeredChoices,2);
  assert.equal(incomplete?.submittedFeedback,false);
  const both=render('(x==="B"?"Right.":"Wrong.")+(y==="A"?"Correct.":"Try again.")');
  const complete=await probeCatalogInteraction(both,request,signal);
  assert.doesNotThrow(()=>validateExplicitPresentation(request,{content:both},complete));
});

test("a six-question response also works when the first two alternatives are both incorrect",async()=>{
  const request="Please make an interactive quiz with six questions.";
  const items=Array.from({length:6},(_,i)=>({...first,prompt:"Question "+i,options:["Tuesday","Wednesday","Monday"]}));
  const content=parseSourceFreeMarkdownReply(wire({items}),{request,kind:"choice"}).content;
  const proof=await probeCatalogInteraction(content,request,signal);
  assert.equal(proof?.answeredChoices,6,JSON.stringify(proof));
  assert.doesNotThrow(()=>validateExplicitPresentation(request,{content},proof));
});

test("specific response affordances are independent of subject, ordinary conversation stays ordinary",()=>{
  for(const prompt of [choice,"给我两个能答题的例子，最后再展示解释","用虚构数据出一道可选答案的交互题，提交后显示原文依据。","Make a short quiz. Let me choose an answer and show feedback after I submit."])assert.equal(requestedResponseControl(prompt),"choice",prompt);
  for(const prompt of [draft,"给我可编辑的多行写作区，写好后放到聊天草稿再发送。","请设计一个练习，让我输入自己的回答并获得点评。","Give me a writing exercise where I can edit my draft and get feedback."])assert.equal(requestedResponseControl(prompt),"draft",prompt);
  for(const prompt of ["早上好","我该怎么选岗位？","直接告诉我选择题的答案","逐句跟我练口语，等我回答后再追问","同事问‘让我选答案再提交’，这句话是什么意思？","不要设计选择题，只用文字解释","请用纯文本给我两个能答题的例子","怎么设计一个可选答案的交互题？","Write React code for an interactive quiz allowing me to choose an answer.","Review my draft. Could this be clearer?","Build a chart and show a slider.","给我三个例子方便讲解，不用作答。"])assert.equal(requestedResponseControl(prompt),undefined,prompt);
});

test("short parallel prose can omit the widget catalog only on plain automatic turns",()=>{
  const protocol=(opts:Record<string,unknown>)=>careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:false,uiMode:"auto",parallelProse:true,...opts});
  const compact=protocol({});
  assert.equal(compact.wireFormat,"markdown");
  assert.match(compact.instructions,/each requested language/i);
  assert.doesNotMatch(compact.instructions,/bm-ui|Textarea|triple backtick|jsx/i);
  for(const opts of [{uiMode:"text"},{uiMode:"interactive"},{responseControl:"choice"},{responseControl:"draft"},{program:true}])
    assert.throws(()=>protocol(opts));
});

test("only the Host-negotiated reply-only wire advertises bounded response data",()=>{
  const protocol=(opts:Record<string,unknown>)=>careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:false,...opts});
  assert.match(protocol({uiMode:"auto",responseControl:"choice"}).instructions,/bm-form/);
  assert.match(protocol({uiMode:"interactive",responseControl:"draft"}).instructions,/bm-form/);
  assert.doesNotMatch(protocol({uiMode:"auto"}).instructions,/bm-form/);
  assert.throws(()=>protocol({uiMode:"text",responseControl:"draft"}));
  assert.throws(()=>protocol({uiMode:"auto",program:true,authorProfile:"program-jsx-experiment",responseControl:"choice"}));
});

test("multi-choice state must survive every selection and show actual feedback on submit",async()=>{
  const content=parseSourceFreeMarkdownReply(wire({items:[first,second]}),{kind:"choice",request:choice}).content;
  assert.ok(content.startsWith(passage));assert.doesNotMatch(content,/bm-form/);
  const proof=await probeCatalogInteraction(content,choice,signal);
  assert.equal(proof?.valid,true,JSON.stringify(proof));
  assert.equal(proof?.submittedFeedback,true,JSON.stringify(proof));
  assert.equal(proof?.answeredChoices,2);
  assert.doesNotThrow(()=>validateExplicitPresentation(choice,{content},proof));
  assert.throws(()=>validateExplicitPresentation(choice,{content:passage}),/requested_/);
  const noSubmit="It is a quiz.\n\x60\x60\x60bm-ui\nconst [x,s]=useState('');return <Stack><Radio options={['A','B']} value={x} onChange={s}/><Progress value={x?1:0} max={1}/><Button label='Check' onClick={()=>{}}/></Stack>;\n\x60\x60\x60";
  const invalid=await probeCatalogInteraction(noSubmit,choice,signal);
  assert.throws(()=>validateExplicitPresentation(choice,{content:noSubmit},invalid),/requested_/);
});

test("a draft is editable, resettable and staged exactly, never auto-sent or graded by a keyword",async()=>{
  const content=parseSourceFreeMarkdownReply(wire({label:"Your reply",placeholder:"What would you recommend?"}),{kind:"draft",request:draft}).content;
  const proof=await probeCatalogInteraction(content,draft,signal);
  assert.ok(proof?.valid&&proof.edited===1&&proof.reset&&proof.stageDraft,JSON.stringify(proof));
  assert.doesNotThrow(()=>validateExplicitPresentation(draft,{content},proof));
  assert.throws(()=>validateExplicitPresentation(draft,{content:passage}),/requested_/);
});

const labelHint="what the user should write";
test("draft instructions reserve the literal label key instead of illustrating it with a schema hint",()=>{
  const {instructions}=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:false,uiMode:"interactive",responseControl:"draft"});
  assert.match(instructions,/required (?:JSON )?key (?:is )?"label"/i);
  assert.match(instructions,/short (?:field )?label/i);
  assert.match(instructions,/exercise/i);
  assert.match(instructions,/do not ask .*materials/i);
  assert.doesNotMatch(instructions,/what the user should write/i);
});

test("writing practice preserves the requested task and leaves the first answer to the learner",()=>{
  const {instructions}=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:false,uiMode:"auto",responseControl:"draft"});
  assert.match(instructions,/preserve the requested writing task/i);
  assert.match(instructions,/no sample answer/i);
  assert.match(instructions,/strings, never nested/i);
  const context={kind:"draft" as const,request:"Give me a fictional museum scenario. Let me edit my response and submit it for feedback."};
  assert.throws(()=>parseSourceFreeMarkdownReply(wire({label:{"Your response":"A completed solution"}}),context));
});

test("complete draft descriptions render as literal instructions beside an empty, localized editor",async()=>{
  const engine=await getQuickJS();
  const recorded="Please provide the code snippet you would like me to review for a fictional project. Once you have written it, send it to me, and I will provide feedback based on code quality, style, and architectural alignment with industry best practices.";
  assert.equal(recorded.length,241);
  const example='请为这段虚构示例撰写评论。\n\n\x60\x60\x60python\nkey = f"user:{user_id}"\nif a < b:\n    print(key)\n\x60\x60\x60\n';
  for(const {label,placeholder,locale} of [
    {label:recorded,placeholder:"Write your code here.",locale:"en"},
    {label:example.padEnd(1199,"文")+"。",placeholder:undefined,locale:"zh"},
  ] as const){
    const raw=wire({label,placeholder});
    const result=parseSourceFreeMarkdownReply(locale==="en"?raw.slice(passage.length):raw,{kind:"draft",request:draft});
    if(locale==="zh")assert.ok(result.content.startsWith(passage));
    const blocks=scanInteractiveUiMarkdown(result.content).filter(s=>s.kind==="interactive-ui").map((s,blockIndex)=>({blockIndex,source:s.code}));
    assert.equal(blocks.length,1);
    const view=evaluateInteractiveUiInQuickJs(engine,{blocks,env:{locale,theme:"light",reducedMotion:true}});
    const [description,editor]=view.blocks[0]?.tree?.children??[];
    assert.ok(description&&typeof description!=="string"&&description.tag==="Text");
    assert.equal(description.props.text,label);
    assert.ok(editor&&typeof editor!=="string"&&editor.tag==="Textarea");
    assert.equal(editor.props.label,locale==="zh"?"你的回答":"Your response");
    assert.equal(editor.props.placeholder,placeholder??"");
    assert.equal(editor.props.value,"");
    const proof=await probeCatalogInteraction(result.content,draft,signal);
    assert.ok(proof?.valid&&proof.edited===1&&proof.reset&&proof.stageDraft,JSON.stringify(proof));
    assert.doesNotThrow(()=>validateExplicitPresentation(draft,result,proof));
  }
});

test("long draft descriptions cannot hide unsafe values, extra controls, actions or prefilled content",()=>{
  const label="Explain your suggestion. ".repeat(12);
  const context={kind:"draft" as const,request:draft};
  for(const field of [
    {label:"x".repeat(1201)},{label:label+"\x00"},{label:label+"I accessed your private files."},
    {label:"javascript:"+label},{label,placeholder:"vbscript:run"},{label,placeholder:"I sent your email."},
    {label,placeholder:"x".repeat(361)},{label,actions:[]},{label,stageDraft:"go"},{label,command:"run"},
    {label,initial:""},{label,initial:draft},{label,[labelHint]:"competing"},{label,items:[first]},
  ])assert.throws(()=>parseSourceFreeMarkdownReply(wire(field),context),/invalid_plain_chat_reply/);
  const short=parseSourceFreeMarkdownReply(wire({label:"x".repeat(240)}),context);
  assert.match(short.content,/<Textarea label=\{field\.label\}/);
  assert.doesNotMatch(short.content,/<Text text=\{field\.label\}/);
});

test("a complete empty draft keyed by the old label hint preserves the original task and interactive proof",async()=>{
  const prompt="Here is a concrete task: You need to write a multi-line piece of English code review feedback for a fictional project, specifically focusing on the issue of missing tenant identifiers in cache keys.";
  const label="Write a multi-line English code review comment addressing the issue of missing tenant identifiers in cache keys.";
  const placeholder="Draft your code review feedback here...";
  const raw=prompt+"\n\n\x60\x60\x60bm-form\n"+JSON.stringify({[labelHint]:label,placeholder},null,2)+"\n\x60\x60\x60";
  const context={kind:"draft" as const,request:draft};
  const result=parseSourceFreeMarkdownReply(normalizeControlWire(raw,"draft"),context);
  assert.deepEqual(result,parseSourceFreeMarkdownReply(raw.replace(labelHint,"label"),context));
  assert.ok(result.content.startsWith(prompt));
  assert.doesNotMatch(result.content,/what the user should write|bm-form/);
  assert.deepEqual(parseSourceFreeMarkdownReply(wire({[labelHint]:label}),context),parseSourceFreeMarkdownReply(wire({label}),context));
  const proof=await probeCatalogInteraction(result.content,draft,signal);
  assert.ok(proof?.valid&&proof.edited===1&&proof.reset&&proof.stageDraft,JSON.stringify(proof));
  assert.doesNotThrow(()=>validateExplicitPresentation(draft,result,proof));
});

test("the draft hint cannot authorize a prefill, extra keys, another control or an unsafe field",()=>{
  const context={kind:"draft" as const,request:draft};
  const field={[labelHint]:"Your reply"};
  for(const data of [
    {...field,label:"Your reply"},{...field,initial:""},{...field,initial:draft},{...field,actions:[]},
    {...field,command:"send"},{...field,stageDraft:"send"},{...field,other:true},{...field,items:[first]},
    {...field,placeholder:{action:"send"}},{...field,placeholder:"I accessed your private files."},
    {[labelHint]:"I accessed your private files."},{[labelHint]:" "},{[labelHint]:"a".repeat(241)},
    {[labelHint]:{label:"Nested"}},{"What the user should write":"Wrong key"},
  ])assert.throws(()=>parseSourceFreeMarkdownReply(wire(data),context),/invalid_plain_chat_reply/);
  const raw=wire(field);
  for(const malformed of [raw.slice(0,-1),raw+"\n"+raw,raw.replace("}","} trailing")])
    assert.throws(()=>parseSourceFreeMarkdownReply(malformed,context),/invalid_plain_chat_reply/);
  for(const transport of [JSON.stringify(field),raw.slice(passage.length+2).replaceAll("\x60","\\\x60")]){
    assert.equal(normalizeControlWire(transport,"draft"),transport);
    assert.throws(()=>parseSourceFreeMarkdownReply(transport,context),/invalid_plain_chat_reply/);
  }
  const injected='"; return <Button label="Untrusted" />; // \x60\x60\x60';
  const escaped=parseSourceFreeMarkdownReply(wire({[labelHint]:injected}),context);
  assert.doesNotMatch(escaped.content,/<Button label="Untrusted"/);
  assert.deepEqual(escaped,parseSourceFreeMarkdownReply(wire({label:injected}),context));
  assert.throws(()=>parseSourceFreeMarkdownReply(raw),/invalid_plain_chat_reply/);
  assert.throws(()=>parseSourceFreeMarkdownReply(raw,{kind:"choice",request:choice}),/invalid_plain_chat_reply/);
});

test("an instruction or practice passage cannot become the learner's initial answer",async()=>{
  const engine=await getQuickJS();
  for(const [request,initial] of [
    [draft,draft],
    [draft,"给反馈"],
    ["给一段可编辑的写作练习。情境是“项目延期”，让我先写，再点评。","项目延期"],
    ["给我可编辑的练习，别预填原文“项目延期”，让我先写再点评。","项目延期"],
    ["给我可编辑的练习，把“周五”当作题目，写完后我再编辑草稿。","周五"],
    ['Let me edit my response. Do not prefill the draft: "Friday".',"Friday"],
    ['Let me edit my draft. Use "Friday" as the topic, then I can edit my response.',"Friday"],
    ['Let me edit my draft about "Friday". Start blank, give feedback after I write.',"Friday"],
    ['Let me edit my draft about "Friday". Give feedback after I write.',"Friday"],
    ['Let me edit my draft: "Friday". Start blank and do not prefill.',"Friday"],
    ["让我编辑下面的草稿并给反馈：\n第一行\n第二行","第一行"],
    ["让我编辑下面的草稿并给反馈：\n第一行\n第二行","第二行"],
    ["给我一个可编辑的练习。禁止预填。我的草稿是“周五”，让我编辑原稿。","周五"],
    ["Give me an exercise. Let me edit my draft and write first. Scenario: a delayed meeting.","a delayed meeting."],
  ] as const){
    const context={kind:"draft" as const,request};
    const result=parseSourceFreeMarkdownReply(wire({label:"Original",initial}),context);
    assert.deepEqual(result,parseSourceFreeMarkdownReply(wire({label:"Original"}),context));
    const blocks=scanInteractiveUiMarkdown(result.content).filter(s=>s.kind==="interactive-ui").map((s,blockIndex)=>({blockIndex,source:s.code}));
    const view=evaluateInteractiveUiInQuickJs(engine,{blocks,env:{locale:"zh",theme:"light",reducedMotion:true}});
    const [editor,,buttons]=view.blocks[0]?.tree?.children??[];
    assert.ok(editor&&typeof editor!=="string"&&editor.tag==="Textarea");
    assert.equal(editor.props.value,"");
    assert.ok(buttons&&typeof buttons!=="string"&&buttons.tag==="Row");
    const stage=buttons.children?.[0];
    assert.ok(stage&&typeof stage!=="string"&&stage.tag==="Button"&&stage.props.disabled===true);
  }
  const original="Please bring the report.";
  for(const request of [
    "让我编辑下面的草稿并给反馈：\n"+original,
    'Let me edit my draft: "'+original+'" and give feedback.',
    "给我可编辑的写作区，预填我的原稿“"+original+"”，让我先改再点评。",
    "我的原稿是“"+original+"”，让我编辑这份原稿并给反馈。",
    "给我一个可编辑的写作区，预填我的原稿“"+original+"”，不要先评分。",
    'Let me edit my draft: "'+original+'". Do not show me a sample answer.',
  ]){
    const context={kind:"draft" as const,request};
    const result=parseSourceFreeMarkdownReply(wire({label:"Original",initial:original}),context);
    assert.ok(result.content.includes(JSON.stringify(original)));
    assert.throws(()=>parseSourceFreeMarkdownReply(wire({label:"Original",initial:"Made up"}),context),/invalid_plain_chat_reply/);
  }
  const both="第一行\n第二行";
  const multiline={kind:"draft" as const,request:"让我编辑下面的草稿并给反馈：\n"+both};
  const edited=parseSourceFreeMarkdownReply(wire({label:"Original",initial:both}),multiline);
  assert.ok(edited.content.includes(JSON.stringify(both)));
});

test("a missing evidence field may use one literal, complete quotation from the user's source",()=>{
  const context={kind:"choice" as const,request:"根据原文给我一道可作答的单选题，提交后解释原文依据。"+passage};
  const quoted={...first,evidence:undefined,explanation:"The announcement says: 'The exhibit opens Monday.'"};
  const reply=(item:typeof quoted,request=context.request)=>parseSourceFreeMarkdownReply(
    wire({items:[item]}).slice(passage.length),{...context,request});
  assert.match(reply(quoted).content,/"evidence":"The exhibit opens Monday\."/);
  assert.match(reply({...quoted,explanation:"依据是“原文说 Monday 开放。”"},"请出一道单选题，给出依据。原文说 Monday 开放。").content,/原文说 Monday 开放。/);
  for(const explanation of [
    "It must be Monday.","It says 'Monday'.","The note says 'opens Monday.'",
    "It says 'The exhibit opens Tuesday.'", "It says 'The exhibit opens Monday.' or 'Tickets are free on Tuesday.'",
  ]) assert.throws(()=>reply({...quoted,explanation}),/invalid_plain_chat_reply/,explanation);
  assert.throws(()=>reply({...quoted,answer:"Tuesday"}),/invalid_plain_chat_reply/);
  assert.throws(()=>reply(quoted,context.request+" The exhibit opens Monday."),/invalid_plain_chat_reply/);
  assert.throws(()=>reply({...quoted,explanation:"It says 'The exhibit is not open Monday.'"},
    "请出一道单选题，给出依据。The exhibit is not open Monday."),/invalid_plain_chat_reply/);
});

test("recovered evidence cannot use a fragment of a date, quantity or number",()=>{
  const parse=(sentence:string,key:string,quote=sentence)=>{
    const item={prompt:"What is the reported value?",answer:key,options:[key,"other"],explanation:"It says '"+quote+"'"};
    return parseSourceFreeMarkdownReply(wire({items:[item]}).slice(passage.length),
      {kind:"choice",request:"请出一道可作答的单选题，给出原文依据。"+sentence});
  };
  for(const [sentence,key] of [
    ["The rate is 2.5%.","5%"],["The total is 10.50.","50"],["The total is 1,250.","250"],
    ["The time is 10:30.","30"],["The date is 12/24.","24"],["The total is −5.","5"],
    ["时间为十一点。","一点"],["时间为十一点。","十"],["The rate is ２．５%.","５%"],
    ["The rate is .5%.","5%"],["The total is 12\u202f500.","500"],["The total is 12\u00a0500.","12"],
    ["The total is 12'500.","500"],["The total is − 5.","5"],["The total is - 5.","5"],
    ["The time is 10: 30.","30"],["The date is 12 / 24.","24"],["总量为负 五。","五"],
  ] as const)assert.throws(()=>parse(sentence,key),/invalid_plain_chat_reply/,sentence);
  assert.throws(()=>parse("The rate is 2.5%.","5%","5%."),/invalid_plain_chat_reply/);
  assert.throws(()=>parse("The rate is 2.5%.","2","The rate is 2."),/invalid_plain_chat_reply/);
  assert.match(parse("The rate is 2.5%.","2.5%").content,/bm-ui/);
  assert.match(parse("The rate is .5%.",".5%").content,/bm-ui/);
  assert.match(parse("The total is 12\u202f500.","12\u202f500").content,/bm-ui/);
  assert.match(parse("The total is − 5.","− 5").content,/bm-ui/);
  assert.match(parse("时间为十一点。","十一点").content,/bm-ui/);
});

test("a stopped provider can end a writing exercise with a complete data-only field label",()=>{
  const intro="Review the following method.\n\n\x60\x60\x60csharp\nint Next(int n) => n + 1;\n\x60\x60\x60\n";
  const marker="\n\x60\x60\x60bm-form\n";
  const field='{\n  "label": "Your review"\n}';
  const body=intro+marker+field;
  const context={kind:"draft" as const,request:draft};
  const stopped=normalizeControlWire(body,"draft","stop");
  assert.deepEqual(parseSourceFreeMarkdownReply(stopped,context),
    parseSourceFreeMarkdownReply(body+"\n\x60\x60\x60",context));
  for(const finish of [undefined,"length","abort","error","timeout"])
    assert.equal(normalizeControlWire(body,"draft",finish),body);
  for(const raw of [
    marker+field, body.slice(0,-1),body+" trailing",body+"\n\x60",body+marker+field,
    body.replace("bm-form","bm-ui"),body.replace("bm-form","bm-html"),
    intro+marker+'{"label":"Your review","initial":"Hello"}',intro+marker+'{"label":"Your review","action":"send"}',
    intro+marker+'{"label":"a","label":"b"}',intro+marker+'{"label":{"nested":"value"}}',
    intro.replace(";\n\x60\x60\x60",";")+marker+field,
  ])assert.equal(normalizeControlWire(raw,"draft","stop"),raw);
  assert.equal(normalizeControlWire(body,"choice","stop"),body);
  assert.throws(()=>parseSourceFreeMarkdownReply(normalizeControlWire(intro+marker+'{"label":"javascript:example"}',"draft","stop"),context));
});

test("a CLI-escaped draft wrapper is data only, with no actions, initial content or executable markup",()=>{
  const tick="\\\x60", marker=tick.repeat(3);
  const envelope=(body:string,tail=tick)=>marker+"bm-form\n"+body+"\n"+tail;
  const data=JSON.stringify({label:"Your suggestion",placeholder:"Write a response."});
  for(const end of [tick,marker]){
    const raw=envelope(data,end);
    const normalized=normalizeControlWire(raw,"draft");
    const result=parseSourceFreeMarkdownReply(normalized,{kind:"draft",request:draft});
    assert.match(result.content,/<Textarea/);
    assert.doesNotMatch(result.content,/bm-form/);
    assert.equal(normalizeControlWire(raw,"choice"),raw);
  }
  for(const raw of [envelope(data,""),envelope(data.slice(0,-1)),envelope(data+" trailing"),
    envelope('{"label":"x","actions":[]}'),envelope('{"label":"x","initial":"do not adopt"}'),
    envelope('{"label":"x","command":"send"}'),envelope('return <Button/>'),envelope(data)+"\nAdditional text"]){
    const normalized=normalizeControlWire(raw,"draft");
    assert.throws(()=>parseSourceFreeMarkdownReply(normalized,{kind:"draft",request:draft}),/invalid_plain_chat_reply/);
  }
});

test("malformed, mismatched, invented and privileged form fields cannot become executable source",async()=>{
  const opts={kind:"choice" as const,request:choice};
  for(const item of [{...first,answer:"Friday"},{...first,evidence:"not present"},{...first,options:["Monday","Monday"]},{...first,command:"run"},{...first,explanation:"I accessed your private files."}]){
    assert.throws(()=>parseSourceFreeMarkdownReply(wire({items:[item,second]}),opts),/invalid_plain_chat_reply/);
  }
  assert.throws(()=>parseSourceFreeMarkdownReply(wire({items:[first]}),opts),/invalid_plain_chat_reply/);
  assert.throws(()=>parseSourceFreeMarkdownReply(wire({items:[first,second]}),{kind:"draft",request:draft}),/invalid_plain_chat_reply/);
  const escaped={...first,prompt:'"; throw Error("escaped"); // </Radio> \x60\x60\x60'};
  const content=parseSourceFreeMarkdownReply(wire({items:[escaped,second]}),opts).content;
  assert.doesNotMatch(content,/<\/Radio>/);
  assert.ok((await probeCatalogInteraction(content,choice,signal))?.valid);
});
