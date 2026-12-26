import { compositionStepperFields, projectCompositionStepper } from "./reply-composition-stepper.js";
export { projectCompositionStepper, type CompositionStepperProjection } from "./reply-composition-stepper.js";
import { TextReviewBlockSchema } from "./text-review.js";
import { compositionEditorFields, compositionTextInsertFields, compositionTextResetFields, compositionTextCheckFields, compositionDraftButtonFields, compositionEditorLimit, MAX_COMPOSITION_EDITORS, hasCompositionTextEditor, compositionTextResetTargets } from "./reply-composition-text.js";
export { compositionEditorLimit, MAX_COMPOSITION_EDITOR_LENGTH, MAX_COMPOSITION_EDITORS, hasCompositionTextEditor, compositionTextResetTargets, applyCompositionTextInsert, applyCompositionTextReset, applyCompositionTextResetGroup, evaluateCompositionTextChecks, buildCompositionDraftPrompt } from "./reply-composition-text.js";
import { z } from "zod";
import { ProgramUiBlockSchema, ProgramUiModelDraftSchema } from "./program-ui.js";
import { CompositionToneSchema, compositionLayoutFields, compositionSceneFields, compositionLocalButtonFields,
  compositionSceneFormulas, compositionLocalReferences, projectCompositionScene, checkCompositionSceneRelations, MAX_BOUND_PATH_COORDINATES } from "./reply-composition-primitives.js";
export { checkCompositionSceneRelations, projectCompositionScene, applyCompositionLocalButton, isSafeCompositionPath, compositionSceneFormulas, compositionLocalReferences, type CompositionSceneProjection, type ProjectedCompositionShape } from "./reply-composition-primitives.js";

/**
 * Versioned declarative presentation contract (`ReplyDocument v1.0`).
 *
 * Separates agent expression (structured UI blocks embedded inline with Markdown)
 * from agent runtime execution (permissions, budgets, receipts, AG-UI events).
 * Never executes arbitrary JSX/MDX/HTML/JS. Unvalidated streaming blocks render
 * strictly as non-interactive placeholders; malformed closed blocks degrade
 * individually without retrying the surrounding valid reply.
 */

export const REPLY_DOCUMENT_VERSION = "1.0" as const;

export const MAX_REPLY_UI_BLOCK_BYTES = 32 * 1024;
export const MAX_REPLY_UI_ARRAY_ITEMS = 64;
export const MAX_REPLY_FORMULA_LENGTH = 256;
export const MAX_REPLY_BLOCK_STATES = 128;

export const InteractionRiskTierSchema = z.enum([
  "local_only",
  "continue_turn",
  "read_authorized",
  "external_write",
]);
export type InteractionRiskTier = z.infer<typeof InteractionRiskTierSchema>;

export const ReplyBlockIdSchema = z.string().regex(/^[a-zA-Z0-9:_-]{1,96}$/);
export type ReplyBlockId = z.infer<typeof ReplyBlockIdSchema>;

const RESERVED_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const REPLY_UI_FENCE_LANGS = new Set(["bm-ui", "betterme-ui", "reply-ui"]);
const SAFE_FORMULA_FUNCS = new Set(["min", "max", "round", "floor", "ceil", "abs", "sin", "cos", "sqrt", "clamp", "gt", "gte", "eq", "choose"]);
const SAFE_VAR_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,47}$/;

const textEncoder = new TextEncoder();

export function isReplyUiFenceLang(lang: string): boolean {
  return REPLY_UI_FENCE_LANGS.has(lang.trim().split(/\s+/u)[0]?.toLowerCase() ?? "");
}

export function deriveReplyBlockId(
  messageId: string,
  blockIndex: number,
  kind = "ui",
  version = REPLY_DOCUMENT_VERSION,
): ReplyBlockId {
  const safeKind = kind.replace(/[^a-zA-Z0-9_-]/gu, "").slice(0, 16) || "ui";
  const safeVer = version.replace(/[^a-zA-Z0-9_-]/gu, "_").slice(0, 8) || "1_0";
  const idx = Math.max(0, Math.floor(blockIndex));
  const suffix = `:${safeKind}:${idx}:v${safeVer}`;
  const maxMsgLen = Math.max(1, 96 - suffix.length);
  const safeMsg = messageId.replace(/[^a-zA-Z0-9:_-]/gu, "_").slice(0, maxMsgLen) || "stream";
  return `${safeMsg}${suffix}`;
}

export function dedupeStreamBlockSequence(prevSeq: number, nextSeq: number): boolean {
  return Number.isInteger(nextSeq) && nextSeq > prevSeq;
}

function hasUnsafeKeys(value: unknown, depth = 0): boolean {
  if (depth > 24) return true;
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasUnsafeKeys(item, depth + 1));
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return true;
  for (const key of Object.keys(value)) {
    if (RESERVED_KEYS.has(key)) return true;
    if (hasUnsafeKeys((value as Record<string, unknown>)[key], depth + 1)) return true;
  }
  return false;
}

// ── Safe Pure Arithmetic Formula Evaluator (no eval / no Function) ───
type Token =
  | { type: "number"; value: number }
  | { type: "ident"; value: string }
  | { type: "op"; value: "+" | "-" | "*" | "/" }
  | { type: "paren"; value: "(" | ")" }
  | { type: "comma" };

export function tokenizeFormula(formula: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  const len = formula.length;
  while (i < len) {
    const ch = formula[i]!;
    if (/\s/u.test(ch)) {
      i++;
      continue;
    }
    if ((ch >= "0" && ch <= "9") || ch === ".") {
      let j = i;
      let dots = 0;
      while (j < len && ((formula[j]! >= "0" && formula[j]! <= "9") || formula[j] === ".")) {
        if (formula[j] === ".") dots++;
        j++;
      }
      if (dots > 1) return null;
      const num = Number(formula.slice(i, j));
      if (!Number.isFinite(num)) return null;
      tokens.push({ type: "number", value: num });
      i = j;
      continue;
    }
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_") {
      let j = i + 1;
      while (
        j < len &&
        ((formula[j]! >= "a" && formula[j]! <= "z") ||
          (formula[j]! >= "A" && formula[j]! <= "Z") ||
          (formula[j]! >= "0" && formula[j]! <= "9") ||
          formula[j] === "_")
      ) {
        j++;
      }
      const name = formula.slice(i, j);
      if (!SAFE_VAR_NAME_RE.test(name) || RESERVED_KEYS.has(name)) return null;
      tokens.push({ type: "ident", value: name });
      i = j;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push({ type: "paren", value: ch });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i++;
      continue;
    }
    return null;
  }
  return tokens;
}

