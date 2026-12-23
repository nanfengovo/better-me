import { z } from "zod";
import type { ReplyUiBlock } from "@better-me/agent-contracts";


const needsOperation = /(?:查询|搜索|检索|联网|网上|官网|抓取|采集|读取|打开|实际调查|投递|付款|发送邮件|访问链接|实时价格|实时行情|最新数据|我的(?:简历|档案|文件)|检查(?:本机|线上|远端|实际|服务)|(?:调用|请求|探测|连接|部署|重启|删除|移除|发送|改写|写入|执行命令|运行脚本)|(?:GitHub|HTTPS?)\s*(?:API|服务)|https?:\/\/|\b(?:fetch|check|inspect|invoke|execute|delete|deploy|restart|call (?:the )?(?:service|api)|search online|browse|latest prices?|my (?:files?|resume)|send email|pay)\b)/iu;
const viewTypes = {bar:"柱状图|bar charts?",line:"折线图|趋势图|走势图|line charts?",donut:"环形图|donut charts?",chart:"图表|charts?",comparison:"对比表|比较表|对比矩阵|comparison tables?",composition:"面板|工作台|dashboards?|workbenches?",simulation:"交互式?模拟|simulations?",calculator:"计算器|calculators?",timeline:"时间轴|timelines?"};
const countWords:Record<string,number>={一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10,one:1,two:2,three:3,four:4,five:5,six:6};
function viewCountMatch(text:string,type:string):number|undefined {
  const m=new RegExp("(?:^|[^第\\d])([1-9]\\d?|[一二两三四五六七八九十]|one|two|three|four|five|six)\\s*(?:张|个|幅|份|套)?\\s*(?:独立的?|不同的?|单独的?|independent\\s+|different\\s+|separate\\s+)?(?:交互式?\\s*)?(?:"+type+")","iu").exec(text);
  if(!m)return undefined;return countWords[m[1]!.toLowerCase()]??Number(m[1]);
}
export function requestedViewCount(text:string,kind:string,chartType?:string):number|undefined {
 const type=viewTypes[(chartType??kind) as keyof typeof viewTypes];
 return type ? viewCountMatch(text,type)??(kind==="chart"?viewCountMatch(text,viewTypes.chart):undefined):undefined;
}
export function asksForExternalEvidence(text:string){return needsOperation.test(text);}
export function requestsMultipleViews(text:string){
 return (viewCountMatch(text,Object.values(viewTypes).join("|"))??0)>1 || new RegExp("(?:多个|数(?:个|张)|multiple\\s+|several\\s+)(?:独立的?)?(?:"+Object.values(viewTypes).join("|")+")","iu").test(text);
}
const numberSource=String.raw`[-+]?\d+(?:,\d{3})*(?:\.\d+)?`;
/** Positive, deliberately conservative fast-path evidence. Unknown prose still gets the normal planner. */
export function acceptsSelfContainedPresentation(text:string,kind:string|undefined): boolean {
  if(!kind || asksForExternalEvidence(text) || requestsMultipleViews(text) || /(?:只用|仅用)\s*(?:文字|文本)|逐字|严格按.{0,8}格式|中英|双语|每行一|(?:生成|写|分别交付|输出)\s*(?:\d+|[一二两三四五六七八九十]+)\s*(?:个|份)?\s*(?:独立)?(?:文档|文件|报告)|\b(?:exactly|verbatim|bilingual|one per line)\b/iu.test(text))return false;
  const explicitInputs=/(?:初始|每轮|每步|可调|默认(?:值)?|initial(?:ly)?|per step|default)\s*(?:为|到|[:=：])?\s*[-+]?\d/i;
  if(kind==="simulation")return /(?:虚构|假设|模拟数据|合成数据|synthetic|fictional|assume)/i.test(text) && explicitInputs.test(text);
  if(kind==="composition"||kind==="calculator")return explicitInputs.test(text)&&/(?:范围|至|到|小时|每|联动|range|per |shared |linked)/i.test(text);
  // A count, year or port is not a metric. Require two delimiter-bounded named
  // data entries. Do not infer data from isolated numbers embedded in a question.
  const entries=text.split(/[。！？;；\n]/).flatMap(s=>s.split(/[,，、](?!\d{3}(?:\D|$))/)).map(s=>s.split(/[：:]/).at(-1)!.trim());
  const observation=new RegExp("^(?:[\\p{L}_][\\p{L}\\s_.-]{0,23})\\s*(?:[=:：]|为|实际|是)?\\s*"+numberSource+"(?:\\s*[%\\p{L}/]{0,8})?$","u");
  const observed=entries.filter(s=>observation.test(s));
  if(kind==="comparison")return sourceAlternatives(text).length>=2 || observed.length>=2;
  return (kind==="bar" || kind==="line" || kind==="donut") && observed.length>=2;
}
export const ComparisonDraftSchema=z.object({
 kind:z.literal("comparison"),title:z.string().min(1).max(120).optional(),
 columns:z.array(z.string().trim().min(1).max(64)).min(1).max(12),
 rows:z.array(z.object({label:z.string().min(1).max(80),cells:z.array(z.union([z.string().max(240),z.number().finite()])).min(1).max(12)}).strict()).min(1).max(48)
}).strict().refine(draft=>draft.rows.every(row=>row.cells.length===draft.columns.length),{message:"Exactly one cell per declared column"});
export function compileComparisonDraft(draft:z.infer<typeof ComparisonDraftSchema>) {
 const columns=draft.columns.map((label,i)=>({key:"c"+i,label,sortable:true}));
 return {kind:draft.kind,title:draft.title,columns,rows:draft.rows.map(row=>({label:row.label,values:Object.fromEntries(columns.map((col,i)=>[col.key,row.cells[i]]))}))};
}


