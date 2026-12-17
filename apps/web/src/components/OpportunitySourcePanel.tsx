import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Download,
  ExternalLink,
  Globe2,
  Link2,
  Loader2,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { SegmentedControl } from "../design-system";
import type { OpportunityInput } from "../lib/opportunities";
import { safeHref } from "../lib/safe-href";
import { useUiPreferences, type UiTranslator } from "../lib/ui-preferences";

type ProviderId = "greenhouse" | "lever" | "tencent";
type Result = {
  provider: ProviderId;
  company: string;
  requestedJobId?: string;
  sourceUrl: string;
  observedAt: string;
  jobs: OpportunityInput[];
  truncated: boolean;
};
type Props = {
  onImport: (jobs: OpportunityInput[]) => boolean;
  disabled?: boolean;
  onOpenNetworkSettings: () => void;
};

type BoardTarget = { company: string; jobId?: string };

function boardTarget(value: string, provider: ProviderId, t: UiTranslator): BoardTarget {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(
      t(
        "请先粘贴官方招聘页 https:// 链接或输入公司标识。",
        "Paste an official https:// career page URL or enter a company identifier first.",
      ),
    );
  }
  if (provider === "greenhouse") {
    // Match the original path before URL normalization. An invalid job path must not become a board query.
    const slug = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/i;
    if (slug.test(trimmed)) return { company: trimmed.toLowerCase() };
    const target = /^https:\/\/(?:job-)?boards\.greenhouse\.io\/([^/?#]+)(?:\/jobs\/([1-9]\d{0,19}))?\/?(?:[?#].*)?$/i.exec(trimmed);
    if (!target?.[1] || !slug.test(target[1])) {
      throw new Error(t(
        "请使用 Greenhouse 官方 HTTPS 招聘页、公司标识或以 /jobs/数字编号 结尾的职位链接。",
        "Use a Greenhouse HTTPS board URL, company slug, or a job link ending in /jobs/ followed by its numeric ID.",
      ));
    }
    return { company: target[1].toLowerCase(), jobId: target[2] };
  }
  if (!trimmed.includes("://")) return { company: trimmed };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(
      t(
        "招聘页链接格式无效，请输入完整的 https:// 官方招聘页链接或公司标识。",
        "Invalid career page URL. Enter a valid https:// official career page URL or company identifier.",
      ),
    );
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "jobs.lever.co" ||
    url.port ||
    url.username ||
    url.password
  ) {
    throw new Error(
      t(
        "请选择与招聘页链接相符的系统。Greenhouse 和 Lever 仅接受各自官方招聘页。",
        "Select the system matching the career page. Greenhouse and Lever accept only their own official career pages.",
      ),
    );
  }
  const slug = url.pathname.split("/").filter(Boolean)[0];
  if (!slug) {
    throw new Error(
      t("招聘页链接中缺少公司标识。", "The career page URL has no company identifier."),
    );
  }
  return { company: slug };
}

function formatJobPlace(job: OpportunityInput, provider: ProviderId, t: UiTranslator): string {
  const structured = [job.location?.country, job.location?.region, job.location?.city]
    .filter(Boolean)
    .join(" / ");
  if (structured) return structured;
  const rawMatch = /^工作地点（原文）：([^\n]+)/.exec(job.description ?? "");
  if (rawMatch?.[1]?.trim()) return rawMatch[1].trim();
  return provider === "tencent" ? t("地点待核对", "Location needs review") : "";
}

function formatWorkModeBadge(mode: OpportunityInput["workMode"], t: UiTranslator): string {
  if (mode === "remote") return t("远程", "Remote");
  if (mode === "hybrid") return t("混合办公", "Hybrid");
  if (mode === "on-site") return t("现场办公", "On-site");
  return "";
}

