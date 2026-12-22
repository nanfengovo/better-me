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
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    let expired = false, finished = false, startError, output = "", cleanupTimer;
    let firstOutputMs, tapSummaryMs, exitMs, stdoutTail = "";
    child.stdout.setEncoding("utf8").on("data", value => {
      firstOutputMs ??= elapsed();
      output += value;
      // Preserve the last partial line to detect a footer split across chunks.
      const lines = (stdoutTail + value).split("\n");
      stdoutTail = lines.pop().slice(-256);
      if (lines.some(line => /^# duration_ms \d/.test(line))) tapSummaryMs = elapsed();
    });
    child.stderr.setEncoding("utf8").on("data", value => {
      firstOutputMs ??= elapsed();
      output += value;
    });
    child.once("exit", () => { exitMs = elapsed(); });
    const complete = (code, signal, closed = true) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(cleanupTimer);
      log(`[unit-tests] ${file}: ${expired ? "timeout" : startError ? "startup failed" : signal ?? code}`);
      if (output) write(output);
      if (startError) log(String(startError));
      log(`[unit-tests] timing ${file}: budgetMs=${timeoutMs} firstOutputMs=${firstOutputMs ?? "-"} tapSummaryMs=${tapSummaryMs ?? "-"} exitMs=${exitMs ?? "-"} closeMs=${closed ? elapsed() : "-"} finishMs=${elapsed()}`);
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
        complete(null, null, false);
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
      const timeoutMs = typeof options.timeoutMs === "function" ? options.timeoutMs(file) : options.timeoutMs;
      results.push(await runBoundedUnitFile({ ...options, timeoutMs, file }));
    }
  }));
  return results;
}
