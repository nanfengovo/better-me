/** @jsxRuntime automatic */
import type { UiTranslator } from "../../lib/ui-preferences";
import type { LegacyAgentCardKind } from "../../lib/legacy-agent-card";

export function LegacyAgentCardOutput({ kind, source, shared, retry, pending, t }: {
  kind: LegacyAgentCardKind;
  source: string;
  shared: boolean;
  retry?: (prompt: string) => void;
  pending: boolean;
  t: UiTranslator;
}) {
  if (kind === "resume_share_request") {
    return <p role="status">{shared
      ? t("这条回复曾请求简历授权。当前对话已授权。", "This reply requested resume access. Access is now granted for this chat.")
      : t("这条回复需要你确认是否共享当前简历字段。", "This reply needs your permission to read the current resume fields.")}</p>;
  }
  return <div className="space-y-2" data-testid="agent-unverified-visual-reply">
    <p role="status">{t("这张图的证据未通过宿主核对，尚未生成可预览的图表。", "This chart has no verified evidence receipt yet, so a preview is unavailable.")}</p>
    {shared && retry && <button type="button" className="studio-button" disabled={pending} onClick={() => retry(t(
      "请继续刚才的绘图请求，保留我原先要求的图形和重点。只使用当前已授权简历的证据编号，重新生成可预览的图表。",
      "Continue my previous chart request with the same format and priorities. Regenerate a previewable chart using the evidence IDs from the currently authorized resume.",
    ))}>{t("重新生成图表", "Regenerate chart")}</button>}
    {shared && <details>
      <summary>{t("查看原始输出", "View raw output")}</summary>
      <pre className="whitespace-pre-wrap break-all text-xs">{source}</pre>
    </details>}
  </div>;
}