export function OpportunitySourcePanel({ onImport, disabled, onOpenNetworkSettings }: Props) {
  const { t } = useUiPreferences();
  const [provider, setProvider] = useState<ProviderId>("greenhouse");
  const [company, setCompany] = useState("");
  const [keyword, setKeyword] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [checked, setChecked] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const operation = useRef(0);

  useEffect(() => () => {
    operation.current += 1;
    controller.current?.abort();
  }, []);

  const providerOptions = useMemo(
    () =>
      [
        { value: "greenhouse", label: "Greenhouse" },
        { value: "lever", label: "Lever" },
        { value: "tencent", label: t("腾讯招聘", "Tencent") },
      ] as const,
    [t],
  );

  function invalidate() {
    operation.current += 1;
    controller.current?.abort();
    setBusy(false);
    setResult(null);
    setChecked([]);
    setError("");
    setMessage("");
  }

  async function load(event: React.FormEvent) {
    event.preventDefault();
    if (provider !== "tencent" && !company.trim()) {
      invalidate();
      setError(
        t(
          "请先粘贴官方招聘页 https:// 链接或输入公司标识。",
          "Paste an official https:// career page URL or enter a company identifier first.",
        ),
      );
      inputRef.current?.focus();
      return;
    }
    invalidate();
    const id = operation.current;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    const timer = setTimeout(() => request.abort(), 25_000);
    try {
      const target: BoardTarget = provider === "tencent" ? { company: "tencent" } : boardTarget(company, provider, t);
      const response = await fetch("/api/opportunities/source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          ...target,
          ...(provider === "tencent" ? { keyword } : {}),
        }),
        signal: request.signal,
      });
      if (!response.headers.get("content-type")?.includes("application/json")) {
        throw new Error(
          t(
            "当前站点未提供岗位读取服务。可以先手工收藏原始链接和正文。",
            "Job reading is unavailable on this site. Save the original link and description manually.",
          ),
        );
      }
      const body = (await response.json()) as Result & { error?: string };
      if (id !== operation.current) return;
      if (!response.ok) {
        throw new Error(
          body.error ||
            t("招聘源暂时不可用，请打开原页查看。", "This job source is unavailable. Open the original page."),
        );
      }
      if (!Array.isArray(body.jobs) || body.jobs.length > 300 || typeof body.sourceUrl !== "string") {
        throw new Error(
          t("招聘源返回格式异常，本次没有导入。", "The job source returned an invalid format. Nothing was imported."),
        );
      }
      if (target.jobId && (body.provider !== "greenhouse" || body.company !== target.company ||
        body.truncated || body.jobs.length !== 1 || body.jobs[0]?.sourceJobId !== target.jobId ||
        body.sourceUrl !== "https://boards-api.greenhouse.io/v1/boards/" + target.company + "/jobs/" + target.jobId)) {
        throw new Error(t(
          "返回内容与指定职位不符，请核对链接后重试。本次没有收藏。",
          "The response did not match the requested job. Check the link and retry. Nothing was saved.",
        ));
      }
      setResult({ ...body, requestedJobId: target.jobId });
    } catch (err) {
      if (id === operation.current) {
        setError(
          request.signal.aborted
            ? t("读取超时，可以稍后重试或手工收藏。", "Reading timed out. Try again later or save the job manually.")
            : err instanceof Error
              ? err.message
              : t("读取失败，未修改岗位库。", "Reading failed. The job library is unchanged."),
        );
      }
    } finally {
      clearTimeout(timer);
      if (id === operation.current) setBusy(false);
    }
  }

  const activeInputValue = provider === "tencent" ? keyword : company;
  const fieldDomainHint =
    provider === "greenhouse"
      ? "job-boards.greenhouse.io/*"
      : provider === "lever"
        ? "jobs.lever.co/*"
        : "careers.tencent.com";

  const helperText =
    provider === "tencent"
      ? t(
          "浏览公司公开招聘页并勾选保存到岗位库 · 单次读取前 100 条公开职位，关键词留空可预览最新岗位。",
          "Browse public career pages and save matching roles · Previews up to 100 public roles; leave keywords blank for latest listings.",
        )
      : provider === "greenhouse"
        ? t(
            "粘贴 Greenhouse 职位链接只读取该岗位。输入公司标识或招聘页可浏览岗位列表。勾选后点「收藏所选」加入机会库。",
            "Paste a Greenhouse job link for one role, or a company slug or board URL for the list. Select roles and click Save selected to add them to opportunities.",
          )
        : t(
            "浏览公司公开招聘页并勾选保存到岗位库 · 支持粘贴 jobs.lever.co 官方招聘页链接或直接输入公司标识。",
            "Browse public career pages and save matching roles · Supports official jobs.lever.co URLs or company slug.",
          );

  const safeSourceUrl = result ? safeHref(result.sourceUrl) : null;
  const allSelected = Boolean(result && result.jobs.length > 0 && checked.length === result.jobs.length);

  return (
    <details className="opportunity-source-panel">
      <summary className="opportunity-source-summary">
        <span className="opportunity-source-heading">
          <span className="opportunity-source-icon" aria-hidden="true">
            <Globe2 size={15} strokeWidth={1.85} />
          </span>
          <span className="opportunity-source-title">
            {t("从公司公开招聘页发现机会", "Discover opportunities on public company career pages")}
          </span>
          <span className="opportunity-source-providers" aria-label={t("支持的招聘系统", "Supported hiring systems")}>
            <span className="opportunity-source-chip">Greenhouse</span>
            <span className="opportunity-source-chip">Lever</span>
            <span className="opportunity-source-chip">{t("腾讯招聘", "Tencent Careers")}</span>
          </span>
        </span>
        <span className="opportunity-source-meta">
          {result ? (
            <span className="opportunity-source-count-badge">
              {t(`已读取 ${result.jobs.length} 个岗位`, `${result.jobs.length} jobs loaded`)}
            </span>
          ) : (
            <span className="opportunity-source-summary-note">
              {t("公开直连 · 预览后入库", "Official feeds · Preview first")}
            </span>
          )}
          <span className="opportunity-source-chevron" aria-hidden="true">
            <ChevronDown size={14} strokeWidth={2} />
          </span>
        </span>
      </summary>

      <div className="opportunity-source-body">
        <form className="opportunity-source-form" onSubmit={(event) => void load(event)} noValidate>
          <SegmentedControl
            className="opportunity-source-segmented"
            ariaLabel={t("公司招聘系统", "Company hiring system")}
            value={provider}
            options={providerOptions}
            onChange={(next) => {
              invalidate();
              setProvider(next);
            }}
          />

          <div className="opportunity-source-field">
            <span className="opportunity-source-field-icon" aria-hidden="true">
              {provider === "tencent" ? <Search size={14} /> : <Link2 size={14} />}
            </span>
            {provider === "tencent" ? (
              <input
                ref={inputRef}
                aria-label={t("腾讯官网岗位关键词", "Tencent Careers keywords")}
                maxLength={80}
                value={keyword}
                placeholder={t(
                  "岗位关键词，例如：后端 / 客户端；留空查看首批结果",
                  "Role keywords, e.g. backend; leave blank for initial results",
                )}
                onChange={(event) => {
                  invalidate();
                  setKeyword(event.target.value);
                }}
              />
            ) : (
              <input
                ref={inputRef}
                aria-label={t("公司招聘页链接或标识", "Company career page URL or identifier")}
                value={company}
                placeholder={
                  provider === "greenhouse"
                    ? t(
                        "Greenhouse 职位链接、公司招聘页或公司标识",
                        "Greenhouse job link, board URL or company slug",
                      )
                    : t(
                        "https://jobs.lever.co/公司标识 或直接输入标识",
                        "https://jobs.lever.co/company or slug",
                      )
                }
                onChange={(event) => {
                  invalidate();
                  setCompany(event.target.value);
                }}
              />
            )}
            {activeInputValue ? (
              <button
                type="button"
                className="opportunity-source-clear"
                aria-label={t("清空输入", "Clear input")}
                onClick={() => {
                  invalidate();
                  if (provider === "tencent") setKeyword("");
                  else setCompany("");
                  inputRef.current?.focus();
                }}
              >
                <X size={12} strokeWidth={2.2} />
              </button>
            ) : (
              <span className="opportunity-source-field-badge" aria-hidden="true">
                {fieldDomainHint}
              </span>
            )}
          </div>

          <button className="opportunity-source-submit" type="submit" disabled={busy || disabled}>
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
            <span>{busy ? t("读取中…", "Reading…") : t("查看公开岗位", "View public jobs")}</span>
          </button>
        </form>

        <p className="opportunity-source-hint">{helperText}</p>

        {error && (
          <div role="alert" className="opportunity-source-alert" data-tone="error">
            <div className="opportunity-source-alert-main">
              <AlertCircle size={15} className="opportunity-source-alert-icon" aria-hidden="true" />
              <span>{error}</span>
            </div>
            <button type="button" className="opportunity-source-alert-btn" onClick={onOpenNetworkSettings}>
              <SlidersHorizontal size={12} />
              <span>{t("网络与代理设置", "Network & proxy settings")}</span>
            </button>
          </div>
        )}

        {message && (
          <div role="status" className="opportunity-source-alert" data-tone="success">
            <div className="opportunity-source-alert-main">
              <CheckCircle2 size={15} className="opportunity-source-alert-icon" aria-hidden="true" />
              <span>{message}</span>
            </div>
          </div>
        )}

        {result && (
          <div className="opportunity-source-results">
            <div className="opportunity-source-toolbar">
              <div className="opportunity-source-toolbar-meta">
                {result.jobs.length > 0 && !result.requestedJobId && (
                  <>
                    <label className="opportunity-source-check-all">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={(event) =>
                          setChecked(event.target.checked ? result.jobs.map((_, index) => index) : [])
                        }
                      />
                      <span>{t("选择全部", "Select all")}</span>
                    </label>
                    <span className="opportunity-source-toolbar-sep" aria-hidden="true" />
                  </>
                )}
                <strong className="opportunity-source-result-count">
                  {result.requestedJobId
                    ? t("单个职位 #" + result.requestedJobId + " · 在招状态待核对", "Job #" + result.requestedJobId + " · Availability unconfirmed")
                    : t("返回", "Returned") + " " + result.jobs.length + " " + t("个岗位", "jobs")}
                </strong>
                {checked.length > 0 && (
                  <span className="opportunity-source-selected-pill">
                    {t(`已选 ${checked.length}`, `${checked.length} selected`)}
                  </span>
                )}
                {result.truncated && (
                  <span className="opportunity-source-truncated-pill">
                    {t("仅本次预览，来源仍有更多结果", "Preview slice; source has more results")}
                  </span>
                )}
              </div>

              <div className="opportunity-source-toolbar-actions">
                {safeSourceUrl && (
                  <a
                    className="opportunity-source-origin-link"
                    href={safeSourceUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span>{t("查看公开来源", "View public source")}</span>
                    <ExternalLink size={12} />
                  </a>
                )}
                {result.jobs.length > 0 && (
                  <button
                    type="button"
                    className="opportunity-source-import-btn"
                    disabled={!checked.length || disabled}
                    onClick={() => {
                      if (onImport(result.jobs.filter((_, index) => checked.includes(index)))) {
                        setChecked([]);
                        setMessage(
                          t(
                            "已处理所选岗位。已有相同来源的记录会保留，不会覆盖投递进度。",
                            "Selected jobs processed. Existing source records and application progress are kept.",
                          ),
                        );
                      }
                    }}
                  >
                    <Download size={13} />
                    <span>
                      {t("收藏所选", "Save selected")}
                      {checked.length > 0 ? ` (${checked.length})` : ""}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {result.jobs.length === 0 ? (
              <div className="opportunity-source-empty">
                {t(
                  "当前公开招聘源暂无匹配职位，可尝试更换关键词或前往原招聘页核对。",
                  "No matching public roles were returned. Try another keyword or verify on the career site.",
                )}
              </div>
            ) : (
              <div className="opportunity-source-jobs">
                {result.jobs.map((job, index) => {
                  const safeAppUrl = safeHref(job.applicationUrl);
                  const place = formatJobPlace(job, result.provider, t);
                  const modeBadge = formatWorkModeBadge(job.workMode, t);
                  const isChecked = checked.includes(index);
                  return (
                    <div
                      className="opportunity-source-job-row"
                      data-checked={isChecked ? "true" : undefined}
                      key={job.sourceJobId ?? job.sourceUrl ?? index}
                    >
                      <label className="opportunity-source-job-select">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(event) =>
                            setChecked((current) =>
                              event.target.checked
                                ? [...current, index]
                                : current.filter((value) => value !== index),
                            )
                          }
                        />
                        <span className="opportunity-source-job-main">
                          <strong>{job.title}</strong>
                          <small>
                            <span>{job.company}</span>
                            <span aria-hidden="true">·</span>
                            <span>{job.sourcePlatform}</span>
                            {place && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{place}</span>
                              </>
                            )}
                            {modeBadge && (
                              <em className="opportunity-source-job-mode">{modeBadge}</em>
                            )}
                          </small>
                        </span>
                      </label>
                      {safeAppUrl && (
                        <a
                          className="opportunity-source-job-link"
                          href={safeAppUrl}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={t(`查看 ${job.title} 原岗位`, `View original job: ${job.title}`)}
                          title={t("打开原岗位页面", "Open original job page")}
                        >
                          <ExternalLink size={13} />
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
