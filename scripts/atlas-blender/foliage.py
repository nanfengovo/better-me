"""Bake transparent branch clusters for the two instanced tree detail levels.
The source scene contains each branch and folded leaf as geometry, in metres.
"""
from pathlib import Path
from math import pi, cos, sin, sqrt
from random import Random
import sys
import bpy
from mathutils import Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from geometry import Tower, make_materials

rng = Random(27325)
tau = 2*pi


def blade(t, stem, direction, radius, slot):
    # A folded seven-lobe plane-tree leaf. The spine and tip are raised to
    # vary the orientation even within one twig.
    normal = Vector((-direction.y, direction.x, .06)).normalized()
    offset = Vector((0, 0, radius*rng.uniform(-.41, .3)))
    outline = [(-.05, .05),(-.57,.24),(-.36,.35),(-.59,.68),
               (-.185,.56),(0.,1.17),(.22,.55),(.62,.71),
               (.36,.36),(.58,.17),(.05,.04)]
    rim = [stem + (normal*x + direction*y)*radius + offset*abs(x) for x, y in outline]
    center = stem+direction*(radius*.49)+Vector((0,0,radius*.16))
    ids = t.add_vertices([*rim,center])
    for i in range(len(rim)):
        t.face([ids[i],ids[(i+1)%len(rim)],ids[-1]],slot)


def spray():
    t=Tower("Platanus · leaflet clusters")
    base=Vector((0,-.81,0))
    crown=Vector((.04,-.17,0))
    t.beam(base,crown,.028,'Wood Bark',sides=6)
    for j in range(28):
        a=j*2.399963
        r=sqrt((j+.45)/28)*.779
        point=Vector((r*cos(a), r*sin(a)*.91+.051, rng.uniform(-.14,.1)))
        shoulder=point*.59+crown*.41+Vector((0,0,-.045))
        t.beam(crown,shoulder,.012,"Wood Bark",sides=4)
        for k in range(4):
            angle=a+(k-1.5)*.89
            twig=point+Vector((cos(angle)*.094,sin(angle)*.086,.017*k))
            t.beam(shoulder,twig,.006,"Wood Ash",sides=4)
            for n in range(7):
                u=.45+(.55*n/6)
                start=twig*u+shoulder*(1-u)
                angle2=angle+rng.uniform(-.42,.41)+(1 if n%2 else -1)*.97
                direction=Vector((cos(angle2),sin(angle2),rng.uniform(-1.,1.))).normalized()
                slot=rng.choices(['Leaf Ash','Leaf Fern','Leaf Canopy','Leaf Sun'],[.22,.34,.28,.16])[0]
                blade(t,start,direction,rng.uniform(.073,.165),slot)
    return t


def bake(target, editable):
    if not bpy.app.background or bpy.data.filepath:
        raise RuntimeError("Use --background --factory-startup in a fresh Blender process")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene=bpy.context.scene
    scene.unit_settings.system='METRIC'
    scene.world=bpy.data.worlds.new("Daylight")
    scene.world.use_nodes=True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value=(.65,.7,.92,1)
    scene.render.engine="CYCLES"
    scene.cycles.samples=14
    scene.cycles.max_bounces=2
    scene.cycles.use_denoising=True
    scene.view_settings.view_transform="Standard"
    scene.render.film_transparent=True
    t=spray()
    t.finish(bpy.context.collection, make_materials())
    bpy.ops.object.camera_add(location=(0,0,10))
    scene.camera=cam=bpy.context.object
    cam.data.type="ORTHO"
    cam.data.ortho_scale=2.27
    bpy.ops.object.light_add(type="SUN",location=(1,1,3))
    sun=bpy.context.object
    sun.rotation_euler=(-.62,.51,0)
    sun.data.energy=2.75
    sun.data.angle=.37
    sun.data.color=(1.,.96,.82)
    scene.render.resolution_x=scene.render.resolution_y=512
    scene.render.resolution_percentage=100
    scene.render.image_settings.file_format="WEBP"
    scene.render.image_settings.color_mode="RGBA"
    scene.render.image_settings.quality=90
    scene.render.filepath=str(target.resolve())
    bpy.ops.wm.save_as_mainfile(filepath=str(editable.resolve()),compress=True)
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    bake(*(Path(arg) for arg in sys.argv[sys.argv.index("--")+1:]))
