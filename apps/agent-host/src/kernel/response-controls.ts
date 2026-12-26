import {z} from "zod";
import {recoverChoiceQuotation} from "./choice-quotation.js";
import {scanInteractiveUiMarkdown} from "@better-me/agent-contracts";
import {supportsChoice} from "./choice-evidence.js";
import {satisfiesChoiceCount} from "./response-request.js";
export {requiresChoiceEvidence} from "./choice-evidence.js";
export {requestedChoiceCount,requestedResponseControl} from "./response-request.js";

/** Optional data-only authoring for simple, explicit local affordances. The
 * caller must already have selected the source-free Markdown protocol. Never
 * infer a domain, task authority, ability level, or personal facts here. */
export type ResponseControl = "choice" | "draft";
export type ResponseControlContext = {kind:ResponseControl; request:string};

export function responseControlGuidance(kind:ResponseControl):string {
  const action=kind==="choice"
    ? 'The user wants to answer before seeing feedback. Provide the material first. Put ALL questions in one JSON object {"items":[{"prompt":"question","options":["choice 1","choice 2"],"answer":"exact option text","explanation":"why","evidence":"verbatim phrase from the supplied or displayed material"}]}. Match the requested number (1-6), use 2-6 distinct options each. Copy the full correct option into answer. For passage questions use extractive answers. Quote the exact source clause containing only the correct option, with its subject and context. Prefer the user’s material. Omit an uncertain question instead of guessing. Never reveal the key in prose. Omit evidence only where no text is being cited. The app handles selection, submit, explanations and reset.'
    : [
        'Preserve the requested writing task, language, role and scenario. Give a brief self-contained exercise in Markdown before the form. Supply fictional material when requested. Do not ask for more materials when the exercise can already be answered.',
        'When the learner writes first, leave the answer to them. Give no sample answer, solution, grade or feedback before submission. A request to write about a problem must not turn into a request to solve it.',
        'The required JSON key is "label". Use a short field label (a few words). Values are strings, never nested objects or arrays. Example: {"label":"Your response"}. Optional "placeholder" may give a brief hint.',
        'Start blank. Include "initial" only for editing text supplied by the user and copy it verbatim. No other keys are allowed. The app provides character count, reset, and user-confirmed review. Never include an action, grading code, or pretend the user has answered.',
      ].join(" ");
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
const MAX_DRAFT_LABEL=240;
const draft=z.object({label:scalar(MAX_DRAFT_LABEL),placeholder:scalar(360).optional(),initial:z.string().max(3000).optional()}).strict();
// Some authors put the instructions in the label. Preserve a short paragraph
// as literal text only for a canonical, empty editor. Reject rather than
// silently drop properties a catalog Text or Textarea cannot safely display.
const literalField=(max:number)=>z.string().max(max).refine(value=>Boolean(value.trim())&&!hasInvalidProseControl(value)
  &&!/(?:javascript|vbscript):|data:(?:text|application|image|audio|video)\//iu.test(value));
const describedDraft=z.object({label:literalField(1200),placeholder:literalField(360).optional()}).strict();

// A model copied the former example value as a key. Only a closed, negotiated
// draft may use that exact spelling, with no prefill or competing fields.
const oldLabelHint="what the user should write";
function normalizeEmptyDraftLabel(data:unknown):unknown {
  if(!data||typeof data!=="object"||Array.isArray(data)||!Object.hasOwn(data,oldLabelHint))return data;
  if(Object.keys(data).some(key=>key!==oldLabelHint&&key!=="placeholder"))return;
  const field=data as Record<string,unknown>;
  return {label:field[oldLabelHint],placeholder:field.placeholder};
}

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
/** For our own exact renderer, exercise a correct submission first. This
 * keeps the sample count linear even with six options in each question.
 * Labels from arbitrary authored code never grant a successful result. */
export function choiceProbeValues(source:string):string[]|undefined{
  const first=/^const items=(\[[^\n]*\]);\n/u.exec(source);
  if(!first||source.length>126000)return;
  let items:unknown;
  try{items=JSON.parse(first[1]!);}catch{return;}
  const decoded=choice.safeParse({items});
  if(!decoded.success||choiceSource(decoded.data)!==source)return;
  return decoded.data.items.map(q=>q.answer);
}
// Only a separate, verbatim draft can seed the editor. An instruction, a
// fragment of the request or a quoted scenario is not the user's answer.
function suppliedDraft(request:string,initial:string):boolean {
  if(!initial.trim())return false;
  const edit=/(?:编辑|修改|润色|预填|填入|载入)\s*(?:(?:下面|以下|这段|这份|我)的?)?\s*(?:原[文稿]|草稿|文字|文本|回复|答案|内容)|\b(?:edit|revise|polish|prefill|load)\s+(?:(?:my|the|this|following|original)\s+)*(?:draft|text|answer|response|reply)\b/iu;
  const declined=/(?:不要|不必|不用|无需|禁止|别|不)\s*(?:提前|自动|直接)?(?:预填|填入|载入|带入)|(?:留空|保持空白|空白(?:输入框|编辑器|草稿)|让我先写)|\b(?:(?:not|never|don['’]t)\s+(?:auto[ -]?)?(?:prefill|fill|load|populate)|(?:start|leave|keep)\s+(?:it\s+)?(?:blank|empty)|write first)\b/iu;
  const pairs:Record<string,string>={"“":"”","「":"」","‘":"’",'"':'"',"'":"'","\x60":"\x60"};
  let start=0;
  while((start=request.indexOf(initial,start))>=0){
    const end=start+initial.length;
    const before=request.slice(Math.max(0,start-128),start);
    const after=request.slice(end,end+128);
    const opening=before.at(-1);
    const quoted=opening&&pairs[opening]&&after.startsWith(pairs[opening]!);
    const separate=/[:：\n][ \t]*$/u.test(before)&&end>=request.trimEnd().length;
    if(quoted||separate){
      const lead=before.replace(/[:：\s“「‘"'\x60]+$/u,"").split(/[.!?。！？;\n]/u).at(-1)!;
      const tail=after.slice(quoted?1:0).split(/[.!?。！？;\n]/u)[0]!;
      const ownDraft=/(?:我的(?:原稿|草稿)(?:是|为)?|\bmy (?:original )?draft(?: is)?)$/iu.test(lead);
      const action=edit.exec(lead);
      const direct=action&&/^(?:(?:并|再)(?:给(?:我)?反馈|点评|批改)|\s+and give(?: me)? feedback)?$/iu.test(lead.slice(action.index+action[0].length));
      if(direct||ownDraft&&edit.test(tail)){
        // A separate instruction may require an empty editor. Exclude the
        // quoted draft itself and do not conflate delayed feedback with it.
        return !declined.test(request.slice(0,start)+" "+request.slice(end));
      }
    }
    start=end;
  }
  return false;
}

function draftSource(data:z.infer<typeof draft>):string{
  const description=data.label.length>MAX_DRAFT_LABEL;
  return [
    "const field="+literal(data)+";",
    'const [value,setValue]=useState(field.initial||"");',
    'const zh=locale==="zh";',
    'const message=(zh?"请结合上面的任务，点评我的原稿并说明修改理由。\\n\\n":"Please review my draft for the task above and explain any changes.\\n\\n")+value;',
    'const long=message.length>4000;',
    'return <Stack gap="sm">',
    ...(description?[' <Text text={field.label}/>']:[]),
    ' <Textarea label={'+(description?'zh?"你的回答":"Your response"':'field.label')+'} placeholder={field.placeholder||""} rows={5} value={value} onChange={setValue}/>',
    ' <Text variant="caption" text={long?(zh?"草稿过长，请缩短后再送评。":"Shorten the draft before review."):String(value.length)+(zh?" 个字符，发送前可确认":" characters. Review before sending.")}/>',
    ' <Row wrap={true}><Button variant="primary" label={zh?"放入聊天草稿":"Prepare review"} disabled={long||!value.trim()} stageDraft={long?"":message}/>',
    ' <Button variant="secondary" label={zh?"重置":"Reset"} onClick={()=>setValue(field.initial||"")}/></Row>',
    '</Stack>;',
  ].join("\n");
}

function checkedChoice(data:unknown,request:string,prose:string,unsafe:(s:string)=>boolean) {
  const decoded=choice.safeParse(data);
  if(!decoded.success)return;
  const {items}=decoded.data;
  if(!satisfiesChoiceCount(request,items.length)||new Set(items.map(q=>q.prompt)).size!==items.length)return;
  for(const q of items){
    if(!q.evidence&&/(?:原文|引用|依据)|\b(?:verbatim|quote|cite|evidence)\b/iu.test(request))q.evidence=recoverChoiceQuotation(request,q);
    if([q.prompt,...q.options,q.explanation,q.evidence??""].some(unsafe)||!supportsChoice(q,request,prose))return;
  }
  return decoded.data;
}

/** Non-data wires can also author JSX. Revalidate the submitted data and
 * compare the entire deterministic renderer, never a model-provided marker.
 * No code is evaluated here. */
export function isVerifiedChoiceSurface(content:string,request:string,unsafe:(text:string)=>boolean):boolean {
  if(content.length>126000)return false;
  const segments=scanInteractiveUiMarkdown(content);
  const surfaces=segments.filter(part=>part.kind!=="prose");
  const surface=surfaces[0];
  if(surfaces.length!==1||surface?.kind!=="interactive-ui"||!surface.closed)return false;
  const first=/^const items=(\[[^\n]*\]);\n/u.exec(surface.code);
  if(!first)return false;
  let items:unknown;
  try{items=JSON.parse(first[1]!);}catch{return false;}
  const prose=segments.filter(part=>part.kind==="prose").map(part=>part.text).join("\n").trim();
  const data=checkedChoice({items},request,prose,unsafe);
  return !!data&&choiceSource(data)===surface.code;
}

/** Some providers always wrap pure JSON in a json fence. Accept only a
 * single data object for the control already chosen by the Host. A legacy
 * reply, action, example nested in code or truncated data stays inert. */
export function normalizeControlWire(raw:string,kind:ResponseControl,finishReason?:string):string {
  if(raw.length>126000)return raw;
  const text=raw.trim();
  // Some CLIs escape the opening backticks and finish the escaped suffix
  // after one tick. Only an entire, closed JSON object describing an empty
  // editor is eligible. Never repair an executable fence, code or draft text.
  if(raw.includes("bm-form")){
    if(kind!=="draft"||text.length>24000)return raw;
    // Some direct local models stop immediately after the complete JSON
    // object. Only a single literal label after real material is eligible.
    // Require an explicit normal stop and the same top-level fence scan as
    // final admission. No executable source or answer data can be repaired.
    if(finishReason==="stop"&&text.endsWith("}")){
      const closed=text+"\n\x60\x60\x60";
      const lines=closed.split(/\r?\n/u);
      const field=findResponseField(lines);
      if(field&&field.start>0&&field.end===lines.length-1){
        const body=lines.slice(field.start+1,field.end).join("\n");
        const label=/^[ \t\n]*\{[ \t\n]*"label"[ \t\n]*:[ \t\n]*"([\p{L}\p{M}\p{N} .,'()–—-]{1,240})"[ \t\n]*\}[ \t\n]*$/u.exec(body);
        if(label&&draft.safeParse({label:label[1]}).success)return closed;
      }
    }
    const escaped=/^(?:\\\x60){3}bm-form[ \t]*\r?\n(\{[\s\S]*\})\r?\n(?:\\\x60){1,3}$/u.exec(text);
    if(!escaped)return raw;
    try{
      const decoded=draft.safeParse(JSON.parse(escaped[1]!));
      if(!decoded.success||decoded.data.initial!==undefined)return raw;
      return "\x60\x60\x60bm-form\n"+JSON.stringify(decoded.data)+"\n\x60\x60\x60";
    }catch{return raw;}
  }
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

/** null means only ordinary examples, undefined means invalid framing. */
function findResponseField(lines:string[]){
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
  return field??null;
}

/** Parse exactly one closed top-level data fence, leaving ordinary examples
 * inert. Its result still passes the normal Markdown, scope and guest gates. */
export function expandResponseControl(raw:string,context:ResponseControlContext,unsafe:(s:string)=>boolean):string|undefined {
  if(!raw.includes("bm-form"))return raw;
  const lines=raw.split(/\r?\n/u);
  const field=findResponseField(lines);
  if(field===undefined)return;
  if(!field)return raw;
  const prose=[...lines.slice(0,field.start),...lines.slice(field.end+1)].join("\n").trim();
  const body=lines.slice(field.start+1,field.end).join("\n");
  if(body.length>24_000)return;
  let data:unknown;
  try{data=JSON.parse(body);}catch{return;}
  let source:string;
  if(context.kind==="choice"){
    const validated=checkedChoice(data,context.request,prose,unsafe);
    if(!validated)return;
    source=choiceSource(validated);
  }else{
    const description=data&&typeof data==="object"&&"label" in data&&typeof data.label==="string"&&data.label.length>MAX_DRAFT_LABEL;
    const decoded=description?describedDraft.safeParse(data):draft.safeParse(normalizeEmptyDraftLabel(data));
    if(!decoded.success||Object.values(decoded.data).some(v=>v!==undefined&&unsafe(v)))return;
    const fieldData:z.infer<typeof draft>=decoded.data;
    if(fieldData.initial){
      if(!context.request.includes(fieldData.initial))return;
      if(!suppliedDraft(context.request,fieldData.initial))delete fieldData.initial;
    }
    source=draftSource(fieldData);
  }
  lines.splice(field.start,field.end-field.start+1,"\x60\x60\x60bm-ui",source,"\x60\x60\x60");
  return lines.join("\n");
}
