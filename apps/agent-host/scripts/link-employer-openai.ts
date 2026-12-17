import { open, mkdir, realpath, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { createEmployerConnection } from "../src/tasks/employer-connection.js";
import { acceptsEmployerOpenAIModel } from "../src/tasks/employer-openai.js";

/** CLI only. Reference an already provisioned key for one existing, explicitly selected local user. */
export async function linkEmployerOpenAI(ownerDirectory: string, envFile: string, model: string) {
  const ownerId = path.basename(ownerDirectory);
  if (!process.getuid || !z.string().uuid().safeParse(ownerId).success ||
      path.basename(path.dirname(ownerDirectory)) !== "owners" ||
      !path.isAbsolute(ownerDirectory) || await realpath(ownerDirectory) !== ownerDirectory ||
      !path.isAbsolute(envFile) || await realpath(envFile) !== envFile ||
      !/^\.env(?:\.local)?$/u.test(path.basename(envFile)) || !acceptsEmployerOpenAIModel(model)) {
    throw new Error("invalid_employer_link");
  }
  const owner = await stat(ownerDirectory);
  if (!owner.isDirectory() || owner.uid !== process.getuid()) throw new Error("invalid_employer_owner");
  const folder = path.join(ownerDirectory, "private-models");
  await mkdir(folder, { mode: 0o700 }).catch((err: NodeJS.ErrnoException) => { if (err.code !== "EEXIST") throw err; });
  const meta = await stat(folder);
  if (await realpath(folder) !== folder || !meta.isDirectory() || meta.uid !== process.getuid() || (meta.mode & 0o077)) {
    throw new Error("invalid_employer_folder");
  }
  const file = path.join(folder, "employer-openai.json");
  const handle = await open(file, "wx", 0o600);
  try {
    const created = await handle.stat();
    try {
      await handle.writeFile(JSON.stringify({ ownerId, model, path: envFile }) + "\n");
      const descriptor = await createEmployerConnection(ownerDirectory, ownerId).describe("local-link-check");
      if (descriptor?.model !== model) throw new Error("invalid_employer_connection");
    } catch (error) {
      const current = await stat(file).catch(() => undefined);
      if (current?.ino === created.ino && current.dev === created.dev) await unlink(file);
      throw error;
    }
  } finally { await handle.close(); }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: {
      "owner-directory": { type: "string" }, "env-file": { type: "string" }, model: { type: "string" },
    } });
    await linkEmployerOpenAI(values["owner-directory"] ?? "", values["env-file"] ?? "", values.model ?? "");
    console.log("已为指定账号关联雇主发现模型。未调用模型。");
  } catch {
    console.error("关联未完成。请核对 --owner-directory、--env-file、--model、私有文件权限，以及是否已有连接。");
    process.exitCode = 1;
  }
}