export function validateSafeFormula(
  formula: string,
  declaredVarIds: ReadonlySet<string>,
): { ok: true } | { ok: false; reason: string } {
  if (typeof formula !== "string" || !formula.trim() || formula.length > MAX_REPLY_FORMULA_LENGTH) {
    return { ok: false, reason: "formula length invalid" };
  }
  const tokens = tokenizeFormula(formula);
  if (!tokens || tokens.length === 0) {
    return { ok: false, reason: "formula contains invalid tokens" };
  }
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseExpr = (depth: number): string | null => {
    if (depth > 16) return "formula nesting too deep";
    const leftErr = parseTerm(depth + 1);
    if (leftErr) return leftErr;
    while (pos < tokens.length) {
      const tok = peek();
      if (tok?.type !== "op" || (tok.value !== "+" && tok.value !== "-")) break;
      consume();
      const rightErr = parseTerm(depth + 1);
      if (rightErr) return rightErr;
    }
    return null;
  };

  const parseTerm = (depth: number): string | null => {
    if (depth > 16) return "formula nesting too deep";
    const leftErr = parseUnary(depth + 1);
    if (leftErr) return leftErr;
    while (pos < tokens.length) {
      const tok = peek();
      if (tok?.type !== "op" || (tok.value !== "*" && tok.value !== "/")) break;
      consume();
      const rightErr = parseUnary(depth + 1);
      if (rightErr) return rightErr;
    }
    return null;
  };

  const parseUnary = (depth: number): string | null => {
    if (depth > 16) return "formula nesting too deep";
    const tok = peek();
    if (tok?.type === "op" && (tok.value === "-" || tok.value === "+")) {
      consume();
      return parseUnary(depth + 1);
    }
    return parsePrimary(depth + 1);
  };

  const parsePrimary = (depth: number): string | null => {
    if (depth > 16) return "formula nesting too deep";
    const tok = peek();
    if (!tok) return "unexpected end of formula";
    if (tok.type === "number") {
      consume();
      return null;
    }
    if (tok.type === "paren" && tok.value === "(") {
      consume();
      const innerErr = parseExpr(depth + 1);
      if (innerErr) return innerErr;
      const close = consume();
      if (close?.type !== "paren" || close.value !== ")") return "unbalanced parentheses";
      return null;
    }
    if (tok.type === "ident") {
      consume();
      const next = peek();
      if (next?.type === "paren" && next.value === "(") {
        if (!SAFE_FORMULA_FUNCS.has(tok.value)) return `unsupported function: ${tok.value}`;
        consume();
        if (peek()?.type === "paren" && (peek() as { type: "paren"; value: "(" | ")" }).value === ")") {
          return `function ${tok.value} requires arguments`;
        }
        let argCount = 0;
        while (pos < tokens.length) {
          const argErr = parseExpr(depth + 1);
          if (argErr) return argErr;
          argCount++;
          const sep = peek();
          if (sep?.type === "comma") {
            consume();
            continue;
          }
          break;
        }
        const close = consume();
        if (close?.type !== "paren" || close.value !== ")" || argCount === 0) {
          return `invalid call to ${tok.value}`;
        }
        switch (tok.value) {
          case "min":
          case "max":
            if (argCount < 1) return `${tok.value} requires at least 1 argument`;
            break;
          case "round":
            if (argCount < 1 || argCount > 2) return "round requires 1 or 2 arguments";
            break;
          case "floor":
          case "ceil":
          case "abs":
          case "sin":
          case "cos":
          case "sqrt":
            if (argCount !== 1) return `${tok.value} requires 1 argument`;
            break;
          case "gt":
          case "gte":
          case "eq":
            if (argCount !== 2) return "comparison requires 2 arguments";
            break;
          case "choose":
          case "clamp":
            if (argCount !== 3) return "clamp requires 3 arguments";
            break;
          default:
            return `unsupported function: ${tok.value}`;
        }
        return null;
      }
      if (!declaredVarIds.has(tok.value)) {
        return `undeclared variable: ${tok.value}`;
      }
      return null;
    }
    return "unexpected token in formula";
  };

  const err = parseExpr(0);
  if (err) return { ok: false, reason: err };
  if (pos !== tokens.length) return { ok: false, reason: "unexpected trailing tokens" };
  return { ok: true };
}

/** Extract only identifiers used as parameters, not arithmetic function names. */
export function replyFormulaVariables(formula: string): string[] {
  const tokens=tokenizeFormula(formula)??[];
  return [...new Set(tokens.flatMap((token,index)=>{
    const next=tokens[index+1];
    return token.type==="ident" && !(next?.type==="paren"&&next.value==="(")?[token.value]:[];
  }))];
}

export function evaluateSafeFormula(formula: string, vars: Readonly<Record<string, number>>): number | null {
  if (typeof formula !== "string" || !formula.trim() || formula.length > MAX_REPLY_FORMULA_LENGTH) {
    return null;
  }
  const tokens = tokenizeFormula(formula);
  if (!tokens || tokens.length === 0) return null;
  return evaluateFormulaTokens(tokens, vars);
}

/** Plot expressions use degrees. Keep ordinary reply-document formulas in radians. */
export function evaluatePlotFormula(formula:string,vars:Readonly<Record<string,number>>):number|null {
  return preparePlotFormula(formula)?.(vars) ?? null;
}

// Tokenize once for all samples in one bounded plot evaluation.
export function preparePlotFormula(formula:string) {
  if (!formula || formula.length > MAX_REPLY_FORMULA_LENGTH) return;
  const tokens=tokenizeFormula(formula);
  if(tokens?.length)return (vars:Readonly<Record<string,number>>)=>evaluateFormulaTokens(tokens,vars,Math.PI/180);
}

function evaluateFormulaTokens(tokens:readonly Token[],vars:Readonly<Record<string,number>>,angleScale=1):number|null {
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseExpr = (depth: number, active = true): number | null => {
    if (depth > 16) return null;
    let left = parseTerm(depth + 1, active);
    if (left === null) return null;
    while (pos < tokens.length) {
      const tok = peek();
      if (tok?.type !== "op" || (tok.value !== "+" && tok.value !== "-")) break;
      consume();
      const right = parseTerm(depth + 1, active);
      if (right === null) return null;
      left = active ? (tok.value === "+" ? left + right : left - right) : 0;
      if (!Number.isFinite(left)) return null;
    }
    return left;
  };

  const parseTerm = (depth: number, active = true): number | null => {
    if (depth > 16) return null;
    let left = parseUnary(depth + 1, active);
    if (left === null) return null;
    while (pos < tokens.length) {
      const tok = peek();
      if (tok?.type !== "op" || (tok.value !== "*" && tok.value !== "/")) break;
      consume();
      const right = parseUnary(depth + 1, active);
      if (right === null) return null;
      if (!active) { left = 0; continue; }
      if (tok.value === "/") {
        if (right === 0) return null;
        left /= right;
      } else {
        left *= right;
      }
      if (!Number.isFinite(left)) return null;
    }
    return left;
  };

  const parseUnary = (depth: number, active = true): number | null => {
    if (depth > 16) return null;
    const tok = peek();
    if (tok?.type === "op" && tok.value === "-") {
      consume();
      const val = parseUnary(depth + 1, active);
      return val === null ? null : -val;
    }
    if (tok?.type === "op" && tok.value === "+") {
      consume();
      return parseUnary(depth + 1, active);
    }
    return parsePrimary(depth + 1, active);
  };

  const parsePrimary = (depth: number, active = true): number | null => {
    if (depth > 16) return null;
    const tok = peek();
    if (!tok) return null;
    if (tok.type === "number") {
      consume();
      return active ? tok.value : 0;
    }
    if (tok.type === "paren" && tok.value === "(") {
      consume();
      const val = parseExpr(depth + 1, active);
      const close = consume();
      if (val === null || close?.type !== "paren" || close.value !== ")") return null;
      return val;
    }
    if (tok.type === "ident") {
      consume();
      const next = peek();
      if (next?.type === "paren" && next.value === "(") {
        if (!SAFE_FORMULA_FUNCS.has(tok.value)) return null;
        consume();
        const args: number[] = [];
        if (peek()?.type === "paren" && (peek() as { type: "paren"; value: "(" | ")" }).value === ")") {
          return null;
        }
        while (pos < tokens.length) {
          // Still parse and validate both branches, but only evaluate the
          // selected branch. This permits safe guards against divide by zero.
          const branchActive = active && (tok.value !== "choose" || args.length === 0 ||
            (args.length === 1 ? args[0] !== 0 : args[0] === 0));
          const arg = parseExpr(depth + 1, branchActive);
          if (arg === null) return null;
          args.push(arg);
          const sep = peek();
          if (sep?.type === "comma") {
            consume();
            continue;
          }
          break;
        }
        const close = consume();
        if (close?.type !== "paren" || close.value !== ")" || args.length === 0) return null;
        let out: number;
        switch (tok.value) {
          case "min":
            out = Math.min(...args);
            break;
          case "max":
            out = Math.max(...args);
            break;
          case "round":
            if (args.length === 1) out = Math.round(args[0]!);
            else if (args.length === 2) {
              const factor = 10 ** Math.max(0, Math.min(6, Math.round(args[1]!)));
              out = Math.round(args[0]! * factor) / factor;
            } else return null;
            break;
          case "floor":
            if (args.length !== 1) return null;
            out = Math.floor(args[0]!);
            break;
          case "ceil":
            if (args.length !== 1) return null;
            out = Math.ceil(args[0]!);
            break;
          case "abs":
            if (args.length !== 1) return null;
            out = Math.abs(args[0]!);
            break;
          case "sin":
          case "cos":
          case "sqrt":
            if (args.length !== 1) return null;
            // Ordinary formulas use radians. Invalid real roots fail closed; the
            // existing lazy choose branch may guard an inactive domain.
            if (tok.value === "sqrt" && args[0]! < 0) return null;
            out = tok.value === "sin" ? Math.sin(args[0]!*angleScale) : tok.value === "cos" ? Math.cos(args[0]!*angleScale) : Math.sqrt(args[0]!);
            break;
          case "gt":
          case "gte":
          case "eq":
            if (args.length !== 2) return null;
            out = Number(tok.value === "gt" ? args[0]! > args[1]! : tok.value === "gte" ? args[0]! >= args[1]! : args[0] === args[1]);
            break;
          case "choose":
            if (args.length !== 3) return null;
            out = args[0] !== 0 ? args[1]! : args[2]!;
            break;
          case "clamp":
            if (args.length !== 3) return null;
            out = Math.min(Math.max(args[0]!, args[1]!), args[2]!);
            break;
          default:
            return null;
        }
        return !active ? 0 : Number.isFinite(out) ? out : null;
      }
      if (!Object.hasOwn(vars, tok.value)) return null;
      const value = vars[tok.value];
      return typeof value === "number" && Number.isFinite(value) ? (active ? value : 0) : null;
    }
    return null;
  };

  const result = parseExpr(0);
  if (result === null || pos !== tokens.length || !Number.isFinite(result)) return null;
  return result;
}

