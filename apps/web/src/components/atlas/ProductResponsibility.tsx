/** @jsxRuntime automatic */
import { memo } from "react";
import { productResponsibilityEvidence } from "@better-me/opportunities";
import { useUiPreferences } from "../../lib/ui-preferences";
import "./product-responsibility.css";

/** Separate evidence in the posting from what only the hiring team can confirm. */
export const ProductResponsibility = memo(function ProductResponsibility({ text, showIfUnknown = false }: {
  text: string;
  showIfUnknown?: boolean;
}) {
  const { t } = useUiPreferences();
  const { lifecycle, engineering } = productResponsibilityEvidence(text);
  if (!lifecycle && !engineering && !showIfUnknown) return null;
  const summary = lifecycle && engineering ? t("产品职责与技术改进", "Product lifecycle and technical improvements")
    : lifecycle ? t("产品开发与维护", "Product development and maintenance")
    : engineering ? t("技术改进", "Technical improvements")
    : t("长期产品职责待确认", "Confirm long-term product ownership");
  return <details className="product-responsibility">
    <summary>{summary}<span>{lifecycle || engineering ? t("原文与面试反问", "Excerpts and questions") : t("面试反问", "Interview questions")}</span></summary>
    {lifecycle && <blockquote>{lifecycle}</blockquote>}
    {engineering && engineering !== lifecycle && <blockquote>{engineering}</blockquote>}
    <p>{t("向团队核实", "Ask the team")}</p>
    <ol>
      <li>{t("最近上线的一个模块，谁参与方案决策？上线后谁根据用户反馈继续迭代？", "Who helped design a recent feature and who improved it after launch based on user feedback?")}</li>
      <li>{t("最近一次由工程师提出的架构或质量改进，如何排进迭代，实际投入了多久？", "How did your last engineer-led architecture or quality improvement get scheduled, and how much time did it get?")}</li>
    </ol>
  </details>;
});
