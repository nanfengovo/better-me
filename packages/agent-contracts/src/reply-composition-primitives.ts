import { z } from "zod";
import { evaluateSafeFormula, replyFormulaVariables, type CompositionBlock, type CompositionNode } from "./reply-document.js";

const Id=z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,47}$/).refine(id=>!["__proto__","constructor","prototype"].includes(id));
const Formula=z.string().trim().min(1).max(256);
const FiniteGeometry=z.number().finite().min(-10_000).max(10_000);
const Coord=z.union([FiniteGeometry,Formula]);
const Extent=z.union([z.number().finite().min(0).max(10_000),Formula]);
const Text=z.string().trim().min(1).max(240);
export const CompositionToneSchema=z.enum(["neutral","info","success","warning","danger","accent"]);
export const compositionLayoutFields={
  align:z.enum(["start","center","end","stretch"]).optional(),
  justify:z.enum(["start","center","end","between"]).optional(),
  gap:z.enum(["none","xs","sm","md","lg"]).optional(),
};

/** A deliberately finite SVG path subset. Each command must carry its exact
 * arguments; no implicit repeats, URI fragments, markup, CSS or data binding. */
export function isSafeCompositionPath(d:string):boolean{
  if(d.length>2048)return false;
  const tokens=[...d.matchAll(/[A-Za-z]|[+-]?(?:\d+(?:\.\d*)?|\.\d+)/g)];
  if(!tokens.length||tokens.length>768)return false;
  let end=0;
  for(const token of tokens){
    const start=token.index!;
    if(!/^[\s,]*$/.test(d.slice(end,start)))return false;
    end=start+token[0].length;
  }
  if(!/^[\s,]*$/.test(d.slice(end)))return false;
  const arity:Record<string,number>={M:2,L:2,H:1,V:1,C:6,Q:4,Z:0};
  let i=0,commands=0,drawable=false;
  if(!/^[Mm]$/.test(tokens[0]![0]))return false;
  while(i<tokens.length){
    const command=tokens[i++]![0].toUpperCase();
    if(!(command in arity)||++commands>128)return false;
    const count=arity[command]!;
    if(i+count>tokens.length)return false;
    for(let j=0;j<count;j++){
      const value=tokens[i++]![0];
      if(/^[A-Za-z]$/.test(value)||!Number.isFinite(Number(value))||Math.abs(Number(value))>10_000)return false;
    }
    if(command!=="M"&&command!=="Z")drawable=true;
  }
  return drawable;
}

/** A closed, theme-aware paint vocabulary: independent fill and outline
 * intents, bounded SVG units, no CSS strings, URLs, gradients or raw colors. */
const compositionPaintFields={
  fill:z.enum(["none","subtle","solid"]).optional(),
  fillTone:CompositionToneSchema.optional(),
  stroke:z.enum(["none","muted","normal","strong"]).optional(),
  strokeTone:CompositionToneSchema.optional(),
  strokeWidth:z.number().finite().min(0.25).max(8).optional(),
  dash:z.enum(["solid","dashed","dotted"]).optional(),
};
const CompositionPaintSchema=z.object(compositionPaintFields);
type CompositionPaint=z.infer<typeof CompositionPaintSchema>;
const cornerRadius=z.number().finite().min(0).max(1000).optional();
const compositionTextVisualFields={
  anchor:z.enum(["start","middle","end"]).optional(),
  textSize:z.number().finite().min(1).max(24).optional(),
  weight:z.enum(["regular","medium","semibold","bold"]).optional(),
};
const CompositionTextVisualSchema=z.object(compositionTextVisualFields);
type CompositionTextVisual=z.infer<typeof CompositionTextVisualSchema>;
const compositionSceneVisualFields={
  height:z.number().int().min(120).max(480).optional(),
  background:z.enum(["none","surface","subtle"]).optional(),
};
const CompositionSceneVisualSchema=z.object(compositionSceneVisualFields);
type CompositionSceneVisual=z.infer<typeof CompositionSceneVisualSchema>;
/** Formula-bound absolute vector commands. Preserve legacy static paths;
 * only evaluated finite numbers are serialized into renderer path data. */