// ── P1 Core Declarative Block Schemas ────────────────────────────────
const blockMetaShape = {
  blockId: ReplyBlockIdSchema.optional(),
  version: z.literal(REPLY_DOCUMENT_VERSION).optional(),
  title: z.string().trim().min(1).max(120).optional(),
  subtitle: z.string().trim().max(240).optional(),
};

const ComparisonCellSchema = z.union([z.string().max(240), z.number().finite()]);

export const ComparisonBlockSchema = z.object({
  ...blockMetaShape,
  kind: z.literal("comparison"),
  columns: z
    .array(
      z.object({
        key: z.string().trim().min(1).max(48),
        label: z.string().trim().min(1).max(64),
        align: z.enum(["left", "center", "right"]).optional(),
        sortable: z.boolean().optional(),
      }).strict(),
    )
    .min(1)
    .max(12),
  rows: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(64).optional(),
        label: z.string().trim().min(1).max(120),
        badge: z.string().trim().max(40).optional(),
        highlight: z.boolean().optional(),
        values: z.record(z.string().min(1).max(48), ComparisonCellSchema),
        prompt: z.string().trim().min(1).max(800).optional(),
      }).strict(),
    )
    .min(1)
    .max(MAX_REPLY_UI_ARRAY_ITEMS),
  defaultSort: z
    .object({
      key: z.string().trim().min(1).max(48),
      dir: z.enum(["asc", "desc"]).optional(),
    }).strict()
    .optional(),
}).strict();
export type ComparisonBlock = z.infer<typeof ComparisonBlockSchema>;

export const ChartBlockSchema = z.object({
  ...blockMetaShape,
  kind: z.literal("chart"),
  chartType: z.enum(["bar", "radar", "line", "donut"]),
  unit: z.string().trim().max(24).optional(),
  series: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(64),
        color: z.string().regex(/^#[0-9a-fA-F]{3,8}$/u).optional(),
        data: z
          .array(
            z.object({
              label: z.string().trim().min(1).max(64),
              value: z.number().finite().nullable(),
              status: z.enum(["missing", "na"]).optional(),
              note: z.string().trim().max(200).optional(),
            }).strict().refine(
              (pt) => pt.value === null || pt.status === undefined,
              "status is only valid when value is null",
            ),
          )
          .min(1)
          .max(MAX_REPLY_UI_ARRAY_ITEMS),
      }).strict(),
    )
    .min(1)
    .max(6),
  footnote: z.string().trim().max(240).optional(),
}).strict().superRefine((block, ctx) => {
  block.series.forEach((s, sIdx) => {
    const seen = new Set<string>();
    s.data.forEach((pt, dIdx) => {
      if (seen.has(pt.label)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["series", sIdx, "data", dIdx, "label"],
          message: `duplicate chart label: ${pt.label}`,
        });
      }
      seen.add(pt.label);
    });
  });
});
export type ChartBlock = z.infer<typeof ChartBlockSchema>;

/** One denominator for every donut projection. Null is an invalid chart, not zero.
 * Explicit n/a values are excluded from the population; unknown values make it partial. */
export function deriveReplyDonut(block: ChartBlock): { total:number; partial:boolean } | null {
  if (block.chartType !== "donut" || block.series.length !== 1) return null;
  const points = block.series[0]!.data;
  if(points.some(point => point.value !== null && point.value < 0)) return null;
  const total = points.reduce((sum,point)=>sum+(point.value??0),0);
  return Number.isFinite(total)?{total,partial:points.some(point=>point.value===null&&point.status!=="na")}:null;
}


export const TimelineBlockSchema = z.object({
  ...blockMetaShape,
  kind: z.literal("timeline"),
  items: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(64).optional(),
        period: z.string().trim().min(1).max(64),
        title: z.string().trim().min(1).max(120),
        subtitle: z.string().trim().max(160).optional(),
        detail: z.string().trim().max(800).optional(),
        status: z.enum(["done", "active", "next", "risk"]).optional(),
        tags: z.array(z.string().trim().min(1).max(32)).max(6).optional(),
      }).strict(),
    )
    .min(1)
    .max(MAX_REPLY_UI_ARRAY_ITEMS),
}).strict();
export type TimelineBlock = z.infer<typeof TimelineBlockSchema>;

export const CalculatorBlockSchema = z.object({
  ...blockMetaShape,
  kind: z.literal("calculator"),
  inputs: z
    .array(
      z.object({
        id: z.string().regex(SAFE_VAR_NAME_RE),
        label: z.string().trim().min(1).max(64),
        min: z.number().finite(),
        max: z.number().finite(),
        step: z.number().positive().finite().optional(),
        defaultValue: z.number().finite(),
        unit: z.string().trim().max(24).optional(),
      }).strict()
        .refine((item) => item.max > item.min, "max must be greater than min")
        .refine(
          (item) => item.defaultValue >= item.min && item.defaultValue <= item.max,
          "defaultValue must be within [min, max]",
        )
        .refine(
          (item) => item.step === undefined || item.step <= item.max - item.min,
          "step must not exceed max - min",
        ),
    )
    .min(1)
    .max(12),
  outputs: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(64),
        formula: z.string().trim().min(1).max(MAX_REPLY_FORMULA_LENGTH),
        unit: z.string().trim().max(24).optional(),
        precision: z.number().int().min(0).max(4).optional(),
        highlight: z.boolean().optional(),
        note: z.string().trim().max(200).optional(),
      }).strict(),
    )
    .min(1)
    .max(12),
  actionPromptTemplate: z.string().trim().min(1).max(800).optional(),
}).strict().superRefine((block, ctx) => {
  const declaredIds = new Set<string>();
  block.inputs.forEach((input, idx) => {
    if (declaredIds.has(input.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["inputs", idx, "id"],
        message: `duplicate calculator input id: ${input.id}`,
      });
    }
    declaredIds.add(input.id);
  });
  block.outputs.forEach((output, idx) => {
    const check = validateSafeFormula(output.formula, declaredIds);
    if (!check.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["outputs", idx, "formula"],
        message: check.reason,
      });
    }
  });
});
export type CalculatorBlock = z.infer<typeof CalculatorBlockSchema>;

/** A generic bounded numerical experiment, not a domain workflow or executable
 * mini-app. Frame 0 evaluates initial expressions; step t=1..steps computes all
 * next expressions from the SAME previous frame. All views project one history. */
