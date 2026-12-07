/** @jsxRuntime automatic */
import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, Compass, History, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { careerJobSnapshotVersion, careerTrainingRequirements, type CareerTrainingJob } from "@better-me/agent-contracts";
import { pickLocale, type DecomposedJdItem } from "@better-me/core";
import type { RequirementEvidenceLink } from "@better-me/core/document";
import {
  canSupportRequirement, currentLinkState, currentRequirementLinks, evidenceSources,
  requirementEvidenceAdvice, requirementSourceKey, summarizeRequirements, type EvidenceWorkspace, type RequirementReviewCommand,
} from "../lib/requirement-evidence";
import { useUiPreferences } from "../lib/ui-preferences";
import "./requirement-evidence.css";

const roles = {
  implementation: ["本人实施", "Implementation"], design: ["本人设计与取舍", "Design decisions"],
  collaboration: ["协作", "Collaboration"], maintenance: ["维护", "Maintenance"], other: ["其他贡献", "Other contribution"],
} as const;
const labels = {
  "personal-action": ["本人行动记录", "Personal action"], "self-report": ["本人自述", "Self-report"], negative: ["否定陈述", "Negative statement"],
  team: ["团队背景", "Team background"], planned: ["计划", "Planned work"], practice: ["训练记录", "Practice record"], unconfirmed: ["待核实", "Unconfirmed"],
  supports: ["本人核对支持", "Reviewed as supporting"], partial: ["部分支持", "Partial support"],
  observed: ["已记录观察", "Observation recorded"], withdrawn: ["已撤回", "Withdrawn"], outdated: ["材料已变化或移除", "Source changed or removed"],
} as const;
const results = {
  met: ["达到可核对条件", "Criterion met"], missed: ["仍有未达到的条件", "Criterion missed"], recorded: ["已保存独立原答", "Independent response recorded"],
} as const;
const suggestions = {
  review: ["有独立作答原文。先对照验收条件核对内容，再判断能支持哪一项要求。", "Review the independent answer against the criterion before using it as supporting evidence."],
  practice: ["复测仍有条件未达到。先补练这一项，再换个情境验证。", "A criterion was missed in the retest. Practice it again before another scenario."],
  prepare: ["可以用工作成果准备面试案例，再用复测核对你能否解释关键决策。", "Use the work outcome to prepare an interview example and the retest to review your reasoning."],
  work: ["已有独立复测记录。下一步补一份实际工作成果，说明自己做了什么。", "There is an independent retest. Find a work outcome that shows your own contribution."],
  retest: ["已有工作依据。可以安排一次独立复测，核对换个情境能否完成。", "There is work evidence. An independent retest can check the same skill in a different scenario."],
  clarify: ["先找一条能说明本人做了什么的材料，或针对这项要求练一次。", "Find a source showing your own contribution, or practice this requirement."],
} as const;
type Props = { job: CareerTrainingJob; workspace: EvidenceWorkspace; onTrain?: (quote: string, itemId: string) => void };