const BoundPathSegmentSchema=z.union([
  z.tuple([z.literal("M"),Coord,Coord]),
  z.tuple([z.literal("L"),Coord,Coord]),
  z.tuple([z.literal("H"),Coord]),
  z.tuple([z.literal("V"),Coord]),
  z.tuple([z.literal("Q"),Coord,Coord,Coord,Coord]),
  z.tuple([z.literal("C"),Coord,Coord,Coord,Coord,Coord,Coord]),
  z.tuple([z.literal("Z")]),
]);
const BoundPathSegmentsSchema=z.array(BoundPathSegmentSchema).min(2).max(32)
  .refine(segments=>segments[0]?.[0]==="M"&&segments.some(segment=>segment[0]!=="M"&&segment[0]!=="Z"),"path requires initial move and drawable segment");
export const MAX_BOUND_PATH_COORDINATES=256;
const shapeBase={id:Id,tone:CompositionToneSchema.optional(),visible:Coord.optional(),...compositionPaintFields};
export const CompositionSceneShapeSchema=z.discriminatedUnion("kind",[
  z.object({...shapeBase,kind:z.literal("rect"),x:Coord,y:Coord,width:Extent,height:Extent,cornerRadius}).strict(),
  z.object({...shapeBase,kind:z.literal("circle"),cx:Coord,cy:Coord,r:Extent}).strict(),
  z.object({...shapeBase,kind:z.literal("line"),x1:Coord,y1:Coord,x2:Coord,y2:Coord}).strict(),
  z.object({...shapeBase,kind:z.literal("text"),x:Coord,y:Coord,text:Text,value:Coord.optional(),unit:z.string().max(24).optional(),...compositionTextVisualFields}).strict(),
  z.object({...shapeBase,kind:z.literal("polygon"),points:z.array(z.tuple([Coord,Coord])).min(3).max(64)}).strict(),
  z.object({...shapeBase,kind:z.literal("path"),d:z.string().min(1).max(2048).refine(isSafeCompositionPath)}).strict(),
  z.object({...shapeBase,kind:z.literal("boundPath"),segments:BoundPathSegmentsSchema}).strict(),
]);
export type CompositionSceneShape=z.infer<typeof CompositionSceneShapeSchema>;
const relationTolerance=z.number().finite().min(0.0001).max(2).optional();
export const CompositionSceneRelationSchema=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("pointOnSegment"),point:Id,segment:Id,tolerance:relationTolerance}).strict(),
  z.object({kind:z.literal("pointOnPolygonEdge"),point:Id,polygon:Id,tolerance:relationTolerance}).strict(),
  z.object({kind:z.literal("insideViewBox"),shape:Id,tolerance:relationTolerance}).strict(),
]);
export const compositionSceneFields={
  viewBox:z.tuple([FiniteGeometry,FiniteGeometry,z.number().finite().min(1).max(10_000),z.number().finite().min(1).max(10_000)]).optional(),
  shapes:z.array(CompositionSceneShapeSchema).min(1).max(24),
  relations:z.array(CompositionSceneRelationSchema).min(1).max(8).optional(),
  ...compositionSceneVisualFields,
};
export const compositionLocalButtonFields={
  label:z.string().trim().min(1).max(64),
  updates:z.array(z.object({input:Id,formula:Formula}).strict()).min(1).max(8),
  disabledWhen:Formula.optional(),
};

type SceneNode=Extract<CompositionNode,{kind:"scene"}>;
type ButtonNode=Extract<CompositionNode,{kind:"localButton"}>;
type NumericShapeBase={id:string,tone:z.infer<typeof CompositionToneSchema>,visible:boolean}&CompositionPaint;
export type ProjectedCompositionShape=NumericShapeBase & (
  {kind:"rect",x:number,y:number,width:number,height:number,cornerRadius?:number}|
  {kind:"circle",cx:number,cy:number,r:number}|
  {kind:"line",x1:number,y1:number,x2:number,y2:number}|
  ({kind:"text",x:number,y:number,text:string,value?:number,unit?:string}&CompositionTextVisual)|
  {kind:"polygon",points:[number,number][]}|
  {kind:"path",d:string}
);
export type CompositionSceneProjection={viewBox:[number,number,number,number],shapes:ProjectedCompositionShape[]}&CompositionSceneVisual;

export function compositionSceneFormulas(shape:CompositionSceneShape):string[]{
  const fields:unknown[]=[shape.visible];
  switch(shape.kind){
    case "rect":fields.push(shape.x,shape.y,shape.width,shape.height);break;
    case "circle":fields.push(shape.cx,shape.cy,shape.r);break;
    case "line":fields.push(shape.x1,shape.y1,shape.x2,shape.y2);break;
    case "text":fields.push(shape.x,shape.y,shape.value);break;
    case "polygon":fields.push(...shape.points.flat());break;
    case "path":break;
    case "boundPath":fields.push(...shape.segments.flatMap(segment=>segment.slice(1)));break;
  }
  return fields.filter((value):value is string=>typeof value==="string");
}

