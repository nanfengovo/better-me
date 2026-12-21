"""Reproject NASA Blue Marble, August 2004, from equirectangular to
two square Web Mercator cutouts. No tiles from a live street provider.
djpeg decodes only the required cropped rows at half size, so Blender
doesn't need several GiB of float buffers for a global image.
"""
from argparse import ArgumentParser
from hashlib import sha256
from io import BytesIO
from math import pi
from pathlib import Path
import subprocess
import sys

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.dont_write_bytecode = True
from orbit import save

# Matches the centres and horizontal spans of regional-ground.ts.
REGIONS = {
    "atlantic": ("B1", -90., -74., 40.5, 22.5),
    "east": ("D1", 90., 117., 31., 30.),
}
SIZE = 2048


def pixels(data, tile, x, y):
    source = data / f"world.200408.3x21600x21600.{tile}.jpg"
    checks = Path(__file__).with_name("sources.sha256").read_text()
    digest = sha256(source.read_bytes()).hexdigest()
    if f"{digest}  {source.name}" not in checks.splitlines():
        raise ValueError(f"Unverified NASA source {source.name}")
    left = int(x.min()) // 16 * 16
    top = int(y.min()) // 16 * 16
    width = int(x.max()) - left + 2
    height = int(y.max()) - top + 2
    part = f"{width}x{height}+{left}+{top}"
    data = BytesIO(subprocess.check_output(["djpeg", "-pnm", "-scale", "1/2", "-crop", part, str(source)]))
    if data.readline() != b"P6\n" or data.readline().split() != [str(width).encode(), str(height).encode()] or data.readline() != b"255\n":
        raise ValueError(f"Unexpected JPEG crop {part}")
    values = np.frombuffer(data.getbuffer(), dtype=np.uint8, offset=data.tell())
    return values.reshape(height, width, 3), x - left, y - top


def region(data, tile, west, lng, lat, span):
    # The first Blender row is the southern edge. Sample pixel centres;
    # inverse Mercator is nonlinear even in these relatively small areas.
    offset = ((np.arange(SIZE) + .5) / SIZE - .5) * span
    meridian = np.arcsinh(np.tan(lat * pi / 180))
    phi = np.arctan(np.sinh(meridian + np.radians(offset)))
    x = (lng - west + offset) * 120 - .5
    y = (90 - np.degrees(phi)) * 120 - .5
    image, x, y = pixels(data, tile, x, y)
    i, j = x.astype(np.int32), y.astype(np.int32)
    u = (x-i).astype(np.float32)[None, :, None]
    v = (y-j).astype(np.float32)[:, None, None]
    out = np.empty((SIZE, SIZE, 3), dtype=np.float32)
    for begin in range(0, SIZE, 64):
        rows = slice(begin, begin + 64)
        r = j[rows, None]
        a = image[r, i] * (1-u) + image[r, i+1] * u
        b = image[r+1, i] * (1-u) + image[r+1, i+1] * u
        out[rows] = (a * (1-v[rows]) + b * v[rows]) / 255
    return out


if __name__ == "__main__":
    if not bpy.app.background or bpy.data.filepath:
        raise RuntimeError("Use a fresh --background --factory-startup session")
    parser = ArgumentParser()
    parser.add_argument("studio", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--only", choices=list(REGIONS))
    args = parser.parse_args(sys.argv[sys.argv.index("--")+1:])
    for area, settings in REGIONS.items():
        if args.only and args.only != area:
            continue
        save(region(args.studio, *settings), args.destination / f"orbital-{area}.webp", 87)
