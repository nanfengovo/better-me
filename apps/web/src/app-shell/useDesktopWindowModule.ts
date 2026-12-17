import { startTransition, useEffect, useState } from "react";

type WindowModuleState<T> =
  | { status: "loading" | "error"; component?: never }
  | { status: "ready"; component: T };

/** Render the window frame on the click, then reveal content when its import
 * resolves, without React's Suspense fallback reveal delay. Importing the
 * module doesn't mount the Settings surface or start a sandbox. */
export function useDesktopWindowModule<T>(enabled: boolean, load: () => Promise<{ default: T }>) {
  const [state, setState] = useState<WindowModuleState<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled || state.status !== "loading") return;
    let current = true;
    void load().then(
      ({ default: component }) => {
        if (current) startTransition(() => setState({ status: "ready", component }));
      },
      () => {
        if (current) setState({ status: "error" });
      },
    );
    return () => { current = false; };
  }, [attempt, enabled, load, state.status]);
  return {
    ...state,
    retry: () => {
      setState({ status: "loading" });
      setAttempt((value) => value + 1);
    },
  };
}
