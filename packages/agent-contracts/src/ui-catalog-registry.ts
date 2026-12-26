import { z } from "zod";

/**
 * BetterMe UI Catalog v1.1 — Single Source of Truth (Apache-2.0)
 *
 * One canonical registry drives:
 * 1. Compact ~30-line LLM authoring prompt (`buildCompactUiCatalogPrompt`)
 * 2. Strict ViewIR validation (`validateInteractiveUiTree`)
 * 3. Native React Catalog Renderer (`InteractiveUiCatalogRenderer`)
 * 4. Future Design Studio Component Workbench & Registry export
 */
export const BETTERME_UI_CATALOG_VERSION = "1.1.0" as const;

export const INTERACTIVE_UI_LIMITS = Object.freeze({
  maxBlocksPerReply: 8,
  maxSourceBytes: 32 * 1024,
  maxOutputBytes: 160 * 1024,
  maxStateBytes: 32 * 1024,
  maxNodesPerBlock: 1200,
  maxDepth: 32,
  maxSvgCommands: 4096,
  maxChildrenPerNode: 256,
  maxStringChars: 12_000,
  quickJsHeapBytes: 32 * 1024 * 1024,
  quickJsStackBytes: 512 * 1024,
  quickJsTimeoutMs: 750,
});

export type BetterMeUiCategory = "layout" | "display" | "input" | "graphics";
export type BetterMeUiTone = "neutral" | "accent" | "good" | "warn" | "bad";

export const BETTERME_UI_COMPONENT_NAMES = [
  // Layout (5)
  "Stack",
  "Row",
  "Grid",
  "Divider",
  "Callout",
  // Display & Data (8)
  "Heading",
  "Text",
  "Badge",
  "Metric",
  "Progress",
  "Chart",
  "Table",
  "Accordion",
  // Input & Controls (9)
  "Button",
  "Radio",
  "Tabs",
  "Checkbox",
  "Switch",
  "Slider",
  "Input",
  "Textarea",
  "Select",
  // Graphics & Motion (2)
  "Scene",
  "Timeline",
] as const;

export type BetterMeUiComponentName = (typeof BETTERME_UI_COMPONENT_NAMES)[number];

export const SAFE_SVG_PRIMITIVE_TAGS = [
  "svg",
  "g",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "path",
  "text",
  "tspan",
] as const;

export type SafeSvgPrimitiveTag = (typeof SAFE_SVG_PRIMITIVE_TAGS)[number];

export interface BetterMeUiComponentStory {
  id: string;
  title: string;
  description: string;
  code: string;
}

export interface BetterMeUiComponentSpec {
  name: BetterMeUiComponentName;
  category: BetterMeUiCategory;
  version: string;
  summary: string;
  promptUsage: string;
  designRules: readonly string[];
  tokenBindings: readonly string[];
  aliases?: readonly string[];
  stories: readonly BetterMeUiComponentStory[];
}

