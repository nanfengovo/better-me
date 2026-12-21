"""Bake a repeating 72 m rooftop material with soft occlusion, using a
local Blender Cycles scene. This is a decorative material, not measured
equipment. The map mesh keeps the source elevation, perimeter and holes."""
from pathlib import Path
from math import sin, cos, tau, radians
import sys
import bpy


def material(name, color, metallic=0.05):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = .67
    return mat


def add(name, verts, faces, mat):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.materials.append(mat)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def prism(name, x, y, base, depth, contour, mat):
    n = len(contour)
    verts = [(x + a, y + b, z) for z in (base, base + depth) for a, b in contour]
    faces = [list(reversed(range(n))), list(range(n, n * 2))]
    faces.extend((a, (a + 1) % n, n + (a + 1) % n, n + a) for a in range(n))
    add(name, verts, faces, mat)


def box(x, y, w, d, z, h, mat):
    a, b = w * .5, d * .5
    prism(mat.name, x, y, z, h, [(-a,-b), (a,-b), (a,b), (-a,b)], mat)


def cylinder(x, y, r, base, h, mat):
    prism(mat.name, x, y, base, h, [(r*cos(tau*i/24), r*sin(tau*i/24)) for i in range(24)], mat)


def assembly():
    concrete = material("Membrane", (.29,.28,.26))
    curb = material("Concrete curb", (.47,.45,.42))
    zinc = material("Galvanised steel", (.54,.56,.55), .33)
    vents = material("Louvre", (.085,.108,.113), .22)
    slate = material("Skylight", (.088,.17,.224), .46)
    trim = material("Folded trim", (.69,.66,.62), .42)
    tar = material("Rubber gasket", (.02,.025,.03))
    box(0, 0, 76, 76, -.12, .12, concrete)
    for step in range(-36, 37, 6):
        box(step, 0, .07, 74, .001, .012, vents)
        box(0, step, 74, .067, .013, .008, vents)

    def chiller(x, y, count):
        box(x,y,3.6,3*count+.64,0,.31,curb)
        box(x,y,3.25,3*count+.33,.31,1.58,vents)
        box(x,y,3.31,3*count+.36,1.89,.14,zinc)
        for i in range(count):
            cy = y + (i - (count - 1)*.5)*3
            cylinder(x,cy,1.32,2.03,.24,trim)
            cylinder(x,cy,1.13,2.27,.035,tar)
            cylinder(x,cy,.84,2.31,.035,vents)
            cylinder(x,cy,.29,2.36,.045,zinc)
            for dx in [-.52,0,.52]:
                box(x+dx,cy,.062,1.86,2.41,.06,zinc)

    def core(x,y,w,d,h):
        box(x,y,w+.7,d+.7,0,.25,curb)
        box(x,y,w,d,.25,h,zinc)
        box(x,y,w+.1,d+.1,h+.25,.13,trim)
        box(x,y,w-.68,d-.68,h+.38,.085,concrete)
        box(x+w*.23,y,1.65,d*.77,h+.46,.62,vents)
        for dy in range(-int(d/3),int(d/3)+1):
            box(x+w*.23,y+dy,1.68,.23,h+1.08,.08,trim)

    def glazing(x,y,n):
        box(x,y,n*2.4+.6,4.85,0,.63,curb)
        box(x,y,n*2.4,4.25,.63,.31,slate)
        for i in range(n+1):
            box(x + (i-n*.5)*2.4,y,.13,4.31,.94,.09,zinc)
        box(x,y,n*2.4,.12,1.03,.09,zinc)

    core(-17, -18, 12, 10, 3.1)
    for y in [-23,-12.5]:
        chiller(-6.9,y,3)
    glazing(-23, -6.7, 5)
    core(16, 16, 10, 8, 3.9)
    chiller(7.1, 16, 3)
    for i in range(3):
        glazing(17, -24 + i*6, 7)
    for x in [-22.4, -18, -13.6]:
        chiller(x, 18, 4)
    for y in (7.5,8.4):
        box(-7,y,31,.51,.3,.4,zinc)
    for x in (-28.5,-27.5):
        box(x,-17,.49,12,.2,.38,zinc)


def bake(output, scene_file):
    if not bpy.app.background or bpy.data.filepath:
        raise RuntimeError("Use --background --factory-startup in a fresh Blender process")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.world = bpy.data.worlds.new("Overcast")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (.52,.58,.63,1)
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 9
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 2
    scene.view_settings.view_transform = "Standard"
    assembly()
    bpy.ops.object.camera_add(location=(0,0,110))
    scene.camera = camera = bpy.context.object
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 72
    camera.data.clip_end = 200
    bpy.ops.object.light_add(type="SUN", location=(0,0,50))
    sun = bpy.context.object
    sun.rotation_euler = (radians(-30),radians(32),0)
    sun.data.energy = 1.9
    sun.data.angle = radians(9)
    scene.render.resolution_x = scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.quality = 93
    scene.render.image_settings.color_mode = "RGB"
    scene.render.filepath = str(output.resolve())
    bpy.ops.wm.save_as_mainfile(filepath=str(scene_file.resolve()), compress=True)
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    bake(*(Path(arg) for arg in sys.argv[sys.argv.index("--")+1:]))
