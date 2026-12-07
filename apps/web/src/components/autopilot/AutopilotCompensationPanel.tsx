/** @jsxRuntime automatic */
import { useMemo, useState } from "react";
import { Activity } from "lucide-react";
import {
  CITY_SOCIAL_PRESETS,
  evaluateCompensationPackage,
  type CompensationCityId,
} from "../../lib/compensation-economics";
import type { UiTranslator } from "../../lib/ui-preferences";
import type { JobPipelineItem } from "./CyberJobCard3D";

export interface AutopilotCompensationPanelProps {
  theme: "light" | "dark";
  t: UiTranslator;
  activeJob: JobPipelineItem | null;
}

export function AutopilotCompensationPanel({ theme, t, activeJob }: AutopilotCompensationPanelProps) {
  const [simBaseK, setSimBaseK] = useState(42);
  const [simMonths, setSimMonths] = useState(15);
  const [simWeeklyHours, setSimWeeklyHours] = useState(40);
  const [simCommuteMinutes, setSimCommuteMinutes] = useState(30);
  const [simCity, setSimCity] = useState<CompensationCityId>("shanghai");

  const compEconomics = useMemo(
    () =>
      evaluateCompensationPackage({
        monthlyBaseCny: simBaseK * 1000,
        bonusMonths: simMonths,
        city: simCity,
        weeklyHours: simWeeklyHours,
        commuteOneWayMinutes: simCommuteMinutes,
      }),
    [simBaseK, simCity, simCommuteMinutes, simMonths, simWeeklyHours],
  );

  return (
    <div className="space-y-3.5">
      <div className={`flex items-center justify-between gap-2 flex-wrap pb-2 border-b ${theme === "light" ? "border-slate-200" : "border-white/10"}`}>
        <h3 className={`text-sm font-bold flex items-center gap-2 ${theme === "light" ? "text-slate-900" : "text-cyan-300"}`}>
          <Activity className="w-4 h-4 text-cyan-500" />
          <span>{t("7级个税 + 五险一金 + 通勤真实净时薪测算", "7-Bracket IIT + Social Fund + Commute True Hourly")}</span>
        </h3>
        <div className="flex items-center gap-1 flex-wrap font-mono text-[10px]">
          {(Object.keys(CITY_SOCIAL_PRESETS) as CompensationCityId[]).map((cid) => (
            <button
              key={cid}
              type="button"
              onClick={() => setSimCity(cid)}
              className={`px-2 py-0.5 rounded border transition-colors ${
                simCity === cid
                  ? "bg-cyan-500 text-slate-950 border-cyan-400 font-bold"
                  : theme === "light"
                    ? "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                    : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10"
              }`}
            >
              {cid === "shanghai"
                ? t("上海", "SH")
                : cid === "suzhou_sip"
                  ? t("苏州园区", "SZ-SIP")
                  : cid === "beijing"
                    ? t("北京", "BJ")
                    : cid === "shenzhen"
                      ? t("深圳", "SZ")
                      : t("杭州", "HZ")}
            </button>
          ))}
        </div>
      </div>

      {activeJob && (
        <div className={`p-2.5 rounded-xl border text-[11px] flex items-center justify-between gap-2 ${theme === "light" ? "bg-slate-50 border-slate-200 text-slate-700" : "bg-black/35 border-white/10 text-slate-300"}`}>
          <span>{t(`参考岗位 (${activeJob.company}) 披露薪资：`, `Disclosed salary for ${activeJob.company}: `)}</span>
          <strong>{activeJob.salary}</strong>
        </div>
      )}

      <div
        style={{
          backgroundColor: "var(--ap-tone-38)",
          borderColor: "var(--ap-tone-39)",
        }}
        className="p-3.5 rounded-xl border flex items-center justify-between gap-3 flex-wrap"
      >
        <div>
          <div className={`text-[10px] ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
            {t("真实税后综合净时薪 (含单位公积金 / 计入通勤耗时)", "True post-tax hourly value (incl. employer fund & commute)")}
          </div>
          <div className={`text-3xl font-black mt-1 tabular-nums ${theme === "light" ? "text-amber-600" : "text-amber-400"}`}>
            ¥{compEconomics.trueNetHourlyTotalValueCny} / hr
          </div>
          <div className={`text-[10.5px] font-mono mt-1 ${theme === "light" ? "text-slate-600" : "text-slate-300"}`}>
            {t(
              `年税后纯现金 ¥${compEconomics.annualNetCashCny.toLocaleString()} · 双边公积金 ¥${compEconomics.annualDualSideFundCny.toLocaleString()}`,
              `Net cash ¥${compEconomics.annualNetCashCny.toLocaleString()} · Dual fund ¥${compEconomics.annualDualSideFundCny.toLocaleString()}`,
            )}
          </div>
        </div>
        <div className="text-right">
          <span className={`px-2 py-1 rounded font-bold text-xs border inline-block ${theme === "light" ? "bg-emerald-100 text-emerald-900 border-emerald-300" : "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"}`}>
            {compEconomics.optimalTaxMode === "separate"
              ? t("年终单独计税更优", "Separate bonus tax optimal")
              : t("年终并入综合更优", "Combined bonus tax optimal")}
          </span>
          <div className={`text-[10px] mt-1 ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
            {t("用户参数模拟，非岗位实际待遇承诺", "User slider model, not an offer guarantee")}
          </div>
        </div>
      </div>

      {compEconomics.cliffWarning && (
        <div className={`p-2.5 rounded-lg border text-[10.5px] font-mono ${theme === "light" ? "bg-amber-50 border-amber-300 text-amber-900" : "bg-amber-950/35 border-amber-500/40 text-amber-200"}`}>
          {t(
            `⚠ 年终奖盲区提示：当前年终超出 ¥${compEconomics.cliffWarning.threshold.toLocaleString()} 临界点 ¥${compEconomics.cliffWarning.excessAmount.toLocaleString()}，若谈入日常月薪可少缴税 ¥${compEconomics.cliffWarning.netGainIfTrimmedToThreshold.toLocaleString()}。`,
            `⚠ Bonus cliff: exceeds ¥${compEconomics.cliffWarning.threshold.toLocaleString()} by ¥${compEconomics.cliffWarning.excessAmount.toLocaleString()}; shifting excess to base saves ¥${compEconomics.cliffWarning.netGainIfTrimmedToThreshold.toLocaleString()}.`,
          )}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-[11px]">
        <div>
          <div className={`flex justify-between mb-1 ${theme === "light" ? "text-slate-700 font-bold" : "text-slate-300"}`}>
            <span>{t(`月薪 Base: ${simBaseK}k`, `Monthly base: ${simBaseK}k`)}</span>
            <span className={theme === "light" ? "text-cyan-800" : "text-cyan-400"}>{t(`税前总包: ¥${simBaseK * simMonths}k`, `Gross: ¥${simBaseK * simMonths}k`)}</span>
          </div>
          <input type="range" min="20" max="80" value={simBaseK} onChange={(e) => setSimBaseK(Number(e.target.value))} className="w-full accent-cyan-500" />
        </div>

        <div>
          <div className={`flex justify-between mb-1 ${theme === "light" ? "text-slate-700 font-bold" : "text-slate-300"}`}>
            <span>{t(`年终月数: ${simMonths} 薪`, `Package months: ${simMonths}`)}</span>
            <span className={theme === "light" ? "text-cyan-800" : "text-cyan-400"}>{t(`月均税后现金: ¥${compEconomics.monthlyNetCashAvgCny.toLocaleString()}`, `Avg net/mo: ¥${compEconomics.monthlyNetCashAvgCny.toLocaleString()}`)}</span>
          </div>
          <input type="range" min="12" max="24" value={simMonths} onChange={(e) => setSimMonths(Number(e.target.value))} className="w-full accent-cyan-500" />
        </div>

        <div>
          <div className={`flex justify-between mb-1 ${theme === "light" ? "text-slate-700 font-bold" : "text-slate-300"}`}>
            <span>{t(`每周工时: ${simWeeklyHours}h`, `Weekly hours: ${simWeeklyHours}h`)}</span>
            <span className={theme === "light" ? "text-emerald-700" : "text-emerald-400"}>{t("50 工作周/年", "50 wks/yr")}</span>
          </div>
          <input type="range" min="35" max="60" step="2.5" value={simWeeklyHours} onChange={(e) => setSimWeeklyHours(Number(e.target.value))} className="w-full accent-amber-500" />
        </div>

        <div>
          <div className={`flex justify-between mb-1 ${theme === "light" ? "text-slate-700 font-bold" : "text-slate-300"}`}>
            <span>{t(`单程通勤: ${simCommuteMinutes} 分钟`, `One-way commute: ${simCommuteMinutes}m`)}</span>
            <span className={theme === "light" ? "text-emerald-700" : "text-emerald-400"}>{t("240 通勤日/年", "240 days/yr")}</span>
          </div>
          <input type="range" min="0" max="90" step="5" value={simCommuteMinutes} onChange={(e) => setSimCommuteMinutes(Number(e.target.value))} className="w-full accent-amber-500" />
        </div>
      </div>
    </div>
  );
}