export const BETTERME_UI_CATALOG_SPECS: readonly BetterMeUiComponentSpec[] = Object.freeze([
  // ── Layout (5) ────────────────────────────────────────────────────────
  {
    name: "Stack",
    category: "layout",
    version: "1.0.0",
    summary: "Vertical section layout with optional subtle surface grouping.",
    promptUsage: 'Stack(gap="sm"|"md"|"lg", align?, surface="none"|"subtle")',
    designRules: ["Use at most one subtle surface layer; never nest cards inside cards."],
    tokenBindings: ["--bm-space-gap-sm", "--bm-space-gap-md", "--bm-space-gap-lg", "--ui-surface-raised", "--ui-border"],
    aliases: ["stack", "vstack", "section", "box", "div", "card"],
    stories: [
      { id: "stack-default", title: "Vertical Stack", description: "Standard rhythm between title, content, and actions.", code: '<Stack gap="md"><Heading level={2} text="Overview" /><Text text="Structured explanation." /></Stack>' },
    ],
  },
  {
    name: "Row",
    category: "layout",
    version: "1.0.0",
    summary: "Horizontal flex row that wraps cleanly on narrow viewports.",
    promptUsage: 'Row(gap="sm"|"md"|"lg", justify="start"|"between"|"end", wrap=true)',
    designRules: ["Group short buttons in Row instead of stacking each button on its own line.", 'Align titles and badges with Row justify="between".'],
    tokenBindings: ["--bm-space-gap-sm", "--bm-space-gap-md", "--bm-space-gap-lg"],
    aliases: ["row", "hstack", "inline"],
    stories: [
      { id: "row-header", title: "Header Row", description: "Title paired with a compact status badge.", code: '<Row justify="between"><Heading level={2} text="Reading Practice" /><Badge label="1 / 3" tone="accent" /></Row>' },
    ],
  },
  {
    name: "Grid",
    category: "layout",
    version: "1.0.0",
    summary: "Responsive auto-fit grid supporting minimum column width or explicit column count.",
    promptUsage: "Grid(min=140 | cols=2..4, gap?)",
    designRules: ["Put related metrics in one Grid; pure Metric grids render as a unified compact band instead of tall KPI cards."],
    tokenBindings: ["--bm-space-gap-md", "--ui-surface", "--ui-border"],
    aliases: ["grid"],
    stories: [
      { id: "grid-metrics", title: "Metric Band", description: "Compact tabular metrics sharing one quiet band.", code: '<Grid min={120}><Metric label="Monthly" value="480" unit="CNY" /><Metric label="Cycle" value="4.5" unit="wks" /></Grid>' },
    ],
  },
  {
    name: "Divider",
    category: "layout",
    version: "1.0.0",
    summary: "Subtle horizontal separator with optional centered caption.",
    promptUsage: "Divider(label?)",
    designRules: ["Prefer whitespace first; use Divider only between distinct logical phases."],
    tokenBindings: ["--ui-border", "--ui-text-muted"],
    aliases: ["divider", "hr", "separator"],
    stories: [
      { id: "divider-default", title: "Subtle Divider", description: "1px hairline divider.", code: "<Divider />" },
    ],
  },
  {
    name: "Callout",
    category: "layout",
    version: "1.0.0",
    summary: "Accent-bordered block for source passages, evidence quotes, feedback, or notes.",
    promptUsage: 'Callout(title?, tone="neutral"|"accent"|"good"|"warn"|"bad", highlightText?)',
    designRules: ["Pass highlightText to visually mark exact evidence phrases inside a passage after user action."],
    tokenBindings: ["--ui-surface-raised", "--ui-accent", "--ui-accent-soft", "--ui-warning-soft", "--ui-danger-soft"],
    aliases: ["callout", "blockquote", "evidence", "alert", "note"],
    stories: [
      { id: "callout-evidence", title: "Passage with Evidence Highlight", description: "Highlights an exact sentence inside source text.", code: '<Callout title="PR Note" highlightText="cache key did not include the tenant ID">During code review, Maya noticed that the cache key did not include the tenant ID.</Callout>' },
    ],
  },

  // ── Display & Data (8) ────────────────────────────────────────────────
  {
    name: "Heading",
    category: "display",
    version: "1.0.0",
    summary: "Optical-tracked section heading (levels 1–3).",
    promptUsage: "Heading(text, level=1|2|3)",
    designRules: ["Use level 2 for block titles; keep titles short and never duplicate surrounding prose headings."],
    tokenBindings: ["--ui-text", "--bm-tracking-title", "--bm-leading-tight"],
    aliases: ["heading", "title", "h1", "h2", "h3", "h4"],
    stories: [
      { id: "heading-levels", title: "Heading Ladder", description: "Restrained heading scale.", code: '<Stack gap="sm"><Heading level={2} text="Section Title" /><Heading level={3} text="Subsection" /></Stack>' },
    ],
  },
  {
    name: "Text",
    category: "display",
    version: "1.0.0",
    summary: "Editorial prose, muted captions, inline code, or mathematical formula text.",
    promptUsage: 'Text(text?, variant="body"|"muted"|"caption"|"formula"|"code", tone?, lang?)',
    designRules: ["Keep fixed background explanation in Markdown prose outside the block; use Text inside blocks for state-derived copy."],
    tokenBindings: ["--ui-text", "--ui-text-secondary", "--ui-text-muted", "--bm-font-mono"],
    aliases: ["text", "p", "span", "caption", "paragraph", "formula", "code"],
    stories: [
      { id: "text-variants", title: "Text Variants", description: "Body, muted, and formula text.", code: '<Stack gap="sm"><Text text="Derived result updates locally." /><Text variant="formula" text="R = (v0^2 * sin(2*theta)) / g" /></Stack>' },
    ],
  },
  {
    name: "Badge",
    category: "display",
    version: "1.0.0",
    summary: "Compact semantic pill for status, tags, or step counters.",
    promptUsage: 'Badge(label, tone="neutral"|"accent"|"good"|"warn"|"bad")',
    designRules: ["Keep labels under 16 characters; pair with Row justify='between' beside headings."],
    tokenBindings: ["--ui-surface-soft", "--ui-accent-soft", "--ui-accent", "--ui-warning-soft", "--ui-danger-soft"],
    aliases: ["badge", "tag", "pill", "status"],
    stories: [
      { id: "badge-tones", title: "Semantic Badges", description: "All five semantic tones.", code: '<Row gap="sm"><Badge label="Draft" /><Badge label="Active" tone="accent" /><Badge label="Passed" tone="good" /><Badge label="Review" tone="warn" /><Badge label="Blocked" tone="bad" /></Row>' },
    ],
  },
  {
    name: "Metric",
    category: "display",
    version: "1.1.0",
    summary: "Tabular-numeral key value readout with muted unit and optional delta; explicit numeric display can use a brief accepted-value transition.",
    promptUsage: 'Metric(label, value, unit?, delta?, size="sm"|"md"|"lg", tone?, numericDisplay="intl-v1", motion="auto"|"none", fractionDigits=0..6)',
    designRules: ["Use size='lg' only for a single headline conclusion; avoid stacking standalone KPI boxes.", "Opt-in numeric display requires an exact finite numeric value and fractionDigits; no delta. Only use motion=auto for discrete accepted updates, not telemetry or scrubbing. Strings retain their original formatting."],
    tokenBindings: ["--ui-text", "--ui-text-muted", "--ui-surface", "--ui-border"],
    aliases: ["metric", "kpi", "stat"],
    stories: [
      { id: "metric-headline", title: "Headline Metric", description: "Single prominent metric with muted unit.", code: '<Metric label="Projected Balance" value="$416,129" unit="after 30 yrs" size="lg" tone="accent" />' },
    ],
  },
  {
    name: "Progress",
    category: "display",
    version: "1.0.0",
    summary: "Linear progress bar with tabular fraction readout.",
    promptUsage: "Progress(value, max, label?, unit?, tone?)",
    designRules: ["Always prefer Progress over a giant Metric block when displaying completion count (e.g. 2 / 3)."],
    tokenBindings: ["--ui-surface-soft", "--ui-accent", "--ui-text-muted"],
    aliases: ["progress", "progressbar"],
    stories: [
      { id: "progress-default", title: "Linear Progress", description: "Smooth capsule progress bar.", code: '<Progress label="Practice Progress" value={2} max={3} unit="items" />' },
    ],
  },
  {
    name: "Chart",
    category: "display",
    version: "1.0.0",
    summary: "Native SVG bar or line chart with multi-series support and hover/click selection.",
    promptUsage: 'Chart(kind="bar"|"line", labels, data? | series=[{label,data}], unit?, activeIndex?, onSelect?)',
    designRules: ["Use for trends or category comparisons; keep labels short and provide unit when applicable."],
    tokenBindings: ["--ui-action", "--bm-cyan", "--bm-emerald", "--bm-indigo", "--bm-amber", "--ui-border"],
    aliases: ["chart", "barchart", "linechart"],
    stories: [
      { id: "chart-bar", title: "Interactive Bar Chart", description: "Native theme-aware SVG bar chart.", code: '<Chart kind="bar" labels={["API","Host","Logs"]} data={[330,162,70]} unit="CNY" />' },
    ],
  },
  {
    name: "Table",
    category: "display",
    version: "1.0.0",
    summary: "Clean borderless-column data table with tabular numeric alignment and mobile scroll.",
    promptUsage: "Table(columns, rows, compact?)",
    designRules: ["Right-align numeric columns automatically; keep tables concise and scannable."],
    tokenBindings: ["--ui-border", "--ui-text", "--ui-text-muted", "--ui-surface-raised"],
    aliases: ["table"],
    stories: [
      { id: "table-basic", title: "Comparison Table", description: "Hairline horizontal rows with no vertical grid noise.", code: '<Table columns={["Option","Cost","Latency"]} rows={[["A","$12","110ms"],["B","$18","85ms"]]} />' },
    ],
  },
  {
    name: "Accordion",
    category: "display",
    version: "1.0.0",
    summary: "Progressive-disclosure collapsible section for explanations, hints, or references.",
    promptUsage: "Accordion(title, defaultOpen=false, badge?)",
    designRules: ["Hide optional hints, derivations, or full rubrics inside Accordion so the main canvas stays uncluttered."],
    tokenBindings: ["--ui-surface-raised", "--ui-border", "--ui-text"],
    aliases: ["accordion", "disclosure", "collapsible", "details"],
    stories: [
      { id: "accordion-hint", title: "Collapsible Hint", description: "Collapsed by default.", code: '<Accordion title="Grammar Explanation" badge="Optional"><Text text="Past participle is required after passive auxiliary." /></Accordion>' },
    ],
  },

  // ── Input & Controls (9) ──────────────────────────────────────────────
  {
    name: "Button",
    category: "input",
    version: "1.0.0",
    summary: "Tactile action button with strict 4-tier visual hierarchy.",
    promptUsage: 'Button(label, variant="primary"|"secondary"|"ghost"|"danger", size="sm"|"md", disabled?, stageDraft?, onClick)',
    designRules: [
      'At most ONE variant="primary" button per view; never style choice options identically to the submit CTA.',
      "Set stageDraft to prefill the chat composer on explicit user click; never auto-sends. Include the current draft, task context and requested evaluation, at most 4,000 characters; do not silently truncate.",
    ],
    tokenBindings: ["--ui-action", "--ui-action-hover", "--ui-on-action", "--ui-border", "--ui-danger-soft"],
    aliases: ["button", "btn"],
    stories: [
      { id: "button-hierarchy", title: "Button Hierarchy", description: "Primary, Secondary, Ghost, and Danger.", code: '<Row gap="sm"><Button label="Submit" variant="primary" /><Button label="Next" variant="secondary" /><Button label="Skip" variant="ghost" /></Row>' },
    ],
  },
  {
    name: "Radio",
    category: "input",
    version: "1.0.0",
    summary: "Card-style single-choice group with radio indicator, accent highlight, and arrow-key navigation.",
    promptUsage: 'Radio(label?, options=[string|{value,label,description?,tone?}], value, onChange, disabled?, layout="column"|"grid")',
    designRules: ["Always use Radio (or Tabs for 2–4 short modes) for mutually exclusive choices; never use plain Button stacks."],
    tokenBindings: ["--ui-surface", "--ui-border", "--ui-accent", "--ui-accent-soft", "--ui-focus"],
    aliases: ["radio", "radiogroup", "choice", "choices"],
    stories: [
      { id: "radio-cards", title: "Card Radio Group", description: "Clear selection ring + tinted surface.", code: '<Radio label="Select one" value={0} options={["Option A","Option B","Option C"]} />' },
    ],
  },
  {
    name: "Tabs",
    category: "input",
    version: "1.0.0",
    summary: "Segmented capsule switcher for 2–5 mutually exclusive views or modes.",
    promptUsage: "Tabs(options=[string|{value,label}], value, onChange)",
    designRules: ["Use for concise mode/view switches (Reading / Vocab / Writing, Scenario A / B)."],
    tokenBindings: ["--ui-surface-soft", "--ui-surface", "--ui-text", "--ui-text-secondary"],
    aliases: ["tabs", "segmented", "segmentedcontrol"],
    stories: [
      { id: "tabs-default", title: "Segmented Tabs", description: "Compact pill switcher.", code: '<Tabs value="read" options={[{value:"read",label:"Reading"},{value:"vocab",label:"Vocab"},{value:"write",label:"Writing"}]} />' },
    ],
  },
  {
    name: "Checkbox",
    category: "input",
    version: "1.0.0",
    summary: "Interactive checklist row with checked state and strikethrough completion cue.",
    promptUsage: "Checkbox(label, checked, description?, disabled?, onChange)",
    designRules: ["Ideal for actionable checklists (cooking prep, packing list, review rubric)."],
    tokenBindings: ["--ui-surface", "--ui-surface-raised", "--ui-border", "--ui-accent"],
    aliases: ["checkbox", "check"],
    stories: [
      { id: "checkbox-list", title: "Checklist Item", description: "Interactive checklist row.", code: '<Checkbox label="Add regression test before release" checked={true} />' },
    ],
  },
  {
    name: "Switch",
    category: "input",
    version: "1.0.0",
    summary: "Immediate boolean toggle switch for view options, overlays, or hints.",
    promptUsage: "Switch(label, checked, disabled?, onChange)",
    designRules: ["Use for immediate on/off toggles (show hints, toggle overlay, metric/imperial units)."],
    tokenBindings: ["--ui-border-strong", "--ui-action", "--ui-text-secondary"],
    aliases: ["switch", "toggle"],
    stories: [
      { id: "switch-default", title: "Toggle Switch", description: "Instant boolean switch.", code: '<Switch label="Show Chinese explanation" checked={true} />' },
    ],
  },
  {
    name: "Slider",
    category: "input",
    version: "1.0.0",
    summary: "Continuous range slider with live tabular value readout and zero-lag drag.",
    promptUsage: "Slider(label, min, max, step=1, value, unit?, disabled?, onChange)",
    designRules: ["Place controlled Slider close to the Metric or Chart it updates."],
    tokenBindings: ["--ui-accent", "--ui-text", "--ui-text-secondary"],
    aliases: ["slider", "range"],
    stories: [
      { id: "slider-default", title: "Range Slider", description: "Live readout with tabular numerals.", code: '<Slider label="Guests" min={1} max={12} step={1} value={5} unit="people" />' },
    ],
  },
  {
    name: "Input",
    category: "input",
    version: "1.0.0",
    summary: "Single-line text or numeric input field.",
    promptUsage: 'Input(label?, value, placeholder?, type="text"|"number", disabled?, onChange)',
    designRules: ["Use controlled onChange state for short answers or exact values. Do not equate arbitrary free text with a correct answer unless an objective rule defines correctness."],
    tokenBindings: ["--ui-input", "--ui-border", "--ui-focus", "--ui-text"],
    aliases: ["input", "textfield"],
    stories: [
      { id: "input-default", title: "Text Input", description: "Clean 36px input control.", code: '<Input label="Keyword" value="regression test" placeholder="Type phrase…" />' },
    ],
  },
  {
    name: "Textarea",
    category: "input",
    version: "1.0.0",
    summary: "Multi-line editor for open answers, drafting, comparison, revision, and notes.",
    promptUsage: "Textarea(label?, value, placeholder?, rows=3, disabled?, onChange)",
    designRules: [
      "Use controlled value and onChange; start blank for independent work or preserve the user-provided original beside the editable copy.",
      "Local feedback verifies explicit objective rules only. Meaning, accuracy, style, and reasoning require a model or verified reviewer in a later user-approved turn.",
      "Offer an explicit stageDraft action for review; include the exact edited text and task context, never send automatically.",
    ],
    tokenBindings: ["--ui-input", "--ui-border", "--ui-focus", "--ui-text"],
    aliases: ["textarea", "multiline"],
    stories: [
      { id: "textarea-default", title: "Writing Draft", description: "Multi-line revision editor.", code: '<Textarea label="Your Rewrite" rows={3} value="We postponed the release until Thursday to add a regression test." />' },
      { id: "textarea-review", title: "Edit and Prepare Review", description: "Editable copy, factual length feedback, user-controlled review request.",
        code: 'const [draft,setDraft]=useState(""); return <Stack gap="sm"><Textarea label="Your draft" value={draft} onChange={setDraft}/><Text variant="caption" text={String(draft.length)+" characters (local count)"}/><Button label="Prepare review" disabled={!draft.trim()||draft.length>3900} stageDraft={"Please review the draft for clarity and reasoning: "+draft}/></Stack>' },
    ],
  },
  {
    name: "Select",
    category: "input",
    version: "1.0.0",
    summary: "Accessible dropdown selector for 4+ options.",
    promptUsage: "Select(label?, options=[string|{value,label}], value, disabled?, onChange)",
    designRules: ["Use Select when there are 5+ options; use Tabs or Radio when there are 2–4."],
    tokenBindings: ["--ui-input", "--ui-border", "--ui-focus", "--ui-text"],
    aliases: ["select", "dropdown"],
    stories: [
      { id: "select-default", title: "Select Control", description: "Consistent 36px dropdown.", code: '<Select label="Feedback Language" value="zh" options={[{value:"zh",label:"中文解析"},{value:"en",label:"English only"}]} />' },
    ],
  },

  // ── Graphics & Motion (2) ─────────────────────────────────────────────
  {
    name: "Scene",
    category: "graphics",
    version: "1.0.0",
    summary: "Theme-aware vector SVG scene with safe geometry primitives and optional click/drag interaction.",
    promptUsage: 'Scene(viewBox="0 0 360 180", label?, onPoint?) with lowercase SVG children (<rect>, <circle>, <line>, <path>, <polygon>, <text>)',
    designRules: ['Prefer fill="currentColor" or var(--ui-accent) for neutral labels so light and dark themes stay legible.'],
    tokenBindings: ["--ui-surface", "--ui-surface-raised", "--ui-border", "--ui-text", "--ui-accent"],
    aliases: ["scene", "svg", "diagram", "canvas"],
    stories: [
      { id: "scene-vector", title: "Vector Scene", description: "Responsive SVG diagram.", code: '<Scene viewBox="0 0 320 120" label="Vector Diagram"><line x1={20} y1={100} x2={300} y2={100} stroke="currentColor" /><circle cx={160} cy={50} r={14} fill="#0ea5e9" /></Scene>' },
    ],
  },
  {
    name: "Timeline",
    category: "graphics",
    version: "1.0.0",
    summary: "Playable time controller with play/pause, scrubber, speed selector, and elapsed readout.",
    promptUsage: "Timeline(durationMs, positionMs, label?, playing?, onSeek, onTogglePlay?)",
    designRules: ["durationMs and positionMs are always integer milliseconds (100..60000)."],
    tokenBindings: ["--ui-surface", "--ui-border", "--ui-action", "--ui-accent"],
    aliases: ["timeline", "playback"],
    stories: [
      { id: "timeline-default", title: "Playback Timeline", description: "Interactive time scrubber.", code: '<Timeline label="Simulation" durationMs={3000} positionMs={1200} playing={false} />' },
    ],
  },
]);

