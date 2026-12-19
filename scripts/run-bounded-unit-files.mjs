import { spawn } from "node:child_process";

const windows = process.platform === "win32";

function killTestTree(child) {
  if (!child.pid) return;
  if (!windows) {
    try { process.kill(-child.pid, "SIGKILL"); } catch (error) {
      if (error?.code !== "ESRCH") throw error;
    }
    return;
  }
  // Only terminate the exact test process started here and its children.
  const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
    stdio: "ignore", windowsHide: true, timeout: 5000,
  });
  killer.once("error", () => { child.kill(); });
  killer.once("exit", code => { if (code !== 0) child.kill(); });
}

export function runBoundedUnitFile({ file, root, tsconfig, timeoutMs, log = console.log, write = (text) => process.stdout.write(text) }) {
  return new Promise(resolve => {
    const environment = { ...process.env, TSX_TSCONFIG_PATH: tsconfig };
    delete environment.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ["--import", "tsx", "--test", "--test-reporter=tap", file], {
      cwd: root, env: environment, stdio: ["ignore", "pipe", "pipe"], detached: !windows, windowsHide: true,
    });
    let expired = false, finished = false, startError, output = "", cleanupTimer;
    child.stdout.setEncoding("utf8").on("data", value => { output += value; });
    child.stderr.setEncoding("utf8").on("data", value => { output += value; });
    const complete = (code, signal) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(cleanupTimer);
      log(`[unit-tests] ${file}: ${expired ? "timeout" : startError ? "startup failed" : signal ?? code}`);
      if (output) write(output);
      if (startError) log(String(startError));
      resolve({ file, ok: !expired && !startError && code === 0, expired });
    };
    const timer = setTimeout(() => {
      expired = true;
      log(`[unit-tests] TIMEOUT ${file} after ${timeoutMs}ms; terminating its test process tree`);
      try { killTestTree(child); } catch { child.kill(); }
      // Inherited pipe handles must not indefinitely hold this runner open.
      cleanupTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        complete(null, null);
      }, 6000);
    }, timeoutMs);
    child.once("error", error => { startError = error; });
    child.once("close", complete);
  });
}

export async function runBoundedUnitGroup(group, options) {
  let offset = 0;
  const results = [];
  await Promise.all(Array.from({ length: Math.min(group.concurrency, group.files.length) }, async () => {
    while (offset < group.files.length) {
      const file = group.files[offset++];
      results.push(await runBoundedUnitFile({ ...options, file }));
    }
  }));
  return results;
}
