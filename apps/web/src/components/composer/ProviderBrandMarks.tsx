import { useId } from "react";

/** Official Antigravity prismatic arch mark (inline SVG for zero-latency crispness in browser & tests). */
export function AntigravityArchMark({ size = 16 }: { size?: number }) {
  const gradId = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 180 180" fill="none" aria-hidden="true" style={{ flex: "none" }}>
      <defs>
        <linearGradient id={gradId} x1="20" y1="150" x2="160" y2="28" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#00B95C" />
          <stop offset="32%" stopColor="#FFE432" />
          <stop offset="64%" stopColor="#FC413D" />
          <stop offset="100%" stopColor="#3186FF" />
        </linearGradient>
      </defs>
      <path
        d="M144.25 149.06C151.75 154.69 163 150.94 152.69 140.63C121.75 110.63 128.31 28.13 89.87 28.13C51.44 28.13 58 110.63 27.06 140.63C15.81 151.88 28 154.69 35.5 149.06C64.56 129.38 62.69 94.69 89.87 94.69C117.06 94.69 115.19 129.38 144.25 149.06Z"
        fill={`url(#${gradId})`}
      />
    </svg>
  );
}

/** Crisp 4-point Gemini sparkle icon matching Antigravity's model picker rows. */
export function GeminiSparkleMark({ size = 15, active = false }: { size?: number; active?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flex: "none" }}>
      <path
        d="M12 2.2C12.35 7.45 16.55 11.65 21.8 12C16.55 12.35 12.35 16.55 12 21.8C11.65 16.55 7.45 12.35 2.2 12C7.45 11.65 11.65 7.45 12 2.2Z"
        fill={active ? "#4DA3FF" : "currentColor"}
      />
    </svg>
  );
}

/** 4-diamond cluster icon for Orchestrator rows. */
export function OrchestratorClusterMark({ size = 15, active = false }: { size?: number; active?: boolean }) {
  const fill = active ? "#818CF8" : "currentColor";
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flex: "none" }}>
      <path d="M12 3.2L15.1 6.3L12 9.4L8.9 6.3L12 3.2Z" fill={fill} />
      <path d="M17.7 8.9L20.8 12L17.7 15.1L14.6 12L17.7 8.9Z" fill={fill} opacity="0.82" />
      <path d="M6.3 8.9L9.4 12L6.3 15.1L3.2 12L6.3 8.9Z" fill={fill} opacity="0.82" />
      <path d="M12 14.6L15.1 17.7L12 20.8L8.9 17.7L12 14.6Z" fill={fill} opacity="0.68" />
    </svg>
  );
}

export function ClaudeSparkMark({ size = 15, active = false }: { size?: number; active?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flex: "none" }}>
      <path
        fill={active ? "#D97757" : "currentColor"}
        d="M12 2.25l1.42 6.18 5.21-3.61-3.61 5.21 6.18 1.42-6.18 1.42 3.61 5.21-5.21-3.61L12 20.65l-1.42-6.18-5.21 3.61 3.61-5.21-6.18-1.42 6.18-1.42-3.61-5.21 5.21 3.61L12 2.25Z"
      />
    </svg>
  );
}

export function ChatGptBlossomMark({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ flex: "none" }}>
      <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073ZM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494ZM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646ZM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872Zm16.597 3.855-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667Zm2.01-3.023-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66Zm-12.64 4.135-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681Zm1.097-2.365 2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5Z" />
    </svg>
  );
}

/** Compact OpenAI blossom mark for the composer trigger pill. */
export function ChatGptPillMark() {
  return (
    <svg className="chatgpt-composer-mark" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073ZM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494ZM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646ZM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872Zm16.597 3.855-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667Zm2.01-3.023-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66Zm-12.64 4.135-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681Zm1.097-2.365 2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5Z" />
    </svg>
  );
}

/** Minimalist 3-tier brain outline icons matching OpenAI's official composer speed/model menu aesthetic. */
export function ModelTierBrainIcon({ tier }: { tier: "instant" | "medium" | "high" }) {
  if (tier === "instant") {
    return (
      <svg className="siwc-tier-icon" width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M10 3.5c-2.6 0-4.5 1.8-4.5 4.2 0 .7.2 1.4.5 2-.5.7-.8 1.5-.8 2.4 0 2.3 1.9 4.4 4.8 4.4V3.5Z" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M10 3.5c2.6 0 4.5 1.8 4.5 4.2 0 .7-.2 1.4-.5 2 .5.7.8 1.5.8 2.4 0 2.3-1.9 4.4-4.8 4.4V3.5Z" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (tier === "medium") {
    return (
      <svg className="siwc-tier-icon" width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M10 3.5c-2.6 0-4.5 1.8-4.5 4.2 0 .7.2 1.4.5 2-.5.7-.8 1.5-.8 2.4 0 2.3 1.9 4.4 4.8 4.4V3.5Z" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M10 3.5c2.6 0 4.5 1.8 4.5 4.2 0 .7-.2 1.4-.5 2 .5.7.8 1.5.8 2.4 0 2.3-1.9 4.4-4.8 4.4V3.5Z" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M7.5 8.2c.6.4 1.2.4 1.8 0M12.5 8.2c-.6.4-1.2.4-1.8 0M7.4 12.2c.6-.3 1.2-.2 1.8.2M12.6 12.2c-.6-.3-1.2-.2-1.8.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="siwc-tier-icon" width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M10 3.2c-2.7 0-4.7 1.8-4.7 4.2 0 .7.2 1.4.5 2-.6.7-.9 1.6-.9 2.5 0 2.4 2 4.6 5.1 4.6V3.2Z" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10 3.2c2.7 0 4.7 1.8 4.7 4.2 0 .7-.2 1.4-.5 2 .6.7.9 1.6.9 2.5 0 2.4-2 4.6-5.1 4.6V3.2Z" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7.2 6.8c.7.5 1.5.5 2.1 0M12.8 6.8c-.7.5-1.5.5-2.1 0M6.8 10.1c.9.4 1.8.3 2.5-.2M13.2 10.1c-.9.4-1.8.3-2.5-.2M7.3 13.4c.7-.4 1.5-.3 2 .2M12.7 13.4c-.7-.4-1.5-.3-2 .2" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );
}

/** Circular progress ring matching the Antigravity quota details sub-popover. */
export function QuotaProgressRing({ pct, tone }: { pct: number; tone: "emerald" | "amber" | "coral" | "muted" }) {
  const r = 6.5;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  const dash = (clamped / 100) * c;
  const stroke =
    tone === "emerald"
      ? "#34D399"
      : tone === "amber"
        ? "#F59E0B"
        : tone === "coral"
          ? "#FB7185"
          : "rgba(148, 163, 184, 0.45)";
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" className="bm-quota-ring-svg" aria-hidden="true">
      <circle cx="9" cy="9" r={r} fill="none" stroke="rgba(148, 163, 184, 0.22)" strokeWidth="2" />
      {clamped > 0 && (
        <circle
          cx="9"
          cy="9"
          r={r}
          fill="none"
          stroke={stroke}
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={`${dash.toFixed(2)} ${c.toFixed(2)}`}
          transform="rotate(-90 9 9)"
        />
      )}
    </svg>
  );
}
