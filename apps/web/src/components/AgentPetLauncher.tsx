import { AGENT_CHARACTER_DETAIL_ZOOM_THRESHOLD } from "@better-me/agent-contracts/agent-character-art";
import type { LlmConfig } from "@better-me/core";
import {
  Suspense,
  forwardRef,
  lazy,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type CSSProperties,
  type MouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight, Copy, Download, Film, Hand, Heart, Image as ImageIcon, RotateCcw, Smartphone, Sparkles, Upload } from "lucide-react";
import {
  useReducedMotion,
  useUiPreferences,
  isAgentPetDisplay,
  type AgentPetDisplay,
  type AgentPetAccessory,
  type AgentPetId,
} from "../lib/ui-preferences";
import {
  AGENT_PET_STATES,
  AGENT_PET_STATE_META,
  BUILTIN_PET_MEDIA_PACKS,
  deleteCustomPetMedia,
  getPetImagePrompt,
  getPetStateBadge,
  getPetStateSpeech,
  getPetVideoPrompt,
  loadCustomPetMedia,
  revokeCustomMediaUrls,
  saveCustomPetMedia,
  type AgentPetState,
  type PetCustomMediaItem,
} from "../lib/pet-media-store";
import { AGENT_PET_CHARACTERS, getAgentPetCharacter, resolveAgentPetArtwork, resolveAgentPetCharacter } from "../lib/agent-pet-characters";
import { canUseDesktopAgentCompanion, useAgentCompanionWindow, type AgentCompanionCommand, type AgentCompanionSnapshot } from "../lib/agent-companion-bridge";
import type { PhoneCollectionNotice } from "../lib/phone-collection-notice";
import type { PetAgentIdentity } from "../lib/pet-agent-identity";
import { AgentPetCharacter } from "./AgentPetCharacter";
import { AgentPetContextMenu, type AgentPetContextAction } from "./AgentPetContextMenu";
import { AgentPetModelControls } from "./AgentPetModelControls";
import { AgentPetModelPreview } from "./AgentPetModelPreview";
import { AgentPetRolePicker } from "./AgentPetRolePicker";
import { AgentPetPlacementControls } from "./AgentPetPlacementControls";
import { resolveCompanionPose, type AgentCompanionTelemetry } from "@better-me/agent-contracts/agent-companion-telemetry";
import { useAgentPetTelemetry } from "../lib/use-agent-pet-telemetry";
import { AgentPetTelemetry } from "./AgentPetTelemetry";
import { AgentPetStageLabel } from "./AgentPetStageLabel";
import { usePetRoleModel } from "../lib/usePetRoleModel";
import { usePetFloatPlacement } from "../lib/usePetFloatPlacement";
import "./agent-pet-launcher.css";

const DesktopAgentModelPicker = lazy(() => import("./ChatGptComposerMenu").then(module => ({ default: module.ChatGptComposerMenu })));

function subscribeDesktopVisibility(update: () => void) {
  if (!canUseDesktopAgentCompanion()) return () => {};
  document.addEventListener("visibilitychange", update);
  return () => document.removeEventListener("visibilitychange", update);
}

export interface PetCatalogItem {
  id: AgentPetId;
  mode: "media" | "vector";
  name: { zh: string; en: string };
  badge: { zh: string; en: string };
  greeting: { zh: string; en: string };
  purrText: { zh: string; en: string };
  workingText: { zh: string; en: string };
}

export const AGENT_PET_CATALOG: readonly PetCatalogItem[] = [
  {
    id: "pixar-corgi",
    mode: "media",
    name: { zh: "立体柯基", en: "3D Corgi" },
    badge: { zh: "3D 动图", en: "3D Clip" },
    greeting: { zh: "汪～点我打开 BetterMe Agent", en: "Woof~ Click to open BetterMe Agent" },
    purrText: { zh: "摇尾巴～好喜欢被摸摸头 ♡", en: "Tail wagging~ Love head pats ♡" },
    workingText: { zh: "正在认真帮你推演分析任务汪…", en: "Carefully reasoning through your task…" },
  },
  {
    id: "wisdom-sheep",
    mode: "media",
    name: { zh: "智慧绵羊", en: "Wisdom Sheep" },
    badge: { zh: "思考长草", en: "Sprout" },
    greeting: { zh: "咩～思考时长智慧草，点我打开 Agent", en: "Baa~ My head sprouts when thinking! Click me" },
    purrText: { zh: "咩嘿嘿～有了好主意，头上智慧草开花啦 ♡", en: "Baa~ Eureka! My wisdom sprout bloomed ♡" },
    workingText: { zh: "智慧绵羊正在长草深度思考中…", en: "Wisdom Sheep is sprouting ideas while thinking…" },
  },
  {
    id: "mochi-cat",
    mode: "media",
    name: { zh: "奶糖布偶", en: "Mochi Cat" },
    badge: { zh: "3D 动图", en: "3D Kitty" },
    greeting: { zh: "喵～点我打开 BetterMe Agent", en: "Meow~ Click to open BetterMe Agent" },
    purrText: { zh: "呼噜呼噜～好舒服喵 ♡", en: "Purrrr~ That feels nice ♡" },
    workingText: { zh: "正在帮你认真思考梳理喵…", en: "Thinking carefully for you meow…" },
  },
  {
    id: "luna-cat",
    mode: "media",
    name: { zh: "星夜黑猫", en: "Luna Cat" },
    badge: { zh: "3D 动图", en: "3D Luna" },
    greeting: { zh: "喵呜！随时准备帮你改简历 ✦", en: "Meow! Ready to polish your resume ✦" },
    purrText: { zh: "咕噜咕噜～再摸一下喵 ♪", en: "Purrrr~ Pet me again ♪" },
    workingText: { zh: "星夜侦探正在全力推理中…", en: "Midnight detective reasoning…" },
  },
  {
    id: "shiba-pup",
    mode: "media",
    name: { zh: "元气豆柴", en: "Shiba Pup" },
    badge: { zh: "3D 动图", en: "3D Shiba" },
    greeting: { zh: "汪！今天也一起冲刺心仪 Offer", en: "Woof! Let’s land your dream offer" },
    purrText: { zh: "摇尾巴～最喜欢被摸摸头啦 ♡", en: "Tail wagging~ Love head pats ♡" },
    workingText: { zh: "柴柴正在全力推演任务汪！", en: "Shiba is working hard on your task!" },
  },
  {
    id: "cloud-bunny",
    mode: "media",
    name: { zh: "雪团垂耳", en: "Lop Bunny" },
    badge: { zh: "3D 动图", en: "3D Bunny" },
    greeting: { zh: "蹦蹦～需要 Agent 帮你梳理经历吗？", en: "Hop~ Need help organizing your story?" },
    purrText: { zh: "耳朵晃晃～暖洋洋的好开心 ♡", en: "Ears wiggling~ So cozy and happy ♡" },
    workingText: { zh: "兔兔正在飞快整理要点中…", en: "Bunny is quickly organizing your notes…" },
  },
  {
    id: "cyber-bot",
    mode: "vector",
    name: { zh: "灵动机灵", en: "Cyber Bot" },
    badge: { zh: "矢量3D", en: "Mini Bot" },
    greeting: { zh: "哔哔～你的专属 AI 职业搭档已就绪", en: "Beep~ Your AI career partner is ready" },
    purrText: { zh: "能量满格 100%！开心指数爆表 ✦", en: "Energy 100%! Happiness overloaded ✦" },
    workingText: { zh: "核心引擎高速推理中…", en: "Core engine reasoning…" },
  },
] as const;

export const AGENT_PET_ACCESSORY_CATALOG: ReadonlyArray<{
  id: AgentPetAccessory;
  name: { zh: string; en: string };
}> = [
  { id: "none", name: { zh: "无配饰", en: "None" } },
  { id: "glasses", name: { zh: "学者镜", en: "Glasses" } },
  { id: "crown", name: { zh: "小金冠", en: "Crown" } },
  { id: "bow", name: { zh: "红领结", en: "Bow" } },
  { id: "headset", name: { zh: "特工麦", en: "Headset" } },
];

interface ResolvedMediaSource {
  url: string;
  kind: "video" | "image";
  poster?: string;
}

/**
 * Dual-buffer crossfade media renderer for high-fidelity 3D video / animated WebP pet clips.
 * Supports seamless state swaps with zero white flash, reduced-motion static poster fallback,
 * and both `<video>` (MP4/WebM) and `<img>` (transparent animated WebP/GIF) assets.
 */
function PetMediaStage({
  source,
  alt,
  reducedMotion,
  state,
}: {
  source: ResolvedMediaSource;
  alt: string;
  reducedMotion: boolean;
  state: AgentPetState;
}) {
  const effectiveUrl = reducedMotion && source.kind === "image" && source.poster ? source.poster : source.url;
  const effectiveKind = reducedMotion && source.poster ? "image" : source.kind;
  const [active, setActive] = useState<{ url: string; kind: "video" | "image" }>({
    url: effectiveUrl,
    kind: effectiveKind,
  });
  const [previous, setPrevious] = useState<{ url: string; kind: "video" | "image" } | null>(null);
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (effectiveUrl === active.url && effectiveKind === active.kind) return;
    setPrevious(active);
    setActive({ url: effectiveUrl, kind: effectiveKind });
    if (fadeTimer.current) clearTimeout(fadeTimer.current);
    fadeTimer.current = setTimeout(() => setPrevious(null), 240);
  }, [effectiveUrl, effectiveKind, active]);

  useEffect(() => () => {
    if (fadeTimer.current) clearTimeout(fadeTimer.current);
  }, []);

  const renderLayer = (layer: { url: string; kind: "video" | "image" }, className: string) =>
    layer.kind === "video" ? (
      <video
        key={layer.url}
        src={layer.url}
        poster={source.poster}
        autoPlay={!reducedMotion}
        loop
        muted
        playsInline
        disablePictureInPicture
        className={className}
        aria-hidden="true"
      />
    ) : (
      <img
        key={layer.url}
        src={layer.url}
        alt={alt}
        width={72}
        height={72}
        draggable={false}
        decoding={layer.url === source.poster ? "sync" : "async"}
        className={className}
        aria-hidden="true"
      />
    );

  return (
    <div className={`agent-pet-media-stage is-state-${state}`} aria-hidden="true">
      <span className="agent-pet-ground-shadow" />
      <div className="agent-pet-media-frame">
        {previous && renderLayer(previous, "agent-pet-media-el is-exiting")}
        {renderLayer(active, "agent-pet-media-el is-active")}
      </div>
      {state === "resting" && (
        <span className="agent-pet-zzz" aria-hidden="true">
          <i>z</i>
          <b>Z</b>
        </span>
      )}
      {(state === "thinking" || state === "deep_thinking") && (
        <span className={`agent-pet-think-aura ${state === "deep_thinking" ? "is-deep" : ""}`} aria-hidden="true" />
      )}
    </div>
  );
}

/**
 * Multi-layer 3D Volumetric Vector Figurine fallback for the 5 built-in lightweight companion styles.
 */
