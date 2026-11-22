import { existsSync } from "node:fs";

export type VorkMaterialStyle = "gold" | "titanium" | "crystal" | "obsidian";

export interface VorkSceneCustomization {
  title?: string;
  subtitle?: string;
  materialStyle?: VorkMaterialStyle;
}

export interface VorkPresetDefinition {
  id: string;
  name: string;
  category: string;
  description: string;
  thumb: string;
  defaultResolution: [number, number];
  supportsCustomization?: boolean;
  buildScene: (resolution: [number, number], customization?: VorkSceneCustomization) => Record<string, unknown>;
}

const BLOOM_COMPOSITOR = [
  {
    name: "highlights",
    material: {
      program: "std/bloom",
      inputs: { stage: "prepare", original: { channel: "color" }, threshold: 1.45 },
    },
  },
  {
    material: {
      program: "std/bloom",
      inputs: { stage: "combine", original: { channel: "color" }, source: { node: "highlights" }, strength: 0.24 },
    },
  },
];

function circlePts(cx: number, cy: number, r: number, n = 64): [number, number][] {
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return [+(cx + Math.cos(a) * r).toFixed(4), +(cy + Math.sin(a) * r).toFixed(4)];
  });
}

function polygonPts(r: number, n = 6): [number, number][] {
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return [+(Math.cos(a) * r).toFixed(4), +(Math.sin(a) * r).toFixed(4)];
  });
}

/** Architectural fluted matte dark gallery backdrop — eliminates harsh floor-sky horizon lines. */
function flutedBackdrop(z = -6.5, count = 30, spacing = 0.68, mat = "fluted_wall") {
  const nodes: Record<string, unknown>[] = [
    {
      type: "mesh",
      name: "backdrop_plane",
      translation: [0, 5.5, z - 0.35],
      geometry: { std: "box", size: [28, 12, 0.2] },
      materials: [mat],
    },
  ];
  const half = (count - 1) / 2;
  for (let i = 0; i < count; i++) {
    nodes.push({
      type: "mesh",
      name: `flute_${i}`,
      translation: [(i - half) * spacing, 5.5, z],
      geometry: { std: "cylinder", radius: 0.24, height: 12, segments: 24 },
      materials: [mat],
    });
  }
  return nodes;
}