const COMPONENT_BY_ALIAS = new Map<string, BetterMeUiComponentName>();
for (const spec of BETTERME_UI_CATALOG_SPECS) {
  COMPONENT_BY_ALIAS.set(spec.name, spec.name);
  COMPONENT_BY_ALIAS.set(spec.name.toLowerCase(), spec.name);
  for (const alias of spec.aliases ?? []) {
    COMPONENT_BY_ALIAS.set(alias.toLowerCase(), spec.name);
  }
}

const SAFE_SVG_TAG_SET = new Set<string>(SAFE_SVG_PRIMITIVE_TAGS);

export function resolveCatalogComponentName(raw: string): BetterMeUiComponentName | undefined {
  return COMPONENT_BY_ALIAS.get(raw) ?? COMPONENT_BY_ALIAS.get(raw.toLowerCase());
}

export function isSafeSvgPrimitiveTag(tag: string): tag is SafeSvgPrimitiveTag {
  return SAFE_SVG_TAG_SET.has(tag.toLowerCase());
}

export function getUiComponentSpec(name: BetterMeUiComponentName): BetterMeUiComponentSpec {
  const found = BETTERME_UI_CATALOG_SPECS.find((s) => s.name === name);
  if (!found) throw new Error(`Unknown BetterMe UI component: ${name}`);
  return found;
}