const SimulationId = z.string().regex(SAFE_VAR_NAME_RE).refine(id => !RESERVED_KEYS.has(id) && id !== "t");
const SimNumber = z.number().finite().min(-1e9).max(1e9);
const SimFormula = z.string().trim().min(1).max(MAX_REPLY_FORMULA_LENGTH);
const SimCoordinate = z.union([SimNumber, SimFormula]);
const SimTone = z.enum(["neutral", "accent", "success", "warning", "danger", "info"]);
const alignedSimulationStep=(value:number,min:number,step:number)=>{const n=(value-min)/step;return Number.isFinite(n)&&Math.abs(n-Math.round(n))<1e-7;};
const SimInput = z.object({
  id: SimulationId, label: z.string().min(1).max(64), min: SimNumber, max: SimNumber, defaultValue: SimNumber,
  step: z.number().finite().positive().optional(), unit: z.string().max(24).optional(),
  options: z.array(z.object({ label: z.string().min(1).max(64), value: SimNumber }).strict()).min(2).max(8).optional(),
}).strict().refine(p => p.max > p.min && p.defaultValue >= p.min && p.defaultValue <= p.max &&
  (p.step === undefined || p.step <= p.max-p.min && p.step >= (p.max-p.min)/1_000_000 && (p.options!==undefined || alignedSimulationStep(p.defaultValue,p.min,p.step)&&alignedSimulationStep(p.max,p.min,p.step))) && (!p.options ||
    new Set(p.options.map(o=>o.value)).size === p.options.length && p.options.some(o=>o.value===p.defaultValue) &&
    p.options.every(o=>o.value>=p.min&&o.value<=p.max)), "invalid simulation input range or choices");
const simShape = {
  id: SimulationId, x: SimCoordinate, y: SimCoordinate, tone: SimTone.optional(),
  visible: SimFormula.optional(), label: z.string().max(80).optional(),
};
const SimulationShape = z.discriminatedUnion("kind", [
  z.object({...simShape,kind:z.literal("rect"),width:SimCoordinate,height:SimCoordinate}).strict(),
  z.object({...simShape,kind:z.literal("circle"),radius:SimCoordinate}).strict(),
  z.object({...simShape,kind:z.literal("line"),x2:SimCoordinate,y2:SimCoordinate}).strict(),
  z.object({...simShape,kind:z.literal("text"),value:SimFormula.optional(),unit:z.string().max(24).optional()}).strict(),
]);
export const SimulationBlockSchema = z.object({
  ...blockMetaShape, kind: z.literal("simulation"),
  steps: z.number().int().min(2).max(80),
  // Optional fixed logical sample interval; playback speed never changes formulas.
  samplePeriodMs: z.number().int().min(20).max(5000).optional(),
  stepLabel: z.string().min(1).max(24).optional(),
  assumptions: z.string().trim().min(1).max(800),
  inputs: z.array(SimInput).max(8),
  series: z.array(z.object({id:SimulationId,values:z.array(SimNumber).min(2).max(80)}).strict()).max(8).optional(),
  state: z.array(z.object({id:SimulationId,initial:SimFormula,next:SimFormula}).strict()).min(1).max(10),
  metrics: z.array(z.object({id:SimulationId,label:z.string().min(1).max(64),formula:SimFormula,unit:z.string().max(24).optional(),tone:SimTone.optional()}).strict()).min(1).max(8),
  scene: z.array(SimulationShape).min(1).max(24),
  charts: z.array(z.object({title:z.string().min(1).max(80),metrics:z.array(SimulationId).min(1).max(4)}).strict()).max(3).optional(),
}).strict().superRefine((block,ctx)=>{
  const issue=(path:(string|number)[],message:string)=>ctx.addIssue({code:"custom",path,message});
  const params=new Set(block.inputs.map(p=>p.id));
  const states=new Set(block.state.map(s=>s.id));
  const seriesIds=new Set((block.series??[]).map(series=>series.id));
  const vars=new Set([...params,...states,...seriesIds,"t"]);
  if(params.size!==block.inputs.length||states.size!==block.state.length||seriesIds.size!==(block.series??[]).length||[...params].some(id=>states.has(id)||seriesIds.has(id))||[...states].some(id=>seriesIds.has(id))) issue(["state"],"parameter, input series and state IDs must be unique and disjoint");
  block.series?.forEach((series,i)=>{if(series.values.length!==block.steps)issue(["series",i,"values"],"immutable per-step series must have exactly steps entries");});
  const metricIds=new Set(block.metrics.map(m=>m.id));
  if(metricIds.size!==block.metrics.length||new Set(block.scene.map(s=>s.id)).size!==block.scene.length) issue(["metrics"],"metric and scene IDs must be unique");
  const validate=(formula:string,scope:ReadonlySet<string>,path:(string|number)[])=>{
    if(!validateSafeFormula(formula,scope).ok)issue(path,"formula uses an invalid or undeclared expression");
  };
  block.state.forEach((s,i)=>{validate(s.initial,params,["state",i,"initial"]);validate(s.next,vars,["state",i,"next"]);});
  block.metrics.forEach((m,i)=>validate(m.formula,vars,["metrics",i,"formula"]));
  block.scene.forEach((s,i)=>{
    for(const key of ["x","y","width","height","radius","x2","y2","visible","value"] as const){
      const val=(s as Record<string,unknown>)[key];
      if(typeof val==="string")validate(val,vars,["scene",i,key]);
    }
  });
  const workPerFrame=block.state.reduce((sum,rule)=>sum+rule.initial.length+rule.next.length,0)+
    block.metrics.reduce((sum,metric)=>sum+metric.formula.length,0)+block.scene.reduce((sum,shape)=>sum+
      (["x","y","width","height","radius","x2","y2","visible","value"] as const).reduce((cost,key)=>{
        const value=(shape as Record<string,unknown>)[key];return cost+(typeof value==="string"?value.length:1);
      },0),0);
  if(workPerFrame*(block.steps+1)>250_000)issue(["steps"],"simulation expression workload exceeds local interaction budget; simplify expressions or step count");
  block.charts?.forEach((chart,i)=>{
    if(new Set(chart.metrics).size!==chart.metrics.length||chart.metrics.some(id=>!metricIds.has(id)))issue(["charts",i,"metrics"],"charts reference unique declared metric IDs");
    const units=new Set(chart.metrics.map(id=>block.metrics.find(m=>m.id===id)?.unit??""));
    if(units.size>1)issue(["charts",i,"metrics"],"one chart must use one unit; separate unlike units");
  });
});
export type SimulationBlock = z.infer<typeof SimulationBlockSchema>;
export type SimulationTone = z.infer<typeof SimTone>;
export type SimulationFrame = { values: Readonly<Record<string,number>>; metrics: Readonly<Record<string,number>>; scene?:readonly SimulationShapeProjection[] };
export type SimulationResult = { ok:true; frames:SimulationFrame[]; viewport:readonly [number,number,number,number] } | {ok:false; step:number; reason:string};
export type SimulationShapeProjection = { id:string;kind:"rect"|"circle"|"line"|"text";x:number;y:number;tone:SimulationTone;label?:string;visible:boolean;width?:number;height?:number;radius?:number;x2?:number;y2?:number;value?:number;unit?:string };
const finiteSim = (v:number|null): v is number => v!==null && Number.isFinite(v) && Math.abs(v)<=1e12;
export function resolveSimulationInputs(block:SimulationBlock,values?:Readonly<Record<string,number>>):Record<string,number>{
  return Object.fromEntries(block.inputs.map(input=>{
    const raw=values&&Object.hasOwn(values,input.id)?values[input.id]:undefined;
    const clamped=typeof raw==="number"&&Number.isFinite(raw)?Math.max(input.min,Math.min(input.max,raw)):input.defaultValue;
    const value=input.options ? (input.options.some(o=>o.value===clamped)?clamped:input.defaultValue)
      : input.step ? Math.min(input.max,Math.max(input.min,input.min+Math.round((clamped-input.min)/input.step)*input.step)) : clamped;
    return [input.id,value];
  }));
}
export function projectSimulationScene(block:SimulationBlock,frame:SimulationFrame, evaluate=evaluateSafeFormula):SimulationShapeProjection[]|null{
  const result:SimulationShapeProjection[]=[];
  for(const s of block.scene){
    const evalCoord=(v:number|string)=>typeof v==="number"?v:evaluate(v,frame.values);
    const x=evalCoord(s.x),y=evalCoord(s.y),visible=s.visible===undefined?1:evaluate(s.visible,frame.values);
    if(!finiteSim(x)||!finiteSim(y)||!finiteSim(visible)||x< -100||x>200||y< -100||y>200)return null;
    const projected:SimulationShapeProjection={id:s.id,kind:s.kind,x,y,tone:s.tone??"neutral",label:s.label,visible:visible!==0};
    if(s.kind==="rect"){
      const width=evalCoord(s.width),height=evalCoord(s.height);
      if(!finiteSim(width)||!finiteSim(height)||width<0||height<0||width>200||height>200)return null;
      Object.assign(projected,{width,height});
    }else if(s.kind==="circle"){
      const radius=evalCoord(s.radius);
      if(!finiteSim(radius)||radius<0||radius>100)return null;
      projected.radius=radius;
    }else if(s.kind==="line"){
      const x2=evalCoord(s.x2),y2=evalCoord(s.y2);
      if(!finiteSim(x2)||!finiteSim(y2)||x2< -100||x2>200||y2< -100||y2>200)return null;
      Object.assign(projected,{x2,y2});
    }else if(s.value!==undefined){
      const value=evaluate(s.value,frame.values);
      if(!finiteSim(value))return null;
      projected.value=value;projected.unit=s.unit;
    }
    result.push(projected);
  }
  return result;
}
export function simulationShapeInViewport(shape:SimulationShapeProjection):boolean{
  if(!shape.visible)return false;
  const {x,y}=shape;
  const intersects=(left:number,top:number,right:number,bottom:number)=>right>=0&&bottom>=0&&left<=100&&top<=100;
  if(shape.kind==="rect")return (shape.width??0)>0&&(shape.height??0)>0&&intersects(x,y,x+(shape.width??0),y+(shape.height??0));
  if(shape.kind==="circle"){
    const r=shape.radius??0,dx=x-Math.min(100,Math.max(0,x)),dy=y-Math.min(100,Math.max(0,y));
    return r>0&&dx*dx+dy*dy<r*r;
  }
  if(shape.kind==="line"){
    // Slab intersection: a line whose bounding box only grazes a corner is
    // not necessarily visible. Clip against the actual scene viewport.
    const dx=(shape.x2??x)-x,dy=(shape.y2??y)-y;
    let lo=0,hi=1;
    for(const [origin,delta] of [[x,dx],[y,dy]] as const){
      if(delta===0){if(origin<0||origin>100)return false;continue;}
      const a=(0-origin)/delta,b=(100-origin)/delta;
      lo=Math.max(lo,Math.min(a,b));hi=Math.min(hi,Math.max(a,b));
      if(lo>hi)return false;
    }
    return true;
  }
  return intersects(x,y,x,y)&&(Boolean(shape.label)||shape.value!==undefined);
}
export function runReplySimulation(block:SimulationBlock,inputs?:Readonly<Record<string,number>>):SimulationResult{
  const params=resolveSimulationInputs(block,inputs);
  // Per-run token cache, bounded by the accepted scene and formula budget.
  // No global cache of model/user expressions or private state.
  const parsed=new Map<string,Token[]|null>();
  const evaluate=(formula:string,vars:Readonly<Record<string,number>>)=>{
    if(!parsed.has(formula))parsed.set(formula,tokenizeFormula(formula));
    const tokens=parsed.get(formula);
    return tokens?.length?evaluateFormulaTokens(tokens,vars):null;
  };
  const frames:SimulationFrame[]=[];
  let previous:Record<string,number>={};
  let everVisible=false;
  const bounds={left:100,top:100,right:0,bottom:0};
  for(let t=0;t<=block.steps;t++){
    const state:Record<string,number>=Object.create(null);
    // Exogenous series are immutable per-step user/model data. Step t uses
    // series[t-1]; frame zero precedes the first event. Never repeat/pad a
    // missing point, and never expose this input as a mutable parameter.
    const external=Object.fromEntries((block.series??[]).map(series=>[series.id,t===0?0:series.values[t-1]!]));
    const scope=t===0?params:{...params,...external,...previous,t};
    for(const rule of block.state){
      const value=evaluate(t===0?rule.initial:rule.next,scope);
      if(!finiteSim(value))return {ok:false,step:t,reason:"state expression is not finite or exceeds bounds"};
      state[rule.id]=value;
    }
    const values={...params,...external,...state,t};
    const metrics:Record<string,number>=Object.create(null);
    for(const metric of block.metrics){
      const value=evaluate(metric.formula,values);
      if(!finiteSim(value))return {ok:false,step:t,reason:"metric expression is not finite or exceeds bounds"};
      metrics[metric.id]=value;
    }
    const frame={values,metrics};
    const shapes=projectSimulationScene(block,frame,evaluate);
    if(!shapes)return {ok:false,step:t,reason:"scene geometry is invalid"};
    for(const shape of shapes){
      if(!simulationShapeInViewport(shape))continue;
      everVisible=true;
      let left=shape.x,top=shape.y,right=shape.x,bottom=shape.y;
      if(shape.kind==="rect"){right+=shape.width??0;bottom+=shape.height??0;}
      else if(shape.kind==="circle"){const r=shape.radius??0;left-=r;right+=r;top-=r;bottom+=r;}
      else if(shape.kind==="line"){left=Math.min(left,shape.x2??left);right=Math.max(right,shape.x2??right);top=Math.min(top,shape.y2??top);bottom=Math.max(bottom,shape.y2??bottom);}
      else {top-=5;bottom+=1;right+=Math.min(100,(shape.label?.length??0)*3+(shape.value===undefined?0:18));}
      bounds.left=Math.min(bounds.left,Math.max(0,left));bounds.right=Math.max(bounds.right,Math.min(100,right));
      bounds.top=Math.min(bounds.top,Math.max(0,top));bounds.bottom=Math.max(bounds.bottom,Math.min(100,bottom));
    }
    frames.push({...frame,scene:shapes});previous=state;
  }
  if(!everVisible)return {ok:false,step:0,reason:"no visible scene geometry at any step"};
  // Fit the complete trajectory once, never chase every frame. A wide scene
  // uses the panel width while a tall tank remains proportionate.
  const fit=(min:number,max:number)=>{
    const size=Math.min(100,Math.max(36,max-min+12));
    return [Math.max(0,Math.min(100-size,(min+max-size)/2)),size] as const;
  };
  const [x,width]=fit(bounds.left,bounds.right),[y,height]=fit(bounds.top,bounds.bottom);
  return {ok:true,frames,viewport:[x,y,width,height]};
}

