/** @jsxRuntime automatic */
import { useMemo, useRef, useState } from "react";
import { AlertCircle, AlertTriangle, ArrowLeft, CheckCircle2, FileSearch, FileUp, RotateCcw, Sparkles, X } from "lucide-react";
import { useUiPreferences } from "../lib/ui-preferences";
import { DEMO_ATS_SAMPLE, diagnoseAtsResume } from "../lib/ats-diagnostics";
import type { PdfAtsPreflightReport } from "../lib/pdf-ats-preflight";
import { Button, EmptyState, PageHeader, StatusPill } from "../design-system";
import "./public-showcase.css";

export interface AtsDiagnosticToolProps {
  /** Pre-populated resume plain text (e.g. from the active Resume Studio document). */
  initialResumeText?: string;
  /** Optional target JD text. */
  initialJdText?: string;
  /** Standalone full-page route (`?view=ats`) vs embedded inside Landing or modal. */
  standalone?: boolean;
  /** Optional handler to jump into the full Agent OS workspace. */
  onOpenStudio?: () => void;
  /** Optional handler to close when rendered inside an in-app modal. */
  onClose?: () => void;
}

export function AtsDiagnosticTool({
  initialResumeText = "",
  initialJdText = "",
  standalone = false,
  onOpenStudio,
  onClose,
}: AtsDiagnosticToolProps) {
  const { t, locale, setLocale, theme, setTheme } = useUiPreferences();
  const [resumeText, setResumeText] = useState(initialResumeText);
  const [jdText, setJdText] = useState(initialJdText);
  const [pdfPreflight, setPdfPreflight] = useState<{ fileName: string; report: PdfAtsPreflightReport } | null>(null);
  const [pdfChecking, setPdfChecking] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  async function handlePdfCheck(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setPdfChecking(true);
    setPdfError(null);
    try {
      const { inspectPdfFileAtsReadability } = await import("../lib/pdf-ats-preflight");
      const { report, extractedText } = await inspectPdfFileAtsReadability(file);
      setPdfPreflight({ fileName: file.name, report });
      setResumeText(extractedText);
    } catch (err) {
      setPdfPreflight(null);
      setPdfError(err instanceof Error ? err.message : t("PDF 文字层检测失败，请确认文件未损坏。", "Could not inspect PDF text layer."));
    } finally {
      setPdfChecking(false);
    }
  }

  const report = useMemo(
    () => diagnoseAtsResume({ resumeText, jdText }),
    [resumeText, jdText],
  );

  const isEn = locale === "en";
  const ringRadius = 32;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - Math.max(0, Math.min(100, report.overallScore)) / 100);
  const scoreTone = report.overallScore >= 80 ? "accent" : report.overallScore >= 60 ? "warn" : "danger";

  function loadDemo() {
    const sample = isEn ? DEMO_ATS_SAMPLE.en : DEMO_ATS_SAMPLE.zh;
    setResumeText(sample.resumeText);
    setJdText(sample.jdText);
  }

  function loadActiveResume() {
    if (initialResumeText) setResumeText(initialResumeText);
  }

  const body = (
    <div className="bm-ats-tool">
      <PageHeader
        compact={!standalone}
        headingLevel={standalone ? 1 : 2}
        icon={<FileSearch size={standalone ? 18 : 15} />}
        eyebrow={standalone ? "ZERO-AUTH · LOCAL DETERMINISTIC ATS CHECKER" : undefined}
        title={t("ATS 纯文本与 JD 匹配诊断", "Zero-Auth ATS & JD Diagnostics")}
        description={t(
          "100% 浏览器本地确定性计算，无需登录或配置 API Key；即时检查分节完整性、日期一致性、量化密度、写作套话与 JD 关键词缺口。",
          "100% browser-local deterministic analysis — no login or API key. Checks section structure, date consistency, quantified impact, writing craft, and JD keyword gaps.",
        )}
        meta={
          <StatusPill tone="accent">
            {t("文本绝不离开本机", "Never leaves your device")}
          </StatusPill>
        }
        actions={
          <>
            {standalone && (
              <>
                <Button variant="ghost" size="sm" onClick={() => setLocale(isEn ? "zh" : "en")}>
                  {isEn ? "中文" : "EN"}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
                  {theme === "dark" ? t("浅色", "Light") : t("深色", "Dark")}
                </Button>
              </>
            )}
            {onOpenStudio && (
              <Button variant="primary" size="sm" onClick={onOpenStudio}>
                <ArrowLeft size={13} aria-hidden="true" />
                {t("打开 Agent OS 工作台", "Open Agent OS")}
              </Button>
            )}
            {onClose && (
              <Button variant="ghost" size="sm" iconOnly aria-label={t("关闭诊断窗口", "Close diagnostics")} onClick={onClose}>
                <X size={15} />
              </Button>
            )}
          </>
        }
      />

      <div className="bm-ats-tool-grid">
        {/* Left: Input column */}
        <div className="bm-ats-card">
          <div className="bm-ats-field-head">
            <label htmlFor="bm-ats-resume-input">{t("简历纯文本（或从 PDF 复制的文本）", "Resume plain text (or text copied from PDF)")}</label>
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                ref={pdfInputRef}
                type="file"
                accept=".pdf,application/pdf"
                className="hidden"
                data-testid="ats-pdf-file-input"
                onChange={(ev) => { void handlePdfCheck(ev); }}
              />
              <Button
                variant="tinted"
                size="xs"
                disabled={pdfChecking}
                onClick={() => pdfInputRef.current?.click()}
              >
                <FileUp size={12} aria-hidden="true" />
                {pdfChecking ? t("正在检测 PDF…", "Inspecting PDF…") : t("检测 PDF 文字层", "Check PDF file")}
              </Button>
              {initialResumeText && resumeText !== initialResumeText && (
                <Button variant="tinted" size="xs" onClick={loadActiveResume}>
                  {t("载入当前简历", "Load active resume")}
                </Button>
              )}
              <Button variant="secondary" size="xs" onClick={loadDemo}>
                <Sparkles size={12} aria-hidden="true" />
                {t("载入示例", "Load demo")}
              </Button>
              {(resumeText || jdText || pdfPreflight) && (
                <Button variant="ghost" size="xs" onClick={() => { setResumeText(""); setJdText(""); setPdfPreflight(null); setPdfError(null); }}>
                  <RotateCcw size={12} aria-hidden="true" />
                  {t("清空", "Clear")}
                </Button>
              )}
            </div>
          </div>
          <textarea
            id="bm-ats-resume-input"
            className="bm-ats-textarea"
            value={resumeText}
            onChange={(event) => setResumeText(event.target.value)}
            placeholder={t(
              "在此粘贴你的简历纯文本或 Markdown……\n例如：\n张明 · 高级前端工程师 | name@example.com\n工作经历\n- 设计并交付……",
              "Paste your plain-text or Markdown resume here…\nExample:\nAlex Chen · Senior Engineer | alex@example.com\nExperience\n- Designed and shipped…",
            )}
          />

          <div className="bm-ats-field-head">
            <label htmlFor="bm-ats-jd-input">{t("目标岗位 JD（可选，用于计算关键词覆盖与缺口）", "Target Job Description (optional, for keyword coverage & gaps)")}</label>
          </div>
          <textarea
            id="bm-ats-jd-input"
            className="bm-ats-textarea is-jd"
            value={jdText}
            onChange={(event) => setJdText(event.target.value)}
            placeholder={t(
              "粘贴岗位职责与任职要求，系统将提取核心技术词并标出已命中与真实缺口（不会替你编造技能）…",
              "Paste the job requirements to compare matched vs. missing keywords honestly…",
            )}
          />
        </div>

        {/* Right: Deterministic Score & Findings */}
        <div className="bm-ats-card" aria-live="polite">
          {pdfError && (
            <div className="bm-ats-finding" data-severity="critical" role="alert">
              <AlertCircle size={15} className="shrink-0 mt-0.5 text-[var(--ui-danger)]" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <strong>{t("PDF 原件解析失败", "PDF inspection failed")}</strong>
                <p>{pdfError}</p>
              </div>
            </div>
          )}
          {pdfPreflight && (
            <div
              className="bm-ats-finding"
              data-severity={pdfPreflight.report.severity === "ok" ? "info" : pdfPreflight.report.severity}
              data-testid="ats-pdf-preflight-card"
              role={pdfPreflight.report.severity === "critical" ? "alert" : "status"}
            >
              {pdfPreflight.report.severity === "critical" ? (
                <AlertCircle size={15} className="shrink-0 mt-0.5 text-[var(--ui-danger)]" aria-hidden="true" />
              ) : pdfPreflight.report.severity === "warn" ? (
                <AlertTriangle size={15} className="shrink-0 mt-0.5 text-[var(--ui-warning)]" aria-hidden="true" />
              ) : (
                <CheckCircle2 size={15} className="shrink-0 mt-0.5 text-[var(--ui-accent)]" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1 space-y-1">
                <strong>
                  {pdfPreflight.report.diagnosis === "vector_outlined"
                    ? t(`PDF 体检高危（${pdfPreflight.fileName}）：正文已转矢量轮廓，提取到 0 字符`, `Critical PDF issue (${pdfPreflight.fileName}): vector-outlined text (0 extractable chars)`)
                    : pdfPreflight.report.diagnosis === "scanned_image"
                      ? t(`PDF 体检高危（${pdfPreflight.fileName}）：图像扫描态，无真实文字层`, `Critical PDF issue (${pdfPreflight.fileName}): scanned image with no text layer`)
                      : pdfPreflight.report.diagnosis === "sparse_text"
                        ? t(`PDF 体检警告（${pdfPreflight.fileName}）：可提取文字层字符过少`, `PDF warning (${pdfPreflight.fileName}): sparse text layer`)
                        : t(`PDF 文字层体检通过（${pdfPreflight.fileName}）`, `PDF text-layer preflight passed (${pdfPreflight.fileName})`)}
                </strong>
                <p className="tabular-nums">
                  {t(
                    `页数 ${pdfPreflight.report.numPages} 页 · PDF 文字层 ${pdfPreflight.report.extractedCharCount} 字符 · 可点击链接 ${pdfPreflight.report.clickableLinkCount} 个`,
                    `${pdfPreflight.report.numPages} pages · ${pdfPreflight.report.extractedCharCount} text-layer chars · ${pdfPreflight.report.clickableLinkCount} clickable links`,
                  )}
                </p>
                {pdfPreflight.report.severity === "critical" && (
                  <p>
                    {t(
                      "依赖文字层的招聘 ATS 系统无法直接读取该 PDF 的姓名、经历与联系方式。请在简历工作室中重新导出带真实文字层与可点击链接的 PDF。",
                      "ATS systems reading the PDF text layer cannot extract your name, experience, or contact info from this file. Re-export a real text-backed PDF from Resume Studio.",
                    )}
                  </p>
                )}
              </div>
            </div>
          )}
          {!resumeText.trim() ? (
            <EmptyState
              compact
              icon={<FileSearch size={20} />}
              title={t("粘贴简历文本，即刻获得透明体检报告", "Paste resume text for an instant local check")}
              description={t(
                "所有规则均在浏览器内确定性执行，可点击「载入示例」体验完整的多维度诊断与 JD 关键词矩阵。",
                "Every check runs deterministically in your browser. Click Load demo to inspect a complete report.",
              )}
              actions={
                <Button variant="primary" size="sm" onClick={loadDemo}>
                  <Sparkles size={13} aria-hidden="true" />
                  {t("载入示例简历与 JD", "Load sample resume & JD")}
                </Button>
              }
            />
          ) : (
            <>
              <div className="bm-ats-score-hero">
                <div className="bm-ats-ring-wrap" aria-label={t(`ATS 综合评分 ${report.overallScore} 分`, `ATS score ${report.overallScore} of 100`)}>
                  <svg width="78" height="78" viewBox="0 0 78 78">
                    <circle
                      cx="39"
                      cy="39"
                      r={ringRadius}
                      fill="none"
                      stroke="var(--ui-surface-soft)"
                      strokeWidth="6"
                    />
                    <circle
                      cx="39"
                      cy="39"
                      r={ringRadius}
                      fill="none"
                      stroke={
                        scoreTone === "accent"
                          ? "var(--ui-accent)"
                          : scoreTone === "warn"
                            ? "var(--ui-warning)"
                            : "var(--ui-danger)"
                      }
                      strokeWidth="6"
                      strokeLinecap="round"
                      strokeDasharray={ringCircumference}
                      strokeDashoffset={ringOffset}
                      transform="rotate(-90 39 39)"
                    />
                  </svg>
                  <div className="bm-ats-ring-value">
                    <strong>{report.overallScore}</strong>
                    <small>/ 100</small>
                  </div>
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-sm font-semibold">{isEn ? report.verdict.en : report.verdict.zh}</strong>
                  </div>
                  <p className="text-xs text-[var(--ui-text-secondary)] tabular-nums">
                    {t(
                      `${report.charCount} 字符 · ${report.bulletCount} 条要点 · ${report.quantifiedBulletCount} 条含真实量化`,
                      `${report.charCount} chars · ${report.bulletCount} bullets · ${report.quantifiedBulletCount} quantified`,
                    )}
                  </p>
                </div>
              </div>

              {/* Dimension Breakdown */}
              <div className="bm-ats-dims">
                {report.dimensions.map((dim) => {
                  const tone = dim.score >= 75 ? "accent" : dim.score >= 50 ? "warn" : "critical";
                  return (
                    <div key={dim.id} className="bm-ats-dim-row">
                      <div className="bm-ats-dim-top">
                        <strong>{isEn ? dim.label.en : dim.label.zh}</strong>
                        <span>
                          {isEn ? dim.summary.en : dim.summary.zh} · {dim.score}%
                        </span>
                      </div>
                      <div className="bm-ats-dim-track">
                        <div className="bm-ats-dim-fill" data-tone={tone} style={{ width: `${dim.score}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* JD Keyword Coverage Matrix */}
              {(report.matchedKeywords.length > 0 || report.missingKeywords.length > 0) && (
                <div className="bm-ats-kw-group">
                  {report.matchedKeywords.length > 0 && (
                    <>
                      <span className="bm-ats-kw-title">
                        {t(`已命中 JD 关键词 (${report.matchedKeywords.length})`, `Matched JD keywords (${report.matchedKeywords.length})`)}
                      </span>
                      <div className="bm-ats-kw-chips">
                        {report.matchedKeywords.map((kw) => (
                          <span key={`m-${kw}`} className="bm-ats-chip" data-kind="matched">{kw}</span>
                        ))}
                      </div>
                    </>
                  )}
                  {report.missingKeywords.length > 0 && (
                    <>
                      <span className="bm-ats-kw-title" style={{ marginTop: 4 }}>
                        {t(
                          `尚未出现的 JD 词项 (${report.missingKeywords.length}) — 仅补充你真实具备的技能`,
                          `Not yet present (${report.missingKeywords.length}) — add only if genuinely verified`,
                        )}
                      </span>
                      <div className="bm-ats-kw-chips">
                        {report.missingKeywords.map((kw) => (
                          <span key={`g-${kw}`} className="bm-ats-chip" data-kind="missing">{kw}</span>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Findings */}
              <div className="bm-ats-findings">
                {report.findings.map((finding) => (
                  <div key={finding.id} className="bm-ats-finding" data-severity={finding.severity}>
                    {finding.severity === "critical" ? (
                      <AlertCircle size={15} className="shrink-0 mt-0.5 text-[var(--ui-danger)]" aria-hidden="true" />
                    ) : finding.severity === "warn" ? (
                      <AlertTriangle size={15} className="shrink-0 mt-0.5 text-[var(--ui-warning)]" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 size={15} className="shrink-0 mt-0.5 text-[var(--ui-accent)]" aria-hidden="true" />
                    )}
                    <div className="min-w-0 flex-1">
                      <strong>{isEn ? finding.title.en : finding.title.zh}</strong>
                      <p>{isEn ? finding.detail.en : finding.detail.zh}</p>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );

  if (standalone) {
    return (
      <div className="bm-public-page">
        <div className="bm-ats-tool-standalone">{body}</div>
      </div>
    );
  }

  return body;
}