// ── Validated ViewIR Tree Types ─────────────────────────────────────────
export interface InteractiveUiCallbackRef {
  __bmCb: string;
}

export type InteractiveUiPropValue =
  | null
  | boolean
  | number
  | string
  | InteractiveUiCallbackRef
  | InteractiveUiPropValue[]
  | { [key: string]: InteractiveUiPropValue };

export interface InteractiveUiElementNode {
  kind: "element";
  tag: BetterMeUiComponentName | SafeSvgPrimitiveTag | "Fragment";
  props: Record<string, InteractiveUiPropValue>;
  children: InteractiveUiNode[];
}

export type InteractiveUiNode = string | InteractiveUiElementNode;

export interface MetricNumericPresentation {
  label: string;
  value: number;
  unit?: string;
  fractionDigits: number;
  reserveIntegerDigits: number;
  motion: "auto" | "none";
}

/** Versioned, opt-in presentation only: never parse legacy strings or round
 * away accepted precision, and preserve a legacy delta/invalid shape intact. */
export function resolveMetricNumericPresentation(props: Readonly<Record<string, InteractiveUiPropValue>>): MetricNumericPresentation | null {
  const { numericDisplay, label, value, unit, delta, motion } = props;
  const fractionDigits = props.fractionDigits ?? 0;
  const reserveIntegerDigits = props.reserveIntegerDigits ?? 3;
  if (numericDisplay !== "intl-v1" || (motion !== "auto" && motion !== "none") || typeof label !== "string" || !label.trim() ||
      typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER ||
      (unit !== undefined && typeof unit !== "string") || (delta !== undefined && delta !== null && delta !== "") ||
      typeof fractionDigits !== "number" || !Number.isInteger(fractionDigits) || fractionDigits < 0 || fractionDigits > 6 ||
      typeof reserveIntegerDigits !== "number" || !Number.isInteger(reserveIntegerDigits) || reserveIntegerDigits < 1 || reserveIntegerDigits > 16 ||
      Number(value.toFixed(fractionDigits)) !== value) return null;
  return { label, value, unit, motion, fractionDigits, reserveIntegerDigits };
}

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype", "dangerouslySetInnerHTML"]);

