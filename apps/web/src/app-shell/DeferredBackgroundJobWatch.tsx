import { lazy, useEffect, useState, type ComponentProps } from "react";
import { BACKGROUND_WATCH_CHANGED, BACKGROUND_WATCH_KEY, hasSavedBackgroundWatches } from "../lib/background-watch-presence";
import { privateStorageEvent } from "../lib/private-storage";

const WatchCenter = lazy(() => import("../components/BackgroundJobWatch").then(module => ({ default: module.BackgroundJobWatchCenter })));

export function DeferredBackgroundJobWatch(props: ComponentProps<typeof WatchCenter>) {
  // Desktop notifications require an immediate listener. In a fresh browser
  // workspace the inbox and its Atlas dependencies can wait until first use.
  const [mounted, setMounted] = useState(() => Boolean(window.desktopApi?.onJobWatchNotice) || hasSavedBackgroundWatches());
  const requested = Boolean(props.target);
  useEffect(() => {
    if (mounted) return;
    if (requested) { setMounted(true); return; }
    const check = () => { if (hasSavedBackgroundWatches()) setMounted(true); };
    const onStorage = (event: StorageEvent) => {
      const key = privateStorageEvent(event)?.key;
      if (key === BACKGROUND_WATCH_KEY || key?.startsWith(BACKGROUND_WATCH_KEY + ":")) check();
    };
    window.addEventListener(BACKGROUND_WATCH_CHANGED, check);
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, 60_000);
    check();
    return () => {
      window.removeEventListener(BACKGROUND_WATCH_CHANGED, check);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", check);
      window.clearInterval(timer);
    };
  }, [mounted, requested]);
  return mounted || requested ? <WatchCenter {...props} /> : null;
}
