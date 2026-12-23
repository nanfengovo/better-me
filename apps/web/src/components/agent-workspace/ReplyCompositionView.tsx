/** @jsxRuntime automatic */
import { useMemo, type ReactNode } from "react";
import { evaluateSafeFormula, resolveReplyInputValues, resolveReplyCompositionMetric, type CompositionBlock, type ReplyUiBlock, type ReplyBlockInteractionState } from "@better-me/agent-contracts";

interface Props {
  data: CompositionBlock;
  state: ReplyBlockInteractionState;
  onState: (patch: ReplyBlockInteractionState) => void;
  onQuickPrompt?: (prompt: string) => void;
  interactiveDisabled?: boolean;
  renderBlock: (block: ReplyUiBlock, index: number) => ReactNode;
}

/** The model chooses the tree, not rendering code. All numeric bindings use the
 * same local value store; a slider never sends a request. */
export function ReplyCompositionView({ data, state, onState, onQuickPrompt, interactiveDisabled, renderBlock }: Props) {
  const nodes = useMemo(() => new Map(data.nodes.map((node, index) => [node.id, { node, index }])), [data.nodes]);
  const variables = useMemo(() => resolveReplyInputValues(data.inputs,state), [data.inputs,state]);
  function render(id: string): ReactNode {
    const entry = nodes.get(id);
    if (!entry) return null; // Schema rejects unresolved references.
    const { node, index } = entry;
    if (node.kind === "block") return <div key={id} className="bm-compose-leaf">{renderBlock(node.block, index)}</div>;
    if (node.kind === "boundChart") return <div key={id} className="bm-compose-leaf">{renderBlock({
      kind: "chart", chartType: node.chartType, title: node.title, unit: node.unit,
      series: node.series.map(series => ({ name: series.name, data: series.data.map(point => ({
        label: point.label, value: evaluateSafeFormula(point.formula, variables),
      })) })),
    }, index)}</div>;
    if (node.kind === "text") return <div key={id} className="bm-compose-text">{node.title && <h5>{node.title}</h5>}<p>{node.text}</p></div>;
    if (node.kind === "metric") {
      const value = resolveReplyCompositionMetric(data,node.id,state);
      return <div key={id} className="bm-compose-metric" data-composition-metric={node.id}>
        <span>{node.label}</span><strong>{value.display}</strong>
      </div>;
    }
    if (node.kind === "slider") {
      const input = data.inputs?.find(item => item.id === node.input);
      if (!input) return null;
      return <label key={id} className="bm-compose-slider">
        <span>{input.label}<strong>{variables[input.id]} {input.unit}</strong></span>
        <input aria-label={input.label} type="range" min={input.min} max={input.max} step={input.step ?? "any"} value={variables[input.id]}
          onChange={event => onState({ inputs: { ...variables, [input.id]: Number(event.currentTarget.value) } })} />
      </label>;
    }
    if (node.kind === "select") {
      const input = data.inputs?.find(item => item.id === node.input);
      if (!input) return null;
      const value = variables[input.id];
      return <label key={id} className="bm-compose-slider"><span>{input.label}</span>
        <select aria-label={input.label} value={value}
          onChange={event => onState({ inputs: { ...variables, [input.id]: Number(event.currentTarget.value) } })}>
          {!node.options.some(option => option.value === value) && <option value={value}>{value}（当前值）</option>}
          {node.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>;
    }
    if (node.kind === "button") return <button key={id} type="button" className="bm-rui-chip-btn bm-compose-action"
      disabled={interactiveDisabled || !onQuickPrompt} onClick={() => onQuickPrompt?.(node.includeInputs
        ? node.prompt + "\n\n当前用户选择：" + (data.inputs ?? []).map(input => input.label + " = " + variables[input.id] + (input.unit ? " " + input.unit : "")).join("；")
        : node.prompt)}>{node.label}</button>;
    if (node.kind === "tabs") {
      const selected = node.children.find(child => child === state.tabs?.[node.id]) ?? node.children[0]!;
      return <section key={id} className="bm-compose-tabs">
        {node.title && <h5>{node.title}</h5>}
        <div role="group" aria-label={node.title ?? "切换视图"} className="bm-compose-tablist">
          {node.children.map((child, i) => <button key={child} type="button" aria-pressed={child === selected}
            onClick={() => onState({ tabs: { ...state.tabs, [node.id]: child } })}>{nodes.get(child)?.node.title ?? "视图 " + (i + 1)}</button>)}
        </div>
        {render(selected)}
      </section>;
    }
    const className = node.kind === "grid" ? "bm-compose-grid bm-compose-cols-" + (node.columns ?? 2) : "bm-compose-stack";
    return <section key={id} className="bm-compose-group">
      {node.title && <h5>{node.title}</h5>}
      <div className={className}>{node.children.map(render)}</div>
    </section>;
  }
  return <div className="bm-compose-body">{render(data.root)}</div>;
}
