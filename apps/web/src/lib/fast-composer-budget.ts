import {
  chatSkillGuidance,
  compileLocalChatContext,
  compactResumeContext,
  LOCAL_CHAT_SYSTEM,
  LOCAL_CHAT_WINDOW,
  longestChatGuidance,
  type AgentChatContext,
  type ChatReference,
  type LocalChatBudgetReceipt,
} from "@better-me/agent-contracts";

type BudgetMessages = Parameters<typeof compileLocalChatContext>[0]["messages"];

const sharedEncoder = new TextEncoder();

const SYS_BYTES = sharedEncoder.encode(LOCAL_CHAT_SYSTEM).length;
const LONGEST_GUIDANCE_BYTES = sharedEncoder.encode(longestChatGuidance).length;
const CAN_LOAD_TRUE_BYTES = sharedEncoder.encode(chatSkillGuidance({ loaded: [], canLoad: true })).length;
const CAN_LOAD_FALSE_BYTES = sharedEncoder.encode(chatSkillGuidance({ loaded: [], canLoad: false })).length;
const DELTA_LONGEST_FROM_CAN_LOAD = LONGEST_GUIDANCE_BYTES - CAN_LOAD_TRUE_BYTES;
const DELTA_NO_LOAD_FROM_CAN_LOAD = CAN_LOAD_TRUE_BYTES - CAN_LOAD_FALSE_BYTES;

export interface ComposerBudgetEstimate {
  budget: LocalChatBudgetReceipt;
  canPage: boolean;
}

export interface ComposerBudgetEstimator {
  estimateDraft: (draft: string, references: readonly ChatReference[]) => ComposerBudgetEstimate;
}

interface CompiledAnchor {
  anchorDraftBytes: number;
  result: ReturnType<typeof compileLocalChatContext>;
  promptBytes: number;
  occ: number;
}

function estimateTokensFromPromptBytes(promptBytes: number): number {
  return Math.ceil((SYS_BYTES + promptBytes) / 2) + 160;
}

function tryEvaluateFromAnchor(anchor: CompiledAnchor, draftBytes: number): LocalChatBudgetReceipt | null {
  if (draftBytes < anchor.anchorDraftBytes) return null;
  const deltaBytes = (draftBytes - anchor.anchorDraftBytes) * anchor.occ;
  const { budget, canLoadSkills } = anchor.result;

  if (!budget.fits) {
    // At anchorDraftBytes, even maximum folding with canLoadSkills=false overflowed inputLimit.
    // Adding bytes cannot make any fold level fit or re-enable skill loading.
    return {
      ...budget,
      estimatedInputTokens: estimateTokensFromPromptBytes(anchor.promptBytes + deltaBytes),
      fits: false,
    };
  }

  if (canLoadSkills) {
    const longestTokens = estimateTokensFromPromptBytes(
      anchor.promptBytes + DELTA_LONGEST_FROM_CAN_LOAD + deltaBytes,
    );
    if (longestTokens <= budget.inputLimit) {
      return {
        ...budget,
        estimatedInputTokens: estimateTokensFromPromptBytes(anchor.promptBytes + deltaBytes),
        fits: true,
      };
    }
    // Skill loading flips to false at this fold level; earlier fold levels (< foldedReplies)
    // already had canLoadSkills=false and still overflowed at anchorDraftBytes.
    const shrunkTokens = estimateTokensFromPromptBytes(
      anchor.promptBytes - DELTA_NO_LOAD_FROM_CAN_LOAD + deltaBytes,
    );
    if (shrunkTokens <= budget.inputLimit) {
      return {
        ...budget,
        estimatedInputTokens: shrunkTokens,
        fits: true,
      };
    }
    return null;
  }

  const nextTokens = estimateTokensFromPromptBytes(anchor.promptBytes + deltaBytes);
  if (nextTokens <= budget.inputLimit) {
    return {
      ...budget,
      estimatedInputTokens: nextTokens,
      fits: true,
    };
  }
  return null;
}

