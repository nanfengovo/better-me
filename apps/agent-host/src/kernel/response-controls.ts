import {z} from "zod";

/** Optional data-only authoring for simple, explicit local affordances. The
 * caller must already have selected the source-free Markdown protocol. Never
 * infer a domain, task authority, ability level, or personal facts here. */
export type ResponseControl = "choice" | "draft";
export type ResponseControlContext = {kind:ResponseControl; request:string};

export function requestedResponseControl(request:string):ResponseControl|undefined {
  if (!request || request.length>3000) return;
  const text=request.replace(/\x60{3}[\s\S]*?\x60{3}|\x60[^\x60]*\x60|“[^”]*”|‘[^’]*’|"[^"\n]*"/gu," ");
  if (/(?:只用|仅用|只要|纯)(?:纯)?(?:文字|文本)|(?:不要|不用|无需|不必|不需要)[^。！？；，,\n]{0,18}(?:交互|界面|选项|选择题|答题|作答|编辑|输入|反馈)|(?:如何|怎么)(?:才能|去)?(?:设计|实现|写|制作|开发)|(?:编写|示例|生成|实现|一段)(?:[^。！？]{0,18})代码|(?:逐轮|逐句|角色扮演|等我回复)|\b(?:text only|plain text|no ui|do not (?:add|use)|role[ -]?play|how (?:do|can|to)|(?:write|implement|show)[^.!?\n]{0,24}code)\b/iu.test(text))return;
  // Compound/independent editing and richer layouts retain the general catalog.
  if (/(?:分别保留|各自保存|独立草稿|多选题|插入|追加|词块|自检|核对要点|滑块|滑杆|折线图|柱状图|联动|手风琴)|\b(?:independent drafts?|insert|append|self-check|slider|charts?|multiple select)\b/iu.test(text))return;
  const answerable=/(?:能|可以|可|让我|供我)(?:直接|在线|自己|在这里)?(?:作答|答题|选(?:择)?答案|点选答案)|(?:给|出|做|来|设计|生成|创建)[^。！？\n]{0,32}(?:交互题|单选题|可选答案|交互式选择题)|(?:答完|选完|作答后|提交后)[^。！？]{0,16}(?:给|看|解释|显示|讲解|揭晓)(?:出)?(?:答案|结果|反馈|原因|依据|原文)|\b(?:let me|I can|allow me to) (?:pick|choose|select) (?:an? |the )?answers?\b|\b(?:interactive|multiple[ -]choice) quiz\b/iu.test(text);
  const editable=/(?:可(?:以)?(?:直接)?编辑|写作区|文本框|草稿区|(?:让我|允许我|我可以|支持)[^。！？]{0,12}(?:输入|填写|写下|写出|先写|撰写|编辑))[^。！？]{0,36}(?:练习|写作|回答|答案|草稿|回复|点评|反馈|批改|内容|文字)|\b(?:let me|I can|allow me to) (?:type|enter|edit|write) (?:my |an? |the )?(?:answer|draft|text|response)\b/iu.test(text);
  if(answerable===editable)return;
  if(answerable)return "choice";
  if (/(?:反馈|点评|写作区|评阅|批改|草稿|润色|编辑[^。！？]{0,10}练习)|\b(?:review|feedback|critique|draft)\b/iu.test(text))return "draft";
}

export function requestedChoiceCount(request:string):number|undefined {
  const numbers:Record<string,number>={一:1,两:2,二:2,三:3,四:4,五:5,六:6,one:1,two:2,three:3,four:4,five:5,six:6};
  const matches=[...request.matchAll(/(?:^|[^\d一二三四五六七八九十])([1-6一二两三四五六])\s*(?:道|个|组)?(?:可以|可以直接|可|能)?(?:答题的?|作答的?|选择|单选|交互|可选答案的交互)?(?:例子|题(?:目)?|问题)|\b(one|two|three|four|five|six|[1-6])\s+(?:(?:multiple.choice|interactive)\s+)?questions?\b/giu)]
    .map(m=>(m[1]??m[2]??"").toLowerCase()).map(v=>numbers[v]??Number(v));
  return new Set(matches).size===1?matches[0]:undefined;
}

