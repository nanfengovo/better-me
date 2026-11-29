import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  VORK_PRESETS,
  resolveVorkExamplesDir,
  type VorkMaterialStyle,
  type VorkSceneCustomization,
} from "./scenes.js";

export { VORK_PRESETS, type VorkMaterialStyle, type VorkSceneCustomization };

export interface VorkRenderRequest {
  presetId?: string;
  resolution?: [number, number];
  profile?: "std/draft" | "std/final" | "std/path";
  samples?: number;
  customText?: VorkSceneCustomization;
  sceneJson?: Record<string, unknown>;
  themeColor?: string;
}

export interface VorkRenderResult {
  success: boolean;
  presetId?: string;
  durationMs: number;
  imagePath: string;
  dataUrl: string;
  resolution: [number, number];
  engine: string;
  gpuDevice: string;
  error?: string;
}

export class VorkRenderError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "VorkRenderError";
  }
}

const VALID_PROFILES = new Set(["std/draft", "std/final", "std/path"]);
const SHELL_INTERPRETER_RE = /^(?:ba|z|fi|k|c)?sh(?:\.exe)?$|^(?:cmd|powershell|pwsh)(?:\.exe)?$/i;

/**
 * Minimal sanitized environment for the vork rendering subprocess.
 * Never inherits API keys, AGENT_HOST_TOKEN, OIDC secrets, cloud tokens, or user credentials.
 */
export function buildSanitizedVorkEnv(workDir: string, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  if (platform === "win32") {
    return {
      PATH: process.env.SystemRoot ? `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}` : "C:\\Windows\\System32",
      SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
      USERPROFILE: workDir,
      HOME: workDir,
      TEMP: workDir,
      TMP: workDir,
      LANG: "C.UTF-8",
    };
  }
  return {
    PATH: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin",
    HOME: workDir,
    TMPDIR: workDir,
    XDG_CACHE_HOME: workDir,
    XDG_CONFIG_HOME: workDir,
    LANG: "C.UTF-8",
    TERM: "dumb",
    OPENSSL_CONF: "/dev/null",
  };
}

export class VorkEngineService {
  private binaryPath: string | null = null;
  private isDarwinArm64 = process.platform === "darwin" && process.arch === "arm64";
  private renderQueue: Promise<unknown> = Promise.resolve();

  constructor() {
    this.binaryPath = this.resolveBinary();
  }

  private resolveBinary(): string | null {
    const candidates = [
      process.env.VORK_BIN,
      path.join(os.homedir(), ".local/bin/vork"),
      "/usr/local/bin/vork",
      "/opt/homebrew/bin/vork",
    ].filter(Boolean) as string[];

    for (const c of candidates) {
      if (!path.isAbsolute(c)) continue;
      if (SHELL_INTERPRETER_RE.test(path.basename(c))) continue;
      if (existsSync(c)) {
        return c;
      }
    }
    return null;
  }

