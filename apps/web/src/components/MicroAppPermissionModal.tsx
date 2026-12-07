import { useEffect, useState } from "react";
import { CheckCircle2, ShieldCheck, Lock, X, Code2, AlertTriangle, Pin } from "lucide-react";
import { useUiPreferences } from "../lib/ui-preferences";
import { presetCanRun, type BuiltMicroAppArtifact } from "../services/sandbox-build-client";
import type {
  OfferBackcheckProjection,
  VerifiedStarCardProjection,
} from "../lib/micro-app-registry";

interface MicroAppPermissionModalProps {
  artifact: BuiltMicroAppArtifact | null;
  isOpen: boolean;
  onClose: () => void;
  onApprove: (artifact: BuiltMicroAppArtifact, pinToDock: boolean, authorizedRecordIds?: string[]) => void;
  candidateOffers?: OfferBackcheckProjection[];
  candidateStarCards?: VerifiedStarCardProjection[];
}

export function MicroAppPermissionModal({
  artifact,
  isOpen,
  onClose,
  onApprove,
  candidateOffers,
  candidateStarCards,
}: MicroAppPermissionModalProps) {
  const { t, theme } = useUiPreferences();
  const [showCode, setShowCode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const needsOffers = Boolean(artifact?.grantedScopes.includes("selected_offers"));
  const needsStars = Boolean(artifact?.grantedScopes.includes("verified_star_cards"));

  useEffect(() => {
    if (!isOpen || !artifact) return;
    setShowCode(false);
    const defaultOfferIds = artifact.grantedScopes.includes("selected_offers")
      ? (candidateOffers ?? []).slice(0, 4).map((o) => o.id)
      : [];
    const defaultStarIds = artifact.grantedScopes.includes("verified_star_cards")
      ? (candidateStarCards ?? []).slice(0, 6).map((c) => c.id)
      : [];
    setSelectedIds(Array.from(new Set([...defaultOfferIds, ...defaultStarIds])));
  }, [artifact, candidateOffers, candidateStarCards, isOpen]);

  if (!isOpen || !artifact) return null;

  const isDark = theme === "dark";
  const isOfflineTemplate = artifact.verification.verificationMode === "offline_template";
  const canRun = presetCanRun(artifact);
  const checks = artifact.verification.checks;

  const selectableRecords: Array<{ id: string; primary: string; secondary: string }> = [
    ...(needsOffers
      ? (candidateOffers ?? []).map((o) => ({
          id: o.id,
          primary: `${o.company} · ${o.role}`,
          secondary: `${o.monthlyBaseK}k×${o.months} · ${o.scheduleText}`,
        }))
      : []),
    ...(needsStars
      ? (candidateStarCards ?? []).map((c) => ({
          id: c.id,
          primary: `${c.orgZh} · ${c.projectZh}`,
          secondary: `${c.roleZh} (${c.period})`,
        }))
      : []),
  ];

  const toggleRecord = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-label={t("内置预设运行授权", "Built-in preset permissions")}
    >
      <div
        className={`w-full max-w-xl max-h-[calc(100dvh-20px)] rounded-2xl border shadow-2xl overflow-hidden flex flex-col transition-[opacity,transform] duration-200 ${
          isDark
            ? "bg-[#111822] border-cyan-500/30 text-slate-100"
            : "bg-white border-slate-300 text-slate-900"
        }`}
        style={{
          boxShadow: isDark
            ? "0 25px 50px -12px rgba(0, 0, 0, 0.7), 0 0 30px rgba(6, 182, 212, 0.15)"
            : "0 25px 50px -12px rgba(0, 0, 0, 0.2)",
        }}
      >
        {/* Modal Header */}
        <div
          className={`flex items-center justify-between gap-2 px-4 py-3.5 sm:px-6 sm:py-4 border-b shrink-0 ${
            isDark ? "border-white/10 bg-black/20" : "border-slate-100 bg-slate-50/80"
          }`}
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-10 h-10 rounded-xl flex items-center justify-center text-xl bg-gradient-to-br from-amber-400 to-cyan-400 shadow-md shrink-0">
              {artifact.icon || "📦"}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-bold tracking-tight">
                  {artifact.name}
                </h3>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-cyan-500/10 text-cyan-500 border border-cyan-500/20">
                  v{artifact.version}
                </span>
              </div>
              <p className={`text-xs ${isDark ? "text-slate-400" : "text-slate-500"}`}>
                {artifact.description || t("手工选择的内置微应用", "Manually selected built-in app")}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label={t("关闭", "Close")}
            onClick={onClose}
            className={`inline-flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center p-1.5 rounded-lg transition-colors ${
              isDark ? "hover:bg-white/10 text-slate-400" : "hover:bg-slate-200 text-slate-500"
            }`}
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-4 sm:p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
          {/* Security Digest Banner */}
          <div
            className={`p-3.5 rounded-xl border flex items-center justify-between gap-2 flex-wrap font-mono text-xs ${
              isOfflineTemplate
                ? isDark
                  ? "bg-amber-950/30 border-amber-500/30 text-amber-300"
                  : "bg-amber-50 border-amber-200 text-amber-800"
                : isDark
                  ? "bg-emerald-950/20 border-emerald-500/30 text-emerald-300"
                  : "bg-emerald-50 border-emerald-200 text-emerald-800"
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {isOfflineTemplate ? (
                <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
              ) : (
                <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
              )}
              <span className="truncate">
                SHA-256: <b>{artifact.codeHash}</b>
              </span>
            </div>
            <span className={`text-[10px] px-2 py-0.5 rounded font-bold shrink-0 ${isOfflineTemplate ? "bg-amber-500/20" : "bg-emerald-500/20"}`}>
              {isOfflineTemplate
                ? t("离线模板（未通过宿主构建检查）", "Offline template (unverified)")
                : t("构建摘要，非发布签名", "Build digest, not a signature")}
            </span>
          </div>

          {/* Pre-flight Automated Verification Checks */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className={`text-xs font-bold uppercase tracking-wider ${isDark ? "text-slate-400" : "text-slate-600"}`}>
                {t("宿主对内置预设的检查", "Host checks for this preset")}
              </span>
              <span role="status" className={`text-xs font-bold flex items-center gap-1 ${canRun ? "text-emerald-500" : "text-amber-600"}`}>
                {canRun ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
                {checks.filter(check => check.passed).length}/{checks.length} · {canRun ? t("通过", "Passed") : t("无有效回执，禁止运行", "No valid receipt, cannot run")}
              </span>
            </div>
            <div className={`divide-y rounded-xl border overflow-hidden ${
              isDark ? "divide-white/5 border-white/10 bg-black/30" : "divide-slate-100 border-slate-200 bg-slate-50/50"
            }`}>
              {checks.map((check) => (
                <div key={check.id} className="p-3 flex items-start gap-3 text-xs">
                  {check.passed ? <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" /> : <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />}
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold">{check.name}</div>
                    <div className={`text-[11px] mt-0.5 ${isDark ? "text-slate-400" : "text-slate-500"}`}>
                      {check.detail}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Declared Permissions / Scopes */}
          <div className="space-y-2">
            <span className={`text-xs font-bold uppercase tracking-wider ${isDark ? "text-slate-400" : "text-slate-600"}`}>
              {t("申请权限与数据流界限", "Requested Permissions & Data Flow")}
            </span>
            <div className={`p-3.5 rounded-xl border space-y-2 text-xs ${
              isDark ? "border-white/10 bg-black/20" : "border-slate-200 bg-white"
            }`}>
              {artifact.grantedScopes.map((scope) => (
                <div key={scope} className="flex flex-wrap sm:flex-nowrap items-start gap-2">
                  <Lock className="w-3.5 h-3.5 text-cyan-500 shrink-0 mt-0.5" />
                  <span className="font-mono font-bold text-cyan-500 shrink-0">{scope}</span>
                  <span className={`text-[11px] min-w-0 ${isDark ? "text-slate-400" : "text-slate-500"}`}>
                    {scope === "selected_offers"
                      ? t("— 授权读取你勾选的岗位/Offer 薪资与作息投影（不含未勾选记录与下一步计划）", "— Read only the Offer projections you select below")
                      : scope === "backcheck_summary"
                        ? t("— 授权附带所选岗位的发布主体、外企信号与备注摘要", "— Include publisher provenance & note excerpts for selected offers")
                        : scope === "verified_star_cards"
                          ? t("— 授权读取你勾选的真实 FactBase 项目经历卡片（中/英 STAR 与防踩坑要点），零虚构注入", "— Read only the verified FactBase STAR cards you select below")
                          : t("— 仅限局部工作区只读快照", "— Read-only local snapshot")}
                  </span>
                </div>
              ))}
              <div className={`pt-2 border-t text-[11px] flex items-center gap-1.5 ${
                isDark ? "border-white/5 text-amber-400/80" : "border-slate-100 text-amber-700"
              }`}>
                <AlertTriangle size={13} className="shrink-0" />
                <span>
                  浏览器用 <code>&lt;iframe sandbox="allow-scripts"&gt;</code> 隔离页面；权限桥仅传递你明确勾选的记录。
                </span>
              </div>
            </div>
          </div>

          {/* Explicit Record Picker */}
          {(needsOffers || needsStars) && selectableRecords.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={`text-xs font-bold ${isDark ? "text-slate-300" : "text-slate-700"}`}>
                  {t(
                    `勾选本次允许注入沙箱的记录 (${selectedIds.length}/${selectableRecords.length})`,
                    `Select records to inject (${selectedIds.length}/${selectableRecords.length})`,
                  )}
                </span>
                <div className="flex items-center gap-2 text-[11px] font-mono">
                  <button
                    type="button"
                    onClick={() => setSelectedIds(selectableRecords.map((r) => r.id))}
                    className="inline-flex min-h-[34px] items-center px-1.5 text-cyan-500 hover:underline"
                  >
                    {t("全选", "Select all")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    className={`inline-flex min-h-[34px] items-center px-1.5 ${isDark ? "text-slate-400 hover:underline" : "text-slate-500 hover:underline"}`}
                  >
                    {t("清空", "Clear")}
                  </button>
                </div>
              </div>
              <div
                className={`max-h-36 overflow-y-auto divide-y rounded-xl border ${
                  isDark ? "divide-white/5 border-white/10 bg-black/30" : "divide-slate-100 border-slate-200 bg-slate-50/70"
                }`}
              >
                {selectableRecords.map((rec) => {
                  const checked = selectedIds.includes(rec.id);
                  return (
                    <label
                      key={rec.id}
                      className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs cursor-pointer hover:bg-cyan-500/5"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleRecord(rec.id)}
                          className="accent-cyan-500 shrink-0"
                        />
                        <span className="font-semibold truncate">{rec.primary}</span>
                      </span>
                      <span className={`text-[11px] font-mono shrink-0 ${isDark ? "text-slate-400" : "text-slate-500"}`}>
                        {rec.secondary}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* Inspect Code Toggle */}
          <div>
            <button
              type="button"
              onClick={() => setShowCode(!showCode)}
              className={`min-h-[36px] text-xs font-mono flex items-center gap-1.5 transition-colors ${
                isDark ? "text-slate-400 hover:text-cyan-400" : "text-slate-600 hover:text-cyan-600"
              }`}
            >
              <Code2 size={13} />
              <span>{showCode ? t("隐藏编译后代码包", "Hide Compiled Bundle") : t("审查打包 HTML/JS 代码...", "Inspect Compiled Code...")}</span>
            </button>
            {showCode && (
              <pre
                className={`mt-2 p-3 rounded-xl border text-[10px] font-mono overflow-x-auto max-h-48 leading-relaxed ${
                  isDark ? "bg-black/70 border-white/10 text-cyan-300" : "bg-slate-100 border-slate-200 text-slate-800"
                }`}
              >
                {artifact.bundleHtml}
              </pre>
            )}
          </div>
        </div>

        {/* Modal Actions */}
        <div
          className={`flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2.5 px-4 py-3.5 sm:px-6 sm:py-4 border-t shrink-0 ${
            isDark ? "border-white/10 bg-black/40" : "border-slate-100 bg-slate-50"
          }`}
        >
          <button
            type="button"
            onClick={onClose}
            className={`min-h-[42px] sm:min-h-0 px-4 py-2 rounded-xl text-xs font-semibold text-center transition-colors ${
              isDark ? "text-slate-400 hover:bg-white/10" : "text-slate-600 hover:bg-slate-200"
            }`}
          >
            {t("拒绝并关闭", "Reject & Close")}
          </button>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <button
              type="button"
              data-action="run-once"
              disabled={!canRun}
              onClick={() => {
                if (canRun) onApprove(artifact, false, selectedIds);
              }}
              className={`min-h-[42px] sm:min-h-0 px-4 py-2 rounded-xl text-xs font-semibold text-center border transition-transform duration-150 active:scale-[0.97] ${
                isDark
                  ? "border-white/20 text-slate-200 hover:bg-white/10"
                  : "border-slate-300 text-slate-700 hover:bg-white"
              }`}
            >
              {t("仅单次运行", "Run Once")}
            </button>
            <button
              type="button"
              data-action="install-pin"
              disabled={!canRun}
              onClick={() => {
                if (canRun) onApprove(artifact, true, selectedIds);
              }}
              className="min-h-[42px] sm:min-h-0 px-5 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-emerald-500 to-cyan-500 text-slate-950 hover:brightness-110 shadow-lg flex items-center justify-center gap-1.5 transition-transform duration-150 active:scale-[0.97]"
            >
              <Pin size={13} />
              <span>{t("批准并固定到 Dock", "Install / Pin to Dock")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
