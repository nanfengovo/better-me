/** @jsxRuntime automatic */
import { useEffect, useMemo, useState } from "react";
import { Building2, Check, ChevronRight, ExternalLink, Loader2, Plus, Radar, Search, Sparkles } from "lucide-react";
import type { SourceDefinition } from "@better-me/opportunities";
import {
  parseRecognizedAtsUrl,
  sourceFromCustomAtsUrl,
  type CompanyCareerDiscoveryResult,
  type OfficialJobDiscoveryCandidate,
} from "@better-me/source-adapters/browser-contracts";
import { useUiPreferences } from "../../lib/ui-preferences";
import { createAtlasSourceClient } from "./service-client";
import { sourceCatalogIdentity } from "./source-catalog";
import { safeUrlHostname } from "./safe-url";

export interface BoutiqueWatchlistPanelProps {
  endpoint: string;
  token: string;
  candidates: readonly OfficialJobDiscoveryCandidate[];
  searching?: boolean;
  role?: string;
  skills?: readonly string[];
  region?: string;
  disabled?: boolean;
  onSourceAdded?: (companyName: string) => void;
}

interface MatchedEmployerSummary {
  key: string;
  company: string;
  jobCount: number;
  sampleTitle: string;
  sampleUrl: string;
  sampleLocation?: string;
  matchedSkills: string[];
  isBoutique: boolean;
  adapterLabel: string;
  sourceId?: string;
  sourceProposal?: SourceDefinition;
  customAtsUrl?: string;
}

