import { type CSSProperties, memo, useCallback, useEffect, useRef } from "react";
import { ChevronRight, MapPin, RotateCw, Terminal } from "lucide-react";
import type { Opportunity } from "../../lib/opportunities";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import { StudioRuntimeIcon } from "../StudioRuntimeIcon";
import type { AgentKernelConfig } from "./AutopilotAgentSprites";

export interface JobPipelineItem {
  id: string;
  queueRank: string;
  tier: string;
  company: string;
  shortName: string;
  logoText: string;
  logoGradient: string;
  glowColor: string;
  role: string;
  city: string;
  salary: string;
  annualTotal: string;
  workHours: string;
  sourcePlatform: string;
  sourceUrl: string;
  description: string;
  nextAction: string;
  updatedAt: string;
  materialsCount: number;
  communicationsCount: number;
  collectedIn3D: boolean;
  isNewMint: boolean;
  stage3D: string;
  tags: string[];
  sourceJob: Opportunity;
}

export interface CyberJobCard3DProps {
  job: JobPipelineItem;
  agent: AgentKernelConfig;
  isFlipped: boolean;
  stageLabelText: string;
  onToggleFlip: () => void;
  onInspectInStudio: (id: string) => void;
  onAnalyze?: (job: Opportunity) => void;
  onOpenRecord?: (id: string) => void;
  theme?: "light" | "dark";
}

