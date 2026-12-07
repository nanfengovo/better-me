/** @jsxRuntime automatic */
import { useState } from "react";
import { CheckCircle2, Layers, Loader2, Lock, Zap } from "lucide-react";
import type { InstalledMicroApp } from "../../lib/micro-app-registry";
import type { UiTranslator } from "../../lib/ui-preferences";
import { PRESET_MICRO_APP_TEMPLATES } from "../../services/sandbox-build-client";
import { SandboxCodingLab } from "../SandboxCodingLab";

export interface AutopilotSandboxFactoryPanelProps {
  theme: "light" | "dark";
  t: UiTranslator;
  installedMicroApps: InstalledMicroApp[];
  buildStatus: "idle" | "building" | "success" | "error";
  buildingAppId: string | null;
  buildingBannerTitle: string;
  buildingStep: string;
  onOpenInstalledApp: (app: InstalledMicroApp) => void;
  onTriggerSandboxBuild: (appId: string) => void;
}

export function AutopilotSandboxFactoryPanel({
  theme,
  t,
  installedMicroApps,
  buildStatus,
  buildingAppId,
  buildingBannerTitle,
  buildingStep,
  onOpenInstalledApp,
  onTriggerSandboxBuild,
}: AutopilotSandboxFactoryPanelProps) {
  const [sandboxSubTab, setSandboxSubTab] = useState<"presets" | "coding">("presets");

  return (
    <div className="space-y-3">
      <div className={`flex flex-col gap-2 pb-2 border-b ${theme === "light" ? "border-slate-200" : "border-white/10"}`}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className={`text-sm font-bold flex items-center gap-2 ${theme === "light" ? "text-slate-900" : "text-cyan-300"}`}>
            <Layers className="w-4 h-4 text-cyan-500 shrink-0" />
            <span>
              {sandboxSubTab === "presets"
                ? t("内置微应用 · 手工选择预设", "Built-in micro-apps · pick a preset manually")
                : t("本地模型编码实验台 · QuickJS 隔离验证", "Local model coding lab · QuickJS verification")}
            </span>
          </h3>

          <div className="flex items-center gap-1.5">
            <div className={`flex items-center gap-1 p-0.5 rounded-full border text-[10.5px] font-mono ${theme === "light" ? "bg-slate-100 border-slate-300" : "bg-black/40 border-white/15"}`}>
              <button
                type="button"
                onClick={() => setSandboxSubTab("presets")}
                className={`px-2.5 py-0.5 rounded-full font-bold transition-transform duration-150 active:scale-[0.97] ${
                  sandboxSubTab === "presets"
                    ? "studio-dock-pill-active"
                    : theme === "light"
                      ? "text-slate-600 hover:text-slate-900"
                      : "text-slate-300 hover:text-white"
                }`}
              >
                {t(`微应用舱 (${Object.keys(PRESET_MICRO_APP_TEMPLATES).length})`, `Micro-apps (${Object.keys(PRESET_MICRO_APP_TEMPLATES).length})`)}
              </button>
              <button
                type="button"
                onClick={() => setSandboxSubTab("coding")}
                className={`px-2.5 py-0.5 rounded-full font-bold transition-transform duration-150 active:scale-[0.97] ${
                  sandboxSubTab === "coding"
                    ? "studio-dock-pill-active"
                    : theme === "light"
                      ? "text-slate-600 hover:text-slate-900"
                      : "text-slate-300 hover:text-white"
                }`}
              >
                {t("QuickJS 实验台", "QuickJS Lab")}
              </button>
            </div>
          </div>
        </div>

        {sandboxSubTab === "presets" && (
          <div className="flex items-center justify-between gap-2 flex-wrap text-[10px] font-mono">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className={`px-2 py-0.5 rounded border ${theme === "light" ? "bg-slate-100 text-slate-700 border-slate-300" : "bg-white/5 text-slate-300 border-white/10"}`}>
                {t("① 核对内置模板", "1. Check built-in template")}
              </span>
              <span className="text-slate-400">➔</span>
              <span className={`px-2 py-0.5 rounded border ${theme === "light" ? "bg-cyan-50 text-cyan-800 border-cyan-300" : "bg-cyan-950/40 text-cyan-300 border-cyan-500/30"}`}>
                {t("② 宿主编译与回执", "2. Host compiles & signs receipt")}
              </span>
              <span className="text-slate-400">➔</span>
              <span className={`px-2 py-0.5 rounded border ${theme === "light" ? "bg-amber-50 text-amber-800 border-amber-300" : "bg-amber-950/40 text-amber-300 border-amber-500/30"}`}>
                {t("③ 勾选记录并打开", "3. Pick records & open")}
              </span>
            </div>
            <span className={`px-2 py-0.5 rounded font-bold ${theme === "light" ? "bg-emerald-100 text-emerald-800 border border-emerald-300" : "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30"}`}>
              {t("不调用模型", "No model call")}
            </span>
          </div>
        )}
      </div>

      {sandboxSubTab === "presets" ? (
        <>
          {buildStatus === "building" && (
            <div className={`p-3 rounded-xl border flex items-center gap-3 animate-pulse ${theme === "light" ? "bg-cyan-50 border-cyan-300 text-cyan-900" : "bg-cyan-950/40 border-cyan-500/40 text-cyan-200"}`}>
              <Loader2 className="w-4 h-4 animate-spin text-cyan-500 shrink-0" />
              <div className="text-xs font-mono">
                <div className="font-bold">{buildingBannerTitle}</div>
                <div className="text-[11px] opacity-80 mt-0.5">{buildingStep}</div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {Object.entries(PRESET_MICRO_APP_TEMPLATES).map(([appId, tmpl]) => {
              const installedApp = installedMicroApps.find((a) => a.appId === appId);
              const isInstalled = Boolean(installedApp);
              const isCompilingThis = buildingAppId === appId;

              return (
                <div
                  key={appId}
                  className={`p-3 rounded-xl border flex flex-col justify-between transition-colors duration-150 ${
                    isInstalled
                      ? theme === "light"
                        ? "bg-emerald-50/50 border-emerald-300 shadow-sm"
                        : "bg-emerald-950/20 border-emerald-500/30"
                      : theme === "light"
                        ? "bg-slate-50 border-slate-200 hover:border-slate-300"
                        : "bg-black/40 border-white/10 hover:border-white/20"
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-lg flex items-center justify-center text-lg bg-gradient-to-br from-amber-400 to-cyan-400 shadow-sm shrink-0">
                      {tmpl.icon}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className={`font-bold text-xs ${theme === "light" ? "text-slate-900" : "text-white"}`}>{tmpl.name}</span>
                        <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-black/10 dark:bg-white/10 text-slate-500 dark:text-slate-400">v{tmpl.version}</span>
                        {isInstalled && (
                          <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-0.5">
                            <CheckCircle2 size={11} />
                            {installedApp?.pinnedToDock ? t("已固定", "Pinned") : t("已安装", "Installed")}
                          </span>
                        )}
                      </div>
                      <p className={`text-[11px] mt-1 line-clamp-2 ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>{tmpl.description}</p>
                    </div>
                  </div>

                  <div className="mt-2.5 pt-2 border-t flex items-center justify-between gap-2 flex-wrap border-black/5 dark:border-white/5">
                    <div className="flex items-center gap-1 flex-wrap text-[9.5px] font-mono opacity-85">
                      <Lock size={10} className="text-cyan-500 shrink-0" />
                      {tmpl.grantedScopes.map((scope) => (
                        <span key={scope} className={`px-1.5 py-0.5 rounded ${theme === "light" ? "bg-slate-200/80 text-slate-700" : "bg-white/10 text-slate-300"}`}>
                          {scope}
                        </span>
                      ))}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                      {isInstalled && installedApp ? (
                        <>
                          <button type="button" onClick={() => onOpenInstalledApp(installedApp)} className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-gradient-to-r from-emerald-500 to-cyan-500 text-slate-950 hover:brightness-110 shadow flex items-center gap-1 transition-transform duration-150 active:scale-[0.97]">
                            <span>{t("唤起沙箱", "Launch")} ➔</span>
                          </button>
                          <button
                            type="button"
                            disabled={buildStatus === "building"}
                            onClick={() => onTriggerSandboxBuild(appId)}
                            className={`px-2 py-1 rounded-lg text-[10.5px] font-medium border transition-[transform,opacity,border-color] duration-150 active:scale-[0.97] ${theme === "light" ? "border-slate-300 text-slate-600 hover:bg-slate-100" : "border-white/10 text-slate-400 hover:bg-white/10"}`}
                            title={t("请宿主重新核对并编译内置模板", "Ask the host to re-check and compile")}
                          >
                            {t("重编", "Rebuild")}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={buildStatus === "building"}
                          onClick={() => onTriggerSandboxBuild(appId)}
                          className="studio-dock-pill-active px-3 py-1 rounded-full text-[11px] font-bold flex items-center gap-1 transition-[transform,opacity,box-shadow] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] disabled:opacity-50"
                        >
                          {isCompilingThis ? (
                            <>
                              <Loader2 size={11} className="animate-spin" />
                              <span>{t("等待回执…", "Building…")}</span>
                            </>
                          ) : (
                            <>
                              <Zap size={11} />
                              <span>{t("编译并审阅权限", "Compile & review")} ➔</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <SandboxCodingLab />
      )}
    </div>
  );
}
