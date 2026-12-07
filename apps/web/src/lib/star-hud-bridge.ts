import { useEffect, useState } from "react";
import { captureIdentityLease, subscribeIdentityChange } from "./identity";
import type { VerifiedStarCardProjection } from "./micro-app-registry";

export interface StarHudSessionState {
  ownerId: string | null;
  open: boolean;
  cards: VerifiedStarCardProjection[];
  activeCardId: string;
  lang: "zh" | "en";
  cueOnly: boolean;
}

const STAR_HUD_EVENT = "betterme:star-hud-changed";

let state: StarHudSessionState = {
  ownerId: null,
  open: false,
  cards: [],
  activeCardId: "",
  lang: "zh",
  cueOnly: false,
};

function emitChange(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new window.CustomEvent(STAR_HUD_EVENT, { detail: state }));
  }
}

function ensureLeaseMatches(): string | null {
  const lease = captureIdentityLease();
  const currentOwner = lease.signal.aborted ? null : lease.ownerId ?? null;
  if (state.ownerId !== currentOwner) {
    const hadSession = state.ownerId !== null || state.open || state.cards.length > 0;
    state = {
      ownerId: currentOwner,
      open: false,
      cards: [],
      activeCardId: "",
      lang: "zh",
      cueOnly: false,
    };
    if (hadSession && typeof window !== "undefined" && window.desktopApi?.syncStarPrompterHud) {
      void window.desktopApi.syncStarPrompterHud({ cards: [], close: true }).catch(() => {});
    }
  }
  return currentOwner;
}

export function readStarHudSession(): StarHudSessionState {
  ensureLeaseMatches();
  return state;
}

export function clearStarHudSession(): void {
  state = {
    ownerId: null,
    open: false,
    cards: [],
    activeCardId: "",
    lang: "zh",
    cueOnly: false,
  };
  emitChange();
  if (typeof window !== "undefined" && window.desktopApi?.syncStarPrompterHud) {
    void window.desktopApi.syncStarPrompterHud({ cards: [], close: true }).catch(() => {});
  }
}

export async function syncStarHudSession(input: {
  cards: VerifiedStarCardProjection[];
  activeCardId?: string;
  lang?: "zh" | "en";
  cueOnly?: boolean;
  open?: boolean;
}): Promise<boolean> {
  const ownerId = ensureLeaseMatches();
  const cleanCards = input.cards.slice(0, 12);
  const nextActiveId =
    input.activeCardId && cleanCards.some((c) => c.id === input.activeCardId)
      ? input.activeCardId
      : cleanCards[0]?.id ?? "";

  const isElectron = Boolean(typeof window !== "undefined" && window.desktopApi?.syncStarPrompterHud);
  state = {
    ownerId,
    open: isElectron ? false : (input.open ?? true),
    cards: cleanCards,
    activeCardId: nextActiveId,
    lang: input.lang ?? state.lang,
    cueOnly: input.cueOnly ?? state.cueOnly,
  };
  emitChange();

  if (isElectron && window.desktopApi?.syncStarPrompterHud) {
    return window.desktopApi
      .syncStarPrompterHud({
        cards: cleanCards,
        activeCardId: nextActiveId,
        lang: state.lang,
        cueOnly: state.cueOnly,
        open: input.open ?? true,
      })
      .catch(() => false);
  }
  return true;
}

export function toggleStarHudSession(fallbackCards?: VerifiedStarCardProjection[]): void {
  const ownerId = ensureLeaseMatches();
  const nextCards = state.cards.length > 0 ? state.cards : (fallbackCards?.slice(0, 12) ?? []);
  const nextActiveId =
    state.activeCardId && nextCards.some((c) => c.id === state.activeCardId)
      ? state.activeCardId
      : nextCards[0]?.id ?? "";

  if (typeof window !== "undefined" && window.desktopApi?.toggleStarPrompterHud) {
    if (nextCards.length > 0 && state.cards.length === 0 && window.desktopApi.syncStarPrompterHud) {
      state = { ...state, ownerId, cards: nextCards, activeCardId: nextActiveId };
      void window.desktopApi
        .syncStarPrompterHud({
          cards: nextCards,
          activeCardId: nextActiveId,
          lang: state.lang,
          cueOnly: state.cueOnly,
          open: true,
        })
        .catch(() => {});
      return;
    }
    void window.desktopApi.toggleStarPrompterHud();
    return;
  }

  state = {
    ...state,
    ownerId,
    cards: nextCards,
    activeCardId: nextActiveId,
    open: !state.open,
  };
  emitChange();
}

export function updateWebStarHudView(patch: Partial<Pick<StarHudSessionState, "open" | "activeCardId" | "lang" | "cueOnly">>): void {
  ensureLeaseMatches();
  state = { ...state, ...patch };
  emitChange();
}

export function useStarHudSession(): StarHudSessionState {
  const [snapshot, setSnapshot] = useState<StarHudSessionState>(() => readStarHudSession());
  useEffect(() => {
    const sync = () => setSnapshot({ ...readStarHudSession() });
    window.addEventListener(STAR_HUD_EVENT, sync);
    let activeLease = captureIdentityLease();
    const onAbort = () => clearStarHudSession();
    activeLease.signal.addEventListener("abort", onAbort);
    const unsubIdentity = subscribeIdentityChange(() => {
      activeLease.signal.removeEventListener("abort", onAbort);
      activeLease = captureIdentityLease();
      if (activeLease.signal.aborted) {
        clearStarHudSession();
      } else {
        activeLease.signal.addEventListener("abort", onAbort);
        sync();
      }
    });
    return () => {
      window.removeEventListener(STAR_HUD_EVENT, sync);
      activeLease.signal.removeEventListener("abort", onAbort);
      unsubIdentity();
    };
  }, []);
  return snapshot;
}
