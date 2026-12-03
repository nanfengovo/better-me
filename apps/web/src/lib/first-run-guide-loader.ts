import type { ComponentProps, ComponentType } from "react";
import type { FirstRunGuide as FirstRunGuideComponent } from "../components/FirstRunGuide";
import { shouldShowGuide } from "./first-run-guide";

export type FirstRunGuideProps = ComponentProps<typeof FirstRunGuideComponent>;

let resolvedComponent: ComponentType<FirstRunGuideProps> | null = null;
let pendingLoad: Promise<{ default: ComponentType<FirstRunGuideProps> }> | null = null;

export function isFirstRunGuidePending(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return shouldShowGuide(window.localStorage);
  } catch {
    return true;
  }
}

export function getResolvedFirstRunGuide(): ComponentType<FirstRunGuideProps> | null {
  return resolvedComponent;
}

export function loadFirstRunGuide(): Promise<{ default: ComponentType<FirstRunGuideProps> }> {
  if (!pendingLoad) {
    pendingLoad = import("../components/FirstRunGuide")
      .then(module => {
        resolvedComponent = module.FirstRunGuide;
        return { default: module.FirstRunGuide };
      })
      .catch(error => {
        pendingLoad = null;
        throw error;
      });
  }
  return pendingLoad;
}