function PetVector3DModel({
  petId,
  accessory,
  happy,
  working,
  lightX = 36,
  lightY = 24,
}: {
  petId: Exclude<AgentPetId, "pixar-corgi" | "wisdom-sheep">;
  accessory: AgentPetAccessory;
  happy: boolean;
  working: boolean;
  lightX?: number;
  lightY?: number;
}) {
  const uid = useId().replace(/:/g, "");
  const effectiveAccessory = accessory === "none" && working ? "headset" : accessory;

  const headFill =
    petId === "mochi-cat"
      ? `url(#${uid}-mochi-head)`
      : petId === "luna-cat"
        ? `url(#${uid}-luna-head)`
        : petId === "shiba-pup"
          ? `url(#${uid}-shiba-head)`
          : petId === "cloud-bunny"
            ? `url(#${uid}-bunny-head)`
            : `url(#${uid}-bot-head)`;

  return (
    <div className={`agent-pet-3d-rig is-${petId} ${happy ? "is-happy" : ""} ${working ? "is-working" : ""}`} aria-hidden="true">
      <svg width="0" height="0" className="agent-pet-defs" aria-hidden="true">
        <defs>
          <filter id={`${uid}-clay3d`} x="-20%" y="-20%" width="140%" height="145%" colorInterpolationFilters="sRGB">
            <feGaussianBlur in="SourceAlpha" stdDeviation="2.6" result="blurAlpha" />
            <feSpecularLighting
              in="blurAlpha"
              surfaceScale="4.5"
              specularConstant="0.52"
              specularExponent="22"
              lightingColor="#ffffff"
              result="specOut"
            >
              <fePointLight x={lightX} y={lightY} z="64" />
            </feSpecularLighting>
            <feComposite in="specOut" in2="SourceAlpha" operator="in" result="specMask" />
            <feComposite in="SourceGraphic" in2="specMask" operator="arithmetic" k1="0" k2="1" k3="0.65" k4="0" result="litPaint" />
            <feDropShadow in="litPaint" dx="0" dy="3.2" stdDeviation="2.4" floodColor="#0f172a" floodOpacity="0.22" />
          </filter>
          <filter id={`${uid}-soft3d`} x="-25%" y="-25%" width="150%" height="155%">
            <feDropShadow dx="0" dy="2.1" stdDeviation="1.6" floodColor="#0f172a" floodOpacity="0.18" />
          </filter>
          <radialGradient id={`${uid}-mochi-head`} cx="35%" cy="26%" r="72%" fx="32%" fy="22%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="38%" stopColor="#fffaf2" />
            <stop offset="72%" stopColor="#f5e3cc" />
            <stop offset="92%" stopColor="#dec09e" />
            <stop offset="100%" stopColor="#c7a27c" />
          </radialGradient>
          <radialGradient id={`${uid}-mochi-patch`} cx="38%" cy="28%" r="75%">
            <stop offset="0%" stopColor="#f6c391" />
            <stop offset="55%" stopColor="#e39f62" />
            <stop offset="100%" stopColor="#b87338" />
          </radialGradient>
          <radialGradient id={`${uid}-luna-head`} cx="34%" cy="24%" r="74%" fx="30%" fy="20%">
            <stop offset="0%" stopColor="#636b8c" />
            <stop offset="28%" stopColor="#3c4159" />
            <stop offset="68%" stopColor="#1e2030" />
            <stop offset="92%" stopColor="#11121c" />
            <stop offset="100%" stopColor="#2d324a" />
          </radialGradient>
          <radialGradient id={`${uid}-shiba-head`} cx="35%" cy="25%" r="74%" fx="31%" fy="21%">
            <stop offset="0%" stopColor="#ffe1a8" />
            <stop offset="36%" stopColor="#f7b257" />
            <stop offset="74%" stopColor="#df892b" />
            <stop offset="94%" stopColor="#b86614" />
            <stop offset="100%" stopColor="#9c510a" />
          </radialGradient>
          <radialGradient id={`${uid}-bunny-head`} cx="35%" cy="25%" r="74%" fx="31%" fy="21%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="45%" stopColor="#fdf8fa" />
            <stop offset="78%" stopColor="#ebe4ee" />
            <stop offset="94%" stopColor="#d1c6d8" />
            <stop offset="100%" stopColor="#bcaec7" />
          </radialGradient>
          <radialGradient id={`${uid}-bot-head`} cx="34%" cy="22%" r="76%" fx="30%" fy="18%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="40%" stopColor="#f1f5f9" />
            <stop offset="75%" stopColor="#cbd5e1" />
            <stop offset="94%" stopColor="#94a3b8" />
            <stop offset="100%" stopColor="#64748b" />
          </radialGradient>
          <radialGradient id={`${uid}-cushion`} cx="45%" cy="30%" r="68%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="55%" stopColor="#e4efe9" />
            <stop offset="88%" stopColor="#bfd4c8" />
            <stop offset="100%" stopColor="#95b3a3" />
          </radialGradient>
          <linearGradient id={`${uid}-ear-cavity`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#ff85a9" />
            <stop offset="55%" stopColor="#ffacc5" />
            <stop offset="100%" stopColor="#e06388" />
          </linearGradient>
          <radialGradient id={`${uid}-blush-grad`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ff5c8a" stopOpacity="0.78" />
            <stop offset="55%" stopColor="#ff85a9" stopOpacity="0.42" />
            <stop offset="100%" stopColor="#ff85a9" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`${uid}-muzzle-grad`} cx="42%" cy="30%" r="72%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="68%" stopColor="#fff7ef" />
            <stop offset="100%" stopColor="#dfc9b2" />
          </radialGradient>
          <radialGradient id={`${uid}-eye-sapphire`} cx="50%" cy="68%" r="65%">
            <stop offset="0%" stopColor="#60a5fa" />
            <stop offset="45%" stopColor="#2563eb" />
            <stop offset="85%" stopColor="#1e3a8a" />
            <stop offset="100%" stopColor="#0f172a" />
          </radialGradient>
          <radialGradient id={`${uid}-eye-amber`} cx="50%" cy="68%" r="65%">
            <stop offset="0%" stopColor="#fde047" />
            <stop offset="45%" stopColor="#f59e0b" />
            <stop offset="85%" stopColor="#92400e" />
            <stop offset="100%" stopColor="#271203" />
          </radialGradient>
          <radialGradient id={`${uid}-eye-espresso`} cx="50%" cy="68%" r="65%">
            <stop offset="0%" stopColor="#785540" />
            <stop offset="48%" stopColor="#3e271c" />
            <stop offset="88%" stopColor="#1c110c" />
            <stop offset="100%" stopColor="#0a0604" />
          </radialGradient>
          <radialGradient id={`${uid}-eye-ruby`} cx="50%" cy="68%" r="65%">
            <stop offset="0%" stopColor="#fb7185" />
            <stop offset="48%" stopColor="#e11d48" />
            <stop offset="88%" stopColor="#881337" />
            <stop offset="100%" stopColor="#310613" />
          </radialGradient>
          <linearGradient id={`${uid}-gold3d`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#fef08a" />
            <stop offset="45%" stopColor="#f59e0b" />
            <stop offset="78%" stopColor="#b45309" />
            <stop offset="100%" stopColor="#fde047" />
          </linearGradient>
          <radialGradient id={`${uid}-nose-pink`} cx="35%" cy="28%" r="70%">
            <stop offset="0%" stopColor="#ffb3c6" />
            <stop offset="48%" stopColor="#fb6f92" />
            <stop offset="100%" stopColor="#c9184a" />
          </radialGradient>
          <radialGradient id={`${uid}-nose-dark`} cx="35%" cy="28%" r="70%">
            <stop offset="0%" stopColor="#64534a" />
            <stop offset="50%" stopColor="#2b211c" />
            <stop offset="100%" stopColor="#120d0a" />
          </radialGradient>
        </defs>
      </svg>

      <div className="agent-pet-layer agent-pet-layer--back">
        <svg viewBox="0 0 100 100" className="agent-pet-svg">
          <ellipse cx="50" cy="88" rx="33" ry="8" fill="rgba(15, 23, 42, 0.22)" />
          <ellipse cx="50" cy="84" rx="35" ry="10.5" fill={`url(#${uid}-cushion)`} stroke="rgba(255,255,255,0.85)" strokeWidth="1.2" />
          <ellipse cx="50" cy="82.5" rx="28" ry="7" fill="rgba(255,255,255,0.45)" />
          {petId === "mochi-cat" && (
            <g className="agent-pet-tail" filter={`url(#${uid}-soft3d)`}>
              <path d="M 71 74 C 92 70, 95 45, 81 42 C 73 41, 71 54, 76 61" fill="none" stroke="#c88246" strokeWidth="11" strokeLinecap="round" />
              <path d="M 71 74 C 92 70, 95 45, 81 42 C 73 41, 71 54, 76 61" fill="none" stroke="#f3ba85" strokeWidth="7.5" strokeLinecap="round" />
              <path d="M 74 71 C 89 67, 92 48, 81 44" fill="none" stroke="#fff5eb" strokeWidth="2.4" strokeLinecap="round" opacity="0.7" />
            </g>
          )}
          {petId === "luna-cat" && (
            <g className="agent-pet-tail" filter={`url(#${uid}-soft3d)`}>
              <path d="M 71 74 C 92 68, 94 44, 80 42 C 72 41, 71 54, 76 61" fill="none" stroke="#141520" strokeWidth="10.5" strokeLinecap="round" />
              <path d="M 71 74 C 92 68, 94 44, 80 42 C 72 41, 71 54, 76 61" fill="none" stroke="#383d54" strokeWidth="6.5" strokeLinecap="round" />
              <path d="M 75 69 C 88 64, 90 48, 80 44" fill="none" stroke="#818cf8" strokeWidth="1.8" strokeLinecap="round" opacity="0.5" />
            </g>
          )}
          {petId === "shiba-pup" && (
            <g className="agent-pet-tail" filter={`url(#${uid}-soft3d)`}>
              <path d="M 71 72 C 91 67, 93 47, 79 46 C 71 45, 71 58, 78 61" fill="none" stroke="#b86614" strokeWidth="12" strokeLinecap="round" />
              <path d="M 71 72 C 91 67, 93 47, 79 46 C 71 45, 71 58, 78 61" fill="none" stroke="#f7b257" strokeWidth="8.5" strokeLinecap="round" />
              <path d="M 75 68 C 88 64, 89 51, 79 48" fill="none" stroke="#fff8eb" strokeWidth="3.2" strokeLinecap="round" opacity="0.85" />
            </g>
          )}
          {petId === "cloud-bunny" && (
            <g className="agent-pet-tail" filter={`url(#${uid}-soft3d)`}>
              <circle cx="80" cy="71" r="9.5" fill={`url(#${uid}-bunny-head)`} />
              <circle cx="77.5" cy="68.5" r="3.2" fill="#ffffff" opacity="0.9" />
            </g>
          )}
          {petId === "cyber-bot" && (
            <ellipse className="agent-pet-tail" cx="50" cy="84" rx="38" ry="11.5" fill="none" stroke="#38bdf8" strokeWidth="2.2" strokeDasharray="7 4" opacity="0.82" />
          )}
        </svg>
      </div>

      <div className="agent-pet-layer agent-pet-layer--ears">
        <svg viewBox="0 0 100 100" className="agent-pet-svg">
          {(petId === "mochi-cat" || petId === "luna-cat") && (
            <>
              <g className="agent-pet-ear agent-pet-ear--left" filter={`url(#${uid}-soft3d)`}>
                <path d="M 19 46 C 15 32, 13 18, 16 12 C 18 8, 24 9, 30 14 L 44 29 Z" fill={petId === "mochi-cat" ? `url(#${uid}-mochi-patch)` : `url(#${uid}-luna-head)`} />
                <path d="M 22 40 C 19 30, 18 20, 20 15 C 22 13, 26 15, 36 28 Z" fill={`url(#${uid}-ear-cavity)`} opacity="0.9" />
                <path d="M 21 37 Q 26 34 31 37" fill="none" stroke={petId === "mochi-cat" ? "#fff7ed" : "#475569"} strokeWidth="2.2" strokeLinecap="round" />
              </g>
              <g className="agent-pet-ear agent-pet-ear--right" filter={`url(#${uid}-soft3d)`}>
                <path d="M 81 46 C 85 32, 87 18, 84 12 C 82 8, 76 9, 70 14 L 56 29 Z" fill={petId === "mochi-cat" ? `url(#${uid}-mochi-patch)` : `url(#${uid}-luna-head)`} />
                <path d="M 78 40 C 81 30, 82 20, 80 15 C 78 13, 74 15, 64 28 Z" fill={`url(#${uid}-ear-cavity)`} opacity="0.9" />
                <path d="M 79 37 Q 74 34 69 37" fill="none" stroke={petId === "mochi-cat" ? "#fff7ed" : "#475569"} strokeWidth="2.2" strokeLinecap="round" />
              </g>
            </>
          )}
          {petId === "shiba-pup" && (
            <>
              <g className="agent-pet-ear agent-pet-ear--left" filter={`url(#${uid}-soft3d)`}>
                <path d="M 19 45 C 14 31, 14 17, 18 12 C 21 9, 27 11, 43 29 Z" fill={`url(#${uid}-shiba-head)`} />
                <path d="M 23 39 C 20 29, 19 20, 21 16 C 23 15, 29 19, 37 29 Z" fill="#fff5e4" />
              </g>
              <g className="agent-pet-ear agent-pet-ear--right" filter={`url(#${uid}-soft3d)`}>
                <path d="M 81 45 C 86 31, 86 17, 82 12 C 79 9, 73 11, 57 29 Z" fill={`url(#${uid}-shiba-head)`} />
                <path d="M 77 39 C 80 29, 81 20, 79 16 C 77 15, 71 19, 63 29 Z" fill="#fff5e4" />
              </g>
            </>
          )}
          {petId === "cloud-bunny" && (
            <>
              <g className="agent-pet-ear agent-pet-ear--left" filter={`url(#${uid}-soft3d)`}>
                <ellipse cx="27" cy="23" rx="9.5" ry="20" transform="rotate(-15 27 23)" fill={`url(#${uid}-bunny-head)`} />
                <ellipse cx="27" cy="24" rx="5" ry="14" transform="rotate(-15 27 24)" fill={`url(#${uid}-ear-cavity)`} opacity="0.82" />
              </g>
              <g className="agent-pet-ear agent-pet-ear--right" filter={`url(#${uid}-soft3d)`}>
                <ellipse cx="73" cy="23" rx="9.5" ry="20" transform="rotate(15 73 23)" fill={`url(#${uid}-bunny-head)`} />
                <ellipse cx="73" cy="24" rx="5" ry="14" transform="rotate(15 73 24)" fill={`url(#${uid}-ear-cavity)`} opacity="0.82" />
              </g>
            </>
          )}
          {petId === "cyber-bot" && (
            <g className="agent-pet-ear" filter={`url(#${uid}-soft3d)`}>
              <line x1="50" y1="26" x2="50" y2="10" stroke="#64748b" strokeWidth="4" strokeLinecap="round" />
              <circle cx="50" cy="9" r="5.5" fill="#0ea5e9" />
              <circle cx="48.2" cy="7.3" r="2.1" fill="#ffffff" />
              <rect x="11" y="43" width="8" height="20" rx="4" fill="#0284c7" stroke="#bae6fd" strokeWidth="1" />
              <rect x="81" y="43" width="8" height="20" rx="4" fill="#0284c7" stroke="#bae6fd" strokeWidth="1" />
            </g>
          )}
        </svg>
      </div>

      <div className="agent-pet-layer agent-pet-layer--head">
        <svg viewBox="0 0 100 100" className="agent-pet-svg">
          <path d="M 27 72 C 25 81, 33 87, 50 87 C 67 87, 75 81, 73 72 Z" fill={headFill} filter={`url(#${uid}-soft3d)`} />
          <ellipse cx="50" cy="77" rx="21" ry="6" fill="rgba(15, 23, 42, 0.16)" />
          <g filter={`url(#${uid}-clay3d)`}>
            {petId !== "cyber-bot" ? (
              <path d="M 50 22 C 74 22, 85 37, 85 57 C 85 75, 72 83, 50 83 C 28 83, 15 75, 15 57 C 15 37, 26 22, 50 22 Z" fill={headFill} />
            ) : (
              <rect x="17" y="24" width="66" height="58" rx="25" fill={headFill} />
            )}
            {petId === "mochi-cat" && (
              <>
                <path d="M 17 49 C 19 31, 32 22, 45 24 C 41 37, 30 47, 17 49 Z" fill={`url(#${uid}-mochi-patch)`} />
                <path d="M 83 49 C 81 31, 68 22, 55 24 C 59 37, 70 47, 83 49 Z" fill={`url(#${uid}-mochi-patch)`} />
                <path d="M 50 24 L 50 33 M 44.5 25.5 L 46 32 M 55.5 25.5 L 54 32" stroke="#c77d3e" strokeWidth="2.4" strokeLinecap="round" opacity="0.72" />
              </>
            )}
            {petId === "luna-cat" && (
              <path d="M 50 28 L 52 32.5 L 56.5 33.2 L 53.1 36.2 L 54 40.6 L 50 38.3 L 46 40.6 L 46.9 36.2 L 43.5 33.2 L 48 32.5 Z" fill={`url(#${uid}-gold3d)`} />
            )}
            {petId === "shiba-pup" && (
              <>
                <path d="M 50 51 C 62 51, 69 44, 77 52 C 83 58, 82 72, 74 78 C 67 82, 59 83, 50 83 C 41 83, 33 82, 26 78 C 18 72, 17 58, 23 52 C 31 44, 38 51, 50 51 Z" fill={`url(#${uid}-muzzle-grad)`} />
                <ellipse cx="37" cy="40" rx="4.6" ry="2.8" transform="rotate(-12 37 40)" fill="#fffaf0" />
                <ellipse cx="63" cy="40" rx="4.6" ry="2.8" transform="rotate(12 63 40)" fill="#fffaf0" />
              </>
            )}
            {petId === "cyber-bot" && (
              <>
                <rect x="23" y="35" width="54" height="35" rx="15" fill="#0f172a" stroke="#475569" strokeWidth="2.2" />
                <path d="M 28 39 C 38 37, 52 37, 64 39" fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="2.4" strokeLinecap="round" />
              </>
            )}
          </g>
          <ellipse cx={36 + (lightX - 36) * 0.4} cy={31 + (lightY - 24) * 0.35} rx="14" ry="6.5" transform="rotate(-18 36 31)" fill="rgba(255, 255, 255, 0.38)" style={{ pointerEvents: "none" }} />
        </svg>
      </div>

      <div className="agent-pet-layer agent-pet-layer--cheeks">
        <svg viewBox="0 0 100 100" className="agent-pet-svg">
          {petId !== "cyber-bot" && (
            <>
              <ellipse cx="24.5" cy="61.5" rx="9.5" ry="6.2" fill={`url(#${uid}-blush-grad)`} opacity={happy ? "1" : "0.78"} />
              <ellipse cx="75.5" cy="61.5" rx="9.5" ry="6.2" fill={`url(#${uid}-blush-grad)`} opacity={happy ? "1" : "0.78"} />
              <circle cx="22.5" cy="60.5" r="1.3" fill="rgba(255,255,255,0.65)" />
              <circle cx="77.5" cy="60.5" r="1.3" fill="rgba(255,255,255,0.65)" />
              <g filter={`url(#${uid}-soft3d)`}>
                <ellipse cx="44.2" cy="63.2" rx="8.2" ry="6.4" fill={petId === "luna-cat" ? "#30344a" : `url(#${uid}-muzzle-grad)`} />
                <ellipse cx="55.8" cy="63.2" rx="8.2" ry="6.4" fill={petId === "luna-cat" ? "#30344a" : `url(#${uid}-muzzle-grad)`} />
              </g>
            </>
          )}
        </svg>
      </div>

      <div className="agent-pet-layer agent-pet-layer--eyes">
        <svg viewBox="0 0 100 100" className="agent-pet-svg">
          {petId === "cyber-bot" ? (
            happy ? (
              <>
                <path d="M 32 53 Q 38 45 44 53" fill="none" stroke="#38bdf8" strokeWidth="3.5" strokeLinecap="round" />
                <path d="M 56 53 Q 62 45 68 53" fill="none" stroke="#38bdf8" strokeWidth="3.5" strokeLinecap="round" />
              </>
            ) : (
              <g className="agent-pet-pupils">
                <ellipse cx="38" cy="52" rx="5.8" ry="6.8" fill="#0ea5e9" />
                <ellipse cx="38" cy="52.5" rx="4.2" ry="5" fill="#38bdf8" />
                <circle cx="36.2" cy="49.5" r="2.1" fill="#ffffff" />
                <ellipse cx="62" cy="52" rx="5.8" ry="6.8" fill="#0ea5e9" />
                <ellipse cx="62" cy="52.5" rx="4.2" ry="5" fill="#38bdf8" />
                <circle cx="60.2" cy="49.5" r="2.1" fill="#ffffff" />
              </g>
            )
          ) : happy ? (
            <>
              <path d="M 28.5 54.5 Q 35 44.5 41.5 54.5" fill="none" stroke={petId === "luna-cat" ? "#fde047" : "#2b1e19"} strokeWidth="3.4" strokeLinecap="round" />
              <path d="M 58.5 54.5 Q 65 44.5 71.5 54.5" fill="none" stroke={petId === "luna-cat" ? "#fde047" : "#2b1e19"} strokeWidth="3.4" strokeLinecap="round" />
            </>
          ) : (
            <g className="agent-pet-pupils">
              <ellipse cx="34.5" cy="52.8" rx="8" ry="8.8" fill="rgba(15, 23, 42, 0.28)" />
              <ellipse cx="65.5" cy="52.8" rx="8" ry="8.8" fill="rgba(15, 23, 42, 0.28)" />
              <ellipse cx="34.5" cy="52.5" rx="7.3" ry="8.1" fill={petId === "mochi-cat" ? `url(#${uid}-eye-sapphire)` : petId === "luna-cat" ? `url(#${uid}-eye-amber)` : petId === "cloud-bunny" ? `url(#${uid}-eye-ruby)` : `url(#${uid}-eye-espresso)`} />
              <ellipse cx="34.5" cy="52.5" rx="4.3" ry="5.2" fill="#09080a" />
              <path d="M 30 56.5 Q 34.5 59.5 39 56.5" fill="none" stroke="rgba(255,255,255,0.45)" strokeWidth="1.5" strokeLinecap="round" />
              <ellipse cx="31.8" cy="49.2" rx="2.6" ry="2.1" transform="rotate(-24 31.8 49.2)" fill="#ffffff" />
              <circle cx="37.2" cy="55.4" r="1.25" fill="#ffffff" opacity="0.9" />
              <ellipse cx="65.5" cy="52.5" rx="7.3" ry="8.1" fill={petId === "mochi-cat" ? `url(#${uid}-eye-sapphire)` : petId === "luna-cat" ? `url(#${uid}-eye-amber)` : petId === "cloud-bunny" ? `url(#${uid}-eye-ruby)` : `url(#${uid}-eye-espresso)`} />
              <ellipse cx="65.5" cy="52.5" rx="4.3" ry="5.2" fill="#09080a" />
              <path d="M 61 56.5 Q 65.5 59.5 70 56.5" fill="none" stroke="rgba(255,255,255,0.45)" strokeWidth="1.5" strokeLinecap="round" />
              <ellipse cx="62.8" cy="49.2" rx="2.6" ry="2.1" transform="rotate(-24 62.8 49.2)" fill="#ffffff" />
              <circle cx="68.2" cy="55.4" r="1.25" fill="#ffffff" opacity="0.9" />
              <path d="M 26.8 49.5 Q 34.5 42.5 42 49.5" fill="none" stroke={petId === "luna-cat" ? "#090a10" : "#3b2820"} strokeWidth="1.7" strokeLinecap="round" />
              <path d="M 58 49.5 Q 65.5 42.5 73.2 49.5" fill="none" stroke={petId === "luna-cat" ? "#090a10" : "#3b2820"} strokeWidth="1.7" strokeLinecap="round" />
            </g>
          )}
        </svg>
      </div>

      <div className="agent-pet-layer agent-pet-layer--muzzle">
        <svg viewBox="0 0 100 100" className="agent-pet-svg">
          {petId !== "cyber-bot" && (
            <>
              {happy && <path d="M 46.2 64.5 Q 50 72.5 53.8 64.5 Z" fill={`url(#${uid}-nose-pink)`} stroke="#9f1239" strokeWidth="0.9" />}
              <path d="M 43.5 64.2 Q 46.8 67.6 50 63.8 Q 53.2 67.6 56.5 64.2" fill="none" stroke={petId === "luna-cat" ? "#f1f5f9" : "#3b2820"} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              <g filter={`url(#${uid}-soft3d)`}>
                <path d="M 46.2 58.2 C 46.2 56.6, 53.8 56.6, 53.8 58.2 C 53.8 60.4, 51.6 62.4, 50 62.4 C 48.4 62.4, 46.2 60.4, 46.2 58.2 Z" fill={petId === "shiba-pup" ? `url(#${uid}-nose-dark)` : `url(#${uid}-nose-pink)`} />
                <ellipse cx="48.8" cy="57.9" rx="1.5" ry="0.75" fill="rgba(255,255,255,0.85)" />
              </g>
              {(petId === "mochi-cat" || petId === "luna-cat") && (
                <g stroke={petId === "luna-cat" ? "rgba(255,255,255,0.68)" : "rgba(92,70,56,0.52)"} strokeWidth="1.5" strokeLinecap="round" fill="none">
                  <path d="M 21 59 Q 14 57 8 58" />
                  <path d="M 21 63 Q 14 63 7 64.5" />
                  <path d="M 79 59 Q 86 57 92 58" />
                  <path d="M 79 63 Q 86 63 93 64.5" />
                </g>
              )}
            </>
          )}
          {effectiveAccessory === "glasses" && (
            <g className="agent-pet-accessory" filter={`url(#${uid}-soft3d)`}>
              <circle cx="34.5" cy="52.5" r="11" fill="rgba(255,255,255,0.16)" stroke={`url(#${uid}-gold3d)`} strokeWidth="2.6" />
              <circle cx="65.5" cy="52.5" r="11" fill="rgba(255,255,255,0.16)" stroke={`url(#${uid}-gold3d)`} strokeWidth="2.6" />
              <path d="M 28 46 L 33 44 M 59 46 L 64 44" stroke="rgba(255,255,255,0.7)" strokeWidth="1.8" strokeLinecap="round" />
              <path d="M 45.5 52.5 Q 50 49.5 54.5 52.5" fill="none" stroke={`url(#${uid}-gold3d)`} strokeWidth="2.6" />
            </g>
          )}
          {effectiveAccessory === "crown" && (
            <g className="agent-pet-accessory" filter={`url(#${uid}-soft3d)`}>
              <path d="M 35 25 L 37.5 11.5 L 44.5 18.5 L 50 8.5 L 55.5 18.5 L 62.5 11.5 L 65 25 C 56 27, 44 27, 35 25 Z" fill={`url(#${uid}-gold3d)`} stroke="#b45309" strokeWidth="1.4" strokeLinejoin="round" />
              <circle cx="37.5" cy="10.5" r="1.8" fill="#fef08a" />
              <circle cx="50" cy="7.5" r="2.2" fill="#fef08a" />
              <circle cx="62.5" cy="10.5" r="1.8" fill="#fef08a" />
              <circle cx="50" cy="20.5" r="2.5" fill="#e11d48" stroke="#fef08a" strokeWidth="0.9" />
              <circle cx="49.3" cy="19.8" r="0.8" fill="#ffffff" />
            </g>
          )}
          {effectiveAccessory === "bow" && (
            <g className="agent-pet-accessory" filter={`url(#${uid}-soft3d)`}>
              <path d="M 37 76 C 34 73, 34 87, 37 84 L 50 80 Z" fill="#e11d48" />
              <path d="M 38 75 C 42 74, 47 77, 50 80 C 46 82, 41 84, 38 83 Z" fill="#fb7185" />
              <path d="M 63 76 C 66 73, 66 87, 63 84 L 50 80 Z" fill="#e11d48" />
              <path d="M 62 75 C 58 74, 53 77, 50 80 C 54 82, 59 84, 62 83 Z" fill="#fb7185" />
              <circle cx="50" cy="80.5" r="4.2" fill={`url(#${uid}-gold3d)`} stroke="#b45309" strokeWidth="1" />
              <circle cx="48.8" cy="79.2" r="1.2" fill="#ffffff" />
            </g>
          )}
          {effectiveAccessory === "headset" && (
            <g className="agent-pet-accessory" filter={`url(#${uid}-soft3d)`}>
              <path d="M 15 53 C 15 28, 85 28, 85 53" fill="none" stroke="#06b6d4" strokeWidth="3.4" strokeLinecap="round" />
              <rect x="10.5" y="46" width="8" height="16" rx="4" fill="#0891b2" stroke="#a5f3fc" strokeWidth="1.2" />
              <rect x="81.5" y="46" width="8" height="16" rx="4" fill="#0891b2" stroke="#a5f3fc" strokeWidth="1.2" />
              <path d="M 84 60 Q 77 70 61 69" fill="none" stroke="#22d3ee" strokeWidth="2.4" strokeLinecap="round" />
              <circle cx="60" cy="69" r="3" fill="#22d3ee" />
              <circle cx="59.2" cy="68.2" r="1" fill="#ffffff" />
            </g>
          )}
        </svg>
      </div>

      <div className="agent-pet-layer agent-pet-layer--paws">
        <svg viewBox="0 0 100 100" className="agent-pet-svg">
          <g className="agent-pet-paw agent-pet-paw--left" filter={`url(#${uid}-soft3d)`}>
            <ellipse cx="32" cy="81.5" rx="9.5" ry="6.8" fill={petId === "luna-cat" ? `url(#${uid}-luna-head)` : petId === "cyber-bot" ? `url(#${uid}-bot-head)` : `url(#${uid}-muzzle-grad)`} />
            {petId !== "cyber-bot" && (
              <>
                <ellipse cx="32" cy="82.8" rx="3.4" ry="2.2" fill={`url(#${uid}-nose-pink)`} opacity="0.88" />
                <circle cx="28.2" cy="79.2" r="1.4" fill={`url(#${uid}-nose-pink)`} opacity="0.85" />
                <circle cx="32" cy="78.3" r="1.5" fill={`url(#${uid}-nose-pink)`} opacity="0.85" />
                <circle cx="35.8" cy="79.2" r="1.4" fill={`url(#${uid}-nose-pink)`} opacity="0.85" />
              </>
            )}
          </g>
          <g className="agent-pet-paw agent-pet-paw--right" filter={`url(#${uid}-soft3d)`}>
            <ellipse cx="68" cy="81.5" rx="9.5" ry="6.8" fill={petId === "luna-cat" ? `url(#${uid}-luna-head)` : petId === "cyber-bot" ? `url(#${uid}-bot-head)` : `url(#${uid}-muzzle-grad)`} />
            {petId !== "cyber-bot" && (
              <>
                <ellipse cx="68" cy="82.8" rx="3.4" ry="2.2" fill={`url(#${uid}-nose-pink)`} opacity="0.88" />
                <circle cx="64.2" cy="79.2" r="1.4" fill={`url(#${uid}-nose-pink)`} opacity="0.85" />
                <circle cx="68" cy="78.3" r="1.5" fill={`url(#${uid}-nose-pink)`} opacity="0.85" />
                <circle cx="71.8" cy="79.2" r="1.4" fill={`url(#${uid}-nose-pink)`} opacity="0.85" />
              </>
            )}
          </g>
        </svg>
      </div>
    </div>
  );
}

export interface AgentPetLauncherProps {
  open: boolean;
  running: number;
  deepThinking?: boolean;
  hasError?: boolean;
  completedCount?: number;
  snapshotReady?: boolean;
  agentIdentity?: PetAgentIdentity;
  progress?: AgentCompanionTelemetry;
  phoneNotice?: PhoneCollectionNotice | null;
  followAgentAvailable?: boolean;
  hideInline?: boolean;
  /** Undefined outside Atlas, null while its toolbar mounts or changes layout. */
  atlasSlot?: HTMLSpanElement | null;
  llmConfig?: LlmConfig;
  onOpenAiConfig?: () => void;
  controlsId: string;
  onOpen: () => void;
}

export const AgentPetLauncher = forwardRef<HTMLButtonElement, AgentPetLauncherProps>(
  function AgentPetLauncher(
    { open, running, deepThinking = false, hasError = false, completedCount = 0, snapshotReady = true,
      agentIdentity, progress, phoneNotice, followAgentAvailable = false, hideInline = false, atlasSlot, llmConfig, onOpenAiConfig, controlsId, onOpen },
    ref,
  ) {
    const {
      t,
      locale,
      agentPetId = "pixar-corgi",
      agentPetAccessory = "none",
      agentPetDisplay = "follow-agent",
      agentCompanionSurface = canUseDesktopAgentCompanion() ? "desktop" : "window",
      agentCompanionShowName = true,
      agentCompanionMotion = true,
      agentCompanionSpeedTheme = "vehicle",
      agentCompanionIdleHide = false,
      setDesktopPreferences,
    } = useUiPreferences();
    const reducedMotion = useReducedMotion();
    const dockRef = useRef<HTMLDivElement>(null);
    const modelPickerRef = useRef<HTMLDivElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const [contextAnchor, setContextAnchor] = useState<{ x: number; y: number } | null>(null);
    const [wardrobeOpen, setWardrobeOpen] = useState(false);
    const [hovered, setHovered] = useState(false);
    const [idleAnimationAwake, setIdleAnimationAwake] = useState(false);
    const [blinking, setBlinking] = useState(false);
    const [isResting, setIsResting] = useState(false);
    const [autoHeadTurn, setAutoHeadTurn] = useState(false);
    const [transientState, setTransientState] = useState<AgentPetState | null>(null);
    const [studioPreviewState, setStudioPreviewState] = useState<AgentPetState | null>(null);
    const [customMedia, setCustomMedia] = useState<Partial<Record<AgentPetState, PetCustomMediaItem>>>({});
    const [studioFeedback, setStudioFeedback] = useState<string | null>(null);
    const [copiedKind, setCopiedKind] = useState<"image" | "video" | null>(null);

    const strokeScore = useRef(0);
    const lastPointerX = useRef<number | null>(null);
    const transientTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const restTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const prevCompletedRef = useRef(completedCount);
    const snapshotSeededRef = useRef(snapshotReady);
    const customMediaRef = useRef(customMedia);
    customMediaRef.current = customMedia;

    const currentPet = AGENT_PET_CATALOG.find(item => item.id === agentPetId) ?? AGENT_PET_CATALOG[0]!;
    const display = followAgentAvailable ? agentPetDisplay : "classic";
    const matchedCharacter = resolveAgentPetCharacter(agentIdentity ?? {});
    const character = display === "follow-agent" ? matchedCharacter : display === "classic" ? undefined : display;
    const gestureHintId = useId();
    const characterName = character && getAgentPetCharacter(character).name[locale];
    const effortForm = character === agentIdentity?.family ? agentIdentity?.effortForm : undefined;
    const roleModel = usePetRoleModel(character);
    const roles = useMemo(() => [
      { id: "follow-agent", label: t("自动跟随 Agent", "Follow Agent automatically") },
      ...AGENT_PET_CHARACTERS.map(item => ({ id: item.id, label: item.name[locale] })),
    ], [locale, t]);
    const modelAsset = roleModel.asset;
    const modelName = character && character === agentIdentity?.family ? agentIdentity.provider : characterName ?? "BetterMe Agent";
    const builtInPack = character ? undefined : BUILTIN_PET_MEDIA_PACKS[currentPet.id];

    const triggerTransientState = useCallback((state: AgentPetState, durationMs = 2600) => {
      setIsResting(false);
      setTransientState(state);
      if (transientTimer.current) clearTimeout(transientTimer.current);
      transientTimer.current = setTimeout(() => setTransientState(null), durationMs);
    }, []);

    const showFeedback = useCallback((text: string) => {
      setStudioFeedback(text);
      if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
      feedbackTimer.current = setTimeout(() => setStudioFeedback(null), 2600);
    }, []);

    // Load user-imported custom MP4/WebM/WebP/GIF clips from IndexedDB for current pet
    useEffect(() => {
      if (character) return;
      let cancelled = false;
      void loadCustomPetMedia(currentPet.id).then((loaded) => {
        if (cancelled) {
          revokeCustomMediaUrls(loaded);
          return;
        }
        setCustomMedia((prev) => {
          revokeCustomMediaUrls(prev);
          return loaded;
        });
      });
      return () => {
        cancelled = true;
      };
    }, [currentPet.id, character]);

    useEffect(() => () => {
      revokeCustomMediaUrls(customMediaRef.current);
      if (transientTimer.current) clearTimeout(transientTimer.current);
      if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      if (restTimer.current) clearTimeout(restTimer.current);
    }, []);

    const warmedPacksRef = useRef<Set<string>>(new Set());

    // Lazily warm non-idle mood WebPs only after user hovers/interacts with the pet dock,
    // using Image() so requests share the exact <img> cache partition with zero cold-boot network overhead.
    useEffect(() => {
      if ((!hovered && !wardrobeOpen) || !builtInPack || typeof Image === "undefined") return;
      if (warmedPacksRef.current.has(currentPet.id)) return;
      warmedPacksRef.current.add(currentPet.id);
      const timer = setTimeout(() => {
        for (const state of AGENT_PET_STATES) {
          if (state === "idle") continue;
          const img = new Image();
          img.decoding = "async";
          img.src = builtInPack.states[state];
        }
      }, 120);
      return () => clearTimeout(timer);
    }, [hovered, wardrobeOpen, builtInPack, currentPet.id]);

    // Close studio when Agent sidebar opens
    useEffect(() => {
      if (open) {
        setWardrobeOpen(false);
        setStudioPreviewState(null);
      }
    }, [open]);

    // Celebrate briefly when an Agent task finishes (ignore initial snapshot hydration of historical completed tasks)
    useEffect(() => {
      if (!snapshotReady) {
        prevCompletedRef.current = completedCount;
        return;
      }
      if (!snapshotSeededRef.current) {
        snapshotSeededRef.current = true;
        prevCompletedRef.current = completedCount;
        return;
      }
      if (completedCount > prevCompletedRef.current) {
        triggerTransientState("happy", 3200);
      }
      prevCompletedRef.current = completedCount;
    }, [completedCount, snapshotReady, triggerTransientState]);

    useEffect(() => {
      if ((hovered || wardrobeOpen) && !idleAnimationAwake) {
        setIdleAnimationAwake(true);
      }
    }, [hovered, wardrobeOpen, idleAnimationAwake]);

    // Resolve live state machine
    const autoState: AgentPetState = deepThinking && running > 0
      ? "deep_thinking"
      : running > 0
        ? "thinking"
        : hasError
          ? "tired"
          : isResting
            ? "resting"
            : autoHeadTurn
              ? "head_turn"
              : "idle";

    const effectiveState: AgentPetState = wardrobeOpen && studioPreviewState
      ? studioPreviewState
      : transientState ?? autoState;

    const studioSelectedState: AgentPetState = studioPreviewState ?? effectiveState;

    // Increment playback token on state/pet changes so animated WebPs always start cleanly at Frame 0
    const [playToken, setPlayToken] = useState(0);
    const prevPlayKeyRef = useRef(`${currentPet.id}:${effectiveState}`);
    useEffect(() => {
      const nextKey = `${currentPet.id}:${effectiveState}`;
      if (nextKey !== prevPlayKeyRef.current) {
        const prev = prevPlayKeyRef.current;
        prevPlayKeyRef.current = nextKey;
        const isReturnToIdle =
          prev === `${currentPet.id}:head_turn` && effectiveState === "idle";
        if (!isReturnToIdle) {
          setPlayToken((n) => n + 1);
        }
      }
    }, [currentPet.id, effectiveState]);

    // Resolve media source: custom clip for active state > built-in 3D media pack > vector fallback
    const activeCustomClip = character ? undefined : customMedia[effectiveState];
    const resolvedMedia: ResolvedMediaSource | null = activeCustomClip
      ? {
          url: activeCustomClip.url,
          kind: activeCustomClip.kind,
          poster: builtInPack?.poster,
        }
      : builtInPack
        ? {
            url: effectiveState === "idle" && !idleAnimationAwake && builtInPack.poster
              ? builtInPack.poster
              : playToken > 0 && effectiveState !== "idle"
                ? `${builtInPack.states[effectiveState]}?p=${playToken}`
                : builtInPack.states[effectiveState],
            kind: "image",
            poster: builtInPack.poster,
          }
        : null;

    const isMediaMode = Boolean(resolvedMedia || character);
    const isMediaModeRef = useRef(isMediaMode);
    isMediaModeRef.current = isMediaMode;

    // Close studio popover on outside click or Escape
    useEffect(() => {
      if (!wardrobeOpen) return;
      const onDown = (event: globalThis.MouseEvent) => {
        if (dockRef.current && !dockRef.current.contains(event.target as Node)) {
          setWardrobeOpen(false);
          setStudioPreviewState(null);
        }
      };
      const onKey = (event: globalThis.KeyboardEvent) => {
        const nestedPickerOpen = modelPickerRef.current?.querySelector("[aria-expanded='true'][aria-controls]");
        if (event.key === "Escape" && !nestedPickerOpen) {
          event.stopPropagation();
          setWardrobeOpen(false);
          setStudioPreviewState(null);
        }
      };
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey);
      return () => {
        document.removeEventListener("mousedown", onDown);
        document.removeEventListener("keydown", onKey);
      };
    }, [wardrobeOpen]);
    const isHappyOrCelebrate = effectiveState === "happy" || effectiveState === "high_five";
    const isWorkingState = effectiveState === "thinking" || effectiveState === "deep_thinking";
    const phase = phoneNotice?.tone ?? agentIdentity?.phase;
    const characterState = phase === "attention" || (!agentIdentity && effectiveState === "tired")
      ? "attention"
      : phase === "running" || (!agentIdentity && isWorkingState)
        ? "working"
        : isHappyOrCelebrate ? "happy" : "idle";

    const [characterResting, setCharacterResting] = useState(false);
    const [characterWaking, setCharacterWaking] = useState(false);
    const [characterCelebrating, setCharacterCelebrating] = useState(false);
    const [idleHidden, setIdleHidden] = useState(false);
    const prevCharacterRef = useRef(character);
    const prevPhaseRef = useRef<"idle" | "running" | "attention">("idle");
    const wakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const cheerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const progressStageRef = useRef(progress?.stage);
    progressStageRef.current = progress?.stage;
    const characterRestingRef = useRef(characterResting);
    characterRestingRef.current = characterResting;
    const idleHiddenRef = useRef(idleHidden);
    idleHiddenRef.current = idleHidden;

    const artwork = character ? resolveAgentPetArtwork(character) : undefined;
    const artPack = artwork?.pack ?? null;
    const portrait = artwork?.portrait;
    const stateName = character && (agentIdentity?.provider ?? characterName);
    const model = agentIdentity?.model;
    const motion = agentCompanionMotion && !reducedMotion;
    const nativePhase = phase === "running" || phase === "attention" ? phase : "idle";
    const telemetry = useAgentPetTelemetry(Boolean(character) && agentCompanionSurface !== "hidden"
      && (!hideInline || canUseDesktopAgentCompanion()), agentIdentity, progress,
      agentCompanionSurface === "desktop" && canUseDesktopAgentCompanion(), agentCompanionSpeedTheme);

    // Clear pose lifecycle timers on unmount
    useEffect(() => () => {
      if (wakeTimerRef.current) clearTimeout(wakeTimerRef.current);
      if (cheerTimerRef.current) clearTimeout(cheerTimerRef.current);
    }, []);

    // 11-pose lifecycle transitions for AI characters: greet on wake, cheer on finish, sleepy after 90s idle.
    // Intentionally scoped to [character, nativePhase] so mid-run progress.stage changes never cancel wake/cheer timers.
    useEffect(() => {
      if (!character) {
        prevCharacterRef.current = undefined;
        prevPhaseRef.current = "idle";
        setCharacterWaking(false);
        setCharacterCelebrating(false);
        if (wakeTimerRef.current) { clearTimeout(wakeTimerRef.current); wakeTimerRef.current = null; }
        if (cheerTimerRef.current) { clearTimeout(cheerTimerRef.current); cheerTimerRef.current = null; }
        return;
      }
      if (prevCharacterRef.current !== character) {
        prevCharacterRef.current = character;
        prevPhaseRef.current = nativePhase;
        setCharacterResting(false);
        setCharacterWaking(false);
        setCharacterCelebrating(false);
        if (wakeTimerRef.current) { clearTimeout(wakeTimerRef.current); wakeTimerRef.current = null; }
        if (cheerTimerRef.current) { clearTimeout(cheerTimerRef.current); cheerTimerRef.current = null; }
        return;
      }
      const prev = prevPhaseRef.current;
      prevPhaseRef.current = nativePhase;
      if (nativePhase === "running") {
        const shouldGreetOnWake =
          characterRestingRef.current || idleHiddenRef.current || progressStageRef.current === "starting";
        setCharacterResting(false);
        setCharacterCelebrating(false);
        if (cheerTimerRef.current) { clearTimeout(cheerTimerRef.current); cheerTimerRef.current = null; }
        if (prev === "idle" && shouldGreetOnWake) {
          setCharacterWaking(true);
          if (wakeTimerRef.current) clearTimeout(wakeTimerRef.current);
          wakeTimerRef.current = setTimeout(() => {
            wakeTimerRef.current = null;
            setCharacterWaking(false);
          }, 1_600);
        }
      } else if (nativePhase === "idle" && prev === "running" && progressStageRef.current !== "stopped") {
        setCharacterWaking(false);
        if (wakeTimerRef.current) { clearTimeout(wakeTimerRef.current); wakeTimerRef.current = null; }
        setCharacterCelebrating(true);
        if (cheerTimerRef.current) clearTimeout(cheerTimerRef.current);
        cheerTimerRef.current = setTimeout(() => {
          cheerTimerRef.current = null;
          setCharacterCelebrating(false);
        }, 2_400);
      } else {
        setCharacterWaking(false);
        setCharacterCelebrating(false);
        if (wakeTimerRef.current) { clearTimeout(wakeTimerRef.current); wakeTimerRef.current = null; }
        if (cheerTimerRef.current) { clearTimeout(cheerTimerRef.current); cheerTimerRef.current = null; }
      }
    }, [character, nativePhase]);

    // Once live tokens start streaming, transition smoothly from greet directly into speed-driven poses
    useEffect(() => {
      if (characterWaking && telemetry.rateKind === "live" && (telemetry.tokenRate ?? 0) > 0) {
        if (wakeTimerRef.current) { clearTimeout(wakeTimerRef.current); wakeTimerRef.current = null; }
        setCharacterWaking(false);
      }
    }, [characterWaking, telemetry.rateKind, telemetry.tokenRate]);

    useEffect(() => {
      if (!character || nativePhase !== "idle" || hovered || wardrobeOpen || open || Boolean(phoneNotice)) {
        setCharacterResting(false);
        return;
      }
      const timer = setTimeout(() => setCharacterResting(true), 90_000);
      return () => clearTimeout(timer);
    }, [character, nativePhase, hovered, wardrobeOpen, open, phoneNotice]);

    // Wake from idle auto-hide immediately when switching models or character roles
    useEffect(() => {
      setIdleHidden(false);
    }, [agentIdentity?.label, display]);

    // Optional idle auto-hide (60s idle fade-out, instant wake on activity — Agent Speed v1.9.0)
    useEffect(() => {
      if (!character || !agentCompanionIdleHide || nativePhase !== "idle" || hovered || wardrobeOpen || contextAnchor || open || Boolean(phoneNotice)) {
        setIdleHidden(false);
        return;
      }
      const timer = setTimeout(() => setIdleHidden(true), 60_000);
      return () => clearTimeout(timer);
    }, [character, agentCompanionIdleHide, nativePhase, hovered, wardrobeOpen, contextAnchor, open, phoneNotice]);

    const pose = resolveCompanionPose({
      stage: progress?.stage,
      phase: nativePhase,
      tokenRate: telemetry.rateKind === "live" ? telemetry.tokenRate : undefined,
      isResting: characterResting,
      wakingUp: characterWaking,
      celebrating: nativePhase === "idle" && (characterCelebrating || isHappyOrCelebrate),
    });
    const showTelemetry = Boolean(character && followAgentAvailable);
    const [desktopRequested, setDesktopRequested] = useState(false);
    const inAtlas = atlasSlot !== undefined;
    useEffect(() => { if (!inAtlas) setDesktopRequested(false); }, [inAtlas]);
    const toolbarDocked = inAtlas && !(desktopRequested && agentCompanionSurface === "desktop");
    const desktopVisible = useSyncExternalStore(subscribeDesktopVisibility, () => !document.hidden, () => true);
    const dockNativeWindow = toolbarDocked && desktopVisible;
    const companionState = useMemo<AgentCompanionSnapshot | null>(() => {
      if (!stateName) return null;
      const notice = phoneNotice && {
        sessionId: phoneNotice.sessionId, label: phoneNotice.label, detail: phoneNotice.detail, tone: phoneNotice.tone,
      };
      return { pack: artPack, ...(portrait ? { portrait } : {}), pose, name: stateName, model, phase: nativePhase, effort: effortForm, locale,
        ...(notice ? { phoneNotice: notice } : {}),
        ...(dockNativeWindow ? { toolbarDocked: true } : {}),
        telemetry: showTelemetry ? telemetry : undefined,
        motion, showName: agentCompanionShowName, speedTheme: agentCompanionSpeedTheme, idleHide: agentCompanionIdleHide,
        role: display, roles, surface: agentCompanionSurface };
    }, [artPack, portrait, pose, stateName, model, nativePhase, effortForm, locale, motion, phoneNotice, telemetry, showTelemetry, agentCompanionShowName, agentCompanionSpeedTheme, agentCompanionIdleHide, display, roles, agentCompanionSurface, dockNativeWindow]);
    const desktopCompanionVisible = useAgentCompanionWindow(companionState, runCompanionCommand);
    const showsInline = wardrobeOpen || (!toolbarDocked && agentCompanionSurface !== "hidden" && !desktopCompanionVisible
      && (Boolean(phoneNotice) || (!hideInline && (!open || Boolean(character)))));
    const placement = usePetFloatPlacement(dockRef, Boolean(character) && showsInline, showTelemetry, open);
    const detailArtwork = placement.zoom > AGENT_CHARACTER_DETAIL_ZOOM_THRESHOLD;

    // Periodic idle head-turn (Ping-Pong) + natural blink for vector fallback
    useEffect(() => {
      if (!showsInline || open || reducedMotion || character) return;
      let blinkTimeout: ReturnType<typeof setTimeout>;
      const blinkInterval = setInterval(() => {
        if (isMediaModeRef.current || (typeof document !== "undefined" && document.hidden)) return;
        setBlinking(true);
        blinkTimeout = setTimeout(() => setBlinking(false), 170);
      }, 4200);
      return () => {
        clearInterval(blinkInterval);
        clearTimeout(blinkTimeout);
      };
    }, [showsInline, open, reducedMotion, character]);

    // Periodic 3D Ping-Pong head turn every ~14s while idle
    useEffect(() => {
      if (!showsInline || open || reducedMotion || character || running > 0 || hasError || isResting || hovered || wardrobeOpen) {
        setAutoHeadTurn(false);
        return;
      }
      let turnEnd: ReturnType<typeof setTimeout>;
      const interval = setInterval(() => {
        if (typeof document !== "undefined" && document.hidden) return;
        setAutoHeadTurn(true);
        turnEnd = setTimeout(() => setAutoHeadTurn(false), 2400);
      }, 13500);
      return () => {
        clearInterval(interval);
        clearTimeout(turnEnd);
      };
    }, [showsInline, open, reducedMotion, character, running, hasError, isResting, hovered, wardrobeOpen]);

    // Cozy auto-rest after 90s of idle inactivity
    const resetIdleSleepTimer = useCallback(() => {
      setIsResting(false);
      if (restTimer.current) clearTimeout(restTimer.current);
      if (!showsInline || open || character || running > 0 || hasError) return;
      restTimer.current = setTimeout(() => setIsResting(true), 90000);
    }, [showsInline, open, character, running, hasError]);

    useEffect(() => {
      resetIdleSleepTimer();
    }, [resetIdleSleepTimer]);

    // Allow Dock / Control Center to open the 3D Pet Studio popover directly
    useEffect(() => {
      if (typeof window === "undefined") return;
      const onOpenStudio = () => {
        resetIdleSleepTimer();
        setWardrobeOpen(true);
      };
      window.addEventListener("betterme:open-pet-studio", onOpenStudio);
      return () => window.removeEventListener("betterme:open-pet-studio", onOpenStudio);
    }, [resetIdleSleepTimer]);

    // Cursor tracking for gentle 3D tilt: mutate CSS variables via ref without React re-renders
    useEffect(() => {
      if (!showsInline || open || reducedMotion || character || typeof window === "undefined") return;
      let raf = 0;
      let cachedRect: DOMRect | null = null;
      const invalidateRect = () => { cachedRect = null; };
      const ro = typeof ResizeObserver === "function" && dockRef.current ? new ResizeObserver(invalidateRect) : null;
      if (ro && dockRef.current) ro.observe(dockRef.current);
      window.addEventListener("resize", invalidateRect, { passive: true });
      let lastRx = "", lastRy = "", lastEx = "", lastEy = "";
      const onMove = (event: globalThis.MouseEvent) => {
        if (raf || event.buttons !== 0 || (typeof document !== "undefined" && document.hidden)) return;
        raf = window.requestAnimationFrame(() => {
          raf = 0;
          const node = dockRef.current;
          if (!node) return;
          const rect = cachedRect ?? (cachedRect = node.getBoundingClientRect());
          if (!rect.width || !rect.height) return;
          const cx = rect.left + rect.width / 2;
          const cy = rect.top + rect.height / 2;
          const dx = Math.max(-1, Math.min(1, (event.clientX - cx) / 280));
          const dy = Math.max(-1, Math.min(1, (event.clientY - cy) / 280));
          const rawRx = -dy * 14;
          const rawRy = dx * 16;
          const media = isMediaModeRef.current;
          const rxStr = `${(media ? rawRx * 0.35 : rawRx).toFixed(2)}deg`;
          const ryStr = `${(media ? rawRy * 0.4 : rawRy).toFixed(2)}deg`;
          const exStr = `${(dx * 3.6).toFixed(2)}px`;
          const eyStr = `${(dy * 3.0).toFixed(2)}px`;
          if (rxStr !== lastRx) { lastRx = rxStr; node.style.setProperty("--pet-rx", rxStr); }
          if (ryStr !== lastRy) { lastRy = ryStr; node.style.setProperty("--pet-ry", ryStr); }
          if (exStr !== lastEx) { lastEx = exStr; node.style.setProperty("--pet-eye-x", exStr); }
          if (eyStr !== lastEy) { lastEy = eyStr; node.style.setProperty("--pet-eye-y", eyStr); }
        });
      };
      window.addEventListener("mousemove", onMove, { passive: true });
      return () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("resize", invalidateRect);
        ro?.disconnect();
        if (raf) window.cancelAnimationFrame(raf);
      };
    }, [showsInline, open, reducedMotion, character]);

    function runCompanionCommand(command: AgentCompanionCommand) {
      switch (command.type) {
        case "open-agent": openCompanion(); break;
        case "open-phone-collection":
          if (phoneNotice?.sessionId === command.sessionId) phoneNotice.reveal(command.sessionId);
          break;
        case "open-settings": setWardrobeOpen(true); break;
        case "set-role": if (isAgentPetDisplay(command.role)) changeDisplay(command.role); break;
        case "set-speed-theme": setDesktopPreferences({ agentCompanionSpeedTheme: command.theme }); break;
        case "set-surface":
          // An explicit “Show Agent” menu action overrides docking for this visit only.
          setDesktopRequested(inAtlas && command.surface === "desktop");
          setDesktopPreferences({ agentCompanionSurface: command.surface });
          break;
        case "toggle-name": setDesktopPreferences({ agentCompanionShowName: !agentCompanionShowName }); break;
        case "toggle-motion": setDesktopPreferences({ agentCompanionMotion: !agentCompanionMotion }); break;
        case "toggle-idle-hide": setDesktopPreferences({ agentCompanionIdleHide: !agentCompanionIdleHide }); break;
      }
    }

    function handleContextAction(action: AgentPetContextAction) {
      switch (action.type) {
        case "open-settings": setWardrobeOpen(true); break;
        case "hide": runCompanionCommand({ type: "set-surface", surface: "hidden" }); break;
        case "toggle-desktop": runCompanionCommand({ type: "set-surface", surface: agentCompanionSurface === "desktop" ? "window" : "desktop" }); break;
        case "reset": placement.reset(); break;
        case "zoom": placement.zoomBy(action.factor); break;
        case "set-role": runCompanionCommand(action); break;
        case "set-speed-theme": runCompanionCommand(action); break;
        default: runCompanionCommand({ type: action.type }); break;
      }
    }

    function openCompanion() {
      setContextAnchor(null);
      setWardrobeOpen(false);
      setStudioPreviewState(null);
      resetIdleSleepTimer();
      onOpen();
    }

    function showContextAt(x: number, y: number) {
      setWardrobeOpen(false);
      setStudioPreviewState(null);
      setContextAnchor({ x, y });
    }

    function changeDisplay(next: AgentPetDisplay) {
      setDesktopPreferences({ agentPetDisplay: next });
      setStudioPreviewState(null);
    }

    function handlePetPointerMove(event: MouseEvent<HTMLButtonElement>) {
      if (character && event.buttons !== 0) return;
      resetIdleSleepTimer();
      if (lastPointerX.current !== null) {
        const delta = Math.abs(event.clientX - lastPointerX.current);
        if (delta > 6) {
          strokeScore.current += delta;
          if (strokeScore.current > 52 && transientState !== "happy") {
            strokeScore.current = 0;
            triggerTransientState("happy", 2400);
          }
        }
      }
      lastPointerX.current = event.clientX;
    }

    async function handleUploadFile(event: ChangeEvent<HTMLInputElement>) {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      const result = await saveCustomPetMedia(currentPet.id, studioSelectedState, file);
      if (!result.ok) {
        showFeedback(
          result.error === "size"
            ? t("文件超过 24MB 限制，请压缩后重试", "File exceeds 24MB limit")
            : result.error === "type"
              ? t("仅支持 MP4 / WebM / WebP / GIF / PNG 素材", "Supports MP4 / WebM / WebP / GIF / PNG")
              : t("本地缓存写入失败，请重试", "Failed to save clip locally"),
        );
        return;
      }
      setCustomMedia((prev) => {
        const existing = prev[studioSelectedState];
        if (existing?.url?.startsWith("blob:")) {
          try {
            URL.revokeObjectURL(existing.url);
          } catch {
            // ignore
          }
        }
        return { ...prev, [studioSelectedState]: result.item };
      });
      setStudioPreviewState(studioSelectedState);
      showFeedback(
        t(
          `已替换「${AGENT_PET_STATE_META[studioSelectedState].label.zh}」素材`,
          `Updated “${AGENT_PET_STATE_META[studioSelectedState].label.en}” clip`,
        ),
      );
    }

    async function handleResetStateClip() {
      await deleteCustomPetMedia(currentPet.id, studioSelectedState);
      setCustomMedia((prev) => {
        const existing = prev[studioSelectedState];
        if (existing?.url?.startsWith("blob:")) {
          try {
            URL.revokeObjectURL(existing.url);
          } catch {
            // ignore
          }
        }
        const next = { ...prev };
        delete next[studioSelectedState];
        return next;
      });
      showFeedback(t("已恢复默认 3D 动图", "Restored built-in 3D clip"));
    }

    async function handleCopyImagePrompt() {
      const promptText = getPetImagePrompt(currentPet.id, locale);
      try {
        await navigator.clipboard.writeText(promptText);
        setCopiedKind("image");
        if (copyTimer.current) clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopiedKind(null), 2000);
        showFeedback(
          t(
            `已复制「${currentPet.name.zh}」8K 首帧生图提示词`,
            `Copied 8K anchor image prompt for ${currentPet.name.en}`,
          ),
        );
      } catch {
        showFeedback(t("当前环境无法写入剪贴板", "Clipboard unavailable"));
      }
    }

    async function handleCopyVideoPrompt() {
      const promptText = getPetVideoPrompt(currentPet.id, studioSelectedState, locale);
      try {
        await navigator.clipboard.writeText(promptText);
        setCopiedKind("video");
        if (copyTimer.current) clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopiedKind(null), 2000);
        showFeedback(
          t(
            `已复制「${currentPet.name.zh} · ${AGENT_PET_STATE_META[studioSelectedState].label.zh}」锁镜头视频提示词`,
            `Copied locked-camera video prompt for ${currentPet.name.en} (${AGENT_PET_STATE_META[studioSelectedState].label.en})`,
          ),
        );
      } catch {
        showFeedback(t("当前环境无法写入剪贴板", "Clipboard unavailable"));
      }
    }

    const styleVars = useMemo<CSSProperties>(
      () => ({
        "--pet-rx": "0deg",
        "--pet-ry": "0deg",
        "--pet-eye-x": "0px",
        "--pet-eye-y": "0px",
      } as CSSProperties),
      [],
    );

    const stateMeta = AGENT_PET_STATE_META[effectiveState];
    const stateBadgeText = getPetStateBadge(currentPet.id, effectiveState, locale);
    const bubbleText = effectiveState === "idle"
      ? currentPet.greeting[locale]
      : isMediaMode
        ? getPetStateSpeech(currentPet.id, effectiveState, locale)
        : running > 0
          ? currentPet.workingText[locale]
          : isHappyOrCelebrate
            ? currentPet.purrText[locale]
            : currentPet.greeting[locale];

    const selectedStudioMeta = AGENT_PET_STATE_META[studioSelectedState];
    const selectedCustomClip = customMedia[studioSelectedState];

    const overrideEffortForPose = Boolean(
      showTelemetry && artPack && (
        (progress?.stage && nativePhase !== "idle") ||
        pose === "cheer" ||
        pose === "sleepy" ||
        pose === "greet"
      ),
    );
    const activeEffortForm = overrideEffortForPose ? undefined : effortForm;

    if (toolbarDocked && !wardrobeOpen) {
      if (!atlasSlot || agentCompanionSurface === "hidden" || (character && idleHidden && !phoneNotice)) return null;
      const openLabel = t("打开 BetterMe Agent", "Open BetterMe Agent");
      const noticeLabel = phoneNotice ? [phoneNotice.label, phoneNotice.detail].filter(Boolean).join(" · ") : undefined;
      return createPortal(<>
        <button ref={ref} type="button" className="agent-pet-toolbar-button no-print" data-phase={nativePhase}
          aria-label={openLabel} aria-expanded={open} aria-controls={controlsId}
          title={[stateName, openLabel, t("右键打开角色设置", "Right-click for character settings")].filter(Boolean).join(" · ")}
          onClick={openCompanion}
          onContextMenu={event => { event.preventDefault(); setWardrobeOpen(true); }}
          onKeyDown={event => {
            if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
              event.preventDefault();
              setWardrobeOpen(true);
            }
          }}>
          {character ? <AgentPetCharacter character={character} state={characterState} avatar /> : <Sparkles size={16} aria-hidden />}
        </button>
        {phoneNotice && <button type="button" className="agent-pet-toolbar-button no-print" data-phase={phoneNotice.tone}
          aria-label={noticeLabel} title={noticeLabel} onClick={() => phoneNotice.reveal(phoneNotice.sessionId)}>
          <Smartphone size={16} aria-hidden />
        </button>}
      </>, atlasSlot);
    }

    return (
      <div
        ref={dockRef}
        hidden={!showsInline}
        inert={Boolean(character && idleHidden) || undefined}
        data-pet-name-hidden={character && !agentCompanionShowName ? true : undefined}
        data-pet-motion={character && !motion ? "off" : undefined}
        data-pet-id={currentPet.id}
        data-pet-state={effectiveState}
        data-pet-character={character}
        data-agent-stage={character ? true : undefined}
        data-pet-telemetry={showTelemetry && !desktopCompanionVisible && !wardrobeOpen ? true : undefined}
        data-pet-sidebar-open={character && open ? true : undefined}
        data-pet-idle-hidden={character && idleHidden ? "true" : undefined}
        data-pet-model={modelAsset ? modelName : undefined}
        data-agent-phase={phase}
        className={`agent-pet-dock no-print ${isMediaMode ? "is-media-pet" : ""} ${character ? "is-agent-character" : ""} ${hovered || wardrobeOpen ? "is-hovered" : ""} ${wardrobeOpen ? "is-studio-open" : ""} ${isHappyOrCelebrate ? "is-purring" : ""} ${isWorkingState ? "is-working" : ""}`}
        style={styleVars}
      >
        {/* Hidden file picker for custom per-state MP4 / WebM / WebP / GIF clips */}
        <input
          ref={fileInputRef}
          type="file"
          hidden
          accept="video/mp4,video/webm,image/webp,image/gif,image/png"
          onChange={handleUploadFile}
        />

        {/* Speech bubble on hover / interaction / active task */}
        {!character && (hovered || isHappyOrCelebrate || isWorkingState || effectiveState === "tired") && !wardrobeOpen && (
          <div className="agent-pet-speech" aria-hidden="true">
            <span className="agent-pet-speech-tag">{stateBadgeText}</span>
            <span>{bubbleText}</span>
          </div>
        )}

        {showTelemetry && !desktopCompanionVisible && !wardrobeOpen
          ? <AgentPetTelemetry value={telemetry} locale={locale} running={nativePhase === "running"} model={model}
              name={agentCompanionShowName ? stateName || undefined : undefined} />
          : character && !desktopCompanionVisible && agentCompanionShowName && <AgentPetStageLabel identity={agentIdentity} characterName={characterName} />}
        {phoneNotice && !desktopCompanionVisible && !wardrobeOpen && (
          <div className="agent-pet-phone-status" aria-live="polite" aria-atomic="true">
            <button type="button" data-tone={phoneNotice.tone} title={[phoneNotice.label, phoneNotice.detail].filter(Boolean).join(" · ")}
              onClick={() => phoneNotice.reveal(phoneNotice.sessionId)}>
              <i aria-hidden="true" />
              <span><strong>{phoneNotice.label}</strong>{phoneNotice.detail && <small>{phoneNotice.detail}</small>}</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          </div>
        )}
        {followAgentAvailable && agentIdentity && !character && !wardrobeOpen && !hovered && (
          <div className="agent-pet-role-indicator" role="status" aria-atomic="true">
            <i aria-hidden="true" />
            <span>{agentIdentity.provider}</span>
            {phase === "running" && <span className="agent-pet-role-indicator-state">{t("执行中", "Running")}</span>}
            {phase === "attention" && <span className="agent-pet-role-indicator-state">{t("待关注", "Needs attention")}</span>}
          </div>
        )}

        {/* Floating happy heart/sparkle particles */}
        {isHappyOrCelebrate && (
          <div className="agent-pet-particles" aria-hidden="true">
            <span className="p1">{effectiveState === "high_five" ? "✦" : "♡"}</span>
            <span className="p2">✦</span>
            <span className="p3">{effectiveState === "high_five" ? "★" : "♪"}</span>
          </div>
        )}

        {/* 3D Pet Studio & Multi-State Media Popover */}
        {wardrobeOpen && (
          <div
            ref={character ? placement.panelRef : undefined}
            role="dialog"
            aria-label={followAgentAvailable ? t("桌面角色", "Desktop character") : t("3D 桌面萌宠工坊", "3D Agent Pet Studio")}
            className="agent-pet-wardrobe"
          >
            <div className="agent-pet-wardrobe-header">
              <div>
                <strong>{followAgentAvailable ? t("桌面角色", "Desktop character") : t("3D 桌面萌宠工坊", "3D Agent Pet Studio")}</strong>
              </div>
              <div className="agent-pet-quick-actions">
                <button
                  type="button"
                  className="agent-pet-love-btn"
                  onClick={() => {
                    setStudioPreviewState("happy");
                    triggerTransientState("happy", 2600);
                  }}
                  title={t("摸摸它的头", "Give head pats")}
                >
                  <Heart size={11} fill="currentColor" />
                  <span>{t("摸摸", "Pet")}</span>
                </button>
                <button
                  type="button"
                  className="agent-pet-love-btn is-gold"
                  onClick={() => {
                    setStudioPreviewState("high_five");
                    triggerTransientState("high_five", 2800);
                  }}
                  title={t("和它击个掌", "High-five")}
                >
                  <Hand size={11} />
                  <span>{t("击掌", "Hi-5")}</span>
                </button>
              </div>
            </div>

            {character && <AgentPetPlacementControls zoom={placement.zoom} zoomBy={placement.zoomBy} reset={placement.reset} />}
            {llmConfig && followAgentAvailable && (
              <div className="agent-pet-runtime-picker" ref={modelPickerRef} onMouseDown={event => event.stopPropagation()}>
                <span>{t("模型与推理等级", "Model & reasoning level")}</span>
                <Suspense fallback={null}>
                  <DesktopAgentModelPicker llmConfig={llmConfig} compact onOpenAiConfig={onOpenAiConfig}
                    disabled={running > 0 || agentIdentity?.phase === "running"} />
                </Suspense>
              </div>
            )}
            {followAgentAvailable && (
              <AgentPetRolePicker
                display={display}
                character={character}
                matchedCharacter={matchedCharacter}
                identity={agentIdentity}
                state={characterState}
                hasModel={Boolean(modelAsset)}
                modelControls={character && <AgentPetModelControls
                  key={character}
                  agentName={modelName}
                  model={roleModel}
                  canRestoreSample={character === "codex" && Boolean(window.desktopApi?.isElectron)}
                  scene={modelAsset && <AgentPetModelPreview
                    src={modelAsset.src}
                    label={modelName}
                    phase={characterState}
                    active={!open}
                    interactive
                    className="agent-pet-model-scene"
                    fallback={<AgentPetCharacter character={character} state={characterState} effortForm={effortForm} />}
                  />}
                />}
                onChange={changeDisplay}
              />
            )}

            {/* Character Selector */}
            {display !== "follow-agent" && <div className="agent-pet-grid" role="radiogroup" aria-label={t("萌宠角色", "Pet character")}>
              {AGENT_PET_CATALOG.map((item) => {
                const selected = !character && item.id === currentPet.id;
                const itemPack = BUILTIN_PET_MEDIA_PACKS[item.id];
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`agent-pet-choice ${selected ? "is-selected" : ""}`}
                    onClick={() => {
                      setDesktopPreferences({ agentPetId: item.id, agentPetDisplay: "classic" });
                      setStudioPreviewState(null);
                      triggerTransientState("happy", 2200);
                    }}
                  >
                    <div className="agent-pet-choice-preview">
                      {itemPack ? (
                        <img
                          src={itemPack.poster}
                          alt={item.name[locale]}
                          draggable={false}
                          className="agent-pet-choice-thumb"
                        />
                      ) : (
                        <PetVector3DModel
                          petId={item.id as Exclude<AgentPetId, "pixar-corgi" | "wisdom-sheep">}
                          accessory={agentPetAccessory}
                          happy={selected}
                          working={false}
                        />
                      )}
                    </div>
                    <span className="agent-pet-choice-name">{item.name[locale]}</span>
                    {selected && <Check size={11} className="agent-pet-choice-check" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>}

            {!character && <>
            {/* 8-State Interactive State Machine Previewer */}
            <div className="agent-pet-states-section">
              <div className="agent-pet-section-head">
                <span>
                  <Film size={12} />
                  {t("动作状态机（点击实时预览）", "Behavior states (live preview)")}
                </span>
                {studioPreviewState && (
                  <button
                    type="button"
                    className="agent-pet-link-btn"
                    onClick={() => setStudioPreviewState(null)}
                  >
                    {t("恢复自动", "Auto")}
                  </button>
                )}
              </div>
              <div className="agent-pet-state-grid" role="radiogroup" aria-label={t("萌宠动作状态", "Pet behavior states")}>
                {AGENT_PET_STATES.map((stateId) => {
                  const meta = AGENT_PET_STATE_META[stateId];
                  const active = studioSelectedState === stateId;
                  const hasCustom = Boolean(customMedia[stateId]);
                  return (
                    <button
                      key={stateId}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`agent-pet-state-pill ${active ? "is-selected" : ""}`}
                      onClick={() => {
                        setStudioPreviewState(stateId);
                        resetIdleSleepTimer();
                      }}
                    >
                      <span>{meta.label[locale]}</span>
                      {hasCustom && <i className="agent-pet-custom-dot" title={t("已导入自定义素材", "Custom clip loaded")} />}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Custom Video/WebP Replacement & Locked-Camera Prompt Workbench */}
            <div className="agent-pet-media-workbench">
              <div className="agent-pet-workbench-meta">
                <strong>
                  {t(`「${selectedStudioMeta.label.zh}」素材槽`, `“${selectedStudioMeta.label.en}” slot`)}
                </strong>
                <small>
                  {selectedCustomClip
                    ? selectedCustomClip.fileName
                    : builtInPack
                      ? t("内置 3D Ping-Pong 动图", "Built-in 3D Ping-Pong clip")
                      : t("可导入 MP4 / WebM / WebP / GIF 覆盖", "Import MP4 / WebM / WebP / GIF")}
                </small>
              </div>
              <div className="agent-pet-workbench-actions">
                <button
                  type="button"
                  className="agent-pet-tool-btn is-primary"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={12} />
                  <span>{t("导入视频/动图", "Import clip")}</span>
                </button>
                {selectedCustomClip && (
                  <button
                    type="button"
                    className="agent-pet-tool-btn"
                    onClick={handleResetStateClip}
                    title={t("恢复该状态的默认内置素材", "Reset this state to default")}
                  >
                    <RotateCcw size={12} />
                    <span>{t("恢复", "Reset")}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="agent-pet-tool-btn"
                  onClick={handleCopyImagePrompt}
                  title={t("复制当前角色 8K 立体 3D 首帧生图提示词", "Copy 8K stylized 3D anchor image prompt")}
                >
                  {copiedKind === "image" ? <Check size={12} /> : <ImageIcon size={12} />}
                  <span>{copiedKind === "image" ? t("已复制", "Copied") : t("生图提示词", "Img prompt")}</span>
                </button>
                <button
                  type="button"
                  className="agent-pet-tool-btn"
                  onClick={handleCopyVideoPrompt}
                  title={t("复制 Veo / 可灵 / Runway 锁镜头 + 倒放循环视频提示词", "Copy locked-camera Ping-Pong video prompt")}
                >
                  {copiedKind === "video" ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedKind === "video" ? t("已复制", "Copied") : t("视频提示词", "Vid prompt")}</span>
                </button>
                {builtInPack?.reference && (
                  <a
                    href={builtInPack.reference}
                    download={`${currentPet.id}-reference.jpg`}
                    className="agent-pet-tool-btn"
                    title={t("下载当前角色高清首帧参考图", "Download high-res first-frame reference")}
                  >
                    <Download size={12} />
                    <span>{t("基准图", "Ref")}</span>
                  </a>
                )}
              </div>
              {studioFeedback && (
                <p className="agent-pet-workbench-status" role="status">
                  {studioFeedback}
                </p>
              )}
            </div>

            {/* Vector accessories bar (shown for built-in vector pets) */}
            {currentPet.mode === "vector" && (
              <div className="agent-pet-accessory-bar" role="radiogroup" aria-label={t("萌宠配饰", "Pet accessory")}>
                {AGENT_PET_ACCESSORY_CATALOG.map((acc) => {
                  const selected = acc.id === agentPetAccessory;
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`agent-pet-acc-pill ${selected ? "is-selected" : ""}`}
                      onClick={() => {
                        setDesktopPreferences({ agentPetAccessory: acc.id });
                        triggerTransientState("happy", 1800);
                      }}
                    >
                      {acc.name[locale]}
                    </button>
                  );
                })}
              </div>
            )}
            </>}
          </div>
        )}

        {showsInline && character && contextAnchor && (
          <AgentPetContextMenu
            anchor={contextAnchor}
            locale={locale}
            role={display}
            roles={roles}
            zoom={placement.zoom}
            showName={agentCompanionShowName}
            motion={agentCompanionMotion}
            speedTheme={agentCompanionSpeedTheme}
            idleHide={agentCompanionIdleHide}
            detached={canUseDesktopAgentCompanion() ? agentCompanionSurface === "desktop" : undefined}
            onAction={handleContextAction}
            onClose={restoreFocus => {
              setContextAnchor(null);
              if (restoreFocus) dockRef.current?.querySelector<HTMLButtonElement>(".agent-sidebar-launcher")?.focus({ preventScroll: true });
            }}
          />
        )}

        {/* Mini Studio Customizer Trigger Pill */}
        <button
          type="button"
          hidden={!showsInline}
          className={`agent-pet-wardrobe-trigger ${wardrobeOpen ? "is-active" : ""}`}
          aria-label={followAgentAvailable ? t("更换桌面角色", "Change desktop character") : t("更换 3D 萌宠与动作素材", "Change 3D pet and motion clips")}
          aria-expanded={wardrobeOpen}
          title={character ? t("角色、位置与大小", "Character, position and size") : t("切换 3D 萌宠 / 预览状态 / 导入视频素材（也可右击萌宠）", "Customize 3D pet, preview states, or import clips (or right-click pet)")}
          onClick={(event) => {
            event.stopPropagation();
            const nextOpen = !wardrobeOpen;
            if (!nextOpen) setStudioPreviewState(null);
            setWardrobeOpen(nextOpen);
          }}
        >
          <Sparkles size={11} />
          <span>{followAgentAvailable ? t("角色", "Character") : t("换宠", "Pet")}</span>
        </button>

        {character && <span id={gestureHintId} hidden>
          {t("拖动或按方向键移动，滚动、捏合或用加减键缩放，按 0 归位。右键或 Shift+F10 打开菜单。", "Drag or use arrow keys to move. Scroll, pinch or use plus and minus to resize. Press 0 to reset. Right-click or press Shift+F10 for the menu.")}
        </span>}
        <button
          ref={ref}
          hidden={!showsInline || desktopCompanionVisible}
          type="button"
          className={`agent-sidebar-launcher is-3d-pet ${isMediaMode ? "is-media-pet" : ""} ${character ? "is-agent-character" : ""} no-print`}
          aria-label={t("打开 BetterMe Agent", "Open BetterMe Agent")}
          aria-controls={controlsId}
          aria-describedby={character ? gestureHintId : undefined}
          aria-expanded={open}
          title={characterName ? t("单击打开 Agent，拖动移动，滚动缩放", "Click to open Agent, drag to move, scroll to resize") : t(
            `${currentPet.name.zh}（${stateMeta.label.zh}）· 点击打开 BetterMe Agent（左右滑动摸摸头，右击打开工坊）`,
            `${currentPet.name.en} (${stateMeta.label.en}) · Click to open BetterMe Agent (rub to pet, right-click for studio)`,
          )}
          onMouseEnter={() => {
            setHovered(true);
            resetIdleSleepTimer();
          }}
          onMouseLeave={() => {
            setHovered(false);
            lastPointerX.current = null;
            strokeScore.current = 0;
          }}
          onFocus={() => {
            setHovered(true);
            resetIdleSleepTimer();
          }}
          onBlur={() => {
            setHovered(false);
          }}
          onMouseMove={handlePetPointerMove}
          onContextMenu={(event) => {
            event.preventDefault();
            if (character) {
              showContextAt(event.clientX, event.clientY);
              return;
            }
            setStudioPreviewState(null);
            setWardrobeOpen((current) => !current);
          }}
          onKeyDown={(event) => {
            if (!character || (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))) return;
            event.preventDefault();
            const trigger = event.currentTarget.getBoundingClientRect();
            showContextAt(trigger.left + trigger.width / 2, trigger.bottom);
          }}
          onClick={openCompanion}
        >
          {character ? (
            modelAsset && !wardrobeOpen && !open ? <AgentPetModelPreview
              src={modelAsset.src}
              label={modelName}
              phase={characterState}
              className="agent-pet-model-dock"
              fallback={<AgentPetCharacter character={character} state={characterState} pose={showTelemetry ? pose : undefined} effortForm={activeEffortForm} detail={detailArtwork} floating motion={motion} />}
            /> : <AgentPetCharacter character={character} state={characterState} pose={showTelemetry ? pose : undefined} effortForm={activeEffortForm} detail={detailArtwork} floating motion={motion} />
          ) : resolvedMedia ? (
            <PetMediaStage
              source={resolvedMedia}
              alt={currentPet.name[locale]}
              reducedMotion={reducedMotion}
              state={effectiveState}
            />
          ) : (
            <PetVector3DModel
              petId={currentPet.id as Exclude<AgentPetId, "pixar-corgi" | "wisdom-sheep">}
              accessory={agentPetAccessory}
              happy={isHappyOrCelebrate || blinking}
              working={isWorkingState}
              lightX={34}
              lightY={24}
            />
          )}
          {running > 0 && <span className="agent-pet-running-badge">{running}</span>}
        </button>
      </div>
    );
  },
);