function createSingleContextEvaluator(params: {
  cleanMessages: BudgetMessages;
  context?: AgentChatContext;
  windowTokens: number;
  referenceDate: string;
}) {
  const { cleanMessages, context, windowTokens, referenceDate } = params;

  const compileAt = (draft: string, draftBytes: number): CompiledAnchor => {
    const result = compileLocalChatContext({
      messages: [...cleanMessages, { id: "composer-preview", role: "user", content: draft }],
      context,
      windowTokens,
      referenceDate,
    });
    // Kept messages count in render(foldedReplies) = (cleanMessages.length - foldedReplies) + 1 (composer-preview).
    // compileLocalChatContext emits `latestRequest` iff keptMessages.length > 1, i.e. cleanMessages.length > foldedReplies.
    const occ = cleanMessages.length > result.budget.foldedReplies ? 2 : 1;
    return {
      anchorDraftBytes: draftBytes,
      result,
      promptBytes: sharedEncoder.encode(result.prompt).length,
      occ,
    };
  };

  let baseAnchor: CompiledAnchor | undefined;
  let currentAnchor: CompiledAnchor | undefined;

  return {
    evaluate(draft: string, draftBytes: number): LocalChatBudgetReceipt {
      if (!baseAnchor) {
        baseAnchor = compileAt("", 0);
        currentAnchor = baseAnchor;
      }
      if (currentAnchor) {
        const fromCurrent = tryEvaluateFromAnchor(currentAnchor, draftBytes);
        if (fromCurrent) return fromCurrent;
      }
      if (currentAnchor !== baseAnchor) {
        const fromBase = tryEvaluateFromAnchor(baseAnchor, draftBytes);
        if (fromBase) {
          currentAnchor = baseAnchor;
          return fromBase;
        }
      }
      // Crossed a folding threshold: re-anchor at the newly folded level so subsequent keystrokes remain O(1).
      currentAnchor = compileAt(draft, draftBytes);
      return currentAnchor.result.budget;
    },
  };
}

/**
 * Incremental O(1)-per-keystroke local Ollama context budget estimator.
 * Pre-compiles the base conversation + shared resume once when history or resume changes,
 * then computes exact UTF-8 byte deltas across any fold level (including 500-1000+ turn
 * conversations) and re-anchors only when typing crosses an assistant-reply fold threshold.
 */
export function createComposerBudgetEstimator(params: {
  messages: BudgetMessages;
  sharedResume?: Pick<AgentChatContext, "resumeSummary" | "resumeEditContext">;
  referenceDate: string;
  windowTokens?: number;
}): ComposerBudgetEstimator {
  const { messages, sharedResume, referenceDate, windowTokens = LOCAL_CHAT_WINDOW } = params;
  const cleanMessages = messages.filter((m) => !m.id.startsWith("companion-error-"));
  const context = sharedResume ? compactResumeContext(sharedResume) : undefined;
  const hasResumeClaims = Boolean(
    sharedResume?.resumeEditContext?.experiences.some((section) => section.claims.length > 0),
  );

  const withContextEval = createSingleContextEvaluator({
    cleanMessages,
    context,
    windowTokens,
    referenceDate,
  });
  const withoutContextEval = createSingleContextEvaluator({
    cleanMessages,
    context: undefined,
    windowTokens,
    referenceDate,
  });

  // Prime the empty-draft anchor once on estimator creation so per-keystroke calls stay O(1).
  const initialWithCtx = withContextEval.evaluate("", 0);
  if (!initialWithCtx.fits && hasResumeClaims) {
    withoutContextEval.evaluate("", 0);
  }

  return {
    estimateDraft(draft: string, references: readonly ChatReference[]): ComposerBudgetEstimate {
      if (references.length === 0) {
        const draftBytes = sharedEncoder.encode(JSON.stringify(draft)).length - 2;
        const budget = withContextEval.evaluate(draft, draftBytes);
        const canPage =
          !budget.fits && hasResumeClaims && withoutContextEval.evaluate(draft, draftBytes).fits;
        return { budget, canPage };
      }

      const input = {
        messages: [
          ...cleanMessages,
          {
            id: "composer-preview",
            role: "user" as const,
            content: draft,
            references: [...references],
          },
        ],
        windowTokens,
        referenceDate,
      };
      const { budget } = compileLocalChatContext({ ...input, context });
      const canPage =
        !budget.fits &&
        hasResumeClaims &&
        compileLocalChatContext({ ...input, context: undefined }).budget.fits;
      return { budget, canPage };
    },
  };
}