export function RequirementEvidencePanel(props: Props) {
  const { t } = useUiPreferences();
  const version = useMemo(() => careerJobSnapshotVersion(props.job), [props.job]);
  const [open, setOpen] = useState(false);
  const headerStats = useMemo(() => {
    const items = careerTrainingRequirements(props.job);
    const sources = evidenceSources(props.workspace.facts);
    const links = props.workspace.links.filter(link => link.jobVersion === version);
    const coverage = summarizeRequirements(items, links, sources);
    return {
      total: items.length,
      verified: coverage.supported + coverage.partial,
      supported: coverage.supported,
    };
  }, [props.job, props.workspace.facts, props.workspace.links, version]);

  return (
    <details
      className="requirement-evidence"
      open={open}
      onToggle={event => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="req-disclosure-lead">
          <span className="req-disclosure-icon" aria-hidden="true">
            <ShieldCheck size={15} />
          </span>
          <span className="req-disclosure-title-group">
            <span className="req-disclosure-title">
              {t("这条要求，我能用什么证明？", "What evidence do I have for this requirement?")}
            </span>
          </span>
        </span>
        <span className="req-disclosure-trail" aria-hidden="true">
          {headerStats.total > 0 && (
            <span
              className="req-disclosure-pill"
              data-ready={headerStats.supported > 0 ? "true" : undefined}
            >
              {t(
                `已核对 ${headerStats.verified}/${headerStats.total}`,
                `${headerStats.verified}/${headerStats.total} reviewed`,
              )}
            </span>
          )}
          <span className="req-disclosure-chevron">
            <ChevronDown size={15} />
          </span>
        </span>
      </summary>
      {open && <RequirementReview key={version} {...props} version={version} />}
    </details>
  );
}

function RequirementReview({ job, workspace, version, onTrain }: Props & { version: string }) {
  const { t } = useUiPreferences();
  const items = useMemo(() => careerTrainingRequirements(job), [job]);
  const [selection, setSelection] = useState("");
  const item = items.find(i => i.id === selection) ?? items[0];
  const sources = useMemo(() => evidenceSources(workspace.facts), [workspace.facts]);
  const links = workspace.links.filter(link => link.jobVersion === version);
  const previousVersions = job.id ? workspace.links.filter(link => link.jobId === job.id && link.jobVersion !== version) : [];
  const coverage = summarizeRequirements(items, links, sources);
  const labelOf = ([zh, en]: readonly [string, string]) => t(zh, en);
  if (!item) {
    return (
      <div className="req-evidence-body">
        <p className="req-evidence-empty-note">{t("尚未识别到可核对的岗位原句。", "No reviewable requirement found.")}</p>
      </div>
    );
  }
  const pendingCount = Math.max(0, items.length - coverage.supported - coverage.partial);
  const totalSafe = Math.max(1, items.length);
  const supportedPct = Math.round((coverage.supported / totalSafe) * 100);
  const partialPct = Math.round((coverage.partial / totalSafe) * 100);

  return (
    <div className="req-evidence-body">
      <div className="req-evidence-telemetry">
        <p className="req-evidence-summary-line">
          <span className="req-metric-chip">{t(`共 ${items.length} 条`, `${items.length} items`)}</span>
          <span className="req-metric-sep" aria-hidden="true">·</span>
          <span className="req-metric-chip">
            <i className="req-metric-dot" data-tone="supported" aria-hidden="true" />
            {t(`本人核对支持 ${coverage.supported}`, `${coverage.supported} supported`)}
          </span>
          <span className="req-metric-sep" aria-hidden="true">·</span>
          <span className="req-metric-chip">
            <i className="req-metric-dot" data-tone="partial" aria-hidden="true" />
            {t(`部分支持 ${coverage.partial}`, `${coverage.partial} partial`)}
          </span>
          <span className="req-metric-sep" aria-hidden="true">·</span>
          <span className="req-metric-chip">
            <i className="req-metric-dot" aria-hidden="true" />
            {t(`待补证 ${pendingCount}`, `${pendingCount} need evidence`)}
          </span>
        </p>
        <div className="req-evidence-meter" aria-hidden="true">
          {supportedPct > 0 && (
            <span className="req-evidence-meter-seg" data-tone="supported" style={{ width: `${supportedPct}%` }} />
          )}
          {partialPct > 0 && (
            <span className="req-evidence-meter-seg" data-tone="partial" style={{ width: `${partialPct}%` }} />
          )}
        </div>
      </div>

      <label className="req-evidence-field">
        <span className="req-evidence-field-label">{t("选择岗位原句", "Choose a requirement")}</span>
        <span className="req-evidence-select-shell">
          <select value={item.id} onChange={event => setSelection(event.target.value)}>
            {items.map(i => (
              <option key={i.id} value={i.id}>
                {i.sourceSpan?.line ? t(`第 ${i.sourceSpan.line} 行 · `, `Line ${i.sourceSpan.line} · `) : ""}
                {i.originalQuote}
              </option>
            ))}
          </select>
          <ChevronDown size={15} className="req-evidence-select-chevron" aria-hidden="true" />
        </span>
      </label>

      <RequirementSources
        key={item.id}
        item={item}
        job={job}
        workspace={workspace}
        onTrain={onTrain}
        links={links.filter(link => link.itemId === item.id && link.quote === item.originalQuote)}
        sources={sources}
      />

      {previousVersions.length > 0 && (
        <details className="req-evidence-subdetails">
          <summary>
            <History size={13} aria-hidden="true" />
            <span>{t("查看此前岗位版本的证据", "Review evidence from earlier job versions")}</span>
            <ChevronDown size={13} className="req-subdetails-chevron" aria-hidden="true" />
          </summary>
          <div className="req-evidence-history-stack">
            {previousVersions.slice().reverse().map((link, i) => {
              const label = link.assessment === "withdrawn" ? labels.withdrawn
                : link.sourceKind === "independent-retest" ? results[link.result] : labels[link.assessment];
              return (
                <article className="req-evidence-card" key={i}>
                  <blockquote>{link.quote}</blockquote>
                  <p className="req-evidence-card-meta">
                    {labelOf(label)}
                    {" · "}
                    {link.sourceKind === "independent-retest" ? link.sourceLabel : link.sourceExcerpt ?? link.sourceLabel}
                  </p>
                  <time dateTime={link.reviewedAt}>{new Date(link.reviewedAt).toLocaleDateString()}</time>
                </article>
              );
            })}
          </div>
        </details>
      )}
    </div>
  );
}

function RequirementSources({ item, job, workspace, onTrain, links, sources }: Props & {
  item: DecomposedJdItem; links: RequirementEvidenceLink[]; sources: ReturnType<typeof evidenceSources>;
}) {
  const { t, locale } = useUiPreferences();
  const labelOf = ([zh, en]: readonly [string, string]) => t(zh, en);
  const [sourceKey, setSourceKey] = useState("");
  const [contribution, setContribution] = useState<RequirementEvidenceLink["contribution"]>("implementation");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [retests, setRetests] = useState<Awaited<ReturnType<EvidenceWorkspace["loadRetests"]>>>();
  const [readingRetests, setReadingRetests] = useState(false);
  const read = useRef<AbortController | null>(null);
  useEffect(() => () => read.current?.abort(), []);
  const active = currentRequirementLinks(links);
  const historical = links.filter(link => !active.includes(link));
  const source = sources.find(s => requirementSourceKey({ experienceId: s.experience.id, claimId: s.claim.id }) === sourceKey);

  async function save(command: RequirementReviewCommand) {
    setSaving(true); setError("");
    try { await workspace.save(command); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t("保存失败，请重试。", "Could not save. Try again.")); }
    finally { setSaving(false); }
  }

  async function loadRetests() {
    if (read.current) return;
    const controller = new AbortController();
    read.current = controller;
    setReadingRetests(true); setError("");
    try { setRetests(await workspace.loadRetests(job, item, controller.signal)); }
    catch { if (!controller.signal.aborted) setError(t("暂时无法核对独立复测记录，请重试。", "Retest records could not be checked. Try again.")); }
    finally {
      read.current = null;
      if (!controller.signal.aborted) setReadingRetests(false);
    }
  }

  function record(link: RequirementEvidenceLink, history = false) {
    const state = history ? link.assessment : currentLinkState(link, sources);
    const material = link.sourceKind !== "independent-retest" && sources.find(s => s.experience.id === link.experienceId
      && s.claim.id === link.claimId && s.sourceVersion === link.sourceVersion);
    return (
      <article className="req-evidence-card">
        <div className="req-evidence-card-head">
          <strong>
            {link.sourceKind === "independent-retest"
              ? t("独立复测", "Independent retest") + " · " + labelOf(state === "withdrawn" ? labels.withdrawn : results[link.result])
              : t("工作材料", "Work evidence") + " · " + labelOf(labels[state]) + " · " + labelOf(roles[link.contribution])}
          </strong>
          {!history && link.assessment !== "withdrawn" && (
            <button
              type="button"
              disabled={saving}
              data-tone="subtle"
              className="req-evidence-btn"
              onClick={() => void save({ ...link, job, assessment: "withdrawn" })}
            >
              {t("撤回关联", "Withdraw link")}
            </button>
          )}
        </div>
        {link.sourceKind === "independent-retest" ? (
          <>
            <p className="req-evidence-card-meta">{link.sourceLabel}</p>
            <blockquote>{link.changedCondition}</blockquote>
            <p className="req-evidence-card-meta">{link.criterion}</p>
          </>
        ) : material ? (
          <>
            <p className="req-evidence-card-meta">
              {pickLocale(material.experience.org, locale)} · {pickLocale(material.experience.projectName ?? material.experience.title, locale)}
            </p>
            <blockquote>{pickLocale(material.claim.text, locale)}</blockquote>
          </>
        ) : (
          <blockquote>{link.sourceExcerpt ?? link.sourceLabel}</blockquote>
        )}
        {history && <time dateTime={link.reviewedAt}>{new Date(link.reviewedAt).toLocaleString(locale === "zh" ? "zh-CN" : "en")}</time>}
      </article>
    );
  }

  return (
    <>
      <div className="req-evidence-callout">
        <blockquote className="req-evidence-callout-quote">{item.originalQuote}</blockquote>
        <p role="status" className="req-evidence-advice">
          <Sparkles size={13} aria-hidden="true" />
          <span>{labelOf(suggestions[requirementEvidenceAdvice(links, sources)])}</span>
        </p>
      </div>

      {active.length > 0 && (
        <div className="req-evidence-list">
          {active.map(link => <div key={requirementSourceKey(link)}>{record(link)}</div>)}
        </div>
      )}

      {sources.length > 0 && (
        <label className="req-evidence-field">
          <span className="req-evidence-field-label">{t("核对工作材料", "Review a work source")}</span>
          <span className="req-evidence-select-shell">
            <select
              value={sourceKey}
              onChange={event => {
                setSourceKey(event.target.value);
                setContribution("implementation");
                setError("");
              }}
            >
              <option value="">{t("选择一条经历记录", "Select a source claim")}</option>
              {sources.map(s => {
                const key = requirementSourceKey({ experienceId: s.experience.id, claimId: s.claim.id });
                return (
                  <option key={key} value={key}>
                    {pickLocale(s.experience.org, locale)} · {pickLocale(s.claim.text, locale)}
                  </option>
                );
              })}
            </select>
            <ChevronDown size={15} className="req-evidence-select-chevron" aria-hidden="true" />
          </span>
        </label>
      )}

      {source && (
        <div className="req-evidence-draft">
          <div className="req-evidence-draft-head">
            <small className="req-evidence-kind-tag">{labelOf(labels[source.kind])}</small>
          </div>
          <blockquote>{pickLocale(source.claim.text, locale)}</blockquote>
          {(source.kind === "personal-action" || source.kind === "self-report") && (
            <>
              <label className="req-evidence-field">
                <span className="req-evidence-field-label">{t("这项工作中我负责", "My contribution")}</span>
                <span className="req-evidence-select-shell">
                  <select
                    value={contribution}
                    onChange={e => setContribution(e.target.value as typeof contribution)}
                  >
                    {Object.entries(roles).map(([role, label]) => (
                      <option value={role} key={role}>{labelOf(label)}</option>
                    ))}
                  </select>
                  <ChevronDown size={15} className="req-evidence-select-chevron" aria-hidden="true" />
                </span>
              </label>
              <div className="req-evidence-actions">
                {(["partial", "supports"] as const).map(assessment => (
                  <button
                    type="button"
                    className="req-evidence-btn"
                    data-tone={assessment === "supports" ? "primary" : undefined}
                    key={assessment}
                    disabled={saving || (assessment === "supports" && !canSupportRequirement(source, item.originalQuote, contribution))}
                    onClick={() => void save({
                      job,
                      itemId: item.id,
                      quote: item.originalQuote,
                      sourceVersion: source.sourceVersion,
                      claimId: source.claim.id,
                      experienceId: source.experience.id,
                      assessment,
                      contribution,
                    })}
                  >
                    {assessment === "supports" && <CheckCircle2 size={13} aria-hidden="true" />}
                    <span>
                      {assessment === "partial"
                        ? t("记录部分支持", "Record partial support")
                        : t("确认支持这项要求", "Confirm support")}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      <div className="req-evidence-actions">
        <button
          type="button"
          className="req-evidence-btn"
          disabled={readingRetests}
          onClick={() => void loadRetests()}
        >
          <RefreshCw size={13} className={readingRetests ? "animate-spin" : undefined} aria-hidden="true" />
          <span>{readingRetests ? t("正在核对复测…", "Checking retests…") : t("查找独立复测", "Find independent retests")}</span>
        </button>
        {onTrain && (
          <button
            type="button"
            className="req-evidence-btn"
            data-tone="primary"
            onClick={() => onTrain(item.originalQuote, item.id)}
          >
            <Compass size={13} aria-hidden="true" />
            <span>{t("为这条要求安排练习", "Practice this requirement")}</span>
          </button>
        )}
      </div>

      {retests?.length === 0 && (
        <p className="req-evidence-empty-note">
          {t("这条要求暂无可关联的独立换情境复测。", "There is no eligible independent retest for this requirement yet.")}
        </p>
      )}

      {retests && retests.length > 0 && (
        <div className="req-evidence-list">
          {retests.map(retest => {
            const linked = active.some(link => link.sourceKind === "independent-retest" && link.kitId === retest.kitId
              && link.sourceVersion === retest.version && link.assessment !== "withdrawn");
            return (
              <article key={retest.kitId} className="req-evidence-card">
                <div className="req-evidence-card-head">
                  <strong>{retest.title} · {labelOf(results[retest.result])}</strong>
                  <button
                    type="button"
                    className="req-evidence-btn"
                    data-tone="primary"
                    disabled={saving || linked}
                    onClick={() => void save({
                      job,
                      itemId: item.id,
                      quote: item.originalQuote,
                      sourceKind: "independent-retest",
                      kitId: retest.kitId,
                      sourceVersion: retest.version,
                      assessment: "partial",
                      contribution: "other",
                    })}
                  >
                    <span>{linked ? t("已关联", "Linked") : t("关联这次独立复测", "Link this independent retest")}</span>
                  </button>
                </div>
                <p className="req-evidence-card-meta">{retest.change.after}</p>
              </article>
            );
          })}
        </div>
      )}

      {historical.length > 0 && (
        <details className="req-evidence-subdetails">
          <summary>
            <History size={13} aria-hidden="true" />
            <span>{t("查看这条要求的历史证据", "Review historical evidence for this requirement")}</span>
            <ChevronDown size={13} className="req-subdetails-chevron" aria-hidden="true" />
          </summary>
          <div className="req-evidence-history-stack">
            {historical.slice().reverse().map((link, i) => <div key={i}>{record(link, true)}</div>)}
          </div>
        </details>
      )}

      {error && <p role="alert" className="req-evidence-error">{error}</p>}
    </>
  );
}
