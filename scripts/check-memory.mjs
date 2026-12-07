import { access, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const required = [
  "projectbrief.md",
  "decisionLog.md",
  "activeContext.md",
  "progress.md",
].map((f) => path.join(root, ".agent-memory", f));

const FORBIDDEN_PATTERNS = [
  { label: "local home path", regex: new RegExp("/Users/" + "feng(?:/|\\b)", "g") },
  { label: "personal gmail address", regex: /[A-Za-z0-9._%+-]+@gmail\.com\b/gi },
];

let ok = true;
for (const file of required) {
  const rel = path.relative(root, file);
  try {
    await access(file, constants.R_OK);
  } catch {
    ok = false;
    console.error("missing", rel);
    continue;
  }

  const content = await readFile(file, "utf8");
  const lines = content.split(/\r?\n/);
  let fileClean = true;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const { label, regex } of FORBIDDEN_PATTERNS) {
      regex.lastIndex = 0;
      if (regex.test(line)) {
        ok = false;
        fileClean = false;
        console.error(`forbidden ${label} in ${rel}:${i + 1}`);
      }
    }
  }
  if (fileClean) {
    console.log("ok ", rel);
  }
}

if (!ok) {
  process.exit(1);
}
console.log("Memory Bank files present and sanitized.");