export function BoutiqueWatchlistPanel({
  endpoint,
  token,
  candidates,
  searching,
  role,
  skills,
  region,
  disabled,
  onSourceAdded,
}: BoutiqueWatchlistPanelProps) {
  const { t } = useUiPreferences();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"matched" | "probe">("matched");
  const [registeredKeys, setRegisteredKeys] = useState<ReadonlySet<string>>(new Set());
  const [registeredIds, setRegisteredIds] = useState<ReadonlySet<string>>(new Set());
  const [busyId, setBusyId] = useState<string>();
  const [probeCompany, setProbeCompany] = useState("");
  const [probeUrl, setProbeUrl] = useState("");
  const [discoveredCompany, setDiscoveredCompany] = useState<CompanyCareerDiscoveryResult>();
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string }>();

  const matchedEmployers = useMemo<MatchedEmployerSummary[]>(() => {
    const byCompany = new Map<string, MatchedEmployerSummary>();
    for (const item of candidates) {
      if (item.verification !== "official-detail" || !item.company?.trim()) continue;
      const company = item.company.trim();
      const key = company.toLowerCase();
      const recognized = parseRecognizedAtsUrl(item.url);
      const adapterLabel = item.sourceProposal?.adapterId ?? recognized?.adapterId ?? (safeUrlHostname(item.url).replace(/^www\./, "") || "external");
      const existing = byCompany.get(key);
      if (existing) {
        existing.jobCount++;
        for (const skill of [...item.matchedSkills, ...(item.relatedSkills ?? [])]) {
          if (!existing.matchedSkills.includes(skill)) existing.matchedSkills.push(skill);
        }
        if (item.companyScale === "boutique") existing.isBoutique = true;
        if (!existing.sourceId && item.sourceId) existing.sourceId = item.sourceId;
        if (!existing.sourceProposal && item.sourceProposal) existing.sourceProposal = item.sourceProposal;
        if (!existing.customAtsUrl && recognized) existing.customAtsUrl = item.url;
      } else {
        byCompany.set(key, {
          key,
          company,
          jobCount: 1,
          sampleTitle: item.title,
          sampleUrl: item.url,
          sampleLocation: item.location,
          matchedSkills: [...new Set([...item.matchedSkills, ...(item.relatedSkills ?? [])])],
          isBoutique: item.companyScale === "boutique",
          adapterLabel,
          sourceId: item.sourceId,
          sourceProposal: item.sourceProposal,
          customAtsUrl: recognized ? item.url : undefined,
        });
      }
    }
    return [...byCompany.values()].sort((a, b) =>
      Number(Boolean(b.sourceProposal || b.customAtsUrl || b.sourceId)) - Number(Boolean(a.sourceProposal || a.customAtsUrl || a.sourceId))
      || Number(b.isBoutique) - Number(a.isBoutique)
      || b.jobCount - a.jobCount);
  }, [candidates]);

  useEffect(() => {
    if (!open || !token.trim()) return;
    const controller = new AbortController();
    const client = createAtlasSourceClient(endpoint, token);
    void client.browseSnapshot({ signal: controller.signal }).then(snapshot => {
      if (controller.signal.aborted) return;
      const activeSources = snapshot.sources.filter(s => s.enabled && s.status === "active");
      setRegisteredKeys(new Set(activeSources.map(sourceCatalogIdentity)));
      setRegisteredIds(new Set(activeSources.map(s => s.sourceId)));
    }).catch(() => { /* optional sync */ });
    return () => controller.abort();
  }, [open, endpoint, token]);

  async function registerAndPreviewSource(source: SourceDefinition, companyLabel: string, busyKey: string) {
    if (disabled || busyId || !token.trim()) return;
    setBusyId(busyKey);
    setFeedback(undefined);
    try {
      const client = createAtlasSourceClient(endpoint, token);
      const snapshot = await client.browseSnapshot({});
      const identity = sourceCatalogIdentity(source);
      const existing = snapshot.sources.find(s => s.sourceId === source.sourceId || sourceCatalogIdentity(s) === identity);
      const targetSource: SourceDefinition = existing
        ? { ...existing, enabled: true, status: "active" }
        : { ...source, enabled: true, status: "active" };

      if (!existing || !existing.enabled || existing.status !== "active") {
        await client.register(
          { source: targetSource, expectedRevision: snapshot.revision },
          { idempotencyKey: `watch-enable-${targetSource.sourceId}-${snapshot.revision}` },
        );
      }
      setRegisteredKeys(prev => new Set([...prev, identity]));
      setRegisteredIds(prev => new Set([...prev, targetSource.sourceId]));

      // Immediately live-preview against the user's current resume terms so we show real matching counts!
      const roleTerms = [role?.trim(), ...(skills ?? [])].filter((v): v is string => Boolean(v)).slice(0, 6);
      const regionTerms = region?.trim() ? [region.trim()] : [];
      try {
        const preview = await client.preview(targetSource.sourceId, {
          scope: { roles: roleTerms, regions: regionTerms, companyNames: [] },
          maxRecords: 30,
        });
        setFeedback({
          kind: "ok",
          text: t(
            `已关注「${companyLabel}」并完成实时校验：该招聘板当前公开 ${preview.page.records.length} 条岗位，其中直接命中你当前条件 ${preview.localMatchedRecords} 条。`,
            `Watching ${companyLabel}: live check found ${preview.page.records.length} open postings (${preview.localMatchedRecords} matching your current terms).`,
          ),
        });
      } catch {
        setFeedback({
          kind: "ok",
          text: t(
            `已将「${companyLabel}」加入本机持续关注，点击上方「重新搜索」或开启后台寻岗即可自动拉取。`,
            `Added ${companyLabel} to local active sources.`,
          ),
        });
      }
      onSourceAdded?.(companyLabel);
    } catch (error) {
      setFeedback({ kind: "err", text: error instanceof Error ? error.message : t("启用关注失败，请重试。", "Failed to enable source.") });
    } finally {
      setBusyId(undefined);
    }
  }

  async function watchMatchedEmployer(entry: MatchedEmployerSummary) {
    const source = entry.sourceProposal
      ?? (entry.customAtsUrl ? await sourceFromCustomAtsUrl(entry.customAtsUrl, entry.company, true) : undefined);
    if (!source) return;
    await registerAndPreviewSource(source, entry.company, entry.key);
  }

  async function probeOrConnectCompany() {
    if (disabled || busyId || !token.trim()) return;
    setFeedback(undefined);
    setDiscoveredCompany(undefined);
    const company = probeCompany.trim();
    const rawUrl = probeUrl.trim();
    if (!company) {
      setFeedback({ kind: "err", text: t("请先填写你想探测的目标外企名称。", "Enter the target company name first.") });
      return;
    }

    // 1. If the user pasted a recognized Greenhouse / Ashby / Lever / SmartRecruiters URL, connect & live-preview directly!
    if (rawUrl) {
      const directSource = await sourceFromCustomAtsUrl(rawUrl, company, true);
      if (directSource) {
        await registerAndPreviewSource(directSource, company, "probe");
        setProbeCompany("");
        setProbeUrl("");
        return;
      }
    }

    // 2. Otherwise, dynamically search & inspect the company's real career endpoints via job-service!
    setBusyId("probe");
    try {
      const client = createAtlasSourceClient(endpoint, token);
      let validWebsite: string | undefined;
      if (rawUrl) {
        try {
          const u = new URL(rawUrl);
          if (u.protocol === "https:") validWebsite = u.href;
        } catch {
          setFeedback({ kind: "err", text: t("网址格式无效，请输入以 https:// 开头的公司官网或招聘链接。", "Enter a valid https:// URL.") });
          return;
        }
      }
      const res = await client.discoverCompany(undefined, {
        companyName: company,
        ...(validWebsite ? { seedUrls: [validWebsite] } : {}),
        limit: 6,
        maxPages: 3,
      });
      setDiscoveredCompany(res);
      if (!res.proposals.length && !res.matchedSources.length) {
        setFeedback({
          kind: "err",
          text: t(
            `暂未在公开网络核实到「${company}」的标准招聘入口。你可以直接粘贴该公司的招聘主页链接重试。`,
            `No verified public career feed found yet for ${company}. Paste its careers URL to inspect directly.`,
          ),
        });
      }
    } catch (error) {
      setFeedback({
        kind: "err",
        text: error instanceof Error ? error.message : t("实时探测未完成，请直接粘贴该公司的公开 ATS 招聘链接。", "Live probe did not complete; try pasting the company's public ATS URL."),
      });
    } finally {
      setBusyId(undefined);
    }
  }

  return (
    <details className="ard-criteria-card ard-watchlist-card" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="ard-disclosure-summary">
        <span className="ard-disclosure-lead">
          <Sparkles size={13} className="ard-disclosure-icon" aria-hidden="true" />
          <span>
            {t(
              `本轮真实匹配企业追踪（${matchedEmployers.length}）· 实时探测目标外企官网`,
              `Matched hiring companies (${matchedEmployers.length}) · Probe any target employer`,
            )}
          </span>
        </span>
        <ChevronRight size={14} className="ard-disclosure-chevron" aria-hidden="true" />
      </summary>
      <div className="ard-watchlist-body">
        <div className="ard-watchlist-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "matched"} className={tab === "matched" ? "is-active" : ""} onClick={() => setTab("matched")}>
            {t(`本轮命中你简历的企业（${matchedEmployers.length}）`, `Matched to your resume (${matchedEmployers.length})`)}
          </button>
          <button type="button" role="tab" aria-selected={tab === "probe"} className={tab === "probe" ? "is-active" : ""} onClick={() => setTab("probe")}>
            {t("实时探测目标外企 / 粘贴 ATS 链接", "Probe target company / Paste ATS URL")}
          </button>
        </div>

        {tab === "matched" ? (
          matchedEmployers.length > 0 ? (
            <div className="ard-watchlist-grid">
              {matchedEmployers.map(entry => {
                const proposalIdentity = entry.sourceProposal ? sourceCatalogIdentity(entry.sourceProposal) : undefined;
                const isAdded = Boolean(
                  (entry.sourceId && registeredIds.has(entry.sourceId))
                  || (proposalIdentity && registeredKeys.has(proposalIdentity)),
                );
                const canWatch = Boolean(entry.sourceProposal || entry.customAtsUrl || isAdded);
                const loading = busyId === entry.key;
                return (
                  <div className="ard-watchlist-item" key={entry.key}>
                    <div className="ard-watchlist-item-head">
                      <div className="ard-watchlist-item-title">
                        <Building2 size={14} className="ard-disclosure-icon" aria-hidden="true" />
                        <strong>{entry.company}</strong>
                        <span className="ard-watchlist-ats">{entry.adapterLabel}</span>
                      </div>
                      {canWatch ? (
                        <button
                          type="button"
                          className={`ard-watchlist-btn${isAdded ? " is-added" : ""}`}
                          disabled={Boolean(disabled || busyId || isAdded || !token.trim())}
                          onClick={() => void watchMatchedEmployer(entry)}
                        >
                          {isAdded ? <Check size={12} aria-hidden="true" /> : loading ? <Loader2 size={12} className="ard-spin" aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
                          {isAdded ? t("已关注", "Watching") : t("加入持续关注", "Watch")}
                        </button>
                      ) : null}
                    </div>
                    <p className="ard-watchlist-desc">
                      {t(`当前命中 ${entry.jobCount} 个真实在招岗位：`, `${entry.jobCount} live matched role(s): `)}
                      {entry.sampleTitle}
                      {entry.sampleLocation ? `（${entry.sampleLocation}）` : ""}
                    </p>
                    <div className="ard-watchlist-tags">
                      {entry.isBoutique && <span>{t("小而美 / 扁平团队", "Boutique")}</span>}
                      {entry.matchedSkills.slice(0, 4).map(skill => (
                        <span key={skill}>{t(`命中 ${skill}`, `Matched ${skill}`)}</span>
                      ))}
                      <a href={entry.sampleUrl} target="_blank" rel="noopener noreferrer">
                        {t("查看在招原文", "Live posting")}<ExternalLink size={11} aria-hidden="true" />
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="ard-empty-hint">
              {searching
                ? t("正在根据你的简历技能与地区实时核对企业招聘原文，核实通过的真实在招企业会自动汇总到这里…", "Verifying live employer postings matching your resume…")
                : t("此处绝不展示写死的预设公司，仅动态汇总本轮真实命中你简历且在招的企业。可点击下方「扩大到全国找更多公司」，或切到右侧标签探测你想去的目标外企。", "Zero hardcoded presets: only companies with live verified openings matching your resume appear here. Widen search to nationwide or probe a specific employer in the next tab.")}
            </p>
          )
        ) : (
          <div className="ard-watchlist-custom">
            <p className="ard-hint">
              {t(
                "输入任意你想关注的外企名称（可附带官网或 Greenhouse / Ashby / Lever / SmartRecruiters 链接），系统将实时探测其公开招聘入口并校验与你当前简历的匹配岗位数。",
                "Enter any target company name (plus optional website or public ATS URL) to dynamically discover its career feed and verify live matching roles.",
              )}
            </p>
            <div className="ard-inputs">
              <label>
                {t("目标外企名称", "Company name")}
                <input
                  value={probeCompany}
                  onChange={e => setProbeCompany(e.target.value)}
                  maxLength={120}
                  placeholder={t("输入你想核查的外企名", "Enter company name")}
                />
              </label>
              <label>
                {t("公开 ATS 链接（选填，直连更快）", "Public ATS URL (optional)")}
                <input
                  value={probeUrl}
                  onChange={e => setProbeUrl(e.target.value)}
                  maxLength={500}
                  placeholder="https://boards.greenhouse.io/... / https://jobs.ashbyhq.com/..."
                />
              </label>
            </div>
            <div>
              <button
                type="button"
                className="ard-collect-btn"
                disabled={Boolean(disabled || busyId || !probeCompany.trim() || !token.trim())}
                onClick={() => void probeOrConnectCompany()}
              >
                {busyId === "probe" ? <Loader2 size={13} className="ard-spin" aria-hidden="true" /> : probeUrl.trim() && parseRecognizedAtsUrl(probeUrl) ? <Plus size={13} aria-hidden="true" /> : <Search size={13} aria-hidden="true" />}
                {probeUrl.trim() && parseRecognizedAtsUrl(probeUrl)
                  ? t("解析校验并加入关注", "Verify & watch ATS board")
                  : t("实时搜索该外企招聘入口", "Search live company careers")}
              </button>
            </div>

            {discoveredCompany && (discoveredCompany.proposals.length > 0 || discoveredCompany.matchedSources.length > 0) && (
              <div className="ard-watchlist-grid">
                {discoveredCompany.matchedSources.map(existing => (
                  <div className="ard-watchlist-item" key={existing.sourceId}>
                    <div className="ard-watchlist-item-head">
                      <div className="ard-watchlist-item-title">
                        <Radar size={14} className="ard-disclosure-icon" aria-hidden="true" />
                        <strong>{existing.name}</strong>
                      </div>
                      <span className="ard-watchlist-ats">{existing.enabled ? t("已启用", "Active") : existing.status}</span>
                    </div>
                    {existing.entryUrl && <p className="ard-hint">{existing.entryUrl}</p>}
                  </div>
                ))}
                {discoveredCompany.proposals.map(proposal => {
                  const canListJobs = proposal.source.capabilities.includes("list-jobs");
                  const identity = sourceCatalogIdentity(proposal.source);
                  const isAdded = registeredKeys.has(identity) || registeredIds.has(proposal.source.sourceId);
                  return (
                    <div className="ard-watchlist-item" key={proposal.candidateId}>
                      <div className="ard-watchlist-item-head">
                        <div className="ard-watchlist-item-title">
                          <Building2 size={14} className="ard-disclosure-icon" aria-hidden="true" />
                          <strong>{discoveredCompany.companyName}</strong>
                          <span className="ard-watchlist-ats">{proposal.source.adapterId}</span>
                        </div>
                        {canListJobs ? (
                          <button
                            type="button"
                            className={`ard-watchlist-btn${isAdded ? " is-added" : ""}`}
                            disabled={Boolean(disabled || busyId || isAdded)}
                            onClick={() => void registerAndPreviewSource(proposal.source, discoveredCompany.companyName, proposal.candidateId)}
                          >
                            {isAdded ? <Check size={12} aria-hidden="true" /> : busyId === proposal.candidateId ? <Loader2 size={12} className="ard-spin" aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
                            {isAdded ? t("已关注", "Watching") : t("启用并核验岗位", "Enable & verify")}
                          </button>
                        ) : null}
                      </div>
                      <div className="ard-watchlist-tags">
                        <span>{canListJobs ? t("支持自动直连采集", "Direct JSON feed") : t("网页入口线索", "Web career page")}</span>
                        {proposal.source.attribution.homepageUrl && (
                          <a href={proposal.source.attribution.homepageUrl} target="_blank" rel="noopener noreferrer">
                            {t("核对来源网页", "Inspect page")}<ExternalLink size={11} aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {feedback && (
          <p className={feedback.kind === "err" ? "ard-error" : "ard-notice"} role={feedback.kind === "err" ? "alert" : "status"}>
            {feedback.text}
          </p>
        )}
      </div>
    </details>
  );
}
