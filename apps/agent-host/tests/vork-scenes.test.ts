import assert from "node:assert/strict";
import test from "node:test";
import {
  VORK_PRESETS,
  buildPersonalMonogramScene,
  type VorkMaterialStyle,
} from "../src/vork/scenes.js";

test("VORK_PRESETS exposes 4 upgraded path-traced scenes with valid schemas and thumbnails", () => {
  assert.equal(VORK_PRESETS.length, 4);
  const ids = VORK_PRESETS.map((p) => p.id);
  assert.deepEqual(ids, ["personal_monogram", "quantum_prism", "sunset_solitude", "cyber_neon"]);

  for (const preset of VORK_PRESETS) {
    assert.ok(preset.thumb.startsWith("/wallpapers/thumbs/vork_"), `thumb for ${preset.id}`);
    const scene = preset.buildScene([1920, 1080]) as {
      version: number;
      nodes: Array<{ type: string }>;
      render: { resolution: [number, number]; compositor?: Array<{ material?: { program?: string; inputs?: { stage?: string } } }> };
    };
    assert.equal(scene.version, 2);
    assert.deepEqual(scene.render.resolution, [1920, 1080]);
    const bloomStages = (scene.render.compositor ?? []).flatMap(node =>
      node.material?.program === "std/bloom" ? [node.material.inputs?.stage] : []);
    for (const stage of ["prepare", "downsample", "upsample", "combine"]) {
      assert.ok(bloomStages.includes(stage), `${preset.id} includes the ${stage} bloom stage`);
    }
    assert.ok(scene.nodes.some((n) => n.type === "camera"), "scene includes physical camera");
    assert.ok(scene.nodes.some((n) => n.type === "light"), "scene includes lighting");
  }
});

test("buildPersonalMonogramScene adapts typography, font, aspect ratio, and OpenPBR materials", () => {
  const styles: VorkMaterialStyle[] = ["gold", "titanium", "crystal", "obsidian"];
  for (const materialStyle of styles) {
    const customization = { title: "迈向更好", subtitle: "SENIOR ARCHITECT · 2026", materialStyle };
    type MonogramScene = {
      nodes: Array<{ name: string; geometry?: { std?: string; body?: string; font?: string; size?: number }; translation?: number[] }>;
    };
    const scene = buildPersonalMonogramScene([1024, 1024], customization) as MonogramScene;
    const landscape = buildPersonalMonogramScene([1600, 900], customization) as MonogramScene;
    const titleNode = scene.nodes.find((n) => n.name === "hero_title");
    assert.ok(titleNode?.geometry);
    assert.equal(titleNode.geometry.std, "text");
    assert.equal(titleNode.geometry.body, "迈向更好");
    assert.match(titleNode.geometry.font ?? "", /Unicode|CJK|DejaVu/i);

    const cameraZ = (input: MonogramScene) => input.nodes.find(node => node.name === "main_cam")?.translation?.[2];
    const near = cameraZ(scene), far = cameraZ(landscape);
    assert.ok(typeof near === "number" && typeof far === "number" && near > 0 && near < far,
      "1:1 square badge pulls the camera closer than the same design in landscape");
  }

  // Sanitizes control characters and hides subtitle when blank
  const clean = buildPersonalMonogramScene([1600, 900], {
    title: "  DEV\nOPS  ",
    subtitle: "   ",
  }) as { nodes: Array<{ name: string; geometry?: { body?: string } }> };
  const titleNode = clean.nodes.find((n) => n.name === "hero_title");
  assert.equal(titleNode?.geometry?.body, "DEV OPS");
  assert.equal(clean.nodes.find((n) => n.name === "hero_subtitle"), undefined);
});