const PrimitiveReplyUiBlockSchema = z.discriminatedUnion("kind", [
  ComparisonBlockSchema, ChartBlockSchema, TimelineBlockSchema, CalculatorBlockSchema,
]);
const CompositionIdSchema = z.string().regex(SAFE_VAR_NAME_RE).refine(id => !RESERVED_KEYS.has(id));
const nodeShape = { id: CompositionIdSchema, title: z.string().trim().min(1).max(120).optional(), columnSpan:z.number().int().min(1).max(3).optional() };
const children = z.array(CompositionIdSchema).min(1).max(12);
const CompositionNodeSchema = z.discriminatedUnion("kind", [
  z.object({ ...nodeShape, kind: z.literal("stack"), children, direction:z.enum(["column","row"]).optional(), ...compositionLayoutFields }).strict(),
  z.object({ ...nodeShape, kind: z.literal("grid"), children, columns: z.number().int().min(1).max(3).optional(), columnWidths:z.array(z.number().int().min(1).max(12)).min(1).max(3).optional(), ...compositionLayoutFields }).strict(),
  z.object({ ...nodeShape, kind: z.literal("section"), children, ...compositionLayoutFields }).strict(),
  z.object({ ...nodeShape, kind: z.literal("tabs"), children }).strict(),
  z.object({ ...nodeShape, kind: z.literal("stepper"), ...compositionStepperFields }).strict(),
  z.object({ ...nodeShape, kind: z.literal("text"), text: z.string().trim().min(1).max(2000), variant:z.enum(["body","caption","muted"]).optional() }).strict(),
  z.object({...nodeShape,kind:z.literal("editor"),...compositionEditorFields}).strict(),
  z.object({...nodeShape,kind:z.literal("textInsert"),...compositionTextInsertFields}).strict(),
  z.object({...nodeShape,kind:z.literal("textReset"),...compositionTextResetFields}).strict(),
  z.object({...nodeShape,kind:z.literal("textCheck"),...compositionTextCheckFields}).strict(),
  z.object({...nodeShape,kind:z.literal("draftButton"),...compositionDraftButtonFields}).strict(),
  z.object({...nodeShape,kind:z.literal("heading"),text:z.string().trim().min(1).max(240),level:z.number().int().min(1).max(4).optional()}).strict(),
  z.object({...nodeShape,kind:z.literal("divider")}).strict(),
  z.object({...nodeShape,kind:z.literal("badge"),text:z.string().trim().min(1).max(120),tone:CompositionToneSchema.optional()}).strict(),
  z.object({...nodeShape,kind:z.literal("scene"),...compositionSceneFields}).strict(),
  z.object({...nodeShape,kind:z.literal("localButton"),...compositionLocalButtonFields}).strict(),
  z.object({ ...nodeShape, kind: z.literal("metric"), label: z.string().trim().min(1).max(64), formula: z.string().trim().min(1).max(MAX_REPLY_FORMULA_LENGTH), unit: z.string().max(24).optional() }).strict(),
  z.object({ ...nodeShape, kind: z.literal("slider"), input: CompositionIdSchema }).strict(),
  z.object({ ...nodeShape, kind: z.literal("select"), input: CompositionIdSchema, options: z.array(z.object({ label: z.string().trim().min(1).max(64), value: z.number().finite() }).strict()).min(2).max(12) }).strict(),
  z.object({ ...nodeShape, kind: z.literal("button"), label: z.string().trim().min(1).max(64), prompt: z.string().trim().min(1).max(800), includeInputs: z.boolean().optional() }).strict(),
  z.object({ ...nodeShape, kind: z.literal("boundChart"), chartType: z.enum(["bar", "line"]), unit: z.string().max(24).optional(),
    series: z.array(z.object({ name: z.string().trim().min(1).max(64), data: z.array(z.object({ label: z.string().trim().min(1).max(64), formula: z.string().trim().min(1).max(MAX_REPLY_FORMULA_LENGTH) }).strict()).min(1).max(16) }).strict()).min(1).max(4),
  }).strict(),
  z.object({ ...nodeShape, kind: z.literal("block"), block: PrimitiveReplyUiBlockSchema }).strict(),
]);
export type CompositionNode = z.infer<typeof CompositionNodeSchema>;

