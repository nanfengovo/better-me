/** @jsxRuntime automatic */
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  Plus,
  RefreshCw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import type { ProjectedResume } from "@better-me/core";
import { Button } from "../design-system";
import { useUiPreferences } from "../lib/ui-preferences";
import { openSystemSettings } from "../lib/settings-navigation";
import {
  loadSensitiveTermRules,
  saveSensitiveTermRules,
  scanResumeSensitiveTerms,
  type SensitiveTermPolicy,
  type SensitiveTermRule,
} from "../lib/local-privacy-guard";
import { checkPublicResumeLinks, type PublicLinkReachabilityItem } from "../services/agent-client";

export interface ExportCompliancePrecheckPopoverProps {
  resume: ProjectedResume;
}

type LinkFailureKind = "network" | "dead" | "auth" | "other";

function classifyLinkFailure(item: PublicLinkReachabilityItem): LinkFailureKind {
  if (item.status === 404 || item.status === 410) return "dead";
  if (item.status === 401 || item.status === 403) return "auth";
  if (!item.status || /未连通|超时|timeout|network|fetch|dns|econn|enotfound/iu.test(item.reason ?? "")) {
    return "network";
  }
  return "other";
}

function linkFailureAdvice(item: PublicLinkReachabilityItem, t: (zh: string, en: string) => string): string {
  const kind = classifyLinkFailure(item);
  if (kind === "network") {
    return t(
      "常见于本机代理未放行探测请求（未必是死链）；建议点「打开验证」确认，或检查代理后重试。",
      "Often caused by proxy/network blocking automated checks (may still work). Open to verify or check proxy settings.",
    );
  }
  if (kind === "dead") {
    return t(
      "页面不存在（可能已改名/转私有或删除）；建议打开核对后在简历中替换或移除。",
      "Page not found (renamed, private, or deleted). Verify then replace or remove it from your resume.",
    );
  }
  if (kind === "auth") {
    return t(
      "目标站点拒绝自动探测或需要登录；请点「打开验证」人工确认公开可见性。",
      "Target site requires login or blocks probes. Open manually to confirm public visibility.",
    );
  }
  return t("建议人工打开确认可访问，或稍后点击重试。", "Open manually to confirm reachability, or retry later.");
}

