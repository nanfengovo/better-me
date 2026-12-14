import { defaultExecFile, parseHelperStatusJson } from "./iphone-mirror-binary.js";

const panes = { screenRecording: "screen-recording", accessibility: "accessibility" } as const;
type Permission = keyof typeof panes;

/** Report only the two permissions. Never return window names, devices or phone content. */
export async function probeMirrorPermissions(
  helper: string,
  mode: string,
  execute = defaultExecFile,
  pause: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = Date.now,
) {
  if (mode !== "check" && mode !== "repair") throw new Error("Invalid mirror permission mode");
  const requested: Permission[] = [];
  const deadline = now() + 120_000;
  while (true) {
    const result = await execute(helper, ["status"], 5000);
    const permissions = result.code === 0 && parseHelperStatusJson(result.stdout)?.permissions;
    if (!permissions) throw new Error("Mirror permission check failed");
    const report = { permissions, requested };
    if (mode === "check" || now() >= deadline || Object.values(permissions).includes("unknown")) return report;
    const missing = (Object.keys(panes) as Permission[]).find(key => permissions[key] === "denied");
    if (!missing) return report;

    // macOS owns each consent prompt. Wait for a fresh helper to see the grant
    // before proceeding to the next pane, even if the existing switch looks on.
    if (!requested.includes(missing)) {
      requested.push(missing);
      const response = await execute(helper, ["request-permission", panes[missing]], 20_000);
      if (response.code !== 0) throw new Error("Unable to request mirror permission");
    }
    await pause(2500);
  }
}
