import { createHmac } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { parseEnv } from "node:util";
import { z } from "zod";
import { CareerTaskError } from "./evidence.js";
import { acceptsEmployerOpenAIModel } from "./employer-openai.js";

export type EmployerSurface = "desktop" | "dev";
export type EmployerConnection = ReturnType<typeof createEmployerConnection>;

const reference = z.object({
  ownerId: z.string().uuid(), model: z.string().refine(acceptsEmployerOpenAIModel), path: z.string().min(1).max(2048),
}).strict();
const denied = () => new CareerTaskError("employer_connection_changed", 409);

// A local operator provisions this reference out of band. No HTTP input selects a path.
// A private directory is required for both files. Never import into process.env.
async function privateFile(file: string) {
  if (!process.getuid || !path.isAbsolute(file) || await realpath(file) !== file) throw denied();
  const parent = await stat(path.dirname(file));
  if (parent.uid !== process.getuid() || (parent.mode & 0o077) !== 0) throw denied();
  const data = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await data.stat();
    if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 || (info.mode & 0o077) !== 0 || info.size > 16384)
      throw denied();
    return await data.readFile("utf8");
  } finally { await data.close(); }
}

export function isLocalEmployerRequest(req: IncomingMessage, surface: EmployerSurface | undefined) {
  if (!surface || req.method !== "POST" || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return false;
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/u.test(req.headers.origin ?? "")
    || Object.keys(req.headers).some(k => /^(?:forwarded|x-forwarded-.+|x-real-ip)$/iu.test(k))) return false;
  // The Vite proxy may normalize remote preview origins. It stamps trusted *original* local requests only.
  return surface === "desktop" || req.headers["x-betterme-local-employer"] === "dev";
}

export function createEmployerConnection(ownerDirectory: string, ownerId: string) {
  const refPath = path.join(ownerDirectory, "private-models", "employer-openai.json");
  const admissions: number[] = [];
  async function read(session: string) {
    try {
      const config = reference.parse(JSON.parse(await privateFile(refPath)));
      if (config.ownerId !== ownerId || !/^\.env(?:\.local)?$/u.test(path.basename(config.path))) return;
      const values = parseEnv(await privateFile(config.path));
      const apiKey = values.OPENAI_API_KEY;
      if (!apiKey || !/^sk-[A-Za-z0-9_-]{16,8190}$/u.test(apiKey) || Object.keys(values).length !== 1) return;
      const revision = createHmac("sha256", apiKey).update(JSON.stringify(["employer-v1", ownerId, session, config])).digest("hex");
      return { apiKey, revision, model: config.model };
    } catch { return; }
  }
  return {
    async describe(session: string) {
      const entry = await read(session);
      return entry ? { model: entry.model, revision: entry.revision } : null;
    },
    async requireCurrent(session: string, revision: string, model: string) {
      const value = await read(session);
      if (!value || value.revision !== revision || value.model !== model) throw denied();
      return value.apiKey;
    },
    admit() {
      const now = Date.now();
      while (admissions.length && admissions[0]! <= now - 60_000) admissions.shift();
      if (admissions.length >= 6) throw new CareerTaskError("employer_model_rate_limited", 429);
      admissions.push(now);
    },
  };
}
