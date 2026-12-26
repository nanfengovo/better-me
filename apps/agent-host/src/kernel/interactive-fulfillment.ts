import {emptyLinkedOutputs,recordLinkedInput} from "./linked-output-proof.js";
import { applyCompositionLocalButton, checkCompositionSceneRelations, evaluateSafeFormula, projectCompositionScene, projectCompositionStepper, type CompositionBlock, type CalculatorBlock, type SimulationBlock, type CompositionNode, runReplySimulation, simulationShapeInViewport } from "@better-me/agent-contracts";

/** Independent bounded observation of the actual renderer model. This tests
 * reachable state, not declared dependencies or the author's claim of success.
 * It does not establish the correctness of arbitrary subject-matter equations. */
export function inspectCompositionInteraction(block: CompositionBlock,plotType?:"line"|"bar") {
  const result={...emptyLinkedOutputs(),changed:false,geometryChanged:false,buttonChanged:false,invalid:false,relationFailed:false,relationUnobserved:false,progressObserved:false};
  type State=Record<string,number>;
  const initial:State=Object.fromEntries((block.inputs??[]).map(input=>[input.id,input.defaultValue]));
  const observedRelations=new Set<string>();
  const expectedRelations=block.nodes.flatMap(n=>n.kind==="scene"?(n.relations??[]).map((_,i)=>n.id+":"+i):[]);
  type Stepper=Extract<CompositionNode,{kind:"stepper"}>;
  const completedSteppers=block.nodes.filter((node):node is Stepper=>node.kind==="stepper"&&!!node.completion);
  const initialDrafts=Object.fromEntries(block.nodes.flatMap(node=>node.kind==="editor"?[[node.id,node.initial??""]]:[]));
  const cache=new Map<string,{visible:string;geometry:string;progress:number[];comparison:string;requestedPlot:string}|null>();
  const compute=(state:State)=>{
    const visible:unknown[]=[],geometry:unknown[]=[],progress:number[]=[],comparison:unknown[]=[],requestedPlot:unknown[]=[];
    for(const node of block.nodes){
      if(node.kind==="metric"||node.kind==="boundChart"){
        const formulas=node.kind==="metric"?[node.formula]:node.series.flatMap(series=>series.data.map(point=>point.formula));
        const numbers=formulas.map(formula=>evaluateSafeFormula(formula,state));
        if(numbers.some(value=>value===null))return null;
        visible.push([node.id,numbers]);
        if(node.kind==="boundChart"){
          geometry.push([node.id,numbers]);
          let offset=0;
          const series=node.series.map(row=>{
            const values=numbers.slice(offset,offset+row.data.length);
            offset+=row.data.length;
            return JSON.stringify(values);
          });
          if(!plotType||node.chartType===plotType){
            requestedPlot.push([node.id,series]);
            if(new Set(series).size>1)comparison.push([node.id,series]);
          }
        }
      }else if(node.kind==="stepper"){
        const projected=projectCompositionStepper(block,node,state,initialDrafts);if(!projected)return null;
        visible.push([node.id,projected.steps.map(step=>step.status)]);
        if(node.completion){if(!projected.allBound)return null;progress.push(projected.completed);}
      }else if(node.kind==="scene"){
        const scene=projectCompositionScene(node,state);if(!scene)return null;
        checkCompositionSceneRelations(node,scene).forEach((status,index)=>{
          if(status==="checked")observedRelations.add(node.id+":"+index);
          else if(status==="failed"||status==="invalid")result.relationFailed=true;
        });
        const shapes=scene.shapes.filter(shape=>shape.visible);
        visible.push([node.id,shapes]); geometry.push([node.id,shapes.filter(shape=>shape.kind!=="text")]);
      }
    }
    return {visible:JSON.stringify(visible),geometry:JSON.stringify(geometry),progress,comparison:JSON.stringify(comparison),requestedPlot:JSON.stringify(requestedPlot)};
  };
  const sample=(state:State)=>{
    const key=JSON.stringify(state);
    if(!cache.has(key))cache.set(key,compute(state));
    return cache.get(key)!;
  };
  const baseline=sample(initial);if(!baseline)return {...result,invalid:true};
  const states:State[]=[initial];const seen=new Set([JSON.stringify(initial)]);
  const observe=(current:State,next:State,button:boolean)=>{
    const prior=sample(current),observed=sample(next);
    if(!prior||!observed){result.invalid=true;return;}
    if(prior.visible!==observed.visible){result.changed=true;if(button)result.buttonChanged=true;}
    if(prior.geometry!==observed.geometry)result.geometryChanged=true;
    if(prior.comparison!==observed.comparison)result.comparison=true;
    if(prior.progress.some((value,index)=>value!==observed.progress[index]))result.progressObserved=true;
    const key=JSON.stringify(next);if(!seen.has(key)&&states.length<64){seen.add(key);states.push(next);}
    return observed;
  };
  const buttons=block.nodes.filter(node=>node.kind==="localButton");
  // Probe each admitted input along legal control endpoints and adjacent ticks.
  // Then execute actual local actions over these reachable states. Bounded
  // sampling is intentional; no unbounded Cartesian search or external code.
  for(const input of block.inputs??[]){
    const choices=block.nodes.filter(node=>node.kind==="select"&&node.input===input.id);
    const selects=choices.flatMap(node=>node.kind==="select"?node.options.map(option=>option.value):[]);
    const slider=block.nodes.some(node=>node.kind==="slider"&&node.input===input.id);
    const step=input.step??1;
    const tick=(value:number)=>input.min+Math.round((value-input.min)/step)*step;
    const values=selects.length?selects:slider?[input.min,input.max,tick(input.min+(input.max-input.min)/2),tick(input.defaultValue-step),tick(input.defaultValue+step)]:[];
    let linked=false,plotted=false;
    for(const value of new Set(values))if(Number.isFinite(value)&&value>=input.min&&value<=input.max){
      const observed=observe(initial,{...initial,[input.id]:value},false);
      if(!observed)continue;
      linked ||= observed.visible!==baseline.visible;
      plotted ||= plotType?observed.requestedPlot!==baseline.requestedPlot:observed.geometry!==baseline.geometry;
    }
    if(linked)recordLinkedInput(result,slider,plotted);
  }
  let transitions=0;
  for(let cursor=0;cursor<states.length&&cursor<64&&transitions<128;cursor++){
    const current=states[cursor]!;
    for(const button of buttons){
      if(transitions++>=128)break;
      if(button.disabledWhen!==undefined){const disabled=evaluateSafeFormula(button.disabledWhen,current);if(disabled===null){result.invalid=true;continue;}if(disabled!==0)continue;}
      const next=applyCompositionLocalButton(block,button,current);
      if(!next){result.invalid=true;continue;}
      observe(current,next,true);
    }
  }
  // Independently exercise editor/check completion without invoking model or
  // altering stored user drafts. A bounded constructed string is an operational
  // witness only, never a claim of quality, proficiency, or actual completion.
  for(const stepper of completedSteppers){
    for(const item of stepper.completion??[]){
      if(item.condition.kind!=="textCheck")continue;
      const target=item.condition.target;
      const check=block.nodes.find(node=>node.id===target);
      if(check?.kind!=="textCheck")continue;
      const editor=block.nodes.find(node=>node.id===check.target);
      if(editor?.kind!=="editor")continue;
      const words=(value:string)=>value.trim()?value.trim().split(/\s+/u).length:0;
      const min=Math.max(1,...check.checks.flatMap(rule=>rule.kind==="wordCountMin"?[rule.count]:[]));
      const parts=check.checks.flatMap(rule=>rule.kind==="contains"?[rule.text]:[]);
      let witness=[...new Set(parts)].join(" ") || "x";
      if(min>words(witness))witness+=" x".repeat(min-words(witness));
      if(witness.length>(editor.maxLength??4000))continue;
      // Use the same projection as the renderer, not the rule author's claims.
      // Changing one existing editor at a time must change observable count.
      const before=projectCompositionStepper(block,stepper,initial,{...initialDrafts,[editor.id]:""});
      const after=projectCompositionStepper(block,stepper,initial,{...initialDrafts,[editor.id]:witness});
      if(before?.allBound&&after?.allBound&&before.completed!==after.completed)result.progressObserved=true;
    }
  }
  result.relationUnobserved=expectedRelations.some(id=>!observedRelations.has(id));
  return result;
}