/** A bounded tree represented as a registry: no arbitrary code, no cyclic or shared nodes.
 * Input values are local, and formulas only reference the explicitly declared numeric inputs. */
export const CompositionBlockSchema = z.object({
  ...blockMetaShape,
  kind: z.literal("composition"),
  root: CompositionIdSchema,
  nodes: z.array(CompositionNodeSchema).min(1).max(32),
  inputs: z.array(CalculatorBlockSchema.shape.inputs.element).max(12).optional(),
}).strict().superRefine((block, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const byId = new Map<string, CompositionNode>();
  const inputIds = new Set<string>();
  for (const [i, input] of (block.inputs ?? []).entries()) {
    if (inputIds.has(input.id) || RESERVED_KEYS.has(input.id)) issue(["inputs", i, "id"], "input IDs must be unique and safe");
    inputIds.add(input.id);
  }
  const editors=block.nodes.filter(node=>node.kind==="editor");
  if(editors.length>MAX_COMPOSITION_EDITORS)issue(["nodes"],"too many independent editors");
  const editorIds=new Set(editors.map(node=>node.id));
  // Bound the total new path work before sampling reachable interaction states.
  const boundPathCoordinates=block.nodes.reduce((total,node)=>node.kind==="scene"?total+node.shapes.reduce((sum,shape)=>shape.kind==="boundPath"?sum+shape.segments.reduce((n,segment)=>n+segment.length-1,0):sum,0):total,0);
  if(boundPathCoordinates>MAX_BOUND_PATH_COORDINATES)issue(["nodes"],"bound path coordinate budget exceeded");

  for (const [i, node] of block.nodes.entries()) {
    if(node.kind==="editor"&&(node.initial??"").length>compositionEditorLimit(node))issue(["nodes",i,"initial"],"initial draft must fit its declared editor maxLength");
    if((node.kind==="textInsert"||node.kind==="textCheck"||node.kind==="draftButton")&&!editorIds.has(node.target))issue(["nodes",i,"target"],"text controls must target an editor in this same block");
    if(node.kind==="textReset"){
      const targets=compositionTextResetTargets(node);
      if(!targets.length||new Set(targets).size!==targets.length||targets.some(id=>!editorIds.has(id)))issue(["nodes",i,"targets"],"reset must name one target or a unique list of same-block editor targets");
      if(node.resetInputs&&(new Set(node.resetInputs).size!==node.resetInputs.length||node.resetInputs.some(id=>!inputIds.has(id))))issue(["nodes",i,"resetInputs"],"resetInputs must contain unique declared input IDs");
    }
    if(node.kind==="textInsert"){
      const editor=editors.find(item=>item.id===node.target);
      if(editor&&node.text.length>compositionEditorLimit(editor))issue(["nodes",i,"text"],"inserted literal must fit its declared editor maxLength");
    }
    if(node.kind==="textCheck"&&new Set(node.checks.map(check=>check.id)).size!==node.checks.length)issue(["nodes",i,"checks"],"text check IDs must be unique");
    if (byId.has(node.id)) issue(["nodes", i, "id"], "node IDs must be unique");
    byId.set(node.id, node);
    if ((node.kind === "slider" || node.kind === "select") && !inputIds.has(node.input)) issue(["nodes", i, "input"], "control must reference a declared input");
    if (node.kind === "select") {
      const input = block.inputs?.find(item => item.id === node.input);
      const values = new Set(node.options.map(option => option.value));
      if (!input || values.size !== node.options.length || !values.has(input.defaultValue) || node.options.some(option => option.value < input.min || option.value > input.max)) issue(["nodes", i, "options"], "options must be unique, within range and include default");
    }
    if(node.kind==="grid"&&node.columnWidths&&node.columnWidths.length!==(node.columns??node.columnWidths.length))issue(["nodes",i,"columnWidths"],"column widths must match declared columns");
    if(node.kind==="scene"){
      const shapes=new Set<string>();
      node.shapes.forEach((shape,j)=>{
        if(shapes.has(shape.id))issue(["nodes",i,"shapes",j,"id"],"shape IDs must be unique");
        shapes.add(shape.id);
        if(compositionSceneFormulas(shape).some(formula=>!validateSafeFormula(formula,inputIds).ok))issue(["nodes",i,"shapes",j],"scene formulas must reference declared inputs and safe arithmetic");
      });
    }
    if(node.kind==="localButton"){
      const targets=new Set<string>();
      node.updates.forEach((update,j)=>{
        if(!inputIds.has(update.input)||targets.has(update.input))issue(["nodes",i,"updates",j,"input"],"targets must be unique declared inputs");
        targets.add(update.input);
        if(!validateSafeFormula(update.formula,inputIds).ok)issue(["nodes",i,"updates",j,"formula"],"update formula must reference declared inputs and safe arithmetic");
      });
      if(node.disabledWhen&&!validateSafeFormula(node.disabledWhen,inputIds).ok)issue(["nodes",i,"disabledWhen"],"disabled condition must reference declared inputs and safe arithmetic");
    }
    if (node.kind === "metric" && !validateSafeFormula(node.formula, inputIds).ok) issue(["nodes", i, "formula"], "metric formula must reference declared inputs and safe arithmetic");
    if (node.kind === "boundChart") {
      const names = new Set<string>();
      node.series.forEach((series, j) => {
        if (names.has(series.name)) issue(["nodes", i, "series", j, "name"], "series names must be unique");
        names.add(series.name);
        const labels = new Set<string>();
        series.data.forEach((point, k) => {
          if (labels.has(point.label) || !validateSafeFormula(point.formula, inputIds).ok) issue(["nodes", i, "series", j, "data", k], "unique labels and safe declared formulas required");
          labels.add(point.label);
        });
      });
    }
  }
  const seen = new Set<string>();
  function walk(id: string, depth: number) {
    if (depth > 5 || seen.has(id) || !byId.has(id)) { issue(["nodes"], "tree must have unique reachable children, no cycles and depth at most 5"); return; }
    seen.add(id);
    const node = byId.get(id)!;
    if ("children" in node) node.children.forEach(child => {
      if(node.kind==="grid"&&(byId.get(child)?.columnSpan??1)>(node.columns??node.columnWidths?.length??2))issue(["nodes"],"grid child span cannot exceed its declared columns");
      walk(child, depth + 1);
    });
  }
  walk(block.root, 1);
  const mutableInputs=new Set(block.nodes.flatMap(node=>node.kind==="slider"||node.kind==="select"?[node.input]:node.kind==="localButton"?node.updates.map(update=>update.input):[]));
  function subtree(root:string){const visited=new Set<string>();const pending=[root];while(pending.length&&visited.size<32){const id=pending.pop()!;if(visited.has(id))continue;visited.add(id);const item=byId.get(id);if(item&&"children" in item)pending.push(...item.children);}return visited;}
  for(const [index,node] of block.nodes.entries())if(node.kind==="stepper"){
    if(node.children.some(child=>!byId.get(child)?.title))issue(["nodes",index,"children"],"stepper children must have visible titles");
    if(node.completion){
      if(node.completion.length!==node.children.length||node.completion.some((item,i)=>item.child!==node.children[i]))issue(["nodes",index,"completion"],"completion must bind every direct step once in child order");
      for(const [j,item] of node.completion.entries()){
        const condition=item.condition;
        if(condition.kind==="formula"){
          const refs=replyFormulaVariables(condition.formula);
          if(!validateSafeFormula(condition.formula,inputIds).ok||!refs.some(ref=>mutableInputs.has(ref)))issue(["nodes",index,"completion",j,"condition","formula"],"completion needs a safe formula that reads a declared locally mutable input and returns 0 or 1");
        }else{
          const check=byId.get(condition.target);const members=subtree(item.child);
          if(check?.kind!=="textCheck"||!members.has(check.id)||!members.has(check.target))issue(["nodes",index,"completion",j,"condition","target"],"completion check and its editor must belong to the same step subtree");
        }
      }
    }
  }
  if (seen.size !== block.nodes.length) issue(["nodes"], "every node must be reachable from root exactly once");
});
export type CompositionBlock = z.infer<typeof CompositionBlockSchema>;

