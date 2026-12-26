/** Compact semantic constructor for resource-limited model inference.
 * No domain templates and no arbitrary JS. The Host builds bounded scene
 * primitives from the author's own state, metrics and intended visual kind. */
import { z } from "zod";
import { SimulationBlockSchema, runReplySimulation, type SimulationBlock } from "@better-me/agent-contracts";

const metricId = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,47}$/);
export const SimulationDraftSchema=z.object({
  kind:z.literal("simulation"),
  title:z.string().trim().min(1).max(120).optional(),
  steps:SimulationBlockSchema.shape.steps,
  samplePeriodMs:SimulationBlockSchema.shape.samplePeriodMs,
  assumptions:SimulationBlockSchema.shape.assumptions,
  inputs:SimulationBlockSchema.shape.inputs,
  series:SimulationBlockSchema.shape.series,
  state:SimulationBlockSchema.shape.state,
  metrics:SimulationBlockSchema.shape.metrics,
  visuals:z.array(z.object({metric:metricId,style:z.enum(["bar","dot"])}).strict()).min(1).max(4).optional(),
  charts:SimulationBlockSchema.shape.charts,
}).strict();

const palette=["info","success","accent","warning"] as const;
function decimal(value:number):string{
  return value.toLocaleString("en-US",{useGrouping:false,maximumFractionDigits:12});
}
export function compileSimulationDraft(draft:z.infer<typeof SimulationDraftSchema>):SimulationBlock|null{
  const {visuals,charts,...data}=draft;
  const defs=visuals??data.metrics.slice(0,4).map(metric=>({metric:metric.id,style:"bar" as const}));
  if(new Set(defs.map(def=>def.metric)).size!==defs.length||defs.some(def=>!data.metrics.find(metric=>metric.id===def.metric)))return null;
  // A temporary internal scene is used only to evaluate the declared numeric
  // trajectory. It never leaves the compiler or becomes the delivered UI.
  const preliminary=SimulationBlockSchema.safeParse({...data,scene:[{id:"measure",kind:"text",x:5,y:5,label:"measure"}]});
  if(!preliminary.success)return null;
  const initial=runReplySimulation(preliminary.data);
  if(!initial.ok)return null;
  const ranges=new Map(data.metrics.map(metric=>[metric.id,{min:0,max:0}]));
  function include(result:ReturnType<typeof runReplySimulation>){
    if(!result.ok)return;
    for(const frame of result.frames)for(const [id,value] of Object.entries(frame.metrics)){
      const range=ranges.get(id);if(range){range.min=Math.min(range.min,value);range.max=Math.max(range.max,value);}
    }
  }
  include(initial);
  // Freeze scale across a complete default trajectory and each independently
  // reachable parameter endpoints (bounded by 8 inputs × 2 endpoints).
  // Range is a visual guide, not additional factual data; metric/curve values
  // remain exact even if a combined parameter setting exceeds the scale.
  for(const input of data.inputs){
    const values=input.options?.map(option=>option.value);
    const alternatives=values?[Math.min(...values),Math.max(...values)]:[input.min,input.max];
    for(const value of alternatives)if(value!==input.defaultValue)include(runReplySimulation(preliminary.data,{[input.id]:value}));
  }
  const scene:SimulationBlock["scene"]=[];
  for(const [i,def] of defs.entries()){
    const metric=data.metrics.find(metric=>metric.id===def.metric)!;
    const range=ranges.get(def.metric)!;
    const lo=range.min,hi=range.max===lo?lo+1:range.max;
    const span=Math.max(1e-9,hi-lo);
    const origin=5+90*(-lo/span);
    const widthExpr="90*clamp(("+metric.formula+"-"+decimal(lo)+")/"+decimal(span)+",0,1)";
    const y=8+i*22,tone=metric.tone??palette[i]!,prefix="viz"+i;
    scene.push({id:prefix+"Label",kind:"text",x:5,y,label:metric.label,value:metric.formula,unit:metric.unit,tone:"neutral"});
    scene.push({id:prefix+"Track",kind:"rect",x:5,y:y+5,width:90,height:9,tone:"neutral"});
    if(def.style==="dot"){
      scene.push({id:prefix+"Dot",kind:"circle",x:"5+"+widthExpr,y:y+9.5,radius:4,tone});
    }else{
      const zero=origin-5;
      scene.push({id:prefix+"Fill",kind:"rect",x:"5+min("+widthExpr+","+decimal(zero)+")",y:y+5,width:"abs("+widthExpr+"-"+decimal(zero)+")",height:9,tone});
    }
  }
  const groups=new Map<string,string[]>();
  for(const metric of data.metrics){const unit=metric.unit??"";const list=groups.get(unit)??[];list.push(metric.id);groups.set(unit,list);}
  const defaultCharts=[...groups.values()].flatMap(ids=>Array.from({length:Math.ceil(ids.length/4)},(_,i)=>ids.slice(i*4,i*4+4))).slice(0,3).map(ids=>({title:data.metrics.find(metric=>metric.id===ids[0])!.label+" · 趋势",metrics:ids}));
  const final=SimulationBlockSchema.safeParse({...data,scene,charts:charts??defaultCharts});
  return final.success?final.data:null;
}
