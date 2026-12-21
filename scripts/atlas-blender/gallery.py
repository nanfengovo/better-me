"""Render the nine Atlas landmark selector portraits from the editable studio.

From the repository root, using the local Blender 5 installation:
    blender --background --factory-startup --disable-autoexec -t 2 --python-exit-code 1 --python scripts/atlas-blender/gallery.py
"""
import argparse
from math import radians
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Vector


ROOT = Path(__file__).resolve().parents[2]
STUDIO = ROOT / "output/playwright/atlas-blender/studio"
DESTINATION = ROOT / "apps/web/src/components/atlas/prototypes/buildings3d/landmark-gallery.webp"
CELL = 224
# Each angle turns the original building towards the camera. In particular the
# opening of the Financial Center and both drums of the Civic Center face it.
PORTRAITS = (
    ("ShanghaiTower", -25), ("WorldFinancialCenter", -36), ("JinMao", -20),
    ("OrientalPearl", 18), ("PingAn", -30), ("SpringBamboo", 23),
    ("KK100", -34), ("CivicCenter", -17), ("EmpireState", 4),
)


def setup_world(scene, image_path):
    world = bpy.data.worlds.new("Kloppenheim daylight studio")
    scene.world = world
    world.use_nodes = True
    nodes = world.node_tree.nodes
    connect = world.node_tree.links.new
    coordinates = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    mapping.inputs["Rotation"].default_value[2] = radians(66)
    connect(coordinates.outputs["Generated"], mapping.inputs["Vector"])
    sky = nodes.new("ShaderNodeTexEnvironment")
    sky.image = bpy.data.images.load(str(image_path))
    connect(mapping.outputs["Vector"], sky.inputs["Vector"])
    connect(sky.outputs["Color"], nodes["Background"].inputs["Color"])
    nodes["Background"].inputs["Strength"].default_value = .58

    # Distant sources keep the scale and illumination identical across cells.
    for name, direction, color, energy, diameter in (
        ("Late sun", (-.78, -.57, .77), (1., .73, .45), 3.0, 10.),
        ("Cool edge", (.72, .49, .44), (.60, .79, 1.), 1.6, 20.),
    ):
        light = bpy.data.lights.new(name, "SUN")
        light.color, light.energy, light.angle = color, energy, radians(diameter)
        lamp = bpy.data.objects.new(name, light)
        scene.collection.objects.link(lamp)
        lamp.rotation_euler = (-Vector(direction)).to_track_quat("-Z", "Y").to_euler()


def finish_glass():
    # The studio meshes share the same metre-scale UVs as the map renderer.
    # Small differences between adjacent panels survive the thumbnail reduction.
    for material in bpy.data.materials:
        if not material.name.startswith("Glass "):
            continue
        nodes = material.node_tree.nodes
        shader = nodes.get("Principled BSDF")
        if shader.inputs["Base Color"].is_linked:
            continue
        base = shader.inputs["Base Color"].default_value[:3]
        panels = nodes.new("ShaderNodeTexBrick")
        panels.offset = 0
        panels.inputs["Scale"].default_value = 1
        panels.inputs["Brick Width"].default_value = 3.7
        panels.inputs["Row Height"].default_value = 4.25
        panels.inputs["Mortar Size"].default_value = .11
        panels.inputs["Mortar Smooth"].default_value = .7
        for socket, multiplier in (("Color1", .70), ("Color2", 1.25), ("Mortar", .52)):
            panels.inputs[socket].default_value = (*[v * multiplier for v in base], 1.)
        uv = nodes.new("ShaderNodeUVMap")
        panels.location=(-440,200)
        uv.location=(-690,200)
        uv.uv_map = "FacadeMetres"
        material.node_tree.links.new(uv.outputs["UV"], panels.inputs["Vector"])
        material.node_tree.links.new(panels.outputs["Color"], shader.inputs["Base Color"])
        shader.inputs["Coat Weight"].default_value = .32
        shader.inputs["Coat Roughness"].default_value = .16