export function responseControlGuidance(kind:ResponseControl):string {
  const action=kind==="choice"
    ? 'The user wants to answer before seeing feedback. Provide the material first. Put ALL questions in one JSON object {"items":[{"prompt":"question","options":["choice 1","choice 2"],"answer":"exact option text","explanation":"why","evidence":"verbatim phrase from the supplied or displayed material"}]}. Match the requested number (1-6), use 2-6 distinct options each. Copy the full correct option into answer. Never reveal the key in prose. Omit evidence only where no text is being cited. The app handles selection, submit, explanations and reset.'
    : 'Give a concrete task or helpful context in prose. Then provide {"label":"what the user should write","placeholder":"short hint"} for one editable response. Optional initial is the original text only when editing supplied text. The app provides character count, reset, and user-confirmed review. Never include an action, grading code, or pretend the user has answered.';
  return ["Reply directly with concise Markdown, then one separate fenced block opened by \x60\x60\x60bm-form and closed by \x60\x60\x60 on its own line. Inside use only JSON data, no code, comments or tools.",action,
    "Use the user's language. Keep the supplied facts, label fictional material and do not invent user facts. If information is genuinely missing ask a brief question without a form."].join("\n");
}

export function hasInvalidProseControl(text:string):boolean {
  for(let i=0;i<text.length;i++){
    const code=text.charCodeAt(i);
    if(code===127||code<32&&code!==9&&code!==10&&code!==13)return true;
  }
  return false;
}
const scalar=(max:number)=>z.string().trim().min(1).max(max).refine(s=>!hasInvalidProseControl(s));
const item=z.object({prompt:scalar(600),options:z.array(scalar(240)).min(2).max(6),answer:scalar(240),explanation:scalar(700),evidence:scalar(500).optional()}).strict()
  .refine(q=>new Set(q.options).size===q.options.length&&q.options.includes(q.answer));
const choice=z.object({items:z.array(item).min(1).max(6)}).strict();
const draft=z.object({label:scalar(240),placeholder:scalar(360).optional(),initial:z.string().max(3000).optional()}).strict();

