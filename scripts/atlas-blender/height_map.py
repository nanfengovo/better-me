"""Reproject 2020 CNBH building-height estimates for the four optional tour areas.

Wanben Wu, CNBH-10 m (April 2023), CC BY 4.0. DOI 10.5281/zenodo.7923866.
All locations are fixed public districts. No user data is used.
"""
import argparse
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import subprocess

import imagecodecs
import numpy as np
from pyproj import Transformer
import tifffile

SIDE = 512
SOURCE = "https://zenodo.org/api/records/7923866/files/CNBH10m_{}.tif/content"
# Header, then GeoTIFF tile rows covering the four areas. Validate each byte
# range independently so that we need only ~6 MiB of the ~600 MiB dataset.
RANGES = {
    "X121Y31": [
        (0, 65535, "ae7baf4161dcb2d40ce759ab3fa7f58096877fbd7177bd9719cd6cbca1287e43"),
        (147745061, 148578162, "4c67969344882ba19254561f42aa88ad1027656208b9f8a481ea9b050c5ff969"),
        (153690074, 154413323, "c8e2f9e0cf37a991cea50943454f0eec823c1e379b30387123e0a534a1e2b9d1"),
        (158328492, 159025681, "9a3fb66fa0e3b79fe2622ce6a447e2525c268c72db2fdc105bc2f29aabb2f714"),
        (162783060, 163461982, "d32ab1a0795fe62617a231def300ab6d89cc361348392dcc84261f9da81fb807"),
    ],
    "X115Y23": [
        (0, 65535, "2e6095100d078eeffda24eab3901f6ab42a8f27d3a7d437c414488c587e7469d"),
        (64798074, 65150553, "349f5628fcebba7ecd1023a057603a0441d136418ef3897e13bd5145b131bac4"),
        (65727423, 66332986, "249bb08d2d1cc7f9a9c36439d8412190f00421c6564c5792ac551bfdb6e9e88b"),
        (66842864, 67369769, "2810c3348330ccd57e2f0e9cca2886c9115be75712fdc1c3e03764fb4c7f02fc"),
        (67638747, 67899702, "6c2d81637501b2c18fa202f24a8196e8692bf89ef1ede7de8e7e1ebefee4452d"),
    ],
    "X113Y23": [
        (0, 65535, "b90c279edeca91f476a2bfe4edce3f41e873afae42046db9072798fe7eac3a00"),
        (158636227, 158965631, "8bdce6e796863520eaaf94e8cf274dda1432440a7997f55fbe06f4a6a308eee6"),
        (160921035, 161253618, "93b25ec8998d9a29fc73e98b0fdde8cfedf61c8a7f9836b7dd9d02f141055d08"),
        (163986945, 164148255, "ce0f962d11d26f41179389e0b36a17cc32922376683daa8afc1af71a719ea418"),
        (166395568, 166502170, "0c801d4056a65f800f4c89fdc68dee6fe77e7920622c27b81fd2fb0452736300"),
    ],
}
WINDOWS = (("X121Y31", 121.500, 31.239), ("X115Y23", 114.054, 22.542),
           ("X115Y23", 114.105, 22.547), ("X113Y23", 113.942, 22.521))


def read(cache, key, block, download):
    first, last, digest = block
    filename = f"{key}-{first}-{last}.bin" if first else f"{key}.pre"
    path = cache / filename
    if not path.exists() and download:
        data = subprocess.check_output([
            "curl", "-fsSL", "--proto", "=https", "--max-time", "120", "--max-filesize",
            str(last-first+1), "--range", f"{first}-{last}", SOURCE.format(key)])
        if sha256(data).hexdigest() != digest:
            raise RuntimeError(f"Unexpected bytes for {filename}")
        path.write_bytes(data)
    data = path.read_bytes()
    if sha256(data).hexdigest() != digest:
        raise RuntimeError(f"Checksum failed for {filename}")
    return data


def sample(args, key, lng, lat):
    header, *ranges = RANGES[key]
    with tifffile.TiffFile(BytesIO(read(args.cache, key, header, args.download))) as tif:
        page = tif.pages[0]
        tags = page.geotiff_tags
        transform = Transformer.from_crs(4326, int(tags["ProjectedCSTypeGeoKey"]), always_xy=True)
        x0, y0 = tags["ModelTiepoint"][3:5]
        step = 10 * 360 / 40075016.69
        index = np.arange(SIDE) - SIDE / 2 + .5
        gx, gy = np.meshgrid(lng + index * step / np.cos(np.deg2rad(lat)), lat - index * step)
        x, y = transform.transform(gx, gy)
        u = np.floor((x - x0) / 10).astype(int)
        v = np.floor((y0 - y) / 10).astype(int)
        nx = (page.shape[1] + 255) // 256
        cells = (v // 256) * nx + (u // 256)
        rows = [(r[0], r[1], read(args.cache, key, r, args.download)) for r in ranges]
        values = np.zeros_like(u, dtype=np.uint8)
        for cell in np.unique(cells):
            offset, count = page.dataoffsets[cell], page.databytecounts[cell]
            row, start = next((data, offset - a) for a, b, data in rows if a <= offset and offset + count <= b + 1)
            band = page.decode(row[start:start+count], int(cell))[0].squeeze()
            mask = cells == cell
            observations = band[v[mask] % 256, u[mask] % 256]
            valid = np.isfinite(observations) & (observations >= 1) & (observations <= 250)
            values[mask] = np.rint(np.where(valid, observations, 0)).astype(np.uint8)
        print(key, lng, lat, int(np.count_nonzero(values)), "estimates")
        return values


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--download", action="store_true", help="Fetch missing ranges from the public DOI")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    windows = [sample(args, *region) for region in WINDOWS]
    height = np.block([windows[:2], windows[2:]])
    # Use lossless greyscale channels, without an ICC profile or an alpha plane.
    rgb = np.repeat(height[:, :, None], 3, axis=2)
    blob = imagecodecs.webp_encode(rgb, level=100, lossless=True, method=6)
    if not np.array_equal(imagecodecs.webp_decode(blob), rgb):
        raise RuntimeError("Height codec changed the samples")
    target = Path(__file__).resolve().parents[2] / "apps/web/src/components/atlas/prototypes/buildings3d"
    (target / "district-heights.webp").write_bytes(blob)
    print(len(blob), sha256(blob).hexdigest())