const CYBER_DATE_FORMATTER_EN = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const CYBER_DATE_FORMATTER_ZH = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export const CyberJobCard3D = memo(function CyberJobCard3D({
  job,
  agent,
  isFlipped,
  stageLabelText,
  onToggleFlip,
  onInspectInStudio,
  onAnalyze,
  onOpenRecord,
  theme = "dark",
}: CyberJobCard3DProps) {
  const { t, locale } = useUiPreferences();
  const reducedMotion = useReducedMotion();
  const isLight = theme === "light";
  const cardRef = useRef<HTMLElement>(null);
  const frontFlipRef = useRef<HTMLButtonElement>(null);
  const backFlipRef = useRef<HTMLButtonElement>(null);
  const rafRef = useRef<number | null>(null);
  const pointerClientRef = useRef<{ x: number; y: number } | null>(null);
  const currentTiltRef = useRef({ rx: 0, ry: 0, gx: 50, gy: 30 });
  const targetTiltRef = useRef({ rx: 0, ry: 0, gx: 50, gy: 30 });

  const applyTiltVars = useCallback((rx: number, ry: number, gx: number, gy: number, tilting: boolean) => {
    const node = cardRef.current;
    if (!node) return;
    node.style.setProperty("--cyber-rx", `${rx.toFixed(2)}deg`);
    node.style.setProperty("--cyber-ry", `${ry.toFixed(2)}deg`);
    node.style.setProperty("--cyber-gx", `${gx.toFixed(1)}%`);
    node.style.setProperty("--cyber-gy", `${gy.toFixed(1)}%`);
    node.style.setProperty("--cyber-glow-x", `${(-ry * 1.2).toFixed(2)}px`);
    node.style.setProperty("--cyber-glow-y", `${(12 + rx).toFixed(2)}px`);
    node.style.setProperty("--cyber-glow-scale", tilting ? "0.96" : "0.86");
    node.style.setProperty("--cyber-glow-opacity", tilting ? "0.58" : "0.24");
    node.style.setProperty("--cyber-tz", tilting ? "14px" : "0px");
    if (tilting) {
      node.dataset.tilting = "true";
    } else {
      delete node.dataset.tilting;
    }
  }, []);

  const clearTiltVars = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    pointerClientRef.current = null;
    currentTiltRef.current = { rx: 0, ry: 0, gx: 50, gy: 30 };
    targetTiltRef.current = { rx: 0, ry: 0, gx: 50, gy: 30 };
    applyTiltVars(0, 0, 50, 30, false);
  }, [applyTiltVars]);

  useEffect(() => {
    if (reducedMotion || isFlipped) {
      clearTiltVars();
    }
  }, [reducedMotion, isFlipped, clearTiltVars]);

  useEffect(() => () => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const stepTilt = useCallback(() => {
    const pendingPtr = pointerClientRef.current;
    if (pendingPtr && cardRef.current) {
      pointerClientRef.current = null;
      const rect = cardRef.current.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const x = pendingPtr.x - rect.left;
        const y = pendingPtr.y - rect.top;
        targetTiltRef.current = {
          rx: -((y - rect.height / 2) / (rect.height / 2)) * 11,
          ry: ((x - rect.width / 2) / (rect.width / 2)) * 11,
          gx: Math.max(0, Math.min(100, (x / rect.width) * 100)),
          gy: Math.max(0, Math.min(100, (y / rect.height) * 100)),
        };
      }
    }
    const cur = currentTiltRef.current;
    const tgt = targetTiltRef.current;
    const lerp = 0.22;
    cur.rx += (tgt.rx - cur.rx) * lerp;
    cur.ry += (tgt.ry - cur.ry) * lerp;
    cur.gx += (tgt.gx - cur.gx) * lerp;
    cur.gy += (tgt.gy - cur.gy) * lerp;
    const settled =
      Math.abs(tgt.rx - cur.rx) < 0.05 &&
      Math.abs(tgt.ry - cur.ry) < 0.05 &&
      Math.abs(tgt.gx - cur.gx) < 0.25 &&
      Math.abs(tgt.gy - cur.gy) < 0.25;
    if (settled) {
      cur.rx = tgt.rx;
      cur.ry = tgt.ry;
      cur.gx = tgt.gx;
      cur.gy = tgt.gy;
      applyTiltVars(cur.rx, cur.ry, cur.gx, cur.gy, true);
      rafRef.current = null;
      return;
    }
    applyTiltVars(cur.rx, cur.ry, cur.gx, cur.gy, true);
    rafRef.current = window.requestAnimationFrame(stepTilt);
  }, [applyTiltVars]);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (reducedMotion || isFlipped || !cardRef.current) return;
    if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    if (typeof window !== "undefined" && typeof window.matchMedia === "function" && !window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
      return;
    }
    pointerClientRef.current = { x: e.clientX, y: e.clientY };
    if (rafRef.current === null) {
      rafRef.current = window.requestAnimationFrame(stepTilt);
    }
  }, [reducedMotion, isFlipped, stepTilt]);

  const handlePointerLeave = useCallback(() => {
    clearTiltVars();
  }, [clearTiltVars]);

  const handleFlipButtonClick = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const targetRef = isFlipped ? frontFlipRef : backFlipRef;
    onToggleFlip();
    window.requestAnimationFrame(() => {
      targetRef.current?.focus();
    });
  }, [isFlipped, onToggleFlip]);

  const updatedText = (locale === "en" ? CYBER_DATE_FORMATTER_EN : CYBER_DATE_FORMATTER_ZH).format(new Date(job.updatedAt));

  return (
    <article
      ref={cardRef}
      aria-label={`${job.company} ${job.role}`}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onClick={onToggleFlip}
      style={{
        perspective: "1400px",
        "--cyber-rx": "0deg",
        "--cyber-ry": "0deg",
        "--cyber-gx": "50%",
        "--cyber-gy": "30%",
        "--cyber-glow-x": "0px",
        "--cyber-glow-y": "12px",
        "--cyber-glow-scale": "0.86",
        "--cyber-glow-opacity": "0.24",
        "--cyber-tz": "0px",
        "--cyber-ring": isLight ? `${agent.primaryHex}cc` : `${agent.secondaryHex}aa`,
      } as CSSProperties}
      data-cyber-card-id={job.id}
      data-job-id={job.id}
      data-flipped={isFlipped ? "true" : "false"}
      className="cyber-3d-card group relative w-full h-[356px] select-none cursor-pointer rounded-2xl"
    >
      <div
        style={{
          background: job.glowColor,
          transform: reducedMotion || isFlipped
            ? "translate3d(0, 12px, -30px) scale(0.86)"
            : "translate3d(var(--cyber-glow-x, 0px), var(--cyber-glow-y, 12px), -30px) scale(var(--cyber-glow-scale, 0.86))",
          opacity: isFlipped ? 0.24 : "var(--cyber-glow-opacity, 0.24)",
        } as CSSProperties}
        className="pointer-events-none absolute inset-x-6 bottom-1 h-20 rounded-3xl blur-2xl transition-opacity duration-200"
      />

      <div
        style={{
          transformStyle: "preserve-3d",
          transform: reducedMotion
            ? "none"
            : isFlipped
              ? "translateZ(0px) rotateX(0deg) rotateY(180deg)"
              : "translateZ(var(--cyber-tz, 0px)) rotateX(var(--cyber-rx, 0deg)) rotateY(var(--cyber-ry, 0deg))",
        }}
        className="cyber-card-inner relative w-full h-full"
      >
        {/* 正面 */}
        <div
          aria-hidden={isFlipped}
          inert={isFlipped}
          style={{
            backfaceVisibility: "hidden",
            WebkitBackfaceVisibility: "hidden",
            transformStyle: "preserve-3d",
            backdropFilter: "blur(28px) saturate(190%)",
            backgroundColor: "var(--ap-tone-26)",
            pointerEvents: isFlipped ? "none" : "auto",
            boxShadow: isLight
              ? "0 10px 28px -10px rgba(0,0,0,0.08), 0 0 0 1px #CBD5E1, inset 0 1px 0 rgba(255,255,255,0.95)"
              : "0 20px 42px -12px rgba(0,0,0,0.8), 0 0 0 1px #1E2E42, inset 0 1px 0 rgba(255,255,255,0.12)",
          }}
          className="cyber-card-face cyber-card-front absolute inset-0 rounded-2xl p-5 flex flex-col justify-between overflow-hidden"
        >
          <div
            style={{
              background: `radial-gradient(circle at var(--cyber-gx, 50%) var(--cyber-gy, 30%), ${agent.secondaryHex}28 0%, transparent 62%)`,
            }}
            className="pointer-events-none absolute inset-0"
          />

          <div style={{ transform: "translateZ(32px)" }} className="relative flex items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div
                style={{
                  background: job.logoGradient,
                  boxShadow: "0 10px 18px -4px rgba(0,0,0,0.55), inset 0 1px 1px rgba(255,255,255,0.5)",
                }}
                className="w-11 h-11 rounded-xl flex items-center justify-center text-white font-mono font-black text-sm shrink-0 relative"
              >
                {job.logoText}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`px-1.5 py-0.2 rounded font-mono text-[10px] font-bold border ${
                      isLight
                        ? "bg-amber-100 text-amber-900 border-amber-300"
                        : "bg-amber-400/15 text-amber-300 border-amber-400/30"
                    }`}
                  >
                    {job.queueRank} · {stageLabelText}
                  </span>
                  <span className={`text-xs font-medium truncate ${isLight ? "text-slate-600 font-semibold" : "text-slate-300"}`}>
                    {job.company}
                  </span>
                </div>
                <h3 className={`text-[15px] font-bold tracking-tight mt-0.5 truncate ${isLight ? "text-slate-900" : "text-white"}`}>
                  {job.role}
                </h3>
                <div className={`text-[11px] mt-0.5 flex items-center gap-1 ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                  <MapPin className="w-3 h-3 text-cyan-500 shrink-0" />
                  <span className="truncate">{job.city}</span>
                </div>
              </div>
            </div>

            <div
              className={`shrink-0 font-mono text-center px-2.5 py-1.5 rounded-xl border ${
                isLight ? "bg-cyan-50 border-cyan-200" : "bg-cyan-400/10 border-cyan-400/30"
              }`}
            >
              <div className={`text-xs font-black ${isLight ? "text-cyan-800" : "text-cyan-300"}`}>{job.materialsCount}</div>
              <div className={`text-[9px] ${isLight ? "text-slate-500" : "text-slate-400"}`}>{t("快照", "SNAP")}</div>
            </div>
          </div>

          <div
            style={{
              transform: "translateZ(22px)",
              boxShadow: isLight ? "inset 0 1px 3px rgba(0,0,0,0.06)" : "inset 0 2px 6px rgba(0,0,0,0.9)",
            }}
            className={`relative rounded-xl p-3 border flex items-center justify-between gap-2 font-mono ${
              isLight ? "bg-slate-50 border-slate-200" : "bg-[#05080D] border-[#182638]"
            }`}
          >
            <div className="min-w-0">
              <div className={`text-[10px] truncate ${isLight ? "text-slate-500" : "text-slate-400"}`}>{job.annualTotal}</div>
              <div className={`text-sm font-extrabold mt-0.5 truncate ${isLight ? "text-amber-800" : "text-amber-400"}`}>{job.salary}</div>
            </div>
            <div className="text-right shrink-0">
              <div
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-bold ${
                  isLight ? "bg-emerald-50 text-emerald-800 border-emerald-300" : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                }`}
              >
                {updatedText}
              </div>
              <div className={`text-[10px] mt-1 ${isLight ? "text-slate-600 font-medium" : "text-cyan-300/90"}`}>{job.workHours}</div>
            </div>
          </div>

          <div style={{ transform: "translateZ(18px)" }} className="relative flex flex-wrap gap-1.5">
            {job.tags.map((tag, i) => (
              <span
                key={i}
                className={`px-2 py-0.5 rounded-md text-[10.5px] font-mono border ${
                  isLight ? "bg-slate-100 border-slate-200 text-slate-700" : "bg-[#0E1724] border-[#1E3048] text-slate-200"
                }`}
              >
                {tag}
              </span>
            ))}
          </div>

          <div
            style={{ transform: "translateZ(24px)" }}
            className={`relative pt-2 border-t flex items-center justify-between text-[11px] font-mono ${
              isLight ? "border-slate-200" : "border-white/[0.08]"
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <StudioRuntimeIcon agentId={agent.id} className="w-4 h-4 shrink-0" />
              <span className={`truncate ${isLight ? "text-slate-600" : "text-slate-300"}`}>{agent.shortName}</span>
            </div>
            <button
              ref={frontFlipRef}
              type="button"
              tabIndex={isFlipped ? -1 : 0}
              aria-expanded={isFlipped}
              aria-label={t(`180° 翻转查看 ${job.company} ${job.role} 详情`, `Flip 180° to view ${job.company} ${job.role} details`)}
              onClick={handleFlipButtonClick}
              className={`flex items-center gap-1 font-medium shrink-0 rounded-md px-1 py-0.5 transition-[color,transform] duration-150 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ui-focus,#38bdf8)] ${isLight ? "text-cyan-700 hover:text-cyan-900" : "text-cyan-300 hover:text-cyan-200"}`}
            >
              <RotateCw className="cyber-card-flip-icon w-3 h-3" aria-hidden="true" />
              <span>{t("180° 翻转详情", "Flip 180° details")}</span>
            </button>
          </div>
        </div>

        {/* 背面 */}
        <div
          aria-hidden={!isFlipped}
          inert={!isFlipped}
          style={{
            backfaceVisibility: "hidden",
            WebkitBackfaceVisibility: "hidden",
            transform: reducedMotion ? "none" : "rotateY(180deg)",
            transformStyle: "preserve-3d",
            backdropFilter: "blur(30px) saturate(200%)",
            backgroundColor: "var(--ap-tone-27)",
            pointerEvents: isFlipped ? "auto" : "none",
            boxShadow: isLight
              ? `0 24px 50px -12px rgba(0,0,0,0.15), 0 0 0 1.5px ${agent.primaryHex}cc, inset 0 1px 0 rgba(255,255,255,0.9)`
              : `0 24px 50px -12px rgba(0,0,0,0.92), 0 0 0 1.5px ${agent.primaryHex}aa, inset 0 1px 0 rgba(255,255,255,0.22)`,
          }}
          className="cyber-card-face cyber-card-back absolute inset-0 rounded-2xl p-5 flex flex-col justify-between overflow-hidden"
        >
          <div
            style={{ transform: "translateZ(24px)" }}
            className={`flex items-center justify-between border-b pb-2 gap-2 ${
              isLight ? "border-slate-200" : "border-white/10"
            }`}
          >
            <div className="flex items-center gap-2 font-mono text-xs font-bold truncate" style={{ color: isLight ? (agent.id === "opus-5.5" ? "#B45309" : agent.primaryHex) : agent.primaryHex }}>
              <StudioRuntimeIcon agentId={agent.id} className="w-5 h-5 shrink-0" />
              <span className="truncate">{job.sourcePlatform}</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span
                className={`font-mono text-[10px] px-2 py-0.5 rounded border shrink-0 ${
                  isLight
                    ? "bg-emerald-50 text-emerald-800 border-emerald-300"
                    : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                }`}
              >
                {stageLabelText}
              </span>
              <button
                ref={backFlipRef}
                type="button"
                tabIndex={isFlipped ? 0 : -1}
                aria-expanded={isFlipped}
                aria-label={t(`返回 ${job.company} ${job.role} 正面`, `Flip back to ${job.company} ${job.role} front`)}
                onClick={handleFlipButtonClick}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-mono text-[10px] font-medium transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ui-focus,#38bdf8)] ${
                  isLight
                    ? "bg-slate-100 border-slate-300 text-slate-700 hover:bg-slate-200"
                    : "bg-white/10 border-white/15 text-slate-200 hover:bg-white/15"
                }`}
              >
                <RotateCw className="w-3 h-3" aria-hidden="true" />
                <span>{t("返回", "Front")}</span>
              </button>
            </div>
          </div>

          <div style={{ transform: "translateZ(28px)" }} className="space-y-2 text-[11px] leading-relaxed my-1">
            <div
              className={`p-2.5 rounded-xl border ${
                isLight
                  ? "bg-emerald-50 border-emerald-200 text-emerald-950"
                  : "bg-emerald-950/35 border-emerald-500/30 text-emerald-100"
              }`}
            >
              <div
                className={`font-mono font-bold text-[10.5px] mb-0.5 ${
                  isLight ? "text-emerald-800" : "text-emerald-300"
                }`}
              >
                {t("下一步跟进", "Next follow-up")}
              </div>
              <p className="line-clamp-2 opacity-95">{job.nextAction}</p>
            </div>
            <div
              className={`p-2.5 rounded-xl border ${
                isLight
                  ? "bg-cyan-50 border-cyan-200 text-cyan-950"
                  : "bg-cyan-950/35 border-cyan-500/30 text-cyan-100"
              }`}
            >
              <div
                className={`font-mono font-bold text-[10.5px] mb-0.5 ${
                  isLight ? "text-cyan-800" : "text-cyan-300"
                }`}
              >
                {t(`沟通 ${job.communicationsCount} · 材料 ${job.materialsCount}`, `Comms ${job.communicationsCount} · Snapshots ${job.materialsCount}`)}
              </div>
              <p className="line-clamp-2 opacity-95">
                {job.description ? job.description : t("尚未保存 JD 正文；背调与匹配需送入顾问执行后生成真实回执。", "No description saved yet; run Advisor for real research and match receipts.")}
              </p>
            </div>
          </div>

          <div style={{ transform: "translateZ(30px)" }} onClick={(e) => e.stopPropagation()} className="grid grid-cols-2 gap-2">
            {onOpenRecord && (
              <button
                type="button"
                tabIndex={isFlipped ? 0 : -1}
                onClick={() => onOpenRecord(job.id)}
                className={`py-1.5 px-2.5 rounded-xl font-mono text-[11px] font-bold border transition-[transform,opacity,background-color,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${
                  isLight ? "bg-slate-100 border-slate-300 text-slate-800 hover:bg-slate-200" : "bg-white/10 border-white/15 text-slate-100 hover:bg-white/15"
                }`}
              >
                {t("核对岗位记录", "Review record")}
              </button>
            )}
            {onAnalyze && (
              <button
                type="button"
                tabIndex={isFlipped ? 0 : -1}
                onClick={() => onAnalyze(job.sourceJob)}
                className="studio-dock-pill-active py-1.5 px-3 rounded-full font-mono text-[11px] font-bold flex items-center justify-center gap-1 transition-[transform,opacity,box-shadow] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
              >
                <span>{t("送入顾问", "Send to advisor")}</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              tabIndex={isFlipped ? 0 : -1}
              onClick={() => onInspectInStudio(job.id)}
              className={`col-span-2 py-1.5 px-3 rounded-xl font-mono text-[11px] font-bold border flex items-center justify-center gap-1.5 transition-[transform,opacity,background-color,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${
                isLight ? "bg-cyan-50 border-cyan-300 text-cyan-900 hover:bg-cyan-100" : "bg-cyan-500/15 border-cyan-500/30 text-cyan-200 hover:bg-cyan-500/25"
              }`}
            >
              <Terminal className="w-3.5 h-3.5" />
              <span>{t(`载入 ${agent.shortName} 20-Node 工坊`, `Open ${agent.shortName} in the 20-Node studio`)} ➔</span>
            </button>
          </div>
        </div>
      </div>
    </article>
  );
});