function resolveDisplayFont(text: string, variant: "title" | "subtitle"): string {
  const hasNonAscii = /[^\u0020-\u007e]/.test(text);
  const candidates = hasNonAscii
    ? [
        "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        "/Library/Fonts/Arial Unicode.ttf",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
      ]
    : variant === "title"
      ? [
          "/System/Library/Fonts/Supplemental/Arial Black.ttf",
          "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
          "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
          "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        ]
      : [
          "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
          "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
          "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0]!;
}

/** 1. Optical Astrolabe & Dispersive Crystal (quantum_prism) */
export function buildQuantumPrismScene(resolution: [number, number]): Record<string, unknown> {
  const orbitNodes: Record<string, unknown>[] = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const r = 1.94;
    orbitNodes.push({
      type: "mesh",
      name: `gold_tick_${i}`,
      translation: [Math.cos(a) * r, 0, Math.sin(a) * r],
      rotation: { euler: [0, -a, 0] },
      geometry: { std: "cylinder", radius: 0.018, height: 0.08, segments: 16 },
      materials: ["brushed_gold"],
    });
  }

  const isSquare = resolution[0] / resolution[1] < 1.2;

  return {
    $schema: "https://voyager.so/vork/schema/scene.schema.json",
    version: 2,
    materials: {
      obsidian_floor: {
        inputs: {
          base_color: [0.005, 0.007, 0.012],
          base_metalness: 0.3,
          specular_roughness: 0.09,
          coat_weight: 0.75,
          coat_roughness: 0.03,
        },
      },
      fluted_wall: {
        inputs: {
          base_color: [0.012, 0.016, 0.024],
          base_metalness: 0.45,
          specular_roughness: 0.42,
        },
      },
      matte_plinth: {
        inputs: {
          base_color: [0.016, 0.02, 0.028],
          base_metalness: 0.5,
          specular_roughness: 0.24,
          coat_weight: 0.25,
          coat_roughness: 0.09,
        },
      },
      brushed_gold: {
        inputs: {
          base_color: [0.96, 0.77, 0.42],
          base_metalness: 0.98,
          specular_roughness: 0.16,
          coat_weight: 0.2,
          coat_roughness: 0.06,
        },
      },
      satin_titanium: {
        inputs: {
          base_color: [0.72, 0.76, 0.82],
          base_metalness: 0.94,
          specular_roughness: 0.19,
        },
      },
      prism_crystal: {
        inputs: {
          base_color: [0.99, 0.995, 1.0],
          specular_roughness: 0.012,
          specular_ior: 1.64,
          transmission_weight: 0.98,
          transmission_color: [0.93, 0.97, 1.0],
          transmission_depth: 1.8,
          transmission_dispersion_scale: 1.0,
          transmission_dispersion_abbe_number: 16,
          thin_film_weight: 0.42,
          thin_film_thickness: 0.48,
          thin_film_ior: 1.44,
          coat_weight: 0.4,
          coat_roughness: 0.01,
        },
      },
      inner_gold_heart: {
        inputs: {
          base_color: [1.0, 0.78, 0.36],
          base_metalness: 0.99,
          specular_roughness: 0.08,
          coat_weight: 0.4,
          coat_roughness: 0.02,
        },
      },
      cyan_filament: {
        inputs: {
          base_color: [0.35, 0.86, 1.0],
          emission_color: [0.22, 0.78, 1.0],
          emission_luminance: 3.6,
        },
      },
    },
    nodes: [
      { type: "mesh", name: "floor", geometry: { std: "grid", size: [120, 120] }, materials: ["obsidian_floor"] },
      ...flutedBackdrop(-6.8, 28, 0.68, "fluted_wall"),
      { type: "mesh", name: "plinth_base", translation: [0, 0.1, 0], geometry: { std: "cylinder", radius: 2.35, height: 0.2, segments: 96 }, materials: ["matte_plinth"] },
      { type: "mesh", name: "plinth_trim", translation: [0, 0.205, 0], geometry: { std: "torus", radius: 2.34, tube: 0.016, segments: 128, rings: 16 }, materials: ["brushed_gold"] },
      { type: "mesh", name: "plinth_upper", translation: [0, 0.28, 0], geometry: { std: "cylinder", radius: 1.42, height: 0.16, segments: 96 }, materials: ["matte_plinth"] },
      { type: "mesh", name: "plinth_light_ring", translation: [0, 0.365, 0], geometry: { std: "torus", radius: 1.4, tube: 0.011, segments: 128, rings: 14 }, materials: ["cyan_filament"] },
      {
        type: "node",
        name: "astrolabe_rig",
        translation: [0, 2.48, 0],
        children: [
          {
            type: "mesh",
            name: "prism_core",
            rotation: { euler: [0.42, 0.68, 0.28] },
            geometry: { std: "extrude", outline: polygonPts(0.72, 6), depth: 0.54, bevel_depth: 0.12, bevel_resolution: 8 },
            materials: ["prism_crystal"],
          },
          {
            type: "mesh",
            name: "core_heart",
            rotation: { euler: [0.85, 0.55, 0.42] },
            geometry: { std: "extrude", outline: polygonPts(0.21, 6), depth: 0.22, bevel_depth: 0.05, bevel_resolution: 4 },
            materials: ["inner_gold_heart"],
          },
          {
            type: "mesh",
            name: "ring_glass",
            rotation: { euler: [1.18, 0.22, -0.35] },
            geometry: { std: "torus", radius: 1.18, tube: 0.056, segments: 128, rings: 32 },
            materials: ["prism_crystal"],
          },
          {
            type: "node",
            name: "ring_gold_group",
            rotation: { euler: [0.68, 0.38, -0.45] },
            children: [
              { type: "mesh", name: "ring_gold_main", geometry: { std: "torus", radius: 1.56, tube: 0.052, segments: 128, rings: 32 }, materials: ["brushed_gold"] },
              { type: "mesh", name: "ring_gold_inner_wire", geometry: { std: "torus", radius: 1.44, tube: 0.012, segments: 128, rings: 16 }, materials: ["satin_titanium"] },
            ],
          },
          {
            type: "node",
            name: "ring_outer_group",
            rotation: { euler: [-0.42, 0.28, 0.32] },
            children: [
              { type: "mesh", name: "ring_outer_titanium", geometry: { std: "torus", radius: 1.94, tube: 0.036, segments: 128, rings: 28 }, materials: ["satin_titanium"] },
              ...orbitNodes,
            ],
          },
          { type: "mesh", name: "ring_filament", rotation: { euler: [0.95, -0.52, 0.22] }, geometry: { std: "torus", radius: 1.82, tube: 0.008, segments: 128, rings: 12 }, materials: ["cyan_filament"] },
          { type: "mesh", name: "orb_gold_1", translation: [1.65, 0.72, 0.85], geometry: { std: "sphere", radius: 0.11, segments: 48, rings: 24 }, materials: ["brushed_gold"] },
          { type: "mesh", name: "orb_crystal_2", translation: [-1.74, -0.42, 0.68], geometry: { std: "sphere", radius: 0.15, segments: 48, rings: 24 }, materials: ["prism_crystal"] },
        ],
      },
      { type: "light", name: "key_strip", shape: "rectangle", visible_camera: false, translation: [5.2, 6.8, 4.8], target: [0, 2.3, 0], size: 6.5, size_y: 1.6, energy: 1500, color: [1.0, 0.88, 0.72] },
      { type: "light", name: "rim_cool", shape: "rectangle", visible_camera: false, translation: [-6.0, 4.2, -1.8], target: [0, 2.4, 0], size: 6.5, size_y: 1.3, energy: 1650, color: [0.3, 0.78, 1.0] },
      { type: "light", name: "back_gold_rim", shape: "rectangle", visible_camera: false, translation: [2.8, 2.8, -4.8], target: [0, 2.4, 0], size: 4.5, size_y: 0.9, energy: 900, color: [1.0, 0.64, 0.32] },
      {
        type: "camera",
        name: "main_cam",
        translation: [0.85, 2.7, isSquare ? 10.6 : 12.2],
        target: [0, 2.25, 0],
        focus_object: "prism_core",
        material: { program: "std/camera", inputs: { lens: 54, use_dof: true, aperture_fstop: 3.2, aperture_blades: 7 } },
      },
    ],
    render: { resolution, duration: 1, background: [0.005, 0.007, 0.012], compositor: BLOOM_COMPOSITOR },
  };
}

/** 2. Obsidian Colonnade & Optical Light Blades (cyber_neon) */
export function buildCyberNeonScene(resolution: [number, number]): Record<string, unknown> {
  const finNodes: Record<string, unknown>[] = [];
  for (let i = 0; i < 8; i++) {
    const z = 1.2 - i * 1.55;
    const xSpread = 2.75 + (i % 2) * 0.06;
    const h = 5.4;
    for (const side of [-1, 1]) {
      finNodes.push({
        type: "mesh",
        name: `fin_${i}_${side > 0 ? "r" : "l"}`,
        translation: [side * xSpread, h / 2, z],
        rotation: { euler: [0, side * -0.14, 0] },
        geometry: { std: "box", size: [0.36, h, 0.68] },
        materials: ["brushed_obsidian"],
      });
    }
    if (i === 1 || i === 3 || i === 5 || i === 7) {
      const isWarm = i === 5;
      finNodes.push({
        type: "mesh",
        name: `blade_l_${i}`,
        translation: [-2.4, 2.65, z - 0.55],
        geometry: { std: "box", size: [0.042, 4.4, 0.042] },
        materials: [isWarm ? "amber_blade" : "cyan_blade"],
      });
      finNodes.push({
        type: "mesh",
        name: `blade_r_${i}`,
        translation: [2.4, 2.65, z - 0.55],
        geometry: { std: "box", size: [0.042, 4.4, 0.042] },
        materials: [isWarm ? "amber_blade" : "cyan_blade"],
      });
    }
  }

  return {
    $schema: "https://voyager.so/vork/schema/scene.schema.json",
    version: 2,
    materials: {
      wet_basalt: {
        inputs: {
          base_color: [0.008, 0.011, 0.018],
          base_metalness: 0.25,
          specular_roughness: 0.06,
          coat_weight: 0.85,
          coat_roughness: 0.025,
        },
      },
      brushed_obsidian: {
        inputs: {
          base_color: [0.032, 0.038, 0.052],
          base_metalness: 0.85,
          specular_roughness: 0.24,
          coat_weight: 0.2,
          coat_roughness: 0.1,
        },
      },
      outer_shell: {
        inputs: {
          base_color: [0.012, 0.015, 0.022],
          base_metalness: 0.4,
          specular_roughness: 0.48,
        },
      },
      satin_brass: {
        inputs: {
          base_color: [0.92, 0.7, 0.38],
          base_metalness: 0.96,
          specular_roughness: 0.18,
        },
      },
      dichroic_glass: {
        inputs: {
          base_color: [0.96, 0.99, 1.0],
          specular_roughness: 0.028,
          specular_ior: 1.56,
          transmission_weight: 0.96,
          transmission_color: [0.88, 0.96, 1.0],
          transmission_depth: 1.8,
          transmission_dispersion_scale: 0.95,
          transmission_dispersion_abbe_number: 18,
          thin_film_weight: 0.55,
          thin_film_thickness: 0.48,
          thin_film_ior: 1.46,
          coat_weight: 0.4,
          coat_roughness: 0.02,
        },
      },
      cyan_blade: {
        inputs: {
          base_color: [0.22, 0.88, 1.0],
          emission_color: [0.16, 0.82, 1.0],
          emission_luminance: 14,
        },
      },
      amber_blade: {
        inputs: {
          base_color: [1.0, 0.55, 0.24],
          emission_color: [1.0, 0.48, 0.2],
          emission_luminance: 15,
        },
      },
      portal_ring_glow: {
        inputs: {
          base_color: [0.92, 0.97, 1.0],
          emission_color: [0.65, 0.9, 1.0],
          emission_luminance: 11,
        },
      },
    },
    nodes: [
      { type: "mesh", name: "floor", geometry: { std: "grid", size: [120, 120] }, materials: ["wet_basalt"] },
      { type: "mesh", name: "ceiling", translation: [0, 5.45, -4], geometry: { std: "box", size: [9.0, 0.24, 24.0] }, materials: ["brushed_obsidian"] },
      { type: "mesh", name: "side_wall_l", translation: [-3.45, 2.7, -4], geometry: { std: "box", size: [0.3, 5.6, 24.0] }, materials: ["outer_shell"] },
      { type: "mesh", name: "side_wall_r", translation: [3.45, 2.7, -4], geometry: { std: "box", size: [0.3, 5.6, 24.0] }, materials: ["outer_shell"] },
      ...finNodes,
      { type: "mesh", name: "far_wall", translation: [0, 2.7, -11.6], geometry: { std: "box", size: [7.8, 5.6, 0.4] }, materials: ["brushed_obsidian"] },
      { type: "mesh", name: "far_ring_frame", translation: [0, 2.45, -10.8], rotation: { euler: [Math.PI / 2, 0, 0] }, geometry: { std: "torus", radius: 1.55, tube: 0.032, segments: 64, rings: 12 }, materials: ["portal_ring_glow"] },
      { type: "mesh", name: "far_ring_outer", translation: [0, 2.45, -10.8], rotation: { euler: [Math.PI / 2, 0, 0] }, geometry: { std: "torus", radius: 1.74, tube: 0.055, segments: 96, rings: 18 }, materials: ["satin_brass"] },
      {
        type: "mesh",
        name: "hero_slab",
        translation: [0, 2.05, -2.6],
        rotation: { euler: [0, 0.34, 0] },
        geometry: {
          std: "extrude",
          outline: [[-0.72, -1.35], [0.72, -1.35], [0.72, 1.35], [-0.72, 1.35]],
          depth: 0.24,
          bevel_depth: 0.035,
          bevel_resolution: 6,
        },
        materials: ["dichroic_glass"],
      },
      { type: "mesh", name: "hero_slab_base", translation: [0, 0.14, -2.6], rotation: { euler: [0, 0.34, 0] }, geometry: { std: "box", size: [1.85, 0.28, 0.65] }, materials: ["brushed_obsidian"] },
      // Single clean overhead studio slot light (zero stray floor square reflections!)
      { type: "light", name: "top_slot", shape: "rectangle", visible_camera: false, translation: [0, 5.1, -2.2], target: [0, 1.6, -2.6], size: 1.4, size_y: 6.5, energy: 680, color: [0.78, 0.88, 1.0] },
      {
        type: "camera",
        name: "main_cam",
        translation: [0.2, 1.72, 5.4],
        target: [0, 2.15, -5.0],
        focus_object: "hero_slab",
        material: { program: "std/camera", inputs: { lens: 34, use_dof: true, aperture_fstop: 3.2, aperture_blades: 7 } },
      },
    ],
    render: { resolution, duration: 1, background: [0.005, 0.007, 0.012], compositor: BLOOM_COMPOSITOR },
  };
}

/** 3. Golden Hour Sanctuary & Still Water (sunset_solitude) — Real Nishita Physical Sky */
export function buildSunsetSolitudeScene(resolution: [number, number]): Record<string, unknown> {
  const wallOutline: [number, number][] = [[-4.2, 0], [4.2, 0], [4.2, 4.7], [-4.2, 4.7]];
  const archHole = circlePts(0, 2.38, 1.58, 72);

  const stones = [
    { z: 6.2, w: 1.85, d: 0.82 },
    { z: 4.85, w: 1.85, d: 0.82 },
    { z: 3.5, w: 1.85, d: 0.82 },
    { z: 2.15, w: 1.85, d: 0.82 },
    { z: 0.65, w: 2.5, d: 1.05 },
  ].map((s, idx) => ({
    type: "mesh",
    name: `stone_${idx}`,
    translation: [0, 0.06, s.z],
    geometry: {
      std: "extrude",
      outline: [[-s.w / 2, -0.07], [s.w / 2, -0.07], [s.w / 2, 0.07], [-s.w / 2, 0.07]],
      depth: s.d,
      bevel_depth: 0.018,
      bevel_resolution: 3,
    },
    materials: ["warm_travertine"],
  }));

  const isSquare = resolution[0] / resolution[1] < 1.2;

  return {
    $schema: "https://voyager.so/vork/schema/scene.schema.json",
    version: 2,
    materials: {
      sky: {
        program: "std/sky",
        inputs: {
          aerosol_density: 2.3,
          air_density: 1.25,
          altitude: 100.0,
          ozone_density: 1.7,
          sun_elevation: 0.068,
          sun_rotation: 0.08,
        },
      },
      mirror_water: {
        inputs: {
          base_color: [0.01, 0.018, 0.028],
          base_metalness: 0.06,
          specular_roughness: 0.012,
          specular_ior: 1.333,
          coat_weight: 0.94,
          coat_roughness: 0.008,
        },
      },
      warm_travertine: {
        inputs: {
          base_color: [0.74, 0.67, 0.59],
          specular_roughness: 0.64,
          specular_weight: 0.35,
        },
      },
      dark_bronze: {
        inputs: {
          base_color: [0.88, 0.66, 0.36],
          base_metalness: 0.96,
          specular_roughness: 0.16,
        },
      },
      polished_obsidian_orb: {
        inputs: {
          base_color: [0.05, 0.055, 0.07],
          base_metalness: 0.78,
          specular_roughness: 0.035,
          coat_weight: 0.92,
          coat_roughness: 0.01,
        },
      },
      warm_uplight: {
        inputs: {
          base_color: [1.0, 0.84, 0.58],
          emission_color: [1.0, 0.74, 0.4],
          emission_luminance: 16,
        },
      },
    },
    nodes: [
      { type: "light", name: "sky", shape: "environment", material: "sky" },
      {
        type: "light",
        name: "sky_sun",
        shape: "sun",
        angle: 0.009512,
        color: [1.0, 0.62, 0.22],
        energy: 42.0,
        rotation: { euler: [-0.068, 0.08, 0] },
      },
      { type: "mesh", name: "water_plane", geometry: { std: "grid", size: [320, 320] }, materials: ["mirror_water"] },
      {
        type: "mesh",
        name: "sanctuary_wall",
        translation: [0, 0, -1.6],
        geometry: { std: "extrude", outline: wallOutline, holes: [archHole], depth: 0.76, bevel_depth: 0.05, bevel_resolution: 6 },
        materials: ["warm_travertine"],
      },
      { type: "mesh", name: "portal_brass_trim", translation: [0, 2.38, -1.22], rotation: { euler: [Math.PI / 2, 0, 0] }, geometry: { std: "torus", radius: 1.58, tube: 0.038, segments: 128, rings: 20 }, materials: ["dark_bronze"] },
      { type: "mesh", name: "col_l1", translation: [-6.0, 2.0, -0.2], geometry: { std: "cylinder", radius: 0.24, height: 4.0, segments: 48 }, materials: ["warm_travertine"] },
      { type: "mesh", name: "col_l2", translation: [-6.0, 2.0, 2.6], geometry: { std: "cylinder", radius: 0.24, height: 4.0, segments: 48 }, materials: ["warm_travertine"] },
      { type: "mesh", name: "col_r1", translation: [6.0, 2.0, -0.2], geometry: { std: "cylinder", radius: 0.24, height: 4.0, segments: 48 }, materials: ["warm_travertine"] },
      { type: "mesh", name: "col_r2", translation: [6.0, 2.0, 2.6], geometry: { std: "cylinder", radius: 0.24, height: 4.0, segments: 48 }, materials: ["warm_travertine"] },
      { type: "mesh", name: "solar_ring", translation: [0, 2.38, -1.6], rotation: { euler: [0.46, 0.32, 0.22] }, geometry: { std: "torus", radius: 1.04, tube: 0.032, segments: 128, rings: 24 }, materials: ["dark_bronze"] },
      { type: "mesh", name: "zen_orb", translation: [0, 2.38, -1.6], geometry: { std: "sphere", radius: 0.44, segments: 64, rings: 32 }, materials: ["polished_obsidian_orb"] },
      { type: "mesh", name: "waterline_glow", translation: [0, 0.04, -1.18], geometry: { std: "box", size: [8.0, 0.03, 0.04] }, materials: ["warm_uplight"] },
      ...stones,
      { type: "light", name: "arch_warm_fill", shape: "rectangle", visible_camera: false, translation: [7.5, 4.5, 6.5], target: [0, 2.2, -1.6], size: 8.0, size_y: 4.0, energy: 4200, color: [1.0, 0.78, 0.56] },
      {
        type: "camera",
        name: "main_cam",
        translation: [0.75, 1.85, isSquare ? 12.2 : 13.8],
        target: [0, 2.05, -1.6],
        focus_object: "zen_orb",
        material: { program: "std/camera", inputs: { lens: 42, use_dof: true, aperture_fstop: 4.0, aperture_blades: 7 } },
      },
    ],
    render: {
      resolution,
      duration: 1,
      display: { program: "std/agx", inputs: { exposure: -3.55 } },
      compositor: BLOOM_COMPOSITOR,
    },
  };
}

const MONOGRAM_MATERIALS: Record<
  VorkMaterialStyle,
  {
    hero: Record<string, unknown>;
    ring: Record<string, unknown>;
    accentLight: [number, number, number];
    keyColor: [number, number, number];
    fillColor: [number, number, number];
  }
> = {
  gold: {
    hero: { base_color: [0.96, 0.75, 0.38], base_metalness: 0.98, specular_roughness: 0.19, coat_weight: 0.22, coat_roughness: 0.06 },
    ring: { base_color: [0.95, 0.74, 0.38], base_metalness: 0.98, specular_roughness: 0.18 },
    accentLight: [1.0, 0.76, 0.42],
    keyColor: [1.0, 0.88, 0.72],
    fillColor: [0.38, 0.76, 1.0],
  },
  titanium: {
    hero: { base_color: [0.82, 0.85, 0.9], base_metalness: 0.96, specular_roughness: 0.21, coat_weight: 0.2, coat_roughness: 0.06 },
    ring: { base_color: [0.76, 0.8, 0.86], base_metalness: 0.95, specular_roughness: 0.2 },
    accentLight: [0.55, 0.85, 1.0],
    keyColor: [0.92, 0.96, 1.0],
    fillColor: [0.35, 0.72, 1.0],
  },
  crystal: {
    hero: {
      base_color: [0.98, 0.99, 1.0],
      specular_roughness: 0.02,
      specular_ior: 1.62,
      transmission_weight: 0.97,
      transmission_color: [0.9, 0.96, 1.0],
      transmission_depth: 1.2,
      transmission_dispersion_scale: 1.0,
      transmission_dispersion_abbe_number: 16,
      thin_film_weight: 0.45,
      thin_film_thickness: 0.48,
      coat_weight: 0.45,
      coat_roughness: 0.01,
    },
    ring: { base_color: [0.85, 0.88, 0.94], base_metalness: 0.96, specular_roughness: 0.15 },
    accentLight: [0.38, 0.86, 1.0],
    keyColor: [1.0, 0.92, 0.85],
    fillColor: [0.3, 0.78, 1.0],
  },
  obsidian: {
    hero: {
      base_color: [0.06, 0.075, 0.1],
      base_metalness: 0.82,
      specular_roughness: 0.14,
      coat_weight: 0.85,
      coat_roughness: 0.03,
      thin_film_weight: 0.35,
      thin_film_thickness: 0.44,
    },
    ring: { base_color: [0.22, 0.88, 1.0], emission_color: [0.18, 0.84, 1.0], emission_luminance: 9 },
    accentLight: [0.18, 0.84, 1.0],
    keyColor: [0.76, 0.92, 1.0],
    fillColor: [0.15, 0.75, 1.0],
  },
};

/** 4. Personal 3D Career Brand Monogram & Banner (personal_monogram) */
export function buildPersonalMonogramScene(
  resolution: [number, number],
  customization?: VorkSceneCustomization,
): Record<string, unknown> {
  const rawTitle = (customization?.title ?? "BETTER ME").replace(/[\r\n\t]/g, " ").trim().slice(0, 24) || "BETTER ME";
  const rawSubtitle = (customization?.subtitle ?? "CRAFT · ARCHITECTURE · 2026").replace(/[\r\n\t]/g, " ").trim().slice(0, 40);
  const styleKey: VorkMaterialStyle = customization?.materialStyle && customization.materialStyle in MONOGRAM_MATERIALS
    ? customization.materialStyle
    : "gold";
  const palette = MONOGRAM_MATERIALS[styleKey];

  const titleFont = resolveDisplayFont(rawTitle, "title");
  const subFont = resolveDisplayFont(rawSubtitle || "A", "subtitle");

  const aspect = resolution[0] / resolution[1];
  const isSquare = aspect < 1.2;
  // Weight CJK glyphs slightly wider than Latin so framing stays centered & uncropped.
  const visualLen = [...rawTitle].reduce((sum, ch) => sum + (/[\u4e00-\u9fff]/.test(ch) ? 1.55 : 1), 0);
  const baseSize = visualLen <= 3 ? 1.38 : visualLen <= 6 ? 1.12 : visualLen <= 10 ? 0.94 : visualLen <= 14 ? 0.76 : 0.62;
  const titleSize = isSquare ? baseSize * 0.84 : baseSize;
  const subSize = isSquare ? 0.18 : 0.21;
  const camZ = isSquare ? 10.8 : 12.6;

  return {
    $schema: "https://voyager.so/vork/schema/scene.schema.json",
    version: 2,
    materials: {
      dark_mirror_floor: {
        inputs: {
          base_color: [0.006, 0.008, 0.013],
          base_metalness: 0.28,
          specular_roughness: 0.08,
          coat_weight: 0.78,
          coat_roughness: 0.03,
        },
      },
      fluted_wall: {
        inputs: {
          base_color: [0.013, 0.016, 0.024],
          base_metalness: 0.45,
          specular_roughness: 0.42,
        },
      },
      hero_finish: { inputs: palette.hero },
      ring_finish: { inputs: palette.ring },
      satin_titanium: {
        inputs: {
          base_color: [0.78, 0.82, 0.88],
          base_metalness: 0.94,
          specular_roughness: 0.22,
        },
      },
      obsidian_stage: {
        inputs: {
          base_color: [0.018, 0.022, 0.03],
          base_metalness: 0.55,
          specular_roughness: 0.24,
        },
      },
      glass_halo: {
        inputs: {
          base_color: [0.96, 0.99, 1.0],
          specular_roughness: 0.025,
          specular_ior: 1.58,
          transmission_weight: 0.95,
          transmission_dispersion_scale: 0.9,
          transmission_dispersion_abbe_number: 18,
          thin_film_weight: 0.45,
          thin_film_thickness: 0.46,
        },
      },
      rim_trim_light: {
        inputs: {
          base_color: palette.accentLight,
          emission_color: palette.accentLight,
          emission_luminance: 8.5,
        },
      },
    },
    nodes: [
      { type: "mesh", name: "floor", geometry: { std: "grid", size: [120, 120] }, materials: ["dark_mirror_floor"] },
      ...flutedBackdrop(-6.2, 32, 0.68, "fluted_wall"),
      {
        type: "mesh",
        name: "stage_bar",
        translation: [0, 0.14, 0],
        geometry: {
          std: "extrude",
          outline: [[-3.9, -0.14], [3.9, -0.14], [3.9, 0.14], [-3.9, 0.14]],
          depth: 1.3,
          bevel_depth: 0.03,
          bevel_resolution: 4,
        },
        materials: ["obsidian_stage"],
      },
      { type: "mesh", name: "stage_glow_trim", translation: [0, 0.285, 0.62], geometry: { std: "box", size: [7.2, 0.018, 0.02] }, materials: ["rim_trim_light"] },
      { type: "mesh", name: "backdrop_ring_primary", translation: [0, 1.82, -1.15], rotation: { euler: [Math.PI / 2, 0, 0] }, geometry: { std: "torus", radius: 1.88, tube: 0.026, segments: 128, rings: 20 }, materials: ["ring_finish"] },
      { type: "mesh", name: "backdrop_ring_glass", translation: [0, 1.82, -1.38], rotation: { euler: [Math.PI / 2 + 0.14, 0.12, 0] }, geometry: { std: "torus", radius: 2.18, tube: 0.052, segments: 128, rings: 24 }, materials: ["glass_halo"] },
      {
        type: "mesh",
        name: "hero_title",
        translation: [0, rawSubtitle ? 1.68 : 1.48, 0.05],
        rotation: { euler: [-0.03, 0, 0] },
        geometry: {
          std: "text",
          body: rawTitle,
          font: titleFont,
          size: titleSize,
          extrude: 0.13,
          bevel_depth: 0.02,
          bevel_resolution: 5,
          align_x: "center",
          align_y: "center",
        },
        materials: ["hero_finish"],
      },
      ...(rawSubtitle
        ? [{
            type: "mesh",
            name: "hero_subtitle",
            translation: [0, 0.76, 0.18],
            geometry: {
              std: "text",
              body: rawSubtitle,
              font: subFont,
              size: subSize,
              extrude: 0.035,
              bevel_depth: 0.005,
              bevel_resolution: 3,
              align_x: "center",
              align_y: "center",
            },
            materials: ["satin_titanium"],
          }]
        : []),
      { type: "light", name: "key_overhead", shape: "rectangle", visible_camera: false, translation: [4.2, 6.2, 5.2], target: [0, 1.4, 0], size: 7.5, size_y: 2.0, energy: 1200, color: palette.keyColor },
      { type: "light", name: "front_sheen", shape: "rectangle", visible_camera: false, translation: [-1.8, 4.6, 7.6], target: [0, 1.5, 0], size: 7.0, size_y: 1.4, energy: 460, color: palette.keyColor },
      { type: "light", name: "fill_cool", shape: "rectangle", visible_camera: false, translation: [-6.2, 3.0, 3.2], target: [0, 1.4, 0], size: 5.0, size_y: 2.0, energy: 740, color: palette.fillColor },
      { type: "light", name: "back_rim", shape: "rectangle", visible_camera: false, translation: [0, 3.8, -4.0], target: [0, 1.7, 0], size: 8.0, size_y: 1.0, energy: 1100, color: palette.accentLight },
      {
        type: "camera",
        name: "main_cam",
        translation: [0.4, 2.05, camZ],
        target: [0, 1.62, 0],
        focus_object: "hero_title",
        material: { program: "std/camera", inputs: { lens: 50, use_dof: true, aperture_fstop: 3.4, aperture_blades: 7 } },
      },
    ],
    render: { resolution, duration: 1, background: [0.006, 0.008, 0.013], compositor: BLOOM_COMPOSITOR },
  };
}

export const VORK_PRESETS: VorkPresetDefinition[] = [
  {
    id: "personal_monogram",
    name: "专属 3D 品牌铭牌 (Personal Brand Studio)",
    category: "职业品牌",
    description: "将你的姓名、头衔或座右铭雕刻为物理倒角 3D 金属/水晶文字，支持桌面壁纸、GitHub/主页封面与 1:1 立体徽章。",
    thumb: "/wallpapers/thumbs/vork_personal_monogram.jpg",
    defaultResolution: [1920, 1080],
    supportsCustomization: true,
    buildScene: buildPersonalMonogramScene,
  },
  {
    id: "quantum_prism",
    name: "光学星环 · 晶棱陀螺 (Optical Astrolabe)",
    category: "光追几何",
    description: "六棱色散水晶内核与三层拉丝金/钛合金星环，配合竖棱影棚背墙、景深虚化与真实光谱色散。",
    thumb: "/wallpapers/thumbs/vork_quantum_prism.jpg",
    defaultResolution: [1920, 1080],
    buildScene: (resolution) => buildQuantumPrismScene(resolution),
  },
  {
    id: "sunset_solitude",
    name: "暮金静水 · 安藤拱廊 (Golden Hour Sanctuary)",
    category: "建筑光影",
    description: "基于 Nishita 物理大气散射天空，暮光穿过暖石灰岩圆拱门与青铜星环，倒映于无边镜面静水。",
    thumb: "/wallpapers/thumbs/vork_sunset_solitude.jpg",
    defaultResolution: [1920, 1080],
    buildScene: (resolution) => buildSunsetSolitudeScene(resolution),
  },
  {
    id: "cyber_neon",
    name: "黑曜回廊 · 脉冲光刃 (Obsidian Atelier)",
    category: "赛博建筑",
    description: "对称倒角黑曜金属廊柱与青琥珀光刃，折射穿透悬浮二向色光学玻璃巨碑，极简冷冽。",
    thumb: "/wallpapers/thumbs/vork_cyber_neon.jpg",
    defaultResolution: [1920, 1080],
    buildScene: (resolution) => buildCyberNeonScene(resolution),
  },
];