type SourcePoint={ value:number; label:string; unit:string };
type Alternative={label:string;points:SourcePoint[]};
function sourceAlternatives(request:string): Alternative[] {
 for(const sentence of request.split(/[。！？!?\n]/)){
  if(!/[；;]/.test(sentence))continue;
  const rows=sentence.split(/[；;]/).map(s=>s.slice(s.lastIndexOf("：")+1).trim());
  if(rows.length<2||rows.length>12)continue;
  const alts:Alternative[]=rows.map(row=>{
    const ms=[...row.matchAll(new RegExp(numberSource,"g"))];
    const pieces=ms.map((m,i)=>{
      const left=i?ms[i-1]!.index!+ms[i-1]![0].length:0;
      const context=row.slice(left,m.index).split(/[、,，]/).at(-1)!.trim();
      const following=row.slice(m.index!+m[0].length,ms[i+1]?.index??undefined);
      const unit=following.split(/[、,，]/)[0]!.trim();
      return {value:Number(m[0].replaceAll(",","")),label:context,unit};
    });
    const combined=pieces[0]?.label??"";
    const named=/^(?:方案|候选|项目|选项|实验|组别|样本)?\s*([A-Z](?![a-zA-Z])|[甲乙丙丁戊己庚辛壬癸]|第[一二三四五六七八九十]+(?:项|组|个|种))\s*[:：]?\s*(.*)$/u.exec(combined);
    if(named&&pieces.length)pieces[0]!.label=named[2]!;
    return {label:named?.[1]??combined,points:pieces};
  });
  if(alts.every(a=>a.label&&a.points.length>=1)&&new Set(alts.map(a=>a.label)).size===alts.length){
    // Infer a shared first dimension for generic named alternatives only when
    // the common suffix explicitly appears in each row (no semantic guessing).
    if(alts.every(a=>a.points[0]!.label===a.label)){
      let suffix=alts[0]!.label;while(suffix && !alts.every(a=>a.label.endsWith(suffix)))suffix=suffix.slice(1);
      const shared=suffix.length>=2?suffix:"";for(const a of alts){a.label=shared?a.label.slice(0,-shared.length):a.label;a.points[0]!.label=shared;}
    }
    if(alts.every(a=>a.label.length>0))return alts;
  }
 }
 return [];
}
const clean=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/[\s（）()[\]:：、]/g,"");
function matchesLabel(shown:string,source:string):boolean{
 if(!source)return false;
 if(/^[A-Za-z]$/.test(source))return new RegExp("(?<![A-Za-z])"+source+"(?![A-Za-z])","i").test(shown);
 const a=clean(shown),b=clean(source);return a===b||a.includes(b)||(a.length>=2&&b.includes(a));
}
function isExactCell(cell:unknown,n:number):boolean{
 if(typeof cell==="number")return cell===n;
 if(typeof cell!=="string")return false;
 const ns=cell.match(new RegExp(numberSource,"g"))??[];return ns.length===1&&Number(ns[0]!.replaceAll(",",""))===n;
}
/** Limited delivery checks for explicitly enumerated, labeled source samples.
 * Validate option + named dimension + literal value together, also when transposed.
 * Untitled dimensions use the original ordinal position or an explicit unit header. */
export function comparisonCoverageIssue(request:string,blocks:readonly ReplyUiBlock[]):boolean {
 const alternatives=sourceAlternatives(request);if(!alternatives.length)return false;
 const tables=blocks.filter(b=>b.kind==="comparison");if(!tables.length)return false;
 type Axis={name:string;cells:{dimension:string;value:unknown}[]};
 function fitsAxes(axes:Axis[]){
  return alternatives.every(alt=>axes.some(a=>matchesLabel(a.name,alt.label) && alt.points.every((p,i)=>{
    if(p.label)return a.cells.some(c=>matchesLabel(c.dimension,p.label)&&isExactCell(c.value,p.value));
    const byUnit=p.unit?a.cells.filter(c=>c.dimension.includes(p.unit)):[];return byUnit.length===1?isExactCell(byUnit[0]!.value,p.value):isExactCell(a.cells[i]?.value,p.value);
  })));
 }
 return !tables.some(t=>fitsAxes(t.rows.map(r=>({name:r.label,cells:t.columns.map(c=>({dimension:c.label,value:r.values[c.key]}))})))||
   fitsAxes(t.columns.map(c=>({name:c.label,cells:t.rows.map(r=>({dimension:r.label,value:r.values[c.key]}))}))));
}
export function repeatedSingleView(request:string,blocks:readonly ReplyUiBlock[]):boolean {
 if(requestsMultipleViews(request))return false;
 const seen=new Set<string>();
 for(const b of blocks){
  if(b.kind!=="chart")continue;
  const key=JSON.stringify([b.chartType,b.unit??"",b.series.map(s=>s.data.map(p=>[p.label,p.value,p.value===null?(p.status??"missing"):""]))]);
  if(seen.has(key))return true;seen.add(key);
 }
 return false;
}
