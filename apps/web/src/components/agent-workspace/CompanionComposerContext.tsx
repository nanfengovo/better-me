/** @jsxRuntime automatic */
import type { LocalChatBudgetReceipt } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { RunLauncher } from "../agent-runs/RunLauncher";

const shortTokens = (value: number) => value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value);

export function CompanionComposerContext({ budget, t, taskId, canPage, previousWindow, hidden }: {
  budget: LocalChatBudgetReceipt;
  t: UiTranslator;
  taskId?: string;
  canPage?: boolean;
  previousWindow?: boolean;
  hidden?: boolean;
}) {
  const percent = Math.min(100, budget.estimatedInputTokens / Math.max(1, budget.inputLimit) * 100);
  const status = canPage
    ? t("可以直接发送。一次读不完时，Agent 会按经历分批阅读。", "Send as usual. The agent will read the resume in batches if needed.")
    : !budget.fits
    ? t("问题或引用较长，发送前可精简。", "The question or quotes are long. Consider shortening them.")
    : budget.foldedReplies > 0
      ? t(`预计折叠 ${budget.foldedReplies} 条旧回复`, `Estimated ${budget.foldedReplies} older replies folded`)
      : undefined;
  return (
    <details className="agent-companion-composer-context" data-testid="agent-companion-composer-context"
      hidden={hidden}
      data-pressure={canPage ? "batch" : !budget.fits ? "over" : percent >= 85 ? "near" : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;
        event.stopPropagation();
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }}
    >
      <summary aria-label={canPage ? t("查看本轮上下文预算，支持分段阅读", "View estimated context budget, batching available") : t("查看本轮上下文预算", "View estimated context budget")}
        title={canPage ? status : t("预计输入 / 可用输入", "Estimated input / available input")}>
        {canPage ? <span>{t("分段阅读", "Batches")}</span> : <>
          <i className="bm-context-ring" aria-hidden="true" style={{ background: `conic-gradient(var(--context-meter-color) ${percent}%, var(--ui-border) 0)` }}/>
          <span>≈{shortTokens(budget.estimatedInputTokens)} <span className="agent-context-budget-divider">/</span> {shortTokens(budget.inputLimit)}</span>
          <meter value={Math.min(budget.estimatedInputTokens, budget.inputLimit)} max={budget.inputLimit}
            aria-label={t("预计输入占用", "Estimated input usage")} />
        </>}
      </summary>
      <div className="agent-companion-composer-context-panel">
        <dl>
          <dt>{previousWindow ? t("上次运行窗口", "Last window") : t("预估窗口", "Assumed window")}</dt><dd>{budget.windowTokens.toLocaleString()} tokens</dd>
          <dt>{t("预计输入", "Estimated input")}</dt><dd>{budget.estimatedInputTokens.toLocaleString()} tokens</dd>
          <dt>{t("输入上限", "Input limit")}</dt><dd>{budget.inputLimit.toLocaleString()} tokens</dd>
          <dt>{t("回复预留", "Reply reserve")}</dt><dd>{budget.replyTokens.toLocaleString()} tokens</dd>
        </dl>
        {status && <p>{status}</p>}
        {taskId && <RunLauncher taskId={taskId} tab="context" placement="context" label={t("查看已发送上下文", "Inspect sent context")}/>}
      </div>
    </details>
  );
}
