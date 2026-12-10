"""Prepare AgentSpeed release artwork for the local BetterMe preview (requires Pillow and NumPy).

Run `python3 scripts/prepare-agent-speed-art.py`. The verified source and rendered
poses stay under the Git-ignored output/agent-speed directory. See pack/credits.json
for the artists, individual terms and source URLs. Nothing runs during a normal build.
"""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile

import numpy as np
from PIL import Image, ImageChops, ImageDraw


ROOT = Path(__file__).resolve().parents[1] / "output" / "agent-speed"
RELEASE = "https://github.com/zoefix/agent-speed/releases/download/characters"
CATALOG_SHA256 = "1bba5eccaee3caaef0cde9258f62e61970f310e24977862c548bf9eda836f87e"


def verified_source(name, digest, size=None):
    cache = ROOT / "source" / name
    cache.parent.mkdir(parents=True, exist_ok=True)

    def matches(path):
        return (size is None or path.stat().st_size == size) and sha256(path.read_bytes()).hexdigest() == digest

    if cache.exists() and matches(cache):
        return cache
    with tempfile.NamedTemporaryFile(dir=cache.parent, delete=False) as handle:
        partial = Path(handle.name)
    try:
        subprocess.run(["curl", "--fail", "--silent", "--show-error", "--location", "--retry", "3",
                        "--max-time", "300", "--output", str(partial), f"{RELEASE}/{name}"], check=True)
        if not matches(partial):
            raise ValueError(f"Upstream content differs from the pinned release: {name}")
        partial.replace(cache)
    finally:
        partial.unlink(missing_ok=True)
    return cache


def default_driver(driver, params):
    positions, values = np.asarray(driver["keys"]).T
    return np.interp(params[driver["param"]], positions, values)


def rest_image(rig, atlas, parts=None):
    # The pinned rigs have neutral bone transforms at rest. Every triangle then
    # maps 1:1 to integer atlas pixels. Preserve their original color and alpha.
    params = {param["id"]: param["default"] for param in rig["params"]}
    if any(default_driver(driver, params) != 0 for driver in rig["drivers"]):
        raise ValueError("Unsupported non-neutral rest transform")
    opacity = {}
    for driver in rig.get("partDrivers", []):
        name = driver["part"]
        opacity[name] = opacity.get(name, 1) * default_driver(driver, params)
    canvas = Image.new("RGBA", tuple(rig["canvas"]))
    for part in sorted(rig["parts"] if parts is None else parts, key=lambda part: part["order"]):
        alpha = opacity.get(part["name"], 1)
        if alpha == 0:
            continue
        vertices = np.asarray(part["vertices"]).reshape(-1, 2)
        uv = np.asarray(part["uv"]).reshape(-1, 2)
        delta = uv - vertices
        if not np.all(delta == delta[0]) or not np.all(delta[0] == np.rint(delta[0])):
            raise ValueError("Unsupported texture mapping")
        left, top = np.floor(vertices.min(axis=0)).astype(int)
        right, bottom = np.ceil(vertices.max(axis=0)).astype(int) + 1
        dx, dy = delta[0].astype(int)
        layer = atlas.crop((left + dx, top + dy, right + dx, bottom + dy))
        mask = Image.new("L", layer.size)
        draw = ImageDraw.Draw(mask)
        points = list(map(tuple, np.rint(vertices - [left, top]).astype(int).tolist()))
        triangles = iter(part["triangles"])
        for a, b, c in zip(triangles, triangles, triangles):
            draw.polygon([points[a], points[b], points[c]], fill=round(255 * alpha))
        layer.putalpha(ImageChops.multiply(layer.getchannel("A"), mask))
        canvas.alpha_composite(layer, (left, top))
    return canvas


def install_webp(image, destination):
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as handle:
        partial = Path(handle.name)
    try:
        image.save(partial, format="WEBP", lossless=True, method=2)
        partial.replace(destination)
    finally:
        partial.unlink(missing_ok=True)


def render_pack(entry):
    name = entry["id"]
    filename = f"{name}-{entry['packVersion']}.zip"
    archive_path = verified_source(filename, entry["sha256"], entry["size"])
    folder = ROOT / "pack" / name
    folder.mkdir(parents=True, exist_ok=True)
    with ZipFile(archive_path) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        poses = {**manifest["poses"], **manifest.get("states", {})}
        if manifest["id"] != name or manifest["packVersion"] != entry["packVersion"]:
            raise ValueError(f"Unexpected release manifest: {name}")
        for pose, source in poses.items():
            rig = json.loads(archive.read(f"{source}/rig.json"))
            atlas = Image.open(BytesIO(archive.read(f"{source}/{rig['atlas']['file']}"))).convert("RGBA")
            canvas = rest_image(rig, atlas)
            if pose == "idle":
                x0, y0, x1, y1 = rig["landmarks"]["face"]
                cx, cy = (x0 + x1) / 2, (y0 + y1) / 2 + (y1 - y0) * .16
                half = max(x1 - x0, y1 - y0) * 1.05
                box = tuple(round(v) for v in (cx - half, cy - half, cx + half, cy + half))
                portrait = canvas.crop(box).resize((256, 256), Image.Resampling.LANCZOS)
                install_webp(portrait, folder / "portrait.webp")
                preview = Image.open(BytesIO(archive.read(manifest["preview"]))).convert("RGBA")
                thumb = preview.crop(preview.getchannel("A").getbbox())
                thumb.thumbnail((192, 256), Image.Resampling.LANCZOS)
                install_webp(thumb, folder / "thumbnail.webp")
            cut = canvas.getchannel("A").getbbox()
            if not cut:
                raise ValueError(f"Empty rendered pose: {name}/{pose}")
            install_webp(canvas.crop(cut), folder / f"{pose}.webp")
            if pose == "idle":
                # Keep the original occluded pixels behind the outfit so the hair can sway on its own.
                ordered = sorted(rig["parts"], key=lambda part: part["order"])
                split = next(i for i, part in enumerate(ordered) if part["name"] not in {"back hair", "tail"})
                if not split:
                    raise ValueError(f"No rear layer in the pinned idle artwork: {name}")
                for layer, parts in (("back", ordered[:split]), ("front", ordered[split:])):
                    install_webp(rest_image(rig, atlas, parts).crop(cut), folder / f"idle-{layer}.webp")
    print(f"{name}: {len(poses)} transparent poses", flush=True)
    return name, {"artist": manifest["artist"], "license": manifest["license"],
                  "packVersion": manifest["packVersion"], "url": entry["url"],
                  "sha256": entry["sha256"], "size": entry["size"], "poses": list(poses)}


def main():
    catalog = json.loads(verified_source("catalog.json", CATALOG_SHA256).read_bytes())
    with ThreadPoolExecutor(max_workers=4) as pool:
        packs = dict(pool.map(render_pack, catalog["characters"]))
    credits = {"source": "https://github.com/zoefix/agent-speed/releases/tag/characters",
               "catalogSha256": CATALOG_SHA256,
               "adaptation": "Rest-pose rasterization of AgentSpeed rigs, separated idle back hair and tail, transparent cropping, lossless WebP encoding and thumbnails for local use.",
               "packs": packs}
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=ROOT / "pack", delete=False) as handle:
        json.dump(credits, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    Path(handle.name).replace(ROOT / "pack" / "credits.json")


if __name__ == "__main__":
    main()