// Data is inserted only as a JSON literal outside JSX. No author string enters
// a tag, code path, template expression, comment, or Markdown delimiter.
function literal(value:unknown):string{
  return JSON.stringify(value).replace(/[<>&\x60~$\u2028\u2029]/gu,c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
}
function choiceSource(data:z.infer<typeof choice>):string{
  return [
    "const items="+literal(data.items)+";",
    'const [answers,setAnswers]=useState(items.map(()=>""));',
    'const [done,setDone]=useState(false);',
    'const n=answers.filter(v=>v!=="").length;',
    'const zh=locale==="zh";',
    'return <Stack gap="md">',
    ' <Progress value={n} max={items.length} label={zh?"已作答":"Answered"}/>',
    ' {items.map((q,i)=><Stack gap="sm">',
    '  <Radio label={String(i+1)+". "+q.prompt} options={q.options} value={answers[i]} disabled={done} onChange={v=>setAnswers(answers.map((x,j)=>i===j?v:x))}/>',
    '  {done&&<Callout tone={answers[i]===q.answer?"good":"warn"} title={answers[i]===q.answer?(zh?"回答正确":"Correct"):(zh?"正确答案为 ":"Correct answer is ")+q.answer}>',
    '   <Text text={q.explanation}/>{q.evidence&&<Text variant="muted" text={"“"+q.evidence+"”"}/>}',
    '  </Callout>}',
    ' </Stack>)}',
    ' <Row wrap={true}><Button variant="primary" label={zh?"提交答案":"Check answers"} disabled={done||n!==items.length} onClick={()=>setDone(true)}/>',
    ' <Button variant="secondary" label={zh?"重新作答":"Start again"} disabled={!n} onClick={()=>{setAnswers(items.map(()=>""));setDone(false);}}/></Row>',
    '</Stack>;',
  ].join("\n");
}
function draftSource(data:z.infer<typeof draft>):string{
  return [
    "const field="+literal(data)+";",
    'const [value,setValue]=useState(field.initial||"");',
    'const zh=locale==="zh";',
    'const message=(zh?"请结合上面的任务，点评我的原稿并说明修改理由。\\n\\n":"Please review my draft for the task above and explain any changes.\\n\\n")+value;',
    'const long=message.length>4000;',
    'return <Stack gap="sm">',
    ' <Textarea label={field.label} placeholder={field.placeholder||""} rows={5} value={value} onChange={setValue}/>',
    ' <Text variant="caption" text={long?(zh?"草稿过长，请缩短后再送评。":"Shorten the draft before review."):String(value.length)+(zh?" 个字符，发送前可确认":" characters. Review before sending.")}/>',
    ' <Row wrap={true}><Button variant="primary" label={zh?"放入聊天草稿":"Prepare review"} disabled={long||!value.trim()} stageDraft={long?"":message}/>',
    ' <Button variant="secondary" label={zh?"重置":"Reset"} onClick={()=>setValue(field.initial||"")}/></Row>',
    '</Stack>;',
  ].join("\n");
}

/** Some providers always wrap pure JSON in a json fence. Accept only a
 * single data object for the control already chosen by the Host. A legacy
 * reply, action, example nested in code or unclosed transport stays inert. */
export function normalizeControlWire(raw:string,kind:ResponseControl):string {
  if(raw.length>126000||raw.includes("bm-form"))return raw;
  const text=raw.trim();
  let prefix="",body=text;
  if(!text.startsWith("{")){
    const fence=/(?:^|\n) {0,3}\x60{3}json[ \t]*\r?\n([\s\S]+?)\r?\n {0,3}\x60{3}$/iu.exec(text);
    if(!fence)return raw;
    prefix=text.slice(0,fence.index);
    if(/(?:^|\n) {0,3}(?:\x60{3,}|~{3,})/u.test(prefix))return raw;
    body=fence[1]!;
  }
  if(body.length>24000)return raw;
  try{
    const data:unknown=JSON.parse(body);
    if(!data||typeof data!=="object"||Array.isArray(data)||"kind" in data)return raw;
    if(!(kind==="choice"?Object.hasOwn(data,"items"):Object.hasOwn(data,"label")))return raw;
    return (prefix?prefix+"\n":"")+"\x60\x60\x60bm-form\n"+body+"\n\x60\x60\x60";
  }catch{return raw;}
}

/** Parse exactly one closed top-level data fence, leaving ordinary examples
 * inert. Its result still passes the normal Markdown, scope and guest gates. */
export function expandResponseControl(raw:string,context:ResponseControlContext,unsafe:(s:string)=>boolean):string|undefined {
  if(!raw.includes("bm-form"))return raw;
  const lines=raw.split(/\r?\n/u);
  let open:{marker:string;index:number;form:boolean}|undefined;
  let field:{start:number;end:number}|undefined;
  for(const [index,line] of lines.entries()){
    const m=/^ {0,3}(\x60{3,}|~{3,})([^\r\n]*)$/u.exec(line);
    if(!m)continue;
    const marker=m[1]!,info=m[2]!.trim();
    if(!open){
      const form=marker.length===3&&info==="bm-form";
      if(form&&field)return;
      if(!form&&/^(?:bm-(?:ui|html|form)\b|betterme-|reply-ui)/iu.test(info))return;
      open={marker,index,form};
    }else if(marker[0]===open.marker[0]&&marker.length>=open.marker.length&&!info){
      if(open.form)field={start:open.index,end:index};
      open=undefined;
    }
  }
  if(open)return;
  if(!field)return raw;
  const prose=[...lines.slice(0,field.start),...lines.slice(field.end+1)].join("\n").trim();
  const body=lines.slice(field.start+1,field.end).join("\n");
  if(body.length>24_000)return;
  let data:unknown;
  try{data=JSON.parse(body);}catch{return;}
  let source:string;
  if(context.kind==="choice"){
    const decoded=choice.safeParse(data);
    if(!decoded.success)return;
    const count=requestedChoiceCount(context.request),items=decoded.data.items;
    if(count!==undefined&&count!==items.length||new Set(items.map(q=>q.prompt)).size!==items.length)return;
    const cites=/(?:原文|引用|依据)|\b(?:verbatim|quote|cite|evidence)\b/iu.test(context.request);
    for(const q of items){
      if(cites&&!q.evidence||q.evidence&&!context.request.includes(q.evidence)&&!prose.includes(q.evidence))return;
      if([q.prompt,...q.options,q.explanation,q.evidence??""].some(unsafe))return;
    }
    source=choiceSource(decoded.data);
  }else{
    const decoded=draft.safeParse(data);
    if(!decoded.success||Object.values(decoded.data).some(v=>v!==undefined&&unsafe(v)))return;
    if(decoded.data.initial&&!context.request.includes(decoded.data.initial))return;
    source=draftSource(decoded.data);
  }
  lines.splice(field.start,field.end-field.start+1,"\x60\x60\x60bm-ui",source,"\x60\x60\x60");
  return lines.join("\n");
}
