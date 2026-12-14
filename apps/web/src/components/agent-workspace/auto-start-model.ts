/** Low-risk plans may start on their own after a visible countdown.
 *  Everything else stays manual and says why. */
export const AUTO_START_KEY = "bm.autoStartLowRiskPlans";
export const AUTO_START_SECONDS = 15;

export type AutoStartInput = {
  /** The Host and grants allow a local confirmation right now. */
  confirmable: boolean;
  /** Runtime is the local model. Nothing leaves the machine. */
  local: boolean;
  /** Selected statements that still lack a personal answer. */
  unanswered: number;
  selected: number;
  valid: boolean;
  requiresReview?: boolean;
};
export type AutoStartDecision = { eligible: true } | { eligible: false; reason: "cloud" | "questions" | "invalid" | "empty" | "blocked" | "edited" };

export function autoStartDecision(input: AutoStartInput): AutoStartDecision {
  if (!input.local) return { eligible: false, reason: "cloud" };
  if (!input.selected) return { eligible: false, reason: "empty" };
  if (!input.valid) return { eligible: false, reason: "invalid" };
  if (input.unanswered > 0) return { eligible: false, reason: "questions" };
  if (input.requiresReview) return { eligible: false, reason: "edited" };
  if (!input.confirmable) return { eligible: false, reason: "blocked" };
  return { eligible: true };
}

export function readAutoStartPref(storage: Pick<Storage, "getItem"> | undefined): boolean {
  try { return storage?.getItem(AUTO_START_KEY) !== "off"; } catch { return true; }
}

export function writeAutoStartPref(storage: Pick<Storage, "setItem"> | undefined, on: boolean) {
  try { storage?.setItem(AUTO_START_KEY, on ? "on" : "off"); } catch { /* A preference that cannot persist still works for this session. */ }
}

/** One countdown tick. Hovering, focusing or typing pauses it without resetting. */
export function nextCountdown(remaining: number, paused: boolean): number {
  return paused ? remaining : Math.max(0, remaining - 1);
}
