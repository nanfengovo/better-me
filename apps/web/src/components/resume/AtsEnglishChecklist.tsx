import { AlertTriangle, CheckCircle2, Languages } from "lucide-react";
import { Button } from "../../design-system";
import type { AtsEnglishChecklistReport } from "../../lib/ats-diagnostics";
import { useUiPreferences } from "../../lib/ui-preferences";

export interface AtsEnglishChecklistProps {
  checklist: AtsEnglishChecklistReport;
  missingTranslationCount: number;
  onOpenTranslation?: () => void;
}

export function AtsEnglishChecklist({
  checklist,
  missingTranslationCount,
  onOpenTranslation,
}: AtsEnglishChecklistProps) {
  const { t, locale } = useUiPreferences();

  return (
    <section
      className="bm-ats-checklist no-print"
      aria-label={t("外企 ATS 英文自检清单", "English ATS readiness checklist")}
    >
      <div className="bm-ats-checklist-head">
        <div className="bm-ats-checklist-title">
          <strong>{t("外企 ATS 自检", "EN ATS Checklist")}</strong>
          <span className="bm-ats-checklist-score">
            {checklist.passCount}/{checklist.totalCount}
          </span>
        </div>
        {missingTranslationCount > 0 && onOpenTranslation && (
          <Button
            variant="tinted"
            size="xs"
            data-ats-translate-trigger="true"
            onClick={onOpenTranslation}
          >
            <Languages size={12} aria-hidden="true" />
            <span>
              {t(`补齐英文（${missingTranslationCount}）`, `Translate missing (${missingTranslationCount})`)}
            </span>
          </Button>
        )}
      </div>
      <ul className="bm-ats-checklist-grid">
        {checklist.items.map(item => (
          <li
            key={item.id}
            className="bm-ats-checklist-item"
            data-status={item.status}
            data-checklist-id={item.id}
          >
            {item.status === "pass" ? (
              <CheckCircle2 size={13} className="bm-ats-check-icon" aria-hidden="true" />
            ) : (
              <AlertTriangle size={13} className="bm-ats-check-icon" aria-hidden="true" />
            )}
            <span className="bm-ats-check-label">{item.label[locale]}</span>
            <span className="bm-ats-check-count">{item.count[locale]}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