function isSafeColorOrPropString(key: string, value: string): boolean {
  if (value.length > INTERACTIVE_UI_LIMITS.maxStringChars) return false;
  const lowerKey = key.toLowerCase();
  if (lowerKey === "href" || lowerKey === "src" || lowerKey === "xlink:href") {
    return false;
  }
  if (/^\s*(?:javascript|vbscript|data:text\/html):/i.test(value)) {
    return false;
  }
  return true;
}

function sanitizePropValue(key: string, value: unknown, depth: number): InteractiveUiPropValue | undefined {
  if (depth > 12 || value === undefined) return undefined;
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") return isSafeColorOrPropString(key, value) ? value : undefined;
  if (Array.isArray(value)) {
    if (value.length > 512) return undefined;
    const out: InteractiveUiPropValue[] = [];
    for (const item of value) {
      const cleaned = sanitizePropValue(key, item, depth + 1);
      if (cleaned !== undefined) out.push(cleaned);
    }
    return out;
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return undefined;
    const obj = value as Record<string, unknown>;
    if (typeof obj.__bmCb === "string" && Object.keys(obj).length === 1 && /^cb_\d{1,6}$/.test(obj.__bmCb)) {
      return { __bmCb: obj.__bmCb };
    }
    const keys = Object.keys(obj);
    if (keys.length > 64) return undefined;
    const out: Record<string, InteractiveUiPropValue> = {};
    for (const k of keys) {
      if (UNSAFE_KEYS.has(k) || k.length > 64) continue;
      const cleaned = sanitizePropValue(k, obj[k], depth + 1);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return undefined;
}

export function validateInteractiveUiTree(raw: unknown): InteractiveUiElementNode | null {
  let nodeCount = 0;

  function visit(entry: unknown, depth: number, insideScene: boolean): InteractiveUiNode | null {
    if (depth > INTERACTIVE_UI_LIMITS.maxDepth) return null;
    if (entry === null || entry === undefined || typeof entry === "boolean") return null;
    if (typeof entry === "number") return Number.isFinite(entry) ? String(entry) : null;
    if (typeof entry === "string") {
      if (entry.length > INTERACTIVE_UI_LIMITS.maxStringChars) return entry.slice(0, INTERACTIVE_UI_LIMITS.maxStringChars);
      return entry;
    }
    if (typeof entry !== "object" || Array.isArray(entry)) return null;
    if (++nodeCount > INTERACTIVE_UI_LIMITS.maxNodesPerBlock) return null;

    const obj = entry as Record<string, unknown>;
    if (obj.kind !== "element" || typeof obj.tag !== "string") return null;

    let resolvedTag: InteractiveUiElementNode["tag"] | undefined;
    const rawTag = obj.tag;
    if (rawTag === "Fragment") {
      resolvedTag = "Fragment";
    } else if (insideScene && isSafeSvgPrimitiveTag(rawTag) && rawTag.toLowerCase() !== "svg") {
      resolvedTag = rawTag.toLowerCase() as SafeSvgPrimitiveTag;
    } else {
      resolvedTag = resolveCatalogComponentName(rawTag);
    }
    if (!resolvedTag) return null;

    const rawProps = obj.props && typeof obj.props === "object" && !Array.isArray(obj.props)
      ? (obj.props as Record<string, unknown>)
      : {};
    const props: Record<string, InteractiveUiPropValue> = {};
    for (const key of Object.keys(rawProps)) {
      if (UNSAFE_KEYS.has(key) || key === "children" || key.length > 64) continue;
      if (key === "style") continue; // Host tokens own all CSS; never forward raw inline style objects
      const cleaned = sanitizePropValue(key, rawProps[key], 0);
      if (cleaned !== undefined) props[key] = cleaned;
    }

    if (resolvedTag === "Metric" && !resolveMetricNumericPresentation(props)) {
      // Invalid or unversioned decoration falls back to the unchanged legacy
      // value/label/unit/delta view rather than admitting a coerced value.
      delete props.numericDisplay;
      delete props.motion;
      delete props.fractionDigits;
      delete props.reserveIntegerDigits;
    }

    const nextInsideScene = insideScene || resolvedTag === "Scene";
    const rawChildren = Array.isArray(obj.children) ? obj.children : [];
    if (rawChildren.length > INTERACTIVE_UI_LIMITS.maxChildrenPerNode) return null;
    const children: InteractiveUiNode[] = [];
    for (const child of rawChildren) {
      const validated = visit(child, depth + 1, nextInsideScene);
      if (validated !== null) children.push(validated);
    }

    return { kind: "element", tag: resolvedTag, props, children };
  }

  const root = visit(raw, 0, false);
  if (!root) return null;
  if (typeof root === "string") {
    return { kind: "element", tag: "Text", props: { text: root }, children: [] };
  }
  return root;
}

export const InteractiveUiModeSchema = z.enum(["auto", "interactive", "text"]);
export type InteractiveUiMode = z.infer<typeof InteractiveUiModeSchema>;

/**
 * Generates the concise (~30-line) model authoring prompt directly from the
 * 24-component registry. Designed for high first-pass yield across GPT,
 * DeepSeek, Gemini, Claude, and local models with zero JSON-string boilerplate.
 */
export function buildCompactUiCatalogPrompt(mode: InteractiveUiMode = "auto"): string {
  if (mode === "text") {
    return "[BetterMe UI Mode: text-only]\nReply clearly in plain Markdown. Do not emit ```bm-ui interactive blocks.";
  }

  const modeLead =
    mode === "interactive"
      ? "Prefer interaction when it genuinely helps the user act, learn, compare, edit, or explore."
      : "Plain Markdown for greetings, brief Q&A or uncertain goals, live roleplay (standup/interview); ```bm-ui for reading/vocab drills, draft rewrite/polish, code/writing review, comparisons, calculators.";

  return [
    `[BetterMe Interactive UI · Catalog v${BETTERME_UI_CATALOG_VERSION}]`,
    "Use user language; no filler/protocol labels.",
    modeLead,
    "Syntax: standalone ```bm-ui fence; sync JSX/hooks/return or bare JSX; closing ``` own line. No imports/network/DOM/timers/actions.",
    "State: declare before return (`const [draft,setDraft]=useState(\"\")`); `useValue(key,init)` shared; no undeclared names; globals locale (zh|en), theme (light|dark), reducedMotion.",
    "Layout: `Stack(gap=sm|md|lg,surface=none|subtle)`, `Row(gap,justify=start|between|end,wrap)`, `Grid(min=140|cols=2..4)`, `Divider(label?)`, `Callout(title?,tone,highlightText?)`.",
    "Display: `Heading(text,level=1..3)`, `Text(text?,variant=body|muted|caption|formula|code,tone?,lang?)`, `Badge(label,tone)`, `Metric(label,value,unit?,delta?,size=sm|md|lg,tone?)`, `Progress(value,max,label?,unit?)`, `Chart(kind=bar|line,labels,data|series,unit?,activeIndex?,onSelect?)`, `Table(columns,rows)`, `Accordion(title,defaultOpen=false,badge?)`.",
    'Metric opt-in: numericDisplay="intl-v1",motion=auto|none,fractionDigits=0..6; exact number, no delta; auto discrete.',
    "Controls: `Button(label,variant=primary|secondary|ghost|danger,size=sm|md,disabled?,stageDraft?,onClick)`, `Radio(label?,options,value,onChange,disabled?)`, `Tabs(options,value,onChange)`, `Checkbox(label,checked,description?,onChange)`, `Switch(label,checked,onChange)`, `Slider(label,min,max,step,value,unit?,onChange)`, `Input(label?,value,placeholder?,type?,onChange)`, `Textarea(label?,value,placeholder?,rows?,onChange)`, `Select(label?,options,value,onChange)`.",
    "Graphics: `Scene(viewBox=\"0 0 360 180\",label?,onPoint?)` + SVG rect/circle/line/path/polygon/text; `Timeline(durationMs,positionMs,label?,playing?,onSeek,onTogglePlay?)`.",
    "Design: native tokens, responsive Row/Grid, no dup headings, compact Progress (not giant Metric), 1 primary CTA, Radio/Tabs for choices, Accordion for details. Prose outside fences.",
    "Exercises start unanswered; explicit submit reveals feedback (Callout highlightText). Open answers/revisions use controlled Input/Textarea onChange(v), preserve original beside edit/compare, allow reset.",
    "Patterns: (1) Drill/Reading/Vocab: Radio/Checkbox + Submit -> Callout(highlightText) + Progress. (2) Rewrite/Polish: never static revised prose alone—Callout(Original) + Tabs variants or editable Textarea(draft) + Reset + Button(stageDraft). (3) Review/Writing (code/email): rubric Checkboxes + Textarea(draft) + Reset + Button(stageDraft).",
    "Local logic checks exact answers, counts and explicit rules only; do not claim semantic accuracy, quality grades, model evaluation, saved files or tools. Keyword matches are not semantic grades. Stage current exact answer/draft plus task context and review request (<=4000 chars) via Button stageDraft on explicit click; user reviews and sends next turn. Never auto-send or silently truncate.",
    "HTML fallback only if catalog insufficient: offline ```bm-html, --ui-* tokens, no URLs/fetch. If dynamics unsupported, explain limits; never promise execution.",
  ].join("\n");
}
