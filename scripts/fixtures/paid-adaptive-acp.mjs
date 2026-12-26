// Child launcher for isolated macOS acceptance runs. Delegate the existing
// BetterMe login to the real agy process. Never inspect OAuth files, stdout,
// provider responses or the user's BetterMe profile. No emulated RPC replies.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import { motionFixtures } from "./program-ui-motion-qa.mjs";

const home = process.env.HOME;
const config = JSON.parse(fs.readFileSync(path.join(home, "run.json"), "utf8"));
const args = process.argv.slice(2);
const fail = () => process.exit(93);
const acp = args[0] === "acp";
if (acp) {
  const expected = ["acp", "--stdio", "--process-per-session", "--disable-telemetry", "--include-default-customizations=false", "--sandbox", "--app-data-dir"];
  if (args.length !== expected.length + 1 || !expected.every((v, i) => args[i] === v) || !/^betterme-acp-[a-f0-9]{12}$/.test(args.at(-1))) fail();
  args[expected.length] = config.scope;
} else if (args.length !== 1 || args[0] !== "--version") fail();

const child = spawn(config.executable, args, {
  env: {
    HOME: config.loginHome, USERPROFILE: config.loginHome,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin", LANG: "en_US.UTF-8", NO_COLOR: "1", CI: "1",
    DO_NOT_TRACK: "1", DISABLE_TELEMETRY: "1", SSL_CERT_FILE: "/private/etc/ssl/cert.pem"
  },
  shell: false, stdio: [acp ? "pipe" : "ignore", "inherit", "ignore"]
});
child.on("error", fail);
child.on("exit", code => process.exit(code ?? 1));
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => child.kill(signal));
if (acp) {
  const control = path.join(home, "permit.json");
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const halt = reason => {
    fs.appendFileSync(path.join(home, "blocked"), reason + "\n", { mode: 0o600 });
    child.kill(); fail();
  };
  child.stdin.on("error", () => halt("closed"));
  input.on("line", line => {
    try {
      const { method, params } = JSON.parse(line);
      if (method === "session/new") {
        const cwd = fs.realpathSync(params.cwd), base = fs.realpathSync(process.cwd());
        const probe = cwd === base && !params._meta;
        const turn = path.dirname(cwd) === base && /^turn-[a-zA-Z0-9]+$/.test(path.basename(cwd)) && !fs.readdirSync(cwd).length;
        if (!Array.isArray(params.mcpServers) || params.mcpServers.length ||
          !/^betterme-acp-cwd-[a-zA-Z0-9]+$/.test(path.basename(base)) || (!probe && !turn)) return halt("workspace");
      }
      if (method === "session/set_config_option" && params.configId === "mode" && params.value !== "plan") return halt("mode");
      if (method === "session/prompt") {
        if (!fs.existsSync(control)) return halt("unapproved");
        const { prompt, mark, history, exactPlot } = JSON.parse(fs.readFileSync(control, "utf8"));
        const [{ type, text }] = params.prompt;
        if (!prompt || params.prompt.length !== 1 || type !== "text" || typeof text !== "string" ||
          /\/Users\/|Bearer\s+[a-zA-Z0-9]|BEGIN PRIVATE KEY|sk-[a-zA-Z0-9]{16}/u.test(text))
          return halt("nonfixture");
        // The host separates a reviewed feedback envelope from its intent.
        // Correlate both with the exact UI submission before allowing a call.
        const [intent, kind, json] = prompt.split(/\n\n\[(UI|Goal) feedback\]\n/u);
        // In a first-turn plot request the Host sends the original user
        // question alone. Allow only this synthetic question, byte for byte.
        if (exactPlot && (history.length || prompt !== motionFixtures.projectile.prompt ||
          text !== prompt || !/^plot-(web|app)\.issued$/u.test(path.basename(mark)))) return halt("plot-request");
        const data = exactPlot ? { latestRequest: text, history: [] } : JSON.parse(text.split("\n", 1)[0]);
        if (data.latestRequest !== intent || data.background || !Array.isArray(data.history) ||
          data.history.length !== history.length * 2 ||
          history.some((content, i) => data.history[2 * i]?.role !== "user" || data.history[2 * i]?.content !== content ||
            data.history[2 * i + 1]?.role !== "assistant")) return halt("unexpected-context");
        if (kind === "UI") {
          if (!data.previousSurface?.some(part => part.type === "app") ||
            !isDeepStrictEqual(data.interaction, JSON.parse(json))) return halt("app-feedback");
        } else if (kind === "Goal") {
          const details = JSON.parse(json);
          if (!["title", "objective", "next", "progress", "target", "revision", "feedback", "preferredMinutes"]
            .every(key => data.goalFeedback?.[key] === details[key])) return halt("goal-feedback");
        }
        fs.unlinkSync(control);
        fs.writeFileSync(mark, new Date().toISOString(), { mode: 0o600, flag: "wx" });
      }
      child.stdin.write(line + "\n");
    } catch { halt("denied"); }
  });
  input.on("close", () => child.stdin.end());
}