export const ExportCompliancePrecheckPopover = memo(function ExportCompliancePrecheckPopover({ resume }: ExportCompliancePrecheckPopoverProps) {
  const { t, theme } = useUiPreferences();
  const isDark = theme === "dark";
  const [open, setOpen] = useState(false);
  const [rules, setRules] = useState<SensitiveTermRule[]>(() => loadSensitiveTermRules());
  const [termDraft, setTermDraft] = useState("");
  const [policyDraft, setPolicyDraft] = useState<SensitiveTermPolicy>("redact_all");
  const [checkingLinks, setCheckingLinks] = useState(false);
  const [retryingUrls, setRetryingUrls] = useState<string[]>([]);
  const [linkResults, setLinkResults] = useState<PublicLinkReachabilityItem[] | null>(null);
  const [linkCheckError, setLinkCheckError] = useState("");
  const [copiedKey, setCopiedKey] = useState("");
  const [copyError, setCopyError] = useState("");
  const copyAttempt = useRef(0);
  const copiedTimer = useRef<number | undefined>(undefined);
  const inFlight = useRef({ full: false, urls: new Set<string>() });
  useEffect(() => () => {
    copyAttempt.current += 1;
    if (copiedTimer.current !== undefined) window.clearTimeout(copiedTimer.current);
  }, []);
  const containerRef = useRef<HTMLDivElement>(null);
  const deferredResume = useDeferredValue(resume);
  const effectiveResume = open ? resume : deferredResume;

  const sensitiveHits = useMemo(
    () => (rules.length === 0 ? [] : scanResumeSensitiveTerms(effectiveResume, rules)),
    [effectiveResume, rules],
  );

  const candidateUrls = useMemo(() => {
    if (!open) return [];
    const urls = [
      ...resume.profile.links.map((l) => l.url),
      ...resume.experiences.map((e) => e.url).filter((u): u is string => Boolean(u)),
    ]
      .map((u) => u.trim())
      .filter((u) => /^https:\/\//i.test(u));
    return [...new Set(urls)];
  }, [open, resume]);

  const failedLinks = useMemo(
    () => (linkResults ? linkResults.filter((r) => !r.ok) : []),
    [linkResults],
  );
  const brokenLinksCount = failedLinks.length;
  const hasNetworkIssue = failedLinks.some((item) => classifyLinkFailure(item) === "network");

  const hasWarning = sensitiveHits.length > 0 || brokenLinksCount > 0;

  const copyText = async (key: string, text: string) => {
    const attempt = ++copyAttempt.current;
    if (copiedTimer.current !== undefined) window.clearTimeout(copiedTimer.current);
    setCopiedKey("");
    setCopyError("");
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(text);
      if (attempt !== copyAttempt.current) return;
      setCopiedKey(key);
      copiedTimer.current = window.setTimeout(() => {
        if (attempt === copyAttempt.current) setCopiedKey("");
      }, 1500);
    } catch {
      if (attempt === copyAttempt.current) setCopyError(t("复制失败，请检查剪贴板权限后重试。", "Copy failed. Check clipboard permission and try again."));
    }
  };

  const handleAddRule = () => {
    const clean = termDraft.trim();
    if (!clean) return;
    const next: SensitiveTermRule[] = [
      ...rules.filter((r) => r.term.toLowerCase() !== clean.toLowerCase()),
      { id: `rule-${Date.now()}`, term: clean, policy: policyDraft },
    ];
    setRules(next);
    saveSensitiveTermRules(next);
    setTermDraft("");
  };

  const handleRemoveRule = (id: string) => {
    const next = rules.filter((r) => r.id !== id);
    setRules(next);
    saveSensitiveTermRules(next);
  };

  const handleCheckLinks = async (urls: string[] = candidateUrls, mergeOnly = false) => {
    const flight = inFlight.current;
    if (!urls.length || flight.full) return;
    if (mergeOnly) {
      if (urls.some(url => flight.urls.has(url))) return;
      urls.forEach(url => flight.urls.add(url));
      setRetryingUrls([...flight.urls]);
    } else {
      if (flight.urls.size) return;
      flight.full = true;
      setCheckingLinks(true);
    }
    setLinkCheckError("");
    try {
      const requested = new Set(urls);
      const results = (await checkPublicResumeLinks(urls)).filter(item => requested.has(item.url));
      if (mergeOnly) {
        const updated = new Map(results.map((item) => [item.url, item]));
        // Independent retries finish in any order. Merge onto the latest state,
        // not the snapshot held by the render that initiated the retry.
        setLinkResults(previous => previous?.map(item => updated.get(item.url) ?? item) ?? results);
      } else {
        setLinkResults(results);
      }
    } catch (err) {
      setLinkCheckError(err instanceof Error ? err.message : t("外链探测失败，请确认本机 Agent Host 在线。", "Link check failed."));
    } finally {
      if (mergeOnly) {
        urls.forEach(url => flight.urls.delete(url));
        setRetryingUrls([...flight.urls]);
      } else {
        flight.full = false;
        setCheckingLinks(false);
      }
    }
  };

  const copyBrokenChecklist = () => {
    const lines = failedLinks.map((item) => {
      const reason = item.reason || (item.status ? `HTTP ${item.status}` : "ERR");
      return `- ${item.url} [${reason}] — ${linkFailureAdvice(item, t)}`;
    });
    copyText("broken-list", lines.join("\n"));
  };

  const copyNdaSuggestions = () => {
    const lines = sensitiveHits.map(
      (hit) => `- ${hit.term}（${hit.locationLabel}）→ 建议改为「${hit.suggestion}」`,
    );
    copyText("nda-list", lines.join("\n"));
  };

  return (
    <div
      ref={containerRef}
      className="relative"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setOpen(false);
        }
      }}
    >
      <Button
        variant="ghost"
        size="sm"
        className="preview-icon-button relative"
        aria-label={t("导出前保密与外链 404 预检", "Export NDA & 404 Link Precheck")}
        aria-expanded={open}
        title={t("导出前检查敏感客户名脱敏与公开外链 404 状态", "Check NDA client terms and 404 broken links before export")}
        data-testid="export-compliance-precheck-btn"
        onClick={() => setOpen((v) => !v)}
      >
        {hasWarning ? (
          <ShieldAlert size={15} className="text-amber-500" />
        ) : (
          <ShieldCheck size={15} className="text-emerald-600 dark:text-emerald-400" />
        )}
        {hasWarning && (
          <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-500" aria-hidden="true" />
        )}
      </Button>

      {open && (
        <div
          role="dialog"
          aria-label={t("导出前合规与外链预检", "Pre-export compliance & link check")}
          data-testid="export-compliance-precheck-panel"
          className={`absolute right-0 top-full z-50 mt-2 w-80 sm:w-[408px] rounded-xl border p-3.5 shadow-xl space-y-3 text-xs ${
            isDark
              ? "border-white/15 bg-[var(--ui-surface,#1e2028)] text-slate-100"
              : "border-slate-200 bg-white text-slate-800"
          }`}
        >
          <div className="flex items-center justify-between border-b pb-2 border-slate-200/70 dark:border-white/10">
            <strong className="flex items-center gap-1.5 text-xs">
              <ShieldCheck size={14} className="text-teal-500" />
              {t("导出前保密与外链 404 预检", "NDA & 404 Link Precheck")}
            </strong>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t("关闭预检面板", "Close precheck")}
              className="rounded p-0.5 opacity-60 hover:opacity-100 cursor-pointer"
            >
              <X size={13} />
            </button>
          </div>

          {copyError && <p role="alert" className="text-[11px] text-rose-500">{copyError}</p>}

          {/* 1. NDA Sensitive Client Dictionary */}
          <section className="space-y-2">
            <div className="font-semibold flex items-center justify-between gap-2">
              <span>{t("1. 敏感客户名 / NDA 词典（本机保存）", "1. NDA / Client Term Rules (Local)")}</span>
              <span className={sensitiveHits.length > 0 ? "text-amber-500 font-bold" : "text-emerald-600 dark:text-emerald-400"}>
                {sensitiveHits.length > 0
                  ? t(`命中 ${sensitiveHits.length} 处`, `${sensitiveHits.length} hit(s)`)
                  : t("当前视图无泄露", "Clean")}
              </span>
            </div>

            {sensitiveHits.length > 0 && (
              <div className="space-y-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2 text-[11px]">
                <ul className="space-y-1">
                  {sensitiveHits.map((hit, idx) => (
                    <li key={`${hit.ruleId}-${idx}`} className="flex items-start gap-1.5">
                      <AlertTriangle size={12} className="text-amber-500 shrink-0 mt-0.5" />
                      <span>
                        <strong>{hit.term}</strong>（{hit.locationLabel}）→ {t(`建议改为「${hit.suggestion}」`, `Use "${hit.suggestion}"`)}
                      </span>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={copyNdaSuggestions}
                  className="inline-flex items-center gap-1 rounded border border-amber-500/35 bg-white/70 dark:bg-black/25 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 dark:text-amber-200 hover:bg-white cursor-pointer"
                >
                  {copiedKey === "nda-list" ? <Check size={10} /> : <Copy size={10} />}
                  <span>{copiedKey === "nda-list" ? t("已复制脱敏建议", "Copied") : t("一键复制脱敏建议", "Copy suggestions")}</span>
                </button>
              </div>
            )}

            <div className="flex gap-1.5">
              <input
                type="text"
                value={termDraft}
                onChange={(e) => setTermDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddRule();
                  }
                }}
                placeholder={t("输入客户名，如 NXP / 恩智浦", "Client term, e.g. NXP")}
                aria-label={t("敏感客户名称", "Sensitive client term")}
                className={`min-w-0 flex-1 rounded-lg border px-2 py-1 text-xs outline-none ${
                  isDark ? "border-white/15 bg-black/25 text-white" : "border-slate-200 bg-slate-50 text-slate-900"
                }`}
              />
              <select
                value={policyDraft}
                onChange={(e) => setPolicyDraft(e.target.value as SensitiveTermPolicy)}
                aria-label={t("脱敏策略", "Redaction policy")}
                className={`rounded-lg border px-1.5 py-1 text-[11px] ${
                  isDark ? "border-white/15 bg-black/25 text-slate-200" : "border-slate-200 bg-slate-50 text-slate-700"
                }`}
              >
                <option value="redact_all">{t("中英全脱敏", "Redact ZH+EN")}</option>
                <option value="allow_zh_public_redact_en">{t("仅英文脱敏", "Redact EN only")}</option>
              </select>
              <button
                type="button"
                onClick={handleAddRule}
                aria-label={t("添加保密词", "Add NDA rule")}
                className="inline-flex items-center rounded-lg bg-teal-600 px-2 py-1 text-white hover:bg-teal-500 cursor-pointer"
              >
                <Plus size={13} />
              </button>
            </div>

            {rules.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {rules.map((rule) => (
                  <span
                    key={rule.id}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] ${
                      isDark ? "border-white/15 bg-white/5" : "border-slate-200 bg-slate-100"
                    }`}
                  >
                    <span>{rule.term}</span>
                    <small className="opacity-65">
                      ({rule.policy === "redact_all" ? t("全禁", "All") : t("禁EN", "EN")})
                    </small>
                    <button
                      type="button"
                      onClick={() => handleRemoveRule(rule.id)}
                      aria-label={t(`删除规则 ${rule.term}`, `Remove ${rule.term}`)}
                      className="opacity-60 hover:text-rose-500 hover:opacity-100 cursor-pointer"
                    >
                      <Trash2 size={10} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </section>

          {/* 2. External Link 404 Reachability Check */}
          <section className="space-y-2 border-t pt-2.5 border-slate-200/70 dark:border-white/10">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold flex items-center gap-1">
                <Globe size={12} />
                {t(`2. 公开外链可达性（共 ${candidateUrls.length} 条）`, `2. Public Links (${candidateUrls.length})`)}
              </span>
              <button
                type="button"
                disabled={candidateUrls.length === 0 || checkingLinks || retryingUrls.length > 0}
                onClick={() => void handleCheckLinks()}
                className="inline-flex items-center gap-1 rounded-lg border border-teal-500/40 bg-teal-500/10 px-2.5 py-1 text-[11px] font-semibold text-teal-700 dark:text-teal-300 disabled:opacity-45 cursor-pointer"
              >
                {checkingLinks ? <Loader2 size={11} className="animate-spin" /> : null}
                <span>{t("检测 404 死链", "Check 404s")}</span>
              </button>
            </div>

            {linkCheckError && <p className="text-[11px] text-rose-500">{linkCheckError}</p>}

            {linkResults && (
              <ul className="space-y-1.5 text-[11px]">
                {linkResults.map((item) => {
                  const isRetrying = retryingUrls.includes(item.url);
                  return (
                    <li
                      key={item.url}
                      className={`rounded-lg border px-2.5 py-2 space-y-1.5 ${
                        item.ok
                          ? "border-emerald-500/25 bg-emerald-500/5"
                          : "border-rose-500/35 bg-rose-500/10"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="truncate font-mono text-[10.5px]" title={item.url}>
                          {item.url.replace(/^https?:\/\//i, "")}
                        </span>
                        <span className={`shrink-0 inline-flex items-center gap-1 font-semibold ${item.ok ? "text-emerald-600 dark:text-emerald-400" : "text-rose-500"}`}>
                          {item.ok ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
                          {item.ok ? `${item.status ?? 200} OK` : item.reason || "ERR"}
                        </span>
                      </div>

                      {!item.ok && (
                        <>
                          <p className="text-[10.5px] leading-relaxed opacity-85">
                            {linkFailureAdvice(item, t)}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded border border-slate-300/70 dark:border-white/20 bg-white/80 dark:bg-black/25 px-2 py-0.5 text-[10.5px] font-medium hover:border-teal-500/60 cursor-pointer"
                            >
                              <ExternalLink size={10} />
                              <span>{t("打开验证", "Open")}</span>
                            </a>
                            <button
                              type="button"
                              disabled={checkingLinks || isRetrying}
                              onClick={() => void handleCheckLinks([item.url], true)}
                              className="inline-flex items-center gap-1 rounded border border-slate-300/70 dark:border-white/20 bg-white/80 dark:bg-black/25 px-2 py-0.5 text-[10.5px] font-medium hover:border-teal-500/60 disabled:opacity-50 cursor-pointer"
                            >
                              {isRetrying ? <Loader2 size={10} className="animate-spin" /> : <RefreshCw size={10} />}
                              <span>{t("重试", "Retry")}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => copyText(item.url, item.url)}
                              className="inline-flex items-center gap-1 rounded border border-slate-300/70 dark:border-white/20 bg-white/80 dark:bg-black/25 px-2 py-0.5 text-[10.5px] font-medium hover:border-teal-500/60 cursor-pointer"
                            >
                              {copiedKey === item.url ? <Check size={10} /> : <Copy size={10} />}
                              <span>{copiedKey === item.url ? t("已复制", "Copied") : t("复制链接", "Copy")}</span>
                            </button>
                          </div>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {brokenLinksCount > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-200/60 dark:border-white/10">
                <button
                  type="button"
                  disabled={checkingLinks || retryingUrls.length > 0}
                  onClick={() => void handleCheckLinks(failedLinks.map((f) => f.url), true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-2.5 py-1 text-[10.5px] font-semibold text-white hover:bg-teal-500 disabled:opacity-50 cursor-pointer"
                >
                  {retryingUrls.length > 0 ? <Loader2 size={10} className="animate-spin" /> : <RefreshCw size={10} />}
                  <span>{t(`一键重试失败项（${brokenLinksCount}）`, `Retry failed (${brokenLinksCount})`)}</span>
                </button>
                {hasNetworkIssue && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      openSystemSettings("research");
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300/70 dark:border-white/20 px-2 py-1 text-[10.5px] font-medium hover:border-teal-500/60 cursor-pointer"
                  >
                    <Settings2 size={10} />
                    <span>{t("检查代理/网络", "Network settings")}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={copyBrokenChecklist}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300/70 dark:border-white/20 px-2 py-1 text-[10.5px] font-medium hover:border-teal-500/60 cursor-pointer"
                >
                  {copiedKey === "broken-list" ? <Check size={10} /> : <Copy size={10} />}
                  <span>{copiedKey === "broken-list" ? t("已复制清单", "Copied") : t("复制待核对清单", "Copy checklist")}</span>
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
});
