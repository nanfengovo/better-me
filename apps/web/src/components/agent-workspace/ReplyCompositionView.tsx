/** @jsxRuntime automatic */
import { useId, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { applyCompositionTextResetGroup, applyCompositionTextInsert, evaluateCompositionTextChecks, buildCompositionDraftPrompt, compositionEditorLimit, applyCompositionLocalButton, evaluateSafeFormula, resolveReplyInputValues, resolveReplyCompositionMetric, projectCompositionStepper, type CompositionBlock, type CompositionNode, type ReplyUiBlock, type ReplyBlockInteractionState } from "@better-me/agent-contracts";
import { ReplyCompositionStepper, type StepperProjection } from "./ReplyCompositionStepper";
import { ReplyCompositionScene } from "./ReplyCompositionScene";
import { useCompositionEditors } from "./useCompositionEditors";
import { useUiPreferences } from "../../lib/ui-preferences";
import type { CompositionEditorBinding } from "../../lib/composition-editor-drafts";

interface Props {
  data: CompositionBlock;
  state: ReplyBlockInteractionState;
  onState: (patch: ReplyBlockInteractionState) => void;
  onQuickPrompt?: (prompt: string) => void;
  onStageDraft?: (text:string)=>boolean;
  editorBinding?: CompositionEditorBinding;
  interactiveDisabled?: boolean;
  renderBlock: (block: ReplyUiBlock, index: number) => ReactNode;
}

type TextCheckNode = Extract<CompositionNode, { kind: "textCheck" }>;

const headings = ["h5", "h5", "h6", "h6"] as const;

/** The model chooses the tree, not rendering code. All numeric bindings use the
 * same local value store; a slider or local button never sends a request. */
export function ReplyCompositionView({ data, state, onState, onQuickPrompt, onStageDraft, editorBinding, interactiveDisabled, renderBlock }: Props) {
  const nodes = useMemo(() => new Map(data.nodes.map((node, index) => [node.id, { node, index }])), [data.nodes]);
  const {t}=useUiPreferences();
  const editorDomId=useId();
  const editors=useCompositionEditors(data,editorBinding);
  const [resetConfirmation,setResetConfirmation]=useState<{nodeId:string;signature:string;changed?:boolean}|null>(null);
  const [rejectedInsert,setRejectedInsert]=useState<string|null>(null);
  const [stageStatus,setStageStatus]=useState<Record<string,"staged"|"blocked">>({});
  const editing=editors.valid&&!interactiveDisabled;
  const variables = useMemo(() => resolveReplyInputValues(data.inputs,state), [data.inputs,state]);

  // Only suppress the built-in reset if the exact same reset is always visible
  // as a direct sibling. Never deduplicate across tabs, groups or numeric state.
  const equivalentResetEditors = useMemo(() => {
    const result = new Set<string>();
    const editorNodes = data.nodes.filter(node => node.kind === "editor");
    if (editorNodes.length !== 1) return result;
    const editor = editorNodes[0]!;
    for (const parent of data.nodes) {
      if (!(parent.kind === "stack" || parent.kind === "grid" || parent.kind === "section") || !parent.children.includes(editor.id)) continue;
      for (const child of parent.children) {
        const reset = nodes.get(child)?.node;
        if (reset?.kind !== "textReset") continue;
        const proposal = applyCompositionTextResetGroup(data, reset);
        if (proposal && Object.keys(proposal.drafts).length === 1 && proposal.drafts[editor.id] === (editor.initial ?? "") && !Object.keys(proposal.inputs).length) result.add(editor.id);
      }
    }
    return result;
  }, [data, nodes]);

  function renderChecks(checkNodes: TextCheckNode[]) {
    const first = checkNodes[0]!;
    return <section className="bm-compose-editor-checks" aria-label={first.title??t("本地规则检查","Local rule checks")} data-editor-check={first.target}>
      <h5>{first.title??t("本地规则检查","Local rule checks")}<small>{t("规则自检 · 非语义评分","Rule checks · not a semantic grade")}</small></h5>
      {checkNodes.map(node => <ul key={node.id} data-check-node={node.id}>{evaluateCompositionTextChecks(data,node,editors.value(node.target))?.map(check=><li key={check.id} data-passed={check.passed?"true":"false"}><span aria-hidden="true">{check.passed?"✓":"○"}</span><span>{check.label}<small className="bm-compose-editor-check-detail">{(() => {const rule=node.checks.find(item=>item.id===check.id);return rule?.kind==="contains"?t(`包含：${rule.text}`,`Contains: ${rule.text}`):rule?t(`空白分词数 ${rule.kind==="wordCountMin"?"≥":"≤"} ${rule.count}`,`Whitespace-delimited words ${rule.kind==="wordCountMin"?"≥":"≤"} ${rule.count}`):"";})()}</small></span><small>{check.passed?t("符合","Met"):t("未符合","Not met")}</small></li>)}</ul>)}
    </section>;
  }

  // Adjacent equivalent headings are presentation-only grouping. Preserve
  // every check node/id, ordering, binding and exact rule evaluation.
  function layoutChildren(parent: Extract<CompositionNode, { kind: "grid" | "stack" | "section" }>): ReactNode[] {
    const result: ReactNode[] = [];
    for (let i = 0; i < parent.children.length;) {
      const childId = parent.children[i]!;
      const first = nodes.get(childId)?.node;
      if (first?.kind !== "textCheck" || first.columnSpan !== undefined) { result.push(render(childId)); i++; continue; }
      const group = [first];
      for (let j = i + 1; j < parent.children.length; j++) {
        const next = nodes.get(parent.children[j]!)?.node;
        if (next?.kind !== "textCheck" || next.columnSpan !== undefined || next.target !== first.target || next.title !== first.title) break;
        group.push(next);
      }
      if (group.length === 1) result.push(render(childId));
      else result.push(<div key={childId} className="bm-compose-node bm-compose-check-group" data-composition-kind="checkGroup">{renderChecks(group)}</div>);
      i += group.length;
    }
    return result;
  }

  function render(id: string): ReactNode {
    const entry = nodes.get(id);
    if (!entry) return null; // Schema rejects unresolved references.
    const { node, index } = entry;
    const placement = {
      "data-composition-node": id,
      "data-composition-kind": node.kind,
      "data-column-span": node.columnSpan ?? 1,
    };
    function content(): ReactNode {
      switch (node.kind) {
        case "block":
          return <div className="bm-compose-leaf">{renderBlock(node.block, index)}</div>;
        case "boundChart":
          return <div className="bm-compose-leaf">{renderBlock({
            kind: "chart", chartType: node.chartType, title: node.title, unit: node.unit,
            series: node.series.map(series => ({ name: series.name, data: series.data.map(point => ({
              label: point.label, value: evaluateSafeFormula(point.formula, variables),
            })) })),
          }, index)}</div>;
        case "heading": {
          const level = node.level ?? 2;
          const Heading = headings[level - 1] ?? "h5";
          return <Heading className="bm-compose-heading" data-heading-level={level}>{node.text}</Heading>;
        }
        case "divider":
          return <hr className="bm-compose-divider" />;
        case "badge":
          return <span className="bm-compose-badge" data-semantic-tone={node.tone ?? "neutral"}>{node.text}</span>;
        case "text":
          return <div className="bm-compose-text" data-text-variant={node.variant ?? "body"}>{node.title && <h5>{node.title}</h5>}<p>{node.text}</p></div>;
        case "scene":
          return <ReplyCompositionScene node={node} values={variables} />;
        case "metric": {
          const value = resolveReplyCompositionMetric(data,node.id,state);
          return <div className="bm-compose-metric" data-composition-metric={node.id}>
            <span>{node.label}</span><output aria-label={node.label}><strong>{value.display}</strong></output>
          </div>;
        }
        case "slider": {
          const input = data.inputs?.find(item => item.id === node.input);
          if (!input) return null;
          return <label className="bm-compose-slider">
            <span>{input.label}<strong>{variables[input.id]} {input.unit}</strong></span>
            <input aria-label={input.label} type="range" min={input.min} max={input.max} step={input.step ?? "any"} value={variables[input.id]}
              disabled={interactiveDisabled} onChange={event => onState({ inputs: { ...variables, [input.id]: Number(event.currentTarget.value) } })} />
          </label>;
        }
        case "select": {
          const input = data.inputs?.find(item => item.id === node.input);
          if (!input) return null;
          const value = variables[input.id];
          return <label className="bm-compose-slider"><span>{input.label}</span>
            <select aria-label={input.label} value={value} disabled={interactiveDisabled}
              onChange={event => onState({ inputs: { ...variables, [input.id]: Number(event.currentTarget.value) } })}>
              {!node.options.some(option => option.value === value) && <option value={value}>{value}（当前值）</option>}
              {node.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>;
        }
        case "localButton": {
          const next = applyCompositionLocalButton(data, node, variables);
          return <button type="button" className="bm-compose-local-action" disabled={interactiveDisabled || next === null}
            title={next === null ? "当前参数不可执行此操作" : undefined}
            onClick={() => { if (!interactiveDisabled && next !== null) onState({ inputs: next }); }}>{node.label}</button>;
        }
        case "editor": {
          const text=editors.value(node.id),limit=compositionEditorLimit(node);
          return <div className="bm-compose-editor" data-editor-node={node.id}>
            <label htmlFor={editorDomId+node.id} className="bm-compose-editor-label">{node.label}<small>{text.length}/{limit}</small></label>
            <textarea id={editorDomId+node.id} aria-label={node.label} rows={node.rows??5} placeholder={node.placeholder} maxLength={limit} value={text}
              ref={element=>{if(element)editors.refs.current.set(node.id,element);else editors.refs.current.delete(node.id);}}
              readOnly={!editing} onChange={event=>{if(editing){editors.setValue(node.id,event.currentTarget.value);setRejectedInsert(null);setStageStatus({});}}}/>
            <div className="bm-compose-editor-footer"><span className="bm-compose-editor-note">{!editors.valid?t("仅预览，未绑定已提交回复","Preview only; no committed reply"):editors.notSaved[node.id]==="reset"?t("本机清除未确认，刷新后旧稿可能出现。","Local reset not saved; the previous draft may return on reload."):editors.notSaved[node.id]?t("草稿未保存，刷新可能丢失。","Draft not saved; reloading may lose it."):t("本机明文草稿 · 不跨设备 · 勿填敏感信息","Local plaintext draft · no sync · avoid sensitive data")}</span>
              {editing&&!equivalentResetEditors.has(node.id)&&<button type="button" className="bm-compose-editor-clear" aria-label={t(`清除本机草稿：${node.label}`,`Clear local draft: ${node.label}`)} onClick={()=>{editors.setValue(node.id,node.initial??"",0,true);setRejectedInsert(null);setStageStatus({});}}>{t("清除本机草稿","Clear draft")}</button>}
            </div>
          </div>;
        }
        case "textInsert": return <div className="bm-compose-insert-preview"><span data-editor-insert-preview>{node.text}</span><button type="button" className="bm-compose-local-action bm-compose-editor-insert" data-editor-insert={node.target} disabled={!editing}
          onClick={()=>{if(!editing)return;const current=editors.value(node.target),[start,end]=editors.selection(node.target);
            const next=applyCompositionTextInsert(data,node,current,start,end);
            if(next!==null){editors.setValue(node.target,next,start+next.length-current.length+end-start);setRejectedInsert(null);setStageStatus({});}
            else setRejectedInsert(node.id);
          }}>{node.label}</button>{rejectedInsert===node.id&&<small role="status" className="bm-compose-editor-note">{t("所选位置或长度不可插入，原稿未更改。","Insertion exceeds a limit; draft unchanged.")}</small>}</div>;
        case "textReset": {
          const reset=applyCompositionTextResetGroup(data,node);
          const targets=Object.keys(reset?.drafts??{}),inputIds=Object.keys(reset?.inputs??{});
          const scope=[...targets.map(target=>{const editor=nodes.get(target)?.node;return editor?.kind==="editor"?editor.label:target;}),...inputIds.map(input=>data.inputs?.find(item=>item.id===input)?.label??input)];
          const signature=JSON.stringify([targets.map(target=>[target,editors.value(target)]),inputIds.map(input=>[input,variables[input]])]);
          const needsConfirmation=(targets.length>1||inputIds.length>0)&&targets.some(target=>editors.value(target).length>0&&editors.value(target)!==reset?.drafts[target]);
          const confirming=resetConfirmation?.nodeId===node.id;
          const execute=()=>{
            if(!editing||!reset||!editors.resetMany(reset.drafts))return;
            if(inputIds.length)onState({inputs:{...variables,...reset.inputs}});
            setResetConfirmation(null);setRejectedInsert(null);setStageStatus({});
          };
          return <div className="bm-compose-editor-reset-group">
            <button type="button" className="bm-rui-chip-btn bm-compose-editor-reset" data-editor-reset={targets.join(",")} disabled={!editing||!reset}
              onClick={()=>{if(!editing||!reset)return;if(needsConfirmation)setResetConfirmation({nodeId:node.id,signature});else execute();}}>{node.label}</button>
            {confirming&&<div className="bm-compose-editor-reset-confirm" role="group" aria-label={t("确认重置范围","Confirm reset scope")}>
              <p>{t("将重置以下本机草稿及指定参数：","Reset the following local drafts and selected parameters:")}</p>
              <ul>{scope.map((name,i)=><li key={i}>{name}</li>)}</ul>
              {resetConfirmation.changed&&<p role="status">{t("草稿或参数已变化，请重新确认。","Drafts or parameters changed; please confirm again.")}</p>}
              <div className="bm-compose-editor-reset-actions">
                <button type="button" className="bm-rui-chip-btn" onClick={()=>setResetConfirmation(null)}>{t("取消","Cancel")}</button>
                <button type="button" className="bm-compose-local-action" disabled={!editing||!reset} onClick={()=>{if(resetConfirmation.signature!==signature){setResetConfirmation({nodeId:node.id,signature,changed:true});return;}execute();}}>{t("确认重置","Confirm reset")}</button>
              </div>
            </div>}
          </div>;
        }
        case "textCheck": return renderChecks([node]);
        case "draftButton": {
          const prompt=buildCompositionDraftPrompt(data,node,editors.value(node.target));
          return <div className="bm-compose-editor-stage" data-editor-draft-control={node.target}>
            {node.context&&<details className="bm-compose-stage-context"><summary>{t("查看随稿发送的说明","Preview context included with draft")}</summary><p>{node.context}</p></details>}
            <button type="button" className="bm-compose-local-action" disabled={!editing||!onStageDraft||prompt===null}
              onClick={()=>{if(editing&&onStageDraft&&prompt!==null){const accepted=onStageDraft(prompt);setStageStatus(prior=>({...prior,[node.id]:accepted?"staged":"blocked"}));}}}>{node.label}</button>
            <p role="status">{stageStatus[node.id]==="staged"?t("已放入对话输入框；检查或编辑后，手动发送。","Placed in the composer. Review, edit and send it yourself."):stageStatus[node.id]==="blocked"?t("请先处理现有输入、引用、共享资料或待恢复任务。未覆盖任何草稿。","Resolve existing text, references, shared data or recovery tasks first. Nothing was overwritten."):!onStageDraft?t("仅当前已提交回复可将草稿放入输入框。","Only the current committed reply can prepare a composer draft."):t("放入输入框供编辑，不会自动发送。","Prepare in composer; no automatic sending.")}</p>
          </div>;
        }
        case "button":
          return <button type="button" className="bm-rui-chip-btn bm-compose-action"
            disabled={interactiveDisabled || !onQuickPrompt} onClick={() => onQuickPrompt?.(node.includeInputs
              ? node.prompt + "\n\n当前用户选择：" + (data.inputs ?? []).map(input => input.label + " = " + variables[input.id] + (input.unit ? " " + input.unit : "")).join("；")
              : node.prompt)}>{node.label}</button>;
        case "stepper": {
          const selected=node.children.find(child=>child===state.tabs?.[node.id])??node.children[0]!;
          // Never use generated initial text as evidence when the local editor
          // is not bound to this verified reply. Navigation cannot set status.
          const drafts=editors.valid?Object.fromEntries(data.nodes.filter(child=>child.kind==="editor").map(child=>[child.id,editors.value(child.id)])):{};
          const projected=projectCompositionStepper(data,node,variables,drafts);
          const projection:StepperProjection=projected??{steps:node.children.map(child=>({id:child,title:nodes.get(child)?.node.title??t("步骤","Step"),status:"unknown"})),completed:0,total:node.children.length,allBound:false};
          return <ReplyCompositionStepper title={node.title} projection={projection} selected={selected} invalid={!projected}
            disabled={interactiveDisabled} onSelect={child=>{if(!interactiveDisabled&&node.children.includes(child))onState({tabs:{...state.tabs,[node.id]:child}});}} t={t}>
            {render(selected)}
          </ReplyCompositionStepper>;
        }
        case "tabs": {
          const selected = node.children.find(child => child === state.tabs?.[node.id]) ?? node.children[0]!;
          return <section className="bm-compose-tabs">
            {node.title && <h5>{node.title}</h5>}
            <div role="group" aria-label={node.title ?? "切换视图"} className="bm-compose-tablist">
              {node.children.map((child, i) => <button key={child} type="button" aria-pressed={child === selected}
                disabled={interactiveDisabled} onClick={() => onState({ tabs: { ...state.tabs, [node.id]: child } })}>{nodes.get(child)?.node.title ?? "视图 " + (i + 1)}</button>)}
            </div>
            {render(selected)}
          </section>;
        }
        case "grid": case "stack": case "section":
          return <Layout node={node}>{layoutChildren(node)}</Layout>;
      }
    }
    return <div {...placement} key={id} className="bm-compose-node"
      data-layout-direction={node.kind === "stack" ? node.direction ?? "column" : undefined}
      data-layout-align={"align" in node ? node.align : undefined}
      data-layout-justify={"justify" in node ? node.justify : undefined}
      data-semantic-tone={node.kind === "badge" ? node.tone ?? "neutral" : undefined}>{content()}</div>;
  }

  return <div className="bm-compose-body">{render(data.root)}</div>;
}

function Layout({ node, children }: { node: Extract<CompositionNode, { kind: "grid" | "stack" | "section" }>; children: ReactNode }) {
  const grid = node.kind === "grid";
  const direction = node.kind === "stack" ? node.direction ?? "column" : "column";
  const layoutClass = grid ? "bm-compose-grid bm-compose-cols-" + (node.columns ?? 2) : direction === "row" ? "bm-compose-row" : "bm-compose-stack";
  const style = grid && node.columnWidths ? { "--bm-compose-columns": node.columnWidths.map(width => `minmax(0, ${width}fr)`).join(" ") } as CSSProperties : undefined;
  return <section className="bm-compose-group" data-group-kind={node.kind}>
    {node.title && <h5>{node.title}</h5>}
    <div className={layoutClass} data-gap={node.gap ?? "sm"} data-align={node.align ?? "stretch"} data-justify={node.justify ?? "start"} style={style}>{children}</div>
  </section>;
}