export const DeclarativeReplyUiBlockSchema = z.discriminatedUnion("kind", [
  ComparisonBlockSchema, ChartBlockSchema, TimelineBlockSchema, CalculatorBlockSchema, CompositionBlockSchema, SimulationBlockSchema,
]);
// The model authors only a draft; the Host alone replaces it with a sealed block.
// Keep the provider schema separate: no model may author receipts or snapshots.
export const ReplyUiModelBlockSchema = z.discriminatedUnion("kind", [
  ComparisonBlockSchema, ChartBlockSchema, TimelineBlockSchema, CalculatorBlockSchema, CompositionBlockSchema, SimulationBlockSchema, ProgramUiModelDraftSchema,
]);
export const ReplyDocumentModelBlocksSchema = z.array(ReplyUiModelBlockSchema).max(6);
export const DeclarativeReplyDocumentBlocksSchema = z.array(DeclarativeReplyUiBlockSchema).max(6);
export const ReplyUiBlockSchema = z.discriminatedUnion("kind", [
  ComparisonBlockSchema, ChartBlockSchema, TimelineBlockSchema, CalculatorBlockSchema, CompositionBlockSchema, SimulationBlockSchema, ProgramUiBlockSchema, TextReviewBlockSchema,
]);
export type ReplyUiBlock = z.infer<typeof ReplyUiBlockSchema>;

/** Native reply field: strict, bounded presentation only. The Host derives identity. */
export function rawReplyDocumentBlocksSafe(value: unknown): boolean {
  return value === undefined || Array.isArray(value) && value.length <= 6 && value.every(block =>
    !hasUnsafeKeys(block) && textEncoder.encode(JSON.stringify(block) ?? "").byteLength <= MAX_REPLY_UI_BLOCK_BYTES);
}

export const ReplyDocumentBlocksSchema = z.array(ReplyUiBlockSchema).max(6).superRefine((blocks, ctx) => {
  blocks.forEach((block, index) => {
    if (hasUnsafeKeys(block) || textEncoder.encode(JSON.stringify(block)).byteLength > MAX_REPLY_UI_BLOCK_BYTES) {
      ctx.addIssue({ code: "custom", path: [index], message: "unsafe or oversized reply document block" });
    }
  });
});


/** Candidate-only semantic validation. Historical documents keep their existing
 * safe renderer fallback and are not made unreadable by a stricter new contract. */
export function replyDocumentSemanticIssues(blocks: readonly ReplyUiBlock[]): string[] {
  const issues: string[] = [];
  function check(block: ReplyUiBlock, path: string) {
    const add = (field: string, message: string) => issues.push(path + "." + field + ": " + message);
    if (block.kind === "comparison") {
      const keys = new Set<string>();
      block.columns.forEach((col, i) => {
        if (keys.has(col.key) || RESERVED_KEYS.has(col.key)) add("columns[" + i + "].key", "column keys must be unique and safe");
        keys.add(col.key);
      });
      const ids = new Set<string>();
      block.rows.forEach((row, i) => {
        if (row.id && ids.has(row.id)) add("rows[" + i + "].id", "row IDs must be unique");
        if (row.id) ids.add(row.id);
        if (Object.keys(row.values).some(key => !keys.has(key))) add("rows[" + i + "].values", "only declared column keys are allowed");
      });
      if (block.defaultSort && !block.columns.some(col => col.key === block.defaultSort?.key && col.sortable !== false)) add("defaultSort.key", "sort must refer to a sortable column");
    } else if (block.kind === "chart") {
      const points=block.series.flatMap(series=>series.data.flatMap(point=>point.value===null?[]:[point.value]));
      if(points.length && !Number.isFinite(Math.max(0,...points)-Math.min(0,...points))) add("series","chart domain exceeds finite numeric range");
      const names = new Set<string>();
      block.series.forEach((series, i) => {
        if (names.has(series.name)) add("series[" + i + "].name", "series names must be unique");
        names.add(series.name);
      });
      if (block.chartType === "donut" && (block.series.length !== 1 || block.series.some(series => series.data.some(point => point.value !== null && point.value < 0)))) {
        add("series", "donut requires exactly one nonnegative series with categories as data points");
      } else if (block.chartType === "donut") {
        const data = block.series[0]?.data ?? [];
        const derived = deriveReplyDonut(block);
        const total = derived?.total ?? 0;
        if (!derived) add("series","donut total exceeds finite numeric range");
        if (total > 0) data.forEach((point, i) => {
          const match = /^\s*(-?\d+(?:\.\d+)?)\s*%\s*$/.exec(point.note ?? "");
          if (match && point.value !== null && Math.abs(Number(match[1]) - point.value / total * 100) > 0.51) {
            add("series[0].data[" + i + "].note", "percentage must match category value / total; omit calculated notes because renderer computes shares");
          }
        });
      }
    } else if (block.kind === "calculator") {
      const values=Object.fromEntries(block.inputs.map(input=>[input.id,input.defaultValue]));
      block.inputs.forEach((input,i)=>{ if(!Number.isFinite(input.max-input.min)) add("inputs["+i+"]","input range exceeds finite numeric range"); });
      block.outputs.forEach((output,i)=>{ if(evaluateSafeFormula(output.formula,values)===null) add("outputs["+i+"].formula","formula must be finite at the declared initial values; do not substitute missing facts"); });
    } else if (block.kind === "timeline") {
      const ids = new Set<string>();
      block.items.forEach((item, i) => {
        if (item.id && ids.has(item.id)) add("items[" + i + "].id", "item IDs must be unique");
        if (item.id) ids.add(item.id);
      });
    } else if (block.kind === "simulation") {
      // Controls must influence a displayed projection, directly or through a
      // transitive state dependency. A decorative slider is not an experiment.
      const refs=new Set(block.metrics.flatMap(metric=>replyFormulaVariables(metric.formula)));
      for(const shape of block.scene){
        for(const key of ["x","y","width","height","radius","x2","y2","visible","value"] as const){
          const value=(shape as Record<string,unknown>)[key];
          if(typeof value==="string")replyFormulaVariables(value).forEach(ref=>refs.add(ref));
        }
      }
      for(let pass=0;pass<block.state.length;pass++){
        for(const rule of block.state)if(refs.has(rule.id)){
          [...replyFormulaVariables(rule.initial),...replyFormulaVariables(rule.next)].forEach(ref=>refs.add(ref));
        }
      }
      block.inputs.forEach((input,i)=>{if(!refs.has(input.id))add("inputs["+i+"].id","control must influence a displayed metric or scene, otherwise remove it");});
      block.series?.forEach((series,i)=>{if(!refs.has(series.id))add("series["+i+"].id","immutable source series must influence a displayed metric or scene");});
      const computed=runReplySimulation(block);
      if(!computed.ok) add("state", "invalid simulation at step "+computed.step+": "+computed.reason);
    } else if (block.kind === "composition") {
      const values=Object.fromEntries((block.inputs??[]).map(input=>[input.id,input.defaultValue]));
      const referenced=new Set(block.nodes.flatMap(node=>node.kind==="metric"?replyFormulaVariables(node.formula):node.kind==="boundChart"?node.series.flatMap(series=>series.data.flatMap(point=>replyFormulaVariables(point.formula))):compositionLocalReferences(node)));
      const forwardsInputs=block.nodes.some(node=>node.kind==="button"&&node.includeInputs);
      (block.inputs??[]).forEach((input,i)=>{ if(!Number.isFinite(input.max-input.min)) add("inputs["+i+"]","input range exceeds finite numeric range"); });
      block.nodes.forEach((node, i) => {
        if (node.kind === "block") check(node.block, path + ".nodes[" + i + "].block");
        if((node.kind==="slider"||node.kind==="select")&&!forwardsInputs&&!referenced.has(node.input)) add("nodes["+i+"].input","interactive control must feed a displayed formula or explicit follow-up action");
        if(node.kind==="boundChart") {
          const numbers=node.series.flatMap(series=>series.data.map(point=>evaluateSafeFormula(point.formula,values)));
          if(numbers.some(value=>value===null)) add("nodes["+i+"].series","bound chart initial formulas must be finite");
          const finite=numbers.filter((value):value is number=>value!==null);
          if(finite.length&&!Number.isFinite(Math.max(0,...finite)-Math.min(0,...finite))) add("nodes["+i+"].series","bound chart domain exceeds finite numeric range");
        }
        if(node.kind==="scene"){
          const projected=projectCompositionScene(node,values);
          if(!projected)add("nodes["+i+"].shapes","scene initial geometry must be finite and bounded");
          else if(checkCompositionSceneRelations(node,projected).some(status=>status==="failed"||status==="invalid"))add("nodes["+i+"].relations","declared relation must match actual visible projected geometry and valid shape references");
        }
        if(node.kind==="stepper"&&!projectCompositionStepper(block,node,values,{})) add("nodes["+i+"].completion","stepper completion must resolve to binary 0 or 1 at initial numeric values");
        if(node.kind==="localButton"&&node.disabledWhen&&evaluateSafeFormula(node.disabledWhen,values)===null) add("nodes["+i+"].disabledWhen","disabled condition must be finite at initial values");
        if(node.kind==="metric"&&evaluateSafeFormula(node.formula,values)===null) add("nodes["+i+"].formula","formula must be finite at the declared initial values");
      });
    }
  }
  blocks.forEach((block, i) => check(block, "blocks[" + i + "]"));
  return issues.slice(0, 6);
}

