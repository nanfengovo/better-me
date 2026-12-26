import { z } from "zod";
import { field } from "./adaptive-field.js";
import { evaluatePlotFormula, preparePlotFormula, validateSafeFormula } from "./reply-document.js";

const unit = z.string().max(36).refine(v=>!/[<>\p{Cc}]/u.test(v));
const number = z.number().finite().min(-1e12).max(1e12);
const input = z.strictObject({
  name:z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,11}$/u),label:field(100),
  value:number,min:number,max:number,unit,
});
const metric = z.strictObject({
  name:field(80),label:field(100),
  // Optional closed form for teaching only. Measurements still come from the curve.
  formula:field(256).optional(),
  expression:z.enum(["end","xMax","yMax","xEnd","yEnd","xMin","yMin"]),unit,
});

// A single parameter interval and one pair of expressions drive both the
// drawing and the readouts. An explanation cannot override a measured value.
export const AdaptivePlotSchema = z.strictObject({
  type:z.literal("plot"),title:field(140),principle:field(1200),
  inputs:z.array(input).min(1).max(6),
  x:field(256),y:field(256),end:field(256),
  metrics:z.array(metric).min(1).max(7),
}).refine(block=>{
  const names = new Set(["pi"]);
  for(const {name,min,value,max} of block.inputs){
    if(name==="t" || name in Object.prototype || names.has(name) || min>=max || value<min || value>max)return false;
    names.add(name);
  }
  if(new Set(block.metrics.map(m=>m.expression)).size!==block.metrics.length)return false;
  if(!validateSafeFormula(block.end,names).ok)return false;
  if(block.metrics.some(m=>m.formula && !validateSafeFormula(m.formula,names).ok))return false;
  names.add("t");
  return validateSafeFormula(block.x,names).ok && validateSafeFormula(block.y,names).ok;
});
export type AdaptivePlot = z.infer<typeof AdaptivePlotSchema>;

// Check at the Host's probes and again at the current slider position, including
// when replaying a saved message. Agreement at samples is not a symbolic proof.
export function matchesPlotMeasurement(formula:string,vars:Readonly<Record<string,number>>,value:number){
  const result=evaluatePlotFormula(formula,{...vars,pi:Math.PI});
  return result!==null && Math.abs(result-value)<=1e-10+1e-5*Math.max(Math.abs(value),Math.abs(result));
}

export function evaluateAdaptivePlot(block:AdaptivePlot, values:Readonly<Record<string,number>>={}){
  const vars:Record<string,number>={pi:Math.PI};
  for(const {name,min,value,max} of block.inputs){
    const current = Object.hasOwn(values,name) ? values[name]! : value;
    if(!Number.isFinite(current) || current<min || current>max)return;
    vars[name]=current;
  }
  const end=evaluatePlotFormula(block.end,vars);
  if(end===null || end<0 || end>1e12)return;
  const fx=preparePlotFormula(block.x),fy=preparePlotFormula(block.y);
  if(!fx || !fy)return;
  function sample(t:number){
    vars.t=t;
    const x=fx!(vars),y=fy!(vars);
    if(x===null || y===null || Math.abs(x)>1e12 || Math.abs(y)>1e12)return;
    return {t,x,y};
  }
  type Point={t:number,x:number,y:number};
  let points:Point[]=[];
  let xMax=-Infinity,yMax=-Infinity,xMin=Infinity,yMin=Infinity;
  // A fixed grid can sample only zeros of a periodic function. Check
  // off-grid positions against each chord and reuse old samples on refinement.
  for(let count=160;;count*=2){
    const previous=points;
    points=[];
    for(let i=0;i<=count;i++){
      const p=i%2===0 && previous.length ? previous[i/2] : sample(end*(i/count));
      if(!p)return;
      points.push(p);
      xMax=Math.max(xMax,p.x);xMin=Math.min(xMin,p.x);
      yMax=Math.max(yMax,p.y);yMin=Math.min(yMin,p.y);
    }
    let refine=false;
    for(let j=0;j<17;j++){
      const i=Math.floor((count-1)*j/16);
      const u=0.25+((j+1)*Math.SQRT2%1)*0.5;
      const p=sample(end*((i+u)/count));
      if(!p)return;
      const a=points[i]!,b=points[i+1]!;
      if(Math.abs(p.x-a.x-u*(b.x-a.x))>(xMax-xMin)*0.02+Number.EPSILON*Math.abs(p.x)*32 ||
         Math.abs(p.y-a.y-u*(b.y-a.y))>(yMax-yMin)*0.02+Number.EPSILON*Math.abs(p.y)*32){
        refine=true;
        break;
      }
    }
    if(!refine)break;
    if(count>=2560)return;
  }
  const last=points.at(-1)!;
  const stats={end,xMax,yMax,xEnd:last.x,yEnd:last.y,xMin,yMin};
  return {points,metrics:block.metrics.map(item=>stats[item.expression])};
}
