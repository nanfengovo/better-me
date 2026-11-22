// Modified from openai/sign-in-with-chatgpt-devkit (2026-11-22):
// Copy bundled official assets and licenses from this local workspace package.
import { copyFile, cp, mkdir, rm } from "node:fs/promises";

const output = new URL("../dist/", import.meta.url);
await mkdir(output, { recursive: true });
await copyFile(new URL("../src/styles.css", import.meta.url), new URL("styles.css", output));
await copyFile(new URL("../src/tokens.css", import.meta.url), new URL("tokens.css", output));
await copyFile(new URL("../LICENSE", import.meta.url), new URL("LICENSE", output));
await copyFile(new URL("../THIRD_PARTY_NOTICES.md", import.meta.url), new URL("THIRD_PARTY_NOTICES.md", output));
await rm(new URL("assets/", output), { recursive: true, force: true });
await cp(new URL("../assets/", import.meta.url), new URL("assets/", output), { recursive: true });
