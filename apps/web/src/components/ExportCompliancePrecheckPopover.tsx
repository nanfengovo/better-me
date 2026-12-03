/** @jsxRuntime automatic */
import { memo, useDeferredValue, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Globe, Loader2, Plus, ShieldAlert, ShieldCheck, Trash2, X } from "lucide-react";
import type { ProjectedResume } from "@better-me/core";
import { Button } from "../design-system";
import { useUiPreferences } from "../lib/ui-preferences";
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

export const ExportCompliancePrecheckPopover = memo(function ExportCompliancePrecheckPopover({ resume }: ExportCompliancePrecheckPopoverProps) {
  const { t, theme } = useUiPreferences();
  const isDark = theme === "dark";
  const [open, setOpen] = useState(false);
  const [rules, setRules] = useState<SensitiveTermRule[]>(() => loadSensitiveTermRules());
  const [termDraft, setTermDraft] = useState("");
  const [policyDraft, setPolicyDraft] = useState<SensitiveTermPolicy>("redact_all");
  const [checkingLinks, setCheckingLinks] = useState(false);
  const [linkResults, setLinkResults] = useState<PublicLinkReachabilityItem[] | null>(null);
  const [linkCheckError, setLinkCheckError] = useState("");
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

  const brokenLinksCount = useMemo(
    () => (linkResults ? linkResults.filter((r) => !r.ok).length : 0),
    [linkResults],
  );

  const hasWarning = sensitiveHits.length > 0 || brokenLinksCount > 0;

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

  const handleCheckLinks = async () => {
    if (!candidateUrls.length || checkingLinks) return;
    setCheckingLinks(true);
    setLinkCheckError("");
    try {
      const results = await checkPublicResumeLinks(candidateUrls);
      setLinkResults(results);
    } catch (err) {
      setLinkCheckError(err instanceof Error ? err.message : t("外链探测失败，请确认本机 Agent Host 在线。", "Link check failed."));
    } finally {
      setCheckingLinks(false);
    }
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
          className={`absolute right-0 top-full z-50 mt-2 w-80 sm:w-96 rounded-xl border p-3.5 shadow-xl space-y-3 text-xs ${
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

          {/* 1. NDA Sensitive Client Dictionary */}
          <section className="space-y-2">
            <div className="font-semibold flex items-center justify-between">
              <span>{t("1. 敏感客户名 / NDA 词典（本机保存）", "1. NDA / Client Term Rules (Local)")}</span>
              <span className={sensitiveHits.length > 0 ? "text-amber-500 font-bold" : "text-emerald-600 dark:text-emerald-400"}>
                {sensitiveHits.length > 0
                  ? t(`命中 ${sensitiveHits.length} 处`, `${sensitiveHits.length} hit(s)`)
                  : t("当前视图无泄露", "Clean")}
              </span>
            </div>

            {sensitiveHits.length > 0 && (
              <ul className="space-y-1 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2 text-[11px]">
                {sensitiveHits.map((hit, idx) => (
                  <li key={`${hit.ruleId}-${idx}`} className="flex items-start gap-1.5">
                    <AlertTriangle size={12} className="text-amber-500 shrink-0 mt-0.5" />
                    <span>
                      <strong>{hit.term}</strong>（{hit.locationLabel}）→ {t(`建议改为「${hit.suggestion}」`, `Use "${hit.suggestion}"`)}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <div className="flex gap-1.5">
              <input
                type="text"
                value={termDraft}
                onChange={(e) => setTermDraft(e.target.value)}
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
            <div className="flex items-center justify-between">
              <span className="font-semibold flex items-center gap-1">
                <Globe size={12} />
                {t(`2. 公开外链可达性（共 ${candidateUrls.length} 条）`, `2. Public Links (${candidateUrls.length})`)}
              </span>
              <button
                type="button"
                disabled={candidateUrls.length === 0 || checkingLinks}
                onClick={() => void handleCheckLinks()}
                className="inline-flex items-center gap-1 rounded-lg border border-teal-500/40 bg-teal-500/10 px-2.5 py-1 text-[11px] font-semibold text-teal-700 dark:text-teal-300 disabled:opacity-45 cursor-pointer"
              >
                {checkingLinks ? <Loader2 size={11} className="animate-spin" /> : null}
                <span>{t("检测 404 死链", "Check 404s")}</span>
              </button>
            </div>

            {linkCheckError && <p className="text-[11px] text-rose-500">{linkCheckError}</p>}

            {linkResults && (
              <ul className="space-y-1 text-[11px]">
                {linkResults.map((item) => (
                  <li
                    key={item.url}
                    className={`flex items-start justify-between gap-2 rounded-lg border px-2 py-1.5 ${
                      item.ok
                        ? "border-emerald-500/25 bg-emerald-500/5"
                        : "border-rose-500/35 bg-rose-500/10"
                    }`}
                  >
                    <span className="truncate font-mono text-[10.5px]" title={item.url}>
                      {item.url.replace(/^https?:\/\//i, "")}
                    </span>
                    <span className={`shrink-0 inline-flex items-center gap-1 font-semibold ${item.ok ? "text-emerald-600 dark:text-emerald-400" : "text-rose-500"}`}>
                      {item.ok ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
                      {item.ok ? `${item.status ?? 200} OK` : item.reason || "ERR"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
});
