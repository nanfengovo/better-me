"""Create the panorama lookup texture for both the sky and real-time glass.
Run with Blender's bundled Python and a local CC0 lat-long HDRI. The shader
handles orientation, height, haze and night colour at run time.
"""
from pathlib import Path
import sys
import bpy
import numpy as np


def main(source, target):
    scene = bpy.context.scene
    hdr = bpy.data.images.load(str(source.resolve()))
    width, height = hdr.size
    if width != 2048 or height != 1024:
        raise ValueError('Expected 2k lat-long HDRI')
    rgba = np.empty(width*height*4, dtype=np.float32)
    hdr.pixels.foreach_get(rgba)
    sky=rgba.reshape(height,width,4)[height//2:]
    luminance=sky[:,:,:3] @ np.array([.2126,.7152,.0722])
    sun=np.unravel_index(luminance.argmax(),luminance.shape)
    # Store one upward hemisphere. The first row on disk points at the zenith.
    image=bpy.data.images.new('Atlas Daylight',width=width,height=height//2,float_buffer=True)
    image.pixels.foreach_set(np.ascontiguousarray(sky).reshape(-1))
    scene.view_settings.view_transform='AgX'
    scene.view_settings.look='AgX - Medium High Contrast'
    scene.view_settings.exposure=float(np.log2(.33/np.median(luminance)))
    print('exposure',scene.view_settings.exposure,'centre of sun',sun, 'normalised',sun[1]/width,sun[0]/(height//2))
    scene.render.image_settings.file_format='WEBP'
    scene.render.image_settings.color_mode='RGB'
    scene.render.image_settings.quality=90
    image.save_render(str(target.resolve()),scene=scene)
    scene.render.image_settings.file_format='PNG'
    image.save_render(str(source.resolve().with_name(target.stem+'-check.png')),scene=scene)


if __name__=='__main__':
    if not bpy.app.background or bpy.data.filepath:
        raise RuntimeError('Run in a clean headless Blender process')
    main(*(Path(v) for v in sys.argv[sys.argv.index('--')+1:]))