export function riskTierForReplyUiBlock(block: ReplyUiBlock): InteractionRiskTier {
  if (block.kind === "textReview") return "continue_turn";
  if (block.kind === "composition" && (hasCompositionTextEditor(block)||block.nodes.some(node =>
    node.kind === "button" || node.kind === "block" && riskTierForReplyUiBlock(node.block) === "continue_turn"))) {
    return "continue_turn";
  }
  if (block.kind === "comparison" && block.rows.some((row) => Boolean(row.prompt))) {
    return "continue_turn";
  }
  if (block.kind === "calculator" && block.actionPromptTemplate) {
    return "continue_turn";
  }
  return "local_only";
}

export type ParsedReplyUiBlock =
  | {
      status: "placeholder";
      blockId: ReplyBlockId;
      version: typeof REPLY_DOCUMENT_VERSION;
      kind?: ReplyUiBlock["kind"];
      title?: string;
    }
  | {
      status: "ready";
      blockId: ReplyBlockId;
      version: typeof REPLY_DOCUMENT_VERSION;
      riskTier: InteractionRiskTier;
      data: ReplyUiBlock;
    }
  | {
      status: "degraded";
      blockId: ReplyBlockId;
      version: typeof REPLY_DOCUMENT_VERSION;
      errorCode: "size_limit" | "invalid_json" | "unsafe_keys" | "invalid_schema";
      raw: string;
    };

const STREAM_KIND_RE = /"kind"\s*:\s*"(comparison|chart|timeline|calculator|composition|simulation|program|textReview)"/u;
const STREAM_TITLE_RE = /"title"\s*:\s*"([^"\\]{1,80})/u;

export function parseReplyUiBlock(
  raw: string,
  closed: boolean,
  fallbackBlockId: string,
): ParsedReplyUiBlock {
  const safeFallback = ReplyBlockIdSchema.safeParse(fallbackBlockId).success
    ? fallbackBlockId
    : "stream:ui:0";

  if (!closed) {
    const kindMatch = STREAM_KIND_RE.exec(raw);
    const titleMatch = STREAM_TITLE_RE.exec(raw);
    return {
      status: "placeholder",
      blockId: safeFallback,
      version: REPLY_DOCUMENT_VERSION,
      ...(kindMatch?.[1] ? { kind: kindMatch[1] as ReplyUiBlock["kind"] } : {}),
      ...(titleMatch?.[1] ? { title: titleMatch[1] } : {}),
    };
  }

  const trimmed = raw.trim();
  if (!trimmed || textEncoder.encode(trimmed).byteLength > MAX_REPLY_UI_BLOCK_BYTES) {
    return {
      status: "degraded",
      blockId: safeFallback,
      version: REPLY_DOCUMENT_VERSION,
      errorCode: "size_limit",
      raw,
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(trimmed);
  } catch {
    return {
      status: "degraded",
      blockId: safeFallback,
      version: REPLY_DOCUMENT_VERSION,
      errorCode: "invalid_json",
      raw,
    };
  }

  if (hasUnsafeKeys(parsedJson)) {
    return {
      status: "degraded",
      blockId: safeFallback,
      version: REPLY_DOCUMENT_VERSION,
      errorCode: "unsafe_keys",
      raw,
    };
  }

  const validated = ReplyUiBlockSchema.safeParse(parsedJson);
  if (!validated.success || validated.data.kind === "textReview") {
    return {
      status: "degraded",
      blockId: safeFallback,
      version: REPLY_DOCUMENT_VERSION,
      errorCode: "invalid_schema",
      raw,
    };
  }

  // Never trust a model-supplied blockId as the persistence key: two replies
  // can otherwise collide and leak interactive state across turns.
  const blockId = safeFallback;
  return {
    status: "ready",
    blockId,
    version: REPLY_DOCUMENT_VERSION,
    riskTier: riskTierForReplyUiBlock(validated.data),
    data: validated.data,
  };
}

// ── Recoverable Local Interaction State (non-sensitive UI state only) ─
export const ReplyBlockInteractionStateSchema = z.object({
  sort: z.object({
    key: z.string().min(1).max(48),
    dir: z.enum(["asc", "desc"]),
  }).strict().optional(),
  filter: z.string().max(120).optional(),
  selectedKey: z.string().max(120).optional(),
  hiddenSeries: z.array(z.string().max(64)).max(12).optional(),
  expandedIds: z.array(z.string().max(64)).max(64).optional(),
  statusFilter: z.enum(["all", "done", "active", "next", "risk"]).optional(),
  inputs: z.record(z.string().regex(SAFE_VAR_NAME_RE), z.number().finite()).optional(),
  tabs: z.record(CompositionIdSchema, CompositionIdSchema).optional(),
  simulationCursor: z.number().int().min(0).max(80).optional(),
  simulationSpeed: z.union([z.literal(0.5),z.literal(1),z.literal(2),z.literal(4)]).optional(),
  updatedAt: z.string().max(40).optional(),
}).strict();
export type ReplyBlockInteractionState = z.infer<typeof ReplyBlockInteractionStateSchema>;

export const ReplyBlockStateMapSchema = z.object({
  version: z.literal(REPLY_DOCUMENT_VERSION),
  blocks: z.record(ReplyBlockIdSchema, ReplyBlockInteractionStateSchema),
}).strict();
export type ReplyBlockStateMap = z.infer<typeof ReplyBlockStateMapSchema>;
