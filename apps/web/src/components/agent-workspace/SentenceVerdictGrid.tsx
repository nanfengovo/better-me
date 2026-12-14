import { useState } from "react";
import type { CareerTask } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { buildVerdictGrid, type ReviewState, type Verdict, type VerdictCell } from "./verdict-model";
import "./verdict-grid.css";

const order: Verdict[] = ["pass", "fail", "review", "kept", "unread"];

/** One cell per resume statement. Colour is the verdict, not the lifecycle. */
export function SentenceVerdictGrid({ task, review, t, onLocate }: {
  task: CareerTask; review?: ReviewState; t: UiTranslator; onLocate?: (patchId: string) => void;
}) {
  const grid = buildVerdictGrid(task, review);
  const [selected, setSelected] = useState<VerdictCell>();
  if (!grid.cells.length) return null;
  const names: Record<Verdict, string> = {
    pass: t("核验通过", "Verified"), fail: t("核验失败", "Failed"), review: t("待你核对", "Needs you"),
    kept: t("保留原文", "Kept"), unread: t("未读", "Unread"),
  };
  const locate = (cell: VerdictCell) => {
    setSelected(cell);
    if (!cell.patchId) return;
    if (onLocate) return onLocate(cell.patchId);
    const card = document.querySelector<HTMLElement>(`[data-review-card="${CSS.escape(cell.patchId)}"]`);
    card?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    card?.focus({ preventScroll: true });
  };
  return <section className="svg-grid" aria-label={t("逐句核对", "Statement check")}>
    <header>
      <b>{t("逐句核对", "Statement check")}</b>
      <span>{t(`已读 ${grid.read}/${grid.total}`, `Read ${grid.read}/${grid.total}`)}
        {order.filter(key => key !== "unread" && grid.counts[key]).map(key => <em key={key} data-verdict={key}>{names[key]} {grid.counts[key]}</em>)}</span>
    </header>
    <div className="svg-cells" role="list">
      {grid.cells.map(cell => <button key={cell.id} type="button" role="listitem" className="svg-cell"
        data-verdict={cell.verdict} data-recovered={cell.recovered} data-selected={selected?.id === cell.id}
        aria-label={`${names[cell.verdict]}${cell.proposed ? ` · ${cell.proposed}` : ""}`}
        title={cell.proposed ? `${names[cell.verdict]} · ${cell.proposed}` : names[cell.verdict]}
        disabled={cell.verdict === "unread"} onClick={() => locate(cell)}/>)}
    </div>
    {selected?.original && <div className="svg-detail" data-verdict={selected.verdict}>
      <p><span>{t("原句", "Original")}</span>{selected.original}</p>
      {selected.proposed && selected.proposed !== selected.original && <p><span>{t("建议", "Proposed")}</span>{selected.proposed}</p>}
      {selected.reason && <p className="svg-reason"><span>{t("核验", "Check")}</span>{selected.reason}</p>}
    </div>}
  </section>;
}