/** A trusted independent QA oracle can bind expected values to actual view
 * coordinates, state, or metrics. The candidate must NOT author the oracle.
 * Until requirements have such a binding, only operational behavior (not
 * domain mathematics) is checked by inspectCompositionInteraction. */
export type CompositionRelationOperand =
  | {kind:"constant";value:number}
  | {kind:"input";id:string}
  | {kind:"metric";node:string}
  | {kind:"coordinate";node:string;shape:string;field:"x"|"y"|"width"|"height"|"cx"|"cy"|"r"|"x1"|"y1"|"x2"|"y2"};
export type CompositionRelationSample = {
  state:Readonly<Record<string,number>>;
  left:CompositionRelationOperand;
  right:CompositionRelationOperand;
  op:"eq"|"lte"|"gte";
  tolerance?:number;
};
export function verifyCompositionRelationSamples(block:CompositionBlock,samples:readonly CompositionRelationSample[]) {
  if(!samples.length)return {status:"unverified" as const,checked:0};
  if(samples.length>32)return {status:"invalid" as const,checked:0};
  const inputs=new Map((block.inputs??[]).map(input=>[input.id,input]));
  for(const [index,example] of samples.entries()){
    const state=Object.fromEntries([...inputs].map(([id,input])=>[id,example.state[id]??input.defaultValue]));
    if(Object.keys(example.state).some(id=>!inputs.has(id))||[...inputs].some(([id,input])=>!Number.isFinite(state[id])||state[id]!<input.min||state[id]!>input.max))return {status:"invalid" as const,checked:index};
    const value=(operand:CompositionRelationOperand):number|undefined=>{
      if(operand.kind==="constant")return operand.value;
      if(operand.kind==="input")return inputs.has(operand.id)?state[operand.id]:undefined;
      const node=block.nodes.find(n=>n.id===operand.node);
      if(operand.kind==="metric")return node?.kind==="metric"?evaluateSafeFormula(node.formula,state)??undefined:undefined;
      if(node?.kind!=="scene")return undefined;
      const shape=projectCompositionScene(node,state)?.shapes.find(s=>s.id===operand.shape&&s.visible);
      const field=shape&&Object.hasOwn(shape,operand.field)?(shape as Record<string,unknown>)[operand.field]:undefined;
      return typeof field==="number"?field:undefined;
    };
    const a=value(example.left),b=value(example.right),tolerance=example.tolerance??1e-9;
    if(a===undefined||b===undefined||!Number.isFinite(a)||!Number.isFinite(b)||!Number.isFinite(tolerance)||tolerance<0||tolerance>1)return {status:"invalid" as const,checked:index};
    const pass=example.op==="eq"?Math.abs(a-b)<=tolerance:example.op==="lte"?a<=b+tolerance:a>=b-tolerance;
    if(!pass)return {status:"failed" as const,checked:index+1};
  }
  return {status:"passed" as const,checked:samples.length};
}

