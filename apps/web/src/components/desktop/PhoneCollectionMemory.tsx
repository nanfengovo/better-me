import { useUiPreferences } from "../../lib/ui-preferences";
import { PHONE_PLATFORM_OPTIONS, type PhoneCollectSessionState, type PhoneJobReviewStatus } from "../../services/phone-use-client";

export interface PhoneReviewChange {
  id: string;
  title: string;
  before: PhoneJobReviewStatus;
  after: PhoneJobReviewStatus;
}

export function phoneReviewChanges(previous: PhoneCollectSessionState, next: PhoneCollectSessionState): PhoneReviewChange[] {
  const oldJobs = new Map(previous.reviewedJobs?.map(job => [job.id, job.review?.status]));
  return (next.reviewedJobs ?? []).flatMap(job => {
    const before = oldJobs.get(job.id), after = job.review?.status;
    return before && after && before !== after ? [{ id: job.id, title: job.title, before, after }] : [];
  });
}

const reviewLabels = {
  matched: ["符合", "Matched"],
  excluded: ["已排除", "Excluded"],
  pending: ["待核验", "Needs review"],
} as const;

export function PhoneCollectionMemory({ session, changes }: {
  session: PhoneCollectSessionState;
  changes: PhoneReviewChange[] | null;
}) {
  const { t } = useUiPreferences();
  if (!session.criteriaVersion) return null;
  const episodes = session.recalledEpisodes ?? [];
  const min = session.minMonthlyCny;
  const verdict = (status: PhoneJobReviewStatus) => t(reviewLabels[status][0], reviewLabels[status][1]);
  return <div className="os-phone-collection-memory">
    <p>{t(`条件 v${session.criteriaVersion}`, `Criteria v${session.criteriaVersion}`)} · {min === undefined
      ? t("月薪不限", "Any salary")
      : t(`公布月薪下限 ≥ ¥${min.toLocaleString("en-US")}`, `Published monthly minimum ≥ CNY ${min.toLocaleString("en-US")}`)}</p>
    {changes && (changes.length ? <details>
      <summary>{t(`查看 ${changes.length} 条核验变化`, `Review ${changes.length} changes`)}</summary>
      <ul>{changes.map(change => <li key={change.id}>{change.title} · {verdict(change.before)} → {verdict(change.after)}</li>)}</ul>
    </details> : <small>{t("本次重算保留了已有核验结果。", "Rechecking kept the existing verdicts.")}</small>)}
    {(session.procedureVersion || episodes.length > 0) && <details>
      <summary>{t("核验规则与历史参考", "Review rules and history")}</summary>
      {session.procedureVersion && <p>{t(`岗位核验规则 v${session.procedureVersion}`, `Job review rules v${session.procedureVersion}`)}</p>}
      {(session.procedureVersion ?? 0) >= 2 && min !== undefined && <p>{t("按公布的人民币月薪下限核验。金额、币种或周期不清时待核验。", "The rule compares the published CNY monthly minimum. Ambiguous amounts, currencies or pay periods need review.")}</p>}
      {episodes.map(episode => {
        const platform = episode.allApps ? t("全 App", "All apps")
          : PHONE_PLATFORM_OPTIONS.find(item => item.id === episode.platform)?.label ?? episode.platform;
        const outcome = episode.outcome === "completed" ? t("完成", "Completed") : episode.outcome === "stopped" ? t("停止", "Stopped") : t("出错", "Error");
        return <article key={episode.sessionId}>
          <time dateTime={episode.finishedAt}>{new Date(episode.finishedAt).toLocaleDateString()}</time> · {platform} · {outcome}
          <p>{[episode.keyword, episode.city, episode.minMonthlyCny && `≥ ¥${episode.minMonthlyCny.toLocaleString("en-US")}`].filter(Boolean).join(" · ")}</p>
          <p>{t(`该轮核验 ${episode.reviewed} 条，符合 ${episode.matched} 条`, `${episode.reviewed} reviewed, ${episode.matched} matched`)}</p>
          {Boolean(episode.userExcludedCount) && <p>{t(`你在该轮手动排除了 ${episode.userExcludedCount} 条`, `You excluded ${episode.userExcludedCount} in this run`)}</p>}
          <small>{t("来源任务", "Source task")} {episode.sessionId}</small>
        </article>;
      })}
    </details>}
  </div>;
}