export function compositionLocalReferences(node:CompositionNode):string[]{
  if(node.kind==="scene")return node.shapes.flatMap(shape=>compositionSceneFormulas(shape).flatMap(replyFormulaVariables));
  if(node.kind==="stepper")return (node.completion??[]).flatMap(item=>item.condition.kind==="formula"?replyFormulaVariables(item.condition.formula):[]);
  if(node.kind==="localButton")return [
    ...node.updates.flatMap(update=>replyFormulaVariables(update.formula)),
    ...(node.disabledWhen?replyFormulaVariables(node.disabledWhen):[]),
  ];
  return [];
}

export function projectCompositionScene(node:SceneNode,values:Readonly<Record<string,number>>):CompositionSceneProjection|null{
  const result:ProjectedCompositionShape[]=[];
  const evaluate=(value:number|string):number|null=>{
    const n=typeof value==="number"?value:evaluateSafeFormula(value,values);
    return n!==null&&Number.isFinite(n)&&Math.abs(n)<=10_000?n:null;
  };
  const nums=(...coordinates:(number|string)[]):number[]|null=>{
    const all=coordinates.map(evaluate);return all.some(n=>n===null)?null:all as number[];
  };
  for(const shape of node.shapes){
    const visible=shape.visible===undefined?1:evaluate(shape.visible);
    if(visible===null)return null;
    const paint=CompositionPaintSchema.safeParse(shape);
    if(!paint.success)return null;
    const base:NumericShapeBase={id:shape.id,tone:shape.tone??"neutral",visible:visible!==0,...paint.data};
    switch(shape.kind){
      case "rect":{const v=nums(shape.x,shape.y,shape.width,shape.height);if(!v||v[2]!<0||v[3]!<0)return null;
        const radius=cornerRadius.safeParse(shape.cornerRadius);if(!radius.success)return null;
        result.push({...base,kind:"rect",x:v[0]!,y:v[1]!,width:v[2]!,height:v[3]!,...(radius.data===undefined?{}:{cornerRadius:radius.data})});break;}
      case "circle":{const v=nums(shape.cx,shape.cy,shape.r);if(!v||v[2]!<0)return null;
        result.push({...base,kind:"circle",cx:v[0]!,cy:v[1]!,r:v[2]!});break;}
      case "line":{const v=nums(shape.x1,shape.y1,shape.x2,shape.y2);if(!v)return null;
        result.push({...base,kind:"line",x1:v[0]!,y1:v[1]!,x2:v[2]!,y2:v[3]!});break;}
      case "text":{const v=nums(shape.x,shape.y);if(!v)return null;
        const value=shape.value===undefined?undefined:evaluate(shape.value);if(value===null)return null;
        const textVisual=CompositionTextVisualSchema.safeParse(shape);if(!textVisual.success)return null;
        result.push({...base,kind:"text",x:v[0]!,y:v[1]!,text:shape.text,value,unit:shape.unit,...textVisual.data});break;}
      case "polygon":{const points:[number,number][]=[];for(const pair of shape.points){const v=nums(...pair);if(!v)return null;points.push([v[0]!,v[1]!]);}
        result.push({...base,kind:"polygon",points});break;}
      case "path":{if(!isSafeCompositionPath(shape.d))return null;result.push({...base,kind:"path",d:shape.d});break;}
      case "boundPath":{
        const parsed=BoundPathSegmentsSchema.safeParse(shape.segments);if(!parsed.success)return null;
        const commands:string[]=[];
        for(const segment of parsed.data){
          const coordinates=nums(...segment.slice(1));if(!coordinates)return null;
          commands.push([segment[0],...coordinates].join(" "));
        }
        result.push({...base,kind:"path",d:commands.join(" ")});break;
      }
    }
  }
  const sceneVisual=CompositionSceneVisualSchema.safeParse(node);if(!sceneVisual.success)return null;
  return {viewBox:node.viewBox??[0,0,100,100],shapes:result,...sceneVisual.data};
}

/** Verify declared structural geometry using actual numeric projected shapes.
 * This is not a domain-math verifier. Invisible operands do not pass a relation. */