/** Canvas fallbacks must also demonstrate actual change; no-op formulas or
 * a simulation with constant frames cannot satisfy an open interactive task. */
export function inspectCalculatorInteraction(block:CalculatorBlock):boolean{
  const values=Object.fromEntries(block.inputs.map(input=>[input.id,input.defaultValue]));
  const project=(state:Record<string,number>)=>block.outputs.map(output=>evaluateSafeFormula(output.formula,state));
  const initial=project(values);if(initial.some(value=>value===null))return false;
  let changed=false;
  for(const input of block.inputs){
    for(const value of new Set([input.min,input.max,input.defaultValue+(input.step??(input.max-input.min)/2)])){
      if(!Number.isFinite(value)||value<input.min||value>input.max)continue;
      const next=project({...values,[input.id]:value});if(next.some(result=>result===null))return false;
      if(next.some((result,index)=>result!==initial[index]&&(result!==value||initial[index]!==input.defaultValue)))changed=true;
    }
  }
  return changed;
}
export function inspectSimulationInteraction(block:SimulationBlock){
  const run=runReplySimulation(block);
  if(!run.ok||run.frames.length<2)return {changed:false,geometryChanged:false};
  const geometry=(frame:typeof run.frames[number])=>JSON.stringify((frame.scene??[]).filter(shape=>shape.kind!=="text"&&simulationShapeInViewport(shape)));
  const first=run.frames[0]!;
  const geometryChanged=run.frames.some(frame=>geometry(frame)!==geometry(first));
  return {changed:geometryChanged||run.frames.some(frame=>JSON.stringify(frame.metrics)!==JSON.stringify(first.metrics)),geometryChanged};
}
