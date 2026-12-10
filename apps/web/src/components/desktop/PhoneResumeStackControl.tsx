import "./phone-resume-stack.css";
import { useUiPreferences } from "../../lib/ui-preferences";
import { compatiblePhoneStack, type PhoneResumeStack } from "../../lib/phone-resume-stack";

export { compatiblePhoneStack, rankPhoneJobsForResume, type PhoneResumeStack } from "../../lib/phone-resume-stack";

export function PhoneResumeStackControl({ stack, keyword, enabled, disabled, onToggle }: {
  stack?: PhoneResumeStack;
  keyword: string;
  enabled: boolean;
  disabled: boolean;
  onToggle: (enabled: boolean) => void;
}) {
  const { t } = useUiPreferences();
  const preference = compatiblePhoneStack(stack, keyword);
  const option = stack?.options.find(item => item.preference === preference);
  if (!stack || !preference || !option) return null;
  return <div className="os-phone-resume-stack">
    <label><input type="checkbox" checked={enabled} disabled={disabled} onChange={e => onToggle(e.target.checked)} />
      {t("参考简历，优先搜索", "Prefer résumé stack")} {preference.backend} + {preference.frontend}
    </label>
    <details><summary>{t("简历依据", "Résumé evidence")}</summary>
      <small>{[stack.name, option.evidence?.project].filter(Boolean).join(" · ")}</small><blockquote>{option.source}</blockquote>
    </details>
  </div>;
}