export function checkCompositionSceneRelations(node:SceneNode,projection:CompositionSceneProjection):("checked"|"skipped"|"failed"|"invalid")[]{
  const shapes=new Map(projection.shapes.map(shape=>[shape.id,shape]));
  const pointDistance=(p:[number,number],a:[number,number],b:[number,number])=>{
    const dx=b[0]-a[0],dy=b[1]-a[1],length=dx*dx+dy*dy;
    if(length===0)return Math.hypot(p[0]-a[0],p[1]-a[1]);
    const t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/length));
    return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);
  };
  return (node.relations??[]).map(relation=>{
    const tol=relation.tolerance??0.01;
    if(!Number.isFinite(tol)||tol<0.0001||tol>2)return "invalid";
    if(relation.kind==="insideViewBox"){
      const shape=shapes.get(relation.shape);if(!shape||shape.kind==="text"||shape.kind==="path")return "invalid";
      if(!shape.visible)return "skipped";
      const [x,y,w,h]=projection.viewBox;
      const points:[number,number][]=shape.kind==="circle"?[[shape.cx-shape.r,shape.cy-shape.r],[shape.cx+shape.r,shape.cy+shape.r]]
        :shape.kind==="rect"?[[shape.x,shape.y],[shape.x+shape.width,shape.y+shape.height]]
        :shape.kind==="line"?[[shape.x1,shape.y1],[shape.x2,shape.y2]]:shape.points;
      return points.every(([px,py])=>px>=x-tol&&px<=x+w+tol&&py>=y-tol&&py<=y+h+tol)?"checked":"failed";
    }
    const point=shapes.get(relation.point),edge=shapes.get(relation.kind==="pointOnSegment"?relation.segment:relation.polygon);
    if(point?.kind!=="circle"||!edge)return "invalid";
    if(relation.kind==="pointOnSegment"&&edge.kind!=="line"||relation.kind==="pointOnPolygonEdge"&&edge.kind!=="polygon")return "invalid";
    if(!point.visible||!edge.visible)return "skipped";
    const p:[number,number]=[point.cx,point.cy];
    const distance=edge.kind==="line"?pointDistance(p,[edge.x1,edge.y1],[edge.x2,edge.y2])
      :edge.kind==="polygon"?Math.min(...edge.points.map((a,i)=>pointDistance(p,a,edge.points[(i+1)%edge.points.length]!))):Infinity;
    return distance<=tol?"checked":"failed";
  });
}

/** Atomic local action: no external events, tools or privileges; formulas read
 * an immutable old snapshot. Failure leaves every previous value intact. */
export function applyCompositionLocalButton(block:CompositionBlock,node:ButtonNode,values:Readonly<Record<string,number>>):Record<string,number>|null{
  const admitted=block.nodes.find(candidate=>candidate.id===node.id&&candidate.kind==="localButton");
  if(!admitted||admitted.kind!=="localButton")return null;
  node=admitted;
  const inputs=new Map((block.inputs??[]).map(input=>[input.id,input]));
  const current:Record<string,number>=Object.create(null);
  for(const [id,input] of inputs){
    const value=Object.hasOwn(values,id)?values[id]:input.defaultValue;
    if(value===undefined||!Number.isFinite(value)||value<input.min||value>input.max)return null;
    current[id]=value;
  }
  if(node.disabledWhen!==undefined){
    const disabled=evaluateSafeFormula(node.disabledWhen,current);
    if(disabled===null||disabled!==0)return null;
  }
  const next={...current};
  const seen=new Set<string>();
  for(const update of node.updates){
    const input=inputs.get(update.input);
    if(!input||seen.has(update.input))return null;
    seen.add(update.input);
    const value=evaluateSafeFormula(update.formula,current);
    if(value===null||!Number.isFinite(value)||value<input.min||value>input.max)return null;
    if(input.step!==undefined){
      const tick=(value-input.min)/input.step;
      if(!Number.isFinite(tick)||Math.abs(tick)>Number.MAX_SAFE_INTEGER||Math.abs(tick-Math.round(tick))>Math.min(1e-6,Number.EPSILON*8*Math.max(1,Math.abs(tick))))return null;
    }
    if(block.nodes.some(control=>control.kind==="select"&&control.input===update.input&&!control.options.some(option=>option.value===value)))return null;
    next[update.input]=value;
  }
  return next;
}
