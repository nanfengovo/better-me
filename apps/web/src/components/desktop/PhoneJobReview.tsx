import type { PhoneCollectedJob, PhoneJobReviewStatus } from "../../services/phone-use-client";
import { useUiPreferences } from "../../lib/ui-preferences";

const statusLabels = {
  matched: ["符合", "Matched"],
  pending: ["待核验", "Needs review"],
  excluded: ["已排除", "Excluded"],
} as const;

export function PhoneJobReviewBadge({ status }: { status: PhoneJobReviewStatus }) {
  const { t } = useUiPreferences();
  const [zh, en] = statusLabels[status];
  return <span className="os-phone-review-badge" data-status={status}>{t(zh, en)}</span>;
}

export function PhoneJobReviewFilter({
  jobs, value, onChange,
}: {
  jobs: readonly PhoneCollectedJob[];
  value: PhoneJobReviewStatus | "all";
  onChange: (value: PhoneJobReviewStatus | "all") => void;
}) {
  const { t } = useUiPreferences();
  const counts = { all: jobs.length, matched: 0, pending: 0, excluded: 0 };
  for (const job of jobs) counts[job.review?.status ?? "pending"]++;
  return (
    <div className="os-phone-review-filters" role="group" aria-label={t("按核验结果筛选", "Filter by review status")}>
      {(["all", "matched", "pending", "excluded"] as const).map((key) => {
        const [zh, en] = key === "all" ? ["已发现", "Found"] : statusLabels[key];
        return (
          <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}>
            {t(zh, en)} <strong>{counts[key]}</strong>
          </button>
        );
      })}
    </div>
  );
}

function PhoneEvidenceQuote({ job, quote }: { job: PhoneCollectedJob; quote: string }) {
  const { t } = useUiPreferences();
  let source: string | undefined;
  if (quote === job.title) source = t("岗位标题", "Job title");
  else if (quote === job.salaryText) source = t("公布薪资", "Published salary");
  else if (quote === job.locationText) source = t("工作地点", "Job location");
  else if (job.jdText?.includes(quote)) source = t("职位详情", "Job description");
  else if (job.tags.includes(quote)) source = t("岗位标签", "Job tag");
  else if (job.cardText.includes(quote)) source = t("列表卡片", "Listing card");
  return <blockquote>{source && <small className="os-phone-review-quote-source">{source}</small>}{quote}</blockquote>;
}

export function PhoneJobReviewEvidence({
  job, canCorrect, busy, onCorrect,
}: {
  job: PhoneCollectedJob;
  canCorrect: boolean;
  busy: boolean;
  onCorrect: () => void;
}) {
  const { t } = useUiPreferences();
  const { review } = job;
  if (!review) return null;
  return (
    <section className="os-phone-review-evidence" aria-label={t("岗位核验依据", "Job review evidence")}>
      <header>
        <h5>{t("岗位核验依据", "Job review evidence")}</h5>
        <PhoneJobReviewBadge status={review.status} />
      </header>
      {review.userExcluded && <p>{t("你已将此岗位标为与方向不符。", "You marked this job as unsuitable.")}</p>}
      {review.criteria.length ? <ul>
        {review.criteria.map((criterion, i) => (
          <li key={`${criterion.label}-${i}`}>
            <div><strong>{criterion.label}</strong><PhoneJobReviewBadge status={criterion.status} /></div>
            <p>{criterion.reason}</p>
            {criterion.quote && <PhoneEvidenceQuote job={job} quote={criterion.quote} />}
          </li>
        ))}
      </ul> : <p>{t("本次记录未提供逐项依据。", "No criterion evidence was recorded.")}</p>}
      {canCorrect && (review.userExcluded || review.status !== "excluded") && (
        <button type="button" className="os-phone-collector-text-btn" disabled={busy} onClick={onCorrect}>
          {review.userExcluded ? t("撤销人工排除", "Undo exclusion") : t("标记与方向不符", "Mark as unsuitable")}
        </button>
      )}
    </section>
  );
}
