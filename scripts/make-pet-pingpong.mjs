#!/usr/bin/env node
/**
 * Convert any locked-camera AI pet clip (from Veo / Kling / Runway / Hailuo)
 * into a seamless Ping-Pong loop (`forward + reverse`) ready for BetterMe Agent Pet!
 *
 * Usage:
 *   node scripts/make-pet-pingpong.mjs <input.mp4> <output.webm|mp4|webp> [--size=256] [--fps=24] [--chroma=white]
 *
 * Example:
 *   node scripts/make-pet-pingpong.mjs raw-head-turn.mp4 apps/web/public/pets/pixar-corgi/head_turn.webp --size=256
 *   node scripts/make-pet-pingpong.mjs raw-happy.mp4 apps/web/public/pets/pixar-corgi/happy.webm --chroma=white
 */

import { spawnSync } from "node:child_process";
import path from "node:path";

const args = process.argv.slice(2);
const positional = args.filter(a => !a.startsWith("--"));
const flags = Object.fromEntries(
  args
    .filter(a => a.startsWith("--"))
    .map(a => {
      const [k, v = "true"] = a.slice(2).split("=");
      return [k, v];
    }),
);

if (positional.length < 2) {
  console.error(
    "Usage: node scripts/make-pet-pingpong.mjs <input> <output.(webp|webm|mp4)> [--size=256] [--fps=24] [--chroma=white|green|none]",
  );
  process.exit(1);
}

const [inputPath, outputPath] = positional;
const size = Number(flags.size || 256);
const fps = Number(flags.fps || 24);
const chroma = String(flags.chroma || "none").toLowerCase();
const ext = path.extname(outputPath).toLowerCase();

const probe = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
if (probe.error || probe.status !== 0) {
  console.error("Error: ffmpeg is required in PATH. Install via `brew install ffmpeg` on macOS.");
  process.exit(1);
}

const preFilters = [`fps=${fps}`, `scale=${size}:${size}:force_original_aspect_ratio=decrease`, `pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`];
if (chroma === "white") {
  preFilters.push("colorkey=0xFFFFFF:0.08:0.08");
} else if (chroma === "green") {
  preFilters.push("colorkey=0x00FF00:0.22:0.10");
}

const filterComplex = `[0:v]${preFilters.join(",")},split[fwd][tmp];[tmp]reverse,trim=start_frame=1,setpts=PTS-STARTPTS[rev];[fwd][rev]concat=n=2:v=1:a=0[out]`;

const ffmpegArgs = ["-y", "-i", inputPath, "-filter_complex", filterComplex, "-map", "[out]"];
if (ext === ".webp") {
  ffmpegArgs.push("-vcodec", "libwebp", "-lossless", "0", "-q:v", "84", "-loop", "0", "-an", outputPath);
} else if (ext === ".webm") {
  ffmpegArgs.push("-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "28", "-an", outputPath);
} else {
  ffmpegArgs.push("-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-crf", "20", "-an", outputPath);
}

console.log(`Running: ffmpeg ${ffmpegArgs.join(" ")}`);
const res = spawnSync("ffmpeg", ffmpegArgs, { stdio: "inherit" });
process.exit(res.status ?? 1);