def reflection_cards(scene, model, center):
    # Vertical facades seen from above reflect the lower hemisphere. Two tall
    # studio lights give that reflection defined edges alongside the daylight HDRI.
    receiver = bpy.data.collections.new(model.name + " studio lights")
    receiver.objects.link(model)
    for name, offset, size, energy, color in (
        ("Gold strip", (-1.34, -1.43, -.30), (.62, 2.3), 13, (1., .68, .39)),
        ("Sky strip", (.87, -1.57, -.27), (.43, 2.7), 15, (.68, .86, 1.)),
    ):
        light = bpy.data.lights.new(model.name + " " + name, "AREA")
        light.shape, light.size, light.size_y = "RECTANGLE", *size
        light.energy, light.color = energy, color
        light.diffuse_factor = .08
        lamp = bpy.data.objects.new(light.name, light)
        scene.collection.objects.link(lamp)
        lamp.location = center + Vector(offset)
        lamp.rotation_euler = (-Vector(offset)).to_track_quat("-Z", "Y").to_euler()
        lamp.light_linking.receiver_collection = receiver


def compose(scene, blend_path):
    names = [name for name, _ in PORTRAITS]
    with bpy.data.libraries.load(str(blend_path), link=False) as (library, selected):
        missing = set(names) - set(library.objects)
        if missing:
            raise ValueError("Missing portrait models: " + ", ".join(sorted(missing)))
        selected.objects = names
    camera = bpy.data.objects.new("Gallery orthographic", bpy.data.cameras.new("Gallery orthographic"))
    scene.collection.objects.link(camera)
    eye = Vector((0, -1, .34)).normalized()
    orientation = (-eye).to_track_quat("-Z", "Y")
    right, up = orientation @ Vector((1, 0, 0)), orientation @ Vector((0, 1, 0))
    camera.rotation_euler = orientation.to_euler()
    camera.location = eye * 5
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 3
    camera.data.clip_end = 60
    scene.camera = camera

    for index, (name, turn) in enumerate(PORTRAITS):
        model = bpy.data.objects[name]
        scene.collection.objects.link(model)
        rotation = Matrix.Rotation(radians(turn), 3, "Z")
        vertices = [rotation @ vertex.co for vertex in model.data.vertices]
        horizontal = [right.dot(point) for point in vertices]
        vertical = [up.dot(point) for point in vertices]
        left, bottom = min(horizontal), min(vertical)
        width, height = max(horizontal) - left, max(vertical) - bottom
        scale = .914 / max(width, height)
        model.scale = (scale,) * 3
        model.rotation_euler = rotation.to_euler()
        column, row = index % 3, index // 3
        # Offset each portrait in depth as well as on the film plane. Neighbours
        # cannot overlap in camera and their geometry is far from its reflections.
        center = right * (column - 1) + up * (1 - row) - eye * (4 * index)
        model.location = center - scale * (right * (left + width / 2) + up * (bottom + height / 2))
        reflection_cards(scene, model, center)
        print(f"Cell {row + 1},{column + 1}: {name} {width * scale * CELL:.0f} × {height * scale * CELL:.0f} px")


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--studio", type=Path, default=STUDIO)
    args.add_argument("--output", type=Path, default=DESTINATION)
    options = args.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    if not bpy.app.background or bpy.data.filepath:
        raise RuntimeError("Use --background --factory-startup before running the gallery script")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    compose(scene, options.studio.resolve() / "Atlas.blend")
    setup_world(scene, options.studio.resolve() / "kloppenheim_06_puresky_2k.hdr")
    finish_glass()
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.render.threads_mode, scene.render.threads = "FIXED", 2
    scene.cycles.samples = 64
    scene.cycles.adaptive_threshold = .02
    scene.cycles.max_bounces = 4
    scene.cycles.use_denoising = True
    scene.render.film_transparent = True
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.render.resolution_x = scene.render.resolution_y = 3 * CELL
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.quality = 96
    destination = options.output.resolve()
    destination.parent.mkdir(parents=True, exist_ok=True)
    scene.render.filepath = str(destination)
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
