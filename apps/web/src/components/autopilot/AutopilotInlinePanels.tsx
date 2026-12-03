import { useEffect, useMemo, useState } from "react";
import { Check, Copy, Mic, Play, Pause, RotateCcw, ShieldAlert, ShieldCheck } from "lucide-react";
import { useUiPreferences } from "../../lib/ui-preferences";
import type { VerifiedStarCardProjection } from "../../lib/micro-app-registry";
import type { JobPipelineItem } from "./CyberJobCard3D";
import { scanAndSanitizeJdText } from "./autopilot-stage-projector";

export function AutopilotJdGuardPanel({
  theme,
  activeJob,
}: {
  theme: "light" | "dark";
  activeJob: JobPipelineItem | null;
}) {
  const { locale, t } = useUiPreferences();
  const isLight = theme === "light";
  const isEn = locale === "en";
  const [draft, setDraft] = useState(() => activeJob?.description ?? "");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setDraft(activeJob?.description ?? "");
  }, [activeJob?.id, activeJob?.description]);

  const scan = useMemo(() => scanAndSanitizeJdText(draft), [draft]);
  const hasInput = draft.trim().length > 0;

  const handleCopyClean = async () => {
    if (!scan.sanitizedText) return;
    try {
      await navigator.clipboard?.writeText(scan.sanitizedText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in headless test environments
    }
  };

  return (
    <div
      data-testid="autopilot-jd-guard-panel"
      className={`p-3.5 rounded-xl border space-y-3 ${
        isLight ? "bg-slate-50 border-slate-200 shadow-sm" : "bg-black/45 border-white/10"
      }`}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          {scan.suspiciousCount > 0 ? (
            <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0" />
          ) : (
            <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
          )}
          <span className={`text-xs font-bold ${isLight ? "text-slate-900" : "text-white"}`}>
            {t("JD 注入与隐藏字符本地净化台", "Local JD Prompt-Injection & Zero-Width Sanitizer")}
          </span>
        </div>

        <span
          className={`text-[10px] px-2 py-0.5 rounded border font-bold font-mono ${
            !hasInput
              ? isLight
                ? "bg-white text-slate-600 border-slate-300"
                : "bg-white/5 text-slate-400 border-white/10"
              : scan.suspiciousCount > 0
                ? isLight
                  ? "bg-amber-100 text-amber-900 border-amber-300"
                  : "bg-amber-500/20 text-amber-300 border-amber-500/35"
                : isLight
                  ? "bg-emerald-100 text-emerald-900 border-emerald-300"
                  : "bg-emerald-500/20 text-emerald-300 border-emerald-500/35"
          }`}
        >
          {!hasInput
            ? t("纯本地零延迟 · 待粘贴 JD", "100% local · paste JD to scan")
            : scan.suspiciousCount > 0
              ? t(`已拦截并剥离 ${scan.suspiciousCount} 处异常`, `Stripped ${scan.suspiciousCount} hazard(s)`)
              : t("✓ 纯净文本 · 0 隐藏注入", "✓ Clean text · 0 hidden traps")}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 text-[10.5px] font-mono tabular-nums">
        <div className={`p-2 rounded-lg border ${isLight ? "bg-white border-slate-200 text-slate-800" : "bg-black/50 border-white/10 text-slate-200"}`}>
          <div className="opacity-65">{t("零宽 / 双向控制符", "Zero-width / bidi")}</div>
          <div className={`font-bold mt-0.5 ${scan.zeroWidthCount > 0 ? "text-amber-500" : "text-emerald-500"}`}>
            {scan.zeroWidthCount}
          </div>
        </div>
        <div className={`p-2 rounded-lg border ${isLight ? "bg-white border-slate-200 text-slate-800" : "bg-black/50 border-white/10 text-slate-200"}`}>
          <div className="opacity-65">{t("隐藏注释 / 0字号层", "Hidden HTML / CSS")}</div>
          <div className={`font-bold mt-0.5 ${scan.hiddenMarkupCount > 0 ? "text-amber-500" : "text-emerald-500"}`}>
            {scan.hiddenMarkupCount}
          </div>
        </div>
        <div className={`p-2 rounded-lg border ${isLight ? "bg-white border-slate-200 text-slate-800" : "bg-black/50 border-white/10 text-slate-200"}`}>
          <div className="opacity-65">{t("疑似逆向注入指令", "Prompt-injection hits")}</div>
          <div className={`font-bold mt-0.5 ${scan.injectionCount > 0 ? "text-rose-500" : "text-emerald-500"}`}>
            {scan.injectionCount}
          </div>
        </div>
      </div>

      <textarea
        rows={4}
        aria-label={t("待检测的原始 JD 文本", "Raw JD text to sanitize")}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={t(
          "在此粘贴招聘网页复制的原始 JD 文本，系统将在本机即时剥离零宽字符（U+200B 等）、隐藏 HTML 样式层与针对 AI 筛简历的逆向埋点指令…",
          "Paste raw JD text here to locally detect and strip zero-width characters, hidden HTML layers, and reverse prompt-injection traps…",
        )}
        className={`w-full rounded-lg border p-2.5 text-[11px] font-mono leading-relaxed focus:outline-none ${
          isLight
            ? "bg-white border-slate-300 text-slate-800 placeholder:text-slate-400"
            : "bg-black/60 border-white/15 text-slate-200 placeholder:text-slate-500"
        }`}
      />

      {scan.findings.length > 0 && (
        <div className={`p-2.5 rounded-lg border space-y-1 text-[10.5px] font-mono ${
          isLight ? "bg-amber-50 border-amber-200 text-amber-950" : "bg-amber-950/25 border-amber-500/30 text-amber-200"
        }`}>
          {scan.findings.map((finding, idx) => (
            <div key={idx} className="flex items-baseline justify-between gap-2">
              <span className="font-bold">• {isEn ? finding.labelEn : finding.labelZh}</span>
              <span className="opacity-75 truncate max-w-[220px]">{finding.detail}</span>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          {activeJob?.description && draft !== activeJob.description && (
            <button
              type="button"
              onClick={() => setDraft(activeJob.description)}
              className="studio-header-btn px-2.5 py-1 rounded-lg border text-[10.5px] font-bold"
            >
              {t(`恢复「${activeJob.shortName}」原文`, `Restore ${activeJob.shortName} JD`)}
            </button>
          )}
          {hasInput && (
            <button
              type="button"
              onClick={() => setDraft("")}
              className="studio-header-btn px-2.5 py-1 rounded-lg border text-[10.5px] font-bold"
            >
              {t("清空", "Clear")}
            </button>
          )}
        </div>

        <button
          type="button"
          disabled={!scan.sanitizedText}
          onClick={() => void handleCopyClean()}
          className="studio-vault-primary-btn disabled:opacity-45 px-3 py-1 rounded-lg text-[10.5px] font-bold flex items-center gap-1.5"
        >
          {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
          <span>
            {copied
              ? t("已复制净化纯文本", "Copied clean JD")
              : t(`复制净化后纯文本 (${scan.sanitizedText.length} 字)`, `Copy sanitized text (${scan.sanitizedText.length} chars)`)}
          </span>
        </button>
      </div>
    </div>
  );
}

export function AutopilotStarDrillPanel({
  theme,
  cards,
  onProjectToHud,
}: {
  theme: "light" | "dark";
  cards: VerifiedStarCardProjection[];
  onProjectToHud: (activeIndex: number, lang: "zh" | "en") => void;
}) {
  const { locale, t } = useUiPreferences();
  const isLight = theme === "light";
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [drillLang, setDrillLang] = useState<"zh" | "en">(() => (locale === "en" ? "en" : "zh"));
  const [cueMode, setCueMode] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(120);
  const [timerRunning, setTimerRunning] = useState(false);

  const safeIdx = cards.length > 0 ? Math.min(selectedIdx, cards.length - 1) : 0;
  const activeCard = cards[safeIdx];

  useEffect(() => {
    if (!timerRunning) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          setTimerRunning(false);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [timerRunning]);

  if (!activeCard) {
    return (
      <div
        data-testid="autopilot-star-drill-panel"
        className={`p-4 rounded-xl border text-xs ${
          isLight ? "bg-slate-50 border-slate-200 text-slate-600" : "bg-black/45 border-white/10 text-slate-300"
        }`}
      >
        {t(
          "当前本地 FactBase 暂无可投影的项目经历要点。在简历工作室录入真实工作或项目经历后，此处将自动生成零虚构的中/英 STAR 对练卡。",
          "No verified FactBase experiences yet. Add real work or project entries in Resume Studio to unlock bilingual STAR drill cards.",
        )}
      </div>
    );
  }

  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
  const ss = String(secondsLeft % 60).padStart(2, "0");
  const isEnCard = drillLang === "en";
  const projectTitle = isEnCard ? activeCard.projectEn : activeCard.projectZh;
  const ownershipBadge = isEnCard ? activeCard.ownershipLabelEn : activeCard.ownershipLabelZh;
  const contextLine = isEnCard
    ? `${activeCard.situationEn} · ${activeCard.taskEn}`
    : `${activeCard.situationZh} · ${activeCard.taskZh}`;
  const actions = isEnCard ? activeCard.actionsEn : activeCard.actionsZh;
  const results = isEnCard ? activeCard.resultsEn : activeCard.resultsZh;
  const defenses = isEnCard ? activeCard.defensesEn : activeCard.defensesZh;
  const keywords = isEnCard ? activeCard.keywordsEn : activeCard.keywordsZh;

  return (
    <div
      data-testid="autopilot-star-drill-panel"
      className={`p-3.5 rounded-xl border space-y-3 ${
        isLight ? "bg-slate-50 border-slate-200 shadow-sm" : "bg-black/45 border-white/10"
      }`}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Mic className="w-4 h-4 text-cyan-500 shrink-0" />
          <span className={`text-xs font-bold ${isLight ? "text-slate-900" : "text-white"}`}>
            {t(`FactBase 真实项目 STAR 内联对练舱 (${cards.length} 组)`, `Grounded FactBase STAR Drill (${cards.length} cards)`)}
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setDrillLang((v) => (v === "zh" ? "en" : "zh"))}
            className="studio-header-btn px-2 py-0.5 rounded border text-[10px] font-bold font-mono"
          >
            {drillLang === "zh" ? "ZH → EN" : "EN → ZH"}
          </button>
          <button
            type="button"
            onClick={() => setCueMode((v) => !v)}
            className="studio-header-btn px-2 py-0.5 rounded border text-[10px] font-bold font-mono"
          >
            {cueMode ? t("切换完整要点", "Full bullets") : t("切换关键词提词", "Keyword cues")}
          </button>
          <div className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] font-mono font-bold tabular-nums ${
            secondsLeft <= 20
              ? "border-rose-400/50 text-rose-500 bg-rose-500/10"
              : isLight
                ? "bg-white border-slate-300 text-slate-800"
                : "bg-black/50 border-white/15 text-cyan-300"
          }`}>
            <span>{mm}:{ss}</span>
            <button
              type="button"
              aria-label={timerRunning ? t("暂停 2 分钟计时", "Pause 2-min timer") : t("启动 2 分钟计时", "Start 2-min timer")}
              onClick={() => setTimerRunning((v) => !v)}
              className="hover:opacity-80"
            >
              {timerRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
            </button>
            <button
              type="button"
              aria-label={t("重置计时器", "Reset timer")}
              onClick={() => {
                setTimerRunning(false);
                setSecondsLeft(120);
              }}
              className="hover:opacity-80"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>

      {/* 真实经历切换胶囊 */}
      {cards.length > 1 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {cards.map((card, idx) => (
            <button
              key={card.id}
              type="button"
              onClick={() => {
                setSelectedIdx(idx);
                setTimerRunning(false);
                setSecondsLeft(120);
              }}
              className={`px-2.5 py-1 rounded-lg text-[10.5px] font-mono border transition-colors ${
                idx === safeIdx
                  ? isLight
                    ? "bg-cyan-100 text-cyan-950 border-cyan-300 font-bold"
                    : "bg-cyan-500/20 text-cyan-200 border-cyan-400/40 font-bold"
                  : isLight
                    ? "bg-white text-slate-600 border-slate-200 hover:text-slate-900"
                    : "bg-black/40 text-slate-400 border-white/10 hover:text-slate-200"
              }`}
            >
              #{idx + 1} {(isEnCard ? card.projectEn : card.projectZh).slice(0, 18)}
            </button>
          ))}
        </div>
      )}

      {cueMode ? (
        <div className={`p-3 rounded-lg border space-y-2 ${isLight ? "bg-white border-slate-200" : "bg-black/55 border-white/10"}`}>
          <div className="text-[11px] font-bold">{projectTitle} · {contextLine}</div>
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {keywords.map((kw, idx) => (
              <span
                key={idx}
                className={`px-2 py-0.5 rounded-md border text-[10.5px] font-mono font-bold ${
                  isLight ? "bg-amber-50 border-amber-200 text-amber-900" : "bg-amber-400/15 border-amber-400/30 text-amber-200"
                }`}
              >
                {kw}
              </span>
            ))}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[10.5px]">
          <div className={`p-2.5 rounded-lg border space-y-1 ${isLight ? "bg-white border-slate-200 text-slate-700" : "bg-black/55 border-white/10 text-slate-200"}`}>
            <div className="font-bold text-cyan-500 flex items-center justify-between gap-1">
              <span className="truncate">S / T · {projectTitle}</span>
              <span className="text-[9.5px] opacity-80 shrink-0">{ownershipBadge}</span>
            </div>
            <div>{contextLine}</div>
          </div>
          <div className={`p-2.5 rounded-lg border space-y-1 ${isLight ? "bg-white border-slate-200 text-slate-700" : "bg-black/55 border-white/10 text-slate-200"}`}>
            <div className="font-bold text-amber-500">A · {t("核心行动 (FactBase)", "Verified Actions")}</div>
            {actions.slice(0, 2).map((line, i) => (
              <div key={i} className="leading-snug">• {line}</div>
            ))}
          </div>
          <div className={`p-2.5 rounded-lg border space-y-1 ${isLight ? "bg-white border-slate-200 text-slate-700" : "bg-black/55 border-white/10 text-slate-200"}`}>
            <div className="font-bold text-emerald-500">R · {t("量化成果 (0 虚构)", "Measured Results")}</div>
            {(results.length > 0 ? results : [t("待在事实库补充量化结果条目", "Add metric claims in FactBase")]).slice(0, 2).map((line, i) => (
              <div key={i} className="leading-snug">• {line}</div>
            ))}
          </div>
          <div className={`p-2.5 rounded-lg border space-y-1 ${isLight ? "bg-white border-slate-200 text-slate-700" : "bg-black/55 border-white/10 text-slate-200"}`}>
            <div className="font-bold text-purple-500">{t("深水区追问防线", "Follow-up Defense")}</div>
            {(defenses.length > 0 ? defenses : [t("聚焦架构权衡、故障兜底与本人边界", "Focus on trade-offs, failure recovery & ownership")]).slice(0, 2).map((line, i) => (
              <div key={i} className="leading-snug">• {line}</div>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
        <span className={`text-[10px] font-mono ${isLight ? "text-slate-500" : "text-slate-400"}`}>
          {t("零虚构保证：所有词条 100% 源自本地 FactBase 真实经历", "Zero hallucination: 100% projected from local FactBase claims")}
        </span>
        <button
          type="button"
          onClick={() => onProjectToHud(safeIdx, drillLang)}
          className="studio-vault-primary-btn px-3 py-1 rounded-lg text-[10.5px] font-bold flex items-center gap-1.5"
        >
          <Mic className="w-3 h-3" />
          <span>{t("投射当前卡至置顶提词 HUD (⌘+Shift+H)", "Project card to always-on-top HUD (⌘+Shift+H)")}</span>
        </button>
      </div>
    </div>
  );
}