  public getStatus() {
    const available = Boolean(this.binaryPath && existsSync(this.binaryPath));
    return {
      available,
      binaryPath: available && this.binaryPath ? path.basename(this.binaryPath) : null,
      engine: "vork v0.2.0 (Rust + Slang Raytracing Engine)",
      device: this.isDarwinArm64 ? "Apple Silicon Metal GPU (Hardware-accelerated)" : `${process.platform}-${process.arch}`,
      hardwareAcceleration: this.isDarwinArm64 ? "Metal" : "Vulkan/CPU",
      presets: VORK_PRESETS.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        description: p.description,
        thumb: p.thumb,
        defaultResolution: p.defaultResolution,
        supportsCustomization: Boolean(p.supportsCustomization),
      })),
    };
  }

  public render(request: VorkRenderRequest): Promise<VorkRenderResult> {
    const run = this.renderQueue.then(() => this.executeRender(request));
    this.renderQueue = run.catch(() => undefined);
    return run;
  }

  private async executeRender(request: VorkRenderRequest): Promise<VorkRenderResult> {
    const startTime = Date.now();
    if (!this.binaryPath || !existsSync(this.binaryPath)) {
      throw new VorkRenderError(503, "vork_unavailable", "vork 可执行文件未就绪，请先安装 vork (https://github.com/voyager-so/vork)");
    }

    const requestedPresetId = request.presetId || "personal_monogram";
    const preset = VORK_PRESETS.find((p) => p.id === requestedPresetId);
    if (!preset) {
      throw new VorkRenderError(400, "invalid_vork_preset", "请求的渲染预设不存在，未启动渲染。");
    }

    const resolution = request.resolution || preset.defaultResolution;
    if (
      !Array.isArray(resolution) ||
      resolution.length !== 2 ||
      !resolution.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 64 && n <= 4096)
    ) {
      throw new VorkRenderError(400, "invalid_vork_resolution", "渲染分辨率必须在 64×64 至 4096×4096 的整数范围内。");
    }

    const profile = request.profile || "std/path";
    if (!VALID_PROFILES.has(profile)) {
      throw new VorkRenderError(400, "invalid_vork_profile", "不支持的渲染质量档位。");
    }

    const samples =
      typeof request.samples === "number" && Number.isInteger(request.samples)
        ? Math.max(4, Math.min(128, request.samples))
        : profile === "std/path"
          ? 16
          : undefined;

    const scene = request.sceneJson
      ? (JSON.parse(JSON.stringify(request.sceneJson)) as Record<string, unknown>)
      : preset.buildScene(resolution, request.customText);
    scene.render = {
      ...((scene.render as Record<string, unknown> | undefined) || {}),
      resolution,
      duration: 1,
    };

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-vork-"));
    await fs.chmod(tmpDir, 0o700).catch(() => {});

    const examplesDir = resolveVorkExamplesDir();
    if (examplesDir) {
      const bhAssetsDir = path.join(examplesDir, "black-hole", "assets");
      if (existsSync(bhAssetsDir)) {
        await fs.symlink(bhAssetsDir, path.join(tmpDir, "assets")).catch(() => {});
      }
      const hdrFile = path.join(examplesDir, "assets", "forest_slope_1k.hdr");
      if (existsSync(hdrFile)) {
        await fs.symlink(hdrFile, path.join(tmpDir, "forest_slope_1k.hdr")).catch(() => {});
      }
    }

    const sceneFile = path.join(tmpDir, "scene.json");
    const outFile = path.join(tmpDir, "render.png");

    await fs.writeFile(sceneFile, JSON.stringify(scene, null, 2), { encoding: "utf8", mode: 0o600 });

    const args = ["render", sceneFile, "--out", outFile, "--profile", profile];
    if (samples !== undefined) {
      args.push("--set", `samples=${samples}`);
    }

    try {
      await new Promise<void>((resolve, reject) => {
        execFile(
          this.binaryPath!,
          args,
          {
            cwd: tmpDir,
            env: buildSanitizedVorkEnv(tmpDir),
            timeout: 240_000,
            maxBuffer: 4 * 1024 * 1024,
          },
          (error, stdout, stderr) => {
            if (error) {
              reject(new Error(`vork 渲染失败: ${error.message} - ${stderr || stdout}`));
            } else {
              resolve();
            }
          },
        );
      });

      const imgBuffer = await fs.readFile(outFile);
      const dataUrl = `data:image/png;base64,${imgBuffer.toString("base64")}`;
      const durationMs = Date.now() - startTime;

      return {
        success: true,
        presetId: preset.id,
        durationMs,
        imagePath: path.basename(outFile),
        dataUrl,
        resolution,
        engine: "vork v0.2.0 (Metal GPU Raytracer)",
        gpuDevice: this.isDarwinArm64 ? "Apple Silicon Metal GPU (Hardware-accelerated)" : `${process.platform}-${process.arch}`,
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export const vorkService = new VorkEngineService();
