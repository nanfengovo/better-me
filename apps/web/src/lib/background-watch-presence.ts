import { privateKey } from "./private-storage";

export const BACKGROUND_WATCH_KEY = "betterme:background-job-watches:v1";
export const BACKGROUND_WATCH_CHANGED = "betterme:background-job-watch-changed";

/** A cheap hint only. The inbox still parses and validates each stored handle. */
export function hasSavedBackgroundWatches(): boolean {
  const prefix = privateKey(BACKGROUND_WATCH_KEY);
  try {
    // Scan keys once, without parsing records or reading another owner's values.
    return Object.keys(window.localStorage).some(key => key === prefix || key.startsWith(prefix + ":"));
  } catch {
    // Let the inbox handle storage errors rather than hiding existing watches.
    return true;
  }
}
