import { ChevronRight, ListTree } from "lucide-react";
import { useUiPreferences } from "../../lib/ui-preferences";
import type { StudioNode } from "./autopilot-nodes";

const phases = [["岗位发现", "Discovery"], ["机会研判", "Assessment"], ["材料与交接", "Preparation"], ["跟进与工具", "Follow-up & tools"]] as const;

export function StudioProcessIndex({ nodes, active, onSelect }: { nodes: StudioNode[]; active: number; onSelect: (index: number) => void }) {
  const { t } = useUiPreferences();
  const title = t("工序目录", "Process directory");
  return <nav className="process-index" aria-label={title}>
    <div className="process-index__heading"><ListTree size={18} aria-hidden="true" /><strong>{title}</strong><small>{nodes.length}</small></div>
    <select aria-label={title} value={active} onChange={event => onSelect(Number(event.target.value))}>
      {phases.map(([zh,en], phase) => <optgroup key={en} label={t(zh,en)}>{nodes.slice(phase*5,phase*5+5).map(node => <option key={node.id} value={node.id-1}>{node.code} · {node.name}</option>)}</optgroup>)}
    </select>
    <div className="process-index__list">{phases.map(([zh,en], phase) => <section key={en}>
      <h2>{t(zh,en)}</h2>{nodes.slice(phase*5,phase*5+5).map(node => <button type="button" key={node.id} data-node-id={node.id} aria-label={t(`打开 ${node.code} ${node.name}`,`Open ${node.code} ${node.name}`)} aria-pressed={node.id-1===active} onClick={() => onSelect(node.id-1)}><span>{node.code}</span>{node.name}{node.id-1===active && <ChevronRight size={16} aria-hidden="true" />}</button>)}
    </section>)}</div>
  </nav>;
}
