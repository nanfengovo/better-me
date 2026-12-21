"""Prepare two equirectangular data textures for the Atlas globe.
Sources are historical NASA composites. Red in the second map encodes night
radiance, green and blue carry an illustrative cloud-opacity estimate.
"""
from pathlib import Path
import sys
import bpy
import numpy as np

WIDTH, HEIGHT = 2048, 1024


def sample(path, size):
    asset = bpy.data.images.load(str(path.resolve()))
    if tuple(asset.size) != size:
        raise ValueError(f'Expected {size} for {path}, got {tuple(asset.size)}')
    # Keep the stored satellite colour values and grayscale intensities.
    asset.colorspace_settings.name = 'Non-Color'
    asset.scale(WIDTH, HEIGHT)
    values = np.empty(WIDTH*HEIGHT*4, dtype=np.float32)
    asset.pixels.foreach_get(values)
    bpy.data.images.remove(asset)
    return values.reshape(HEIGHT, WIDTH, 4)[:, :, :3]


def save(rgb, out, quality):
    scene = bpy.context.scene
    height, width = rgb.shape[:2]
    image = bpy.data.images.new(out.stem, width=width, height=height, float_buffer=True)
    image.colorspace_settings.name = 'Non-Color'
    rgba = np.ones((height,width,4), dtype=np.float32)
    rgba[:, :, :3] = np.clip(rgb, 0, 1)
    image.pixels.foreach_set(rgba.reshape(-1))
    scene.view_settings.view_transform = 'Raw'
    scene.render.image_settings.file_format = 'WEBP'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.image_settings.quality = quality
    image.save_render(str(out.resolve()), scene=scene)
    bpy.data.images.remove(image)
    print(out.name, out.stat().st_size, 'bytes', np.round(rgb.mean(axis=(0,1)),4))


def main(data, out, preview):
    relief = sample(data/'world.topo.bathy.200408.3x5400x2700.jpg', (5400,2700))
    base = sample(data/'world.200408.3x5400x2700.jpg', (5400,2700))
    save(.78*relief+.22*base, out/'orbital-surface.webp', 87)
    # Ignore the unobserved north polar cap. Subtract persistent brightness
    # (ice and dry land) before extracting the bright, neutral VIIRS cloud deck.
    weather = sample(data/'global_vir_2015287_mosaic_sm_print.jpg', (1024,512)) if preview else \
              sample(data/'global_vir_2015287_mosaic_sm.tif', (10800,5400))
    cloud = np.clip((weather.min(axis=2) - base.min(axis=2)*.78 - .20)*1.45,0,1)
    lights = sample(data/'BlackMarble_2016_3km_gray.jpg', (13500,6750))[:,:,0]
    # A small point spread keeps lights in coastal settlements legible at z1.
    core = np.maximum(lights-.008, 0)**.62
    halo = sum(np.roll(core,(x,y),(0,1)) for x in (-1,0,1) for y in (-1,0,1))/9
    radiance = np.clip(core*1.28 + halo*.64,0,1)
    save(np.stack((radiance,cloud,cloud),axis=2), out/'orbital-atmosphere.webp', 89)


if __name__ == '__main__':
    if not bpy.app.background or bpy.data.filepath:
        raise RuntimeError('Use a fresh --background --factory-startup session')
    args = sys.argv[sys.argv.index('--')+1:]
    main(Path(args[0]), Path(args[1]), '--preview' in args)
