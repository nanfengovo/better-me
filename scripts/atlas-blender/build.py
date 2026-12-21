"""Run inside a fresh, background Blender. See README.md for the exact command."""
import argparse
import json
from math import radians
from pathlib import Path
import sys
import bpy
from mathutils import Vector

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
sys.dont_write_bytecode=True
from geometry import make_materials
from shanghai import shanghai_tower, financial_center, jin_mao, pearl
from shenzhen import ping_an, kk100, spring_bamboo, civic_center
from empire import empire_state
from plants import canopy, plane_tree, street_lamp, bench

ARCHETYPES=[pearl, financial_center, shanghai_tower, jin_mao, ping_an, spring_bamboo,
            kk100, empire_state, civic_center, canopy, plane_tree, street_lamp, bench]


def save_glb(obj, path):
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active=obj
    obj.select_set(True)
    status=bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', use_selection=True,
                                     export_yup=True, export_normals=True, export_texcoords=True,
                                     export_animations=False, export_cameras=False, export_lights=False,
                                     export_materials='EXPORT', export_extras=False, export_keep_originals=False)
    if 'FINISHED' not in status or not path.exists():
        raise RuntimeError(f'Export failed {path}')


def studio(scene,collection):
    center=Vector((80,0,305))
    def aim(obj,point):
        obj.rotation_euler=(point-obj.location).to_track_quat('-Z','Y').to_euler()
    camera=bpy.data.objects.new('Review camera',bpy.data.cameras.new('Review camera'))
    collection.objects.link(camera)
    camera.location=(210,-2300,740)
    camera.data.type='ORTHO'
    camera.data.ortho_scale=2040.
    camera.data.clip_end=6000
    aim(camera,center)
    scene.camera=camera
    scene.render.resolution_x,scene.render.resolution_y,scene.render.resolution_percentage=2000,830,100
    scene.render.image_settings.file_format='PNG'
    scene.render.engine='CYCLES'
    scene.cycles.samples=6
    scene.cycles.use_denoising=True
    scene.cycles.max_bounces=3
    scene.render.use_persistent_data=False
    scene.world=bpy.data.worlds.new('Harbour haze')
    scene.world.use_nodes=True
    scene.world.node_tree.nodes.get('Background').inputs[0].default_value=(.54,.68,.85,1.)
    for name, position, color, strength in [
            ('Key',(-600.,-750.,720.),(1.,.83,.61),4.5),('Edge',(380.,810.,330.),(.65,.79,1.),2.4)]:
        lamp=bpy.data.lights.new(name,'SUN')
        lamp.energy=strength
        lamp.color=color
        lamp.angle=radians(4)
        node=bpy.data.objects.new(name,lamp)
        collection.objects.link(node)
        node.location=position
        aim(node,Vector((0,0,0)))
    bpy.ops.mesh.primitive_plane_add(size=18000,location=(0,0,-.1))
    plane=bpy.context.object
    plane.name='Review floor'
    plane.data.materials.append(bpy.data.materials.get('Stone Concrete'))


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--scene',type=Path,required=True,help='Output .blend and measurement location')
    ap.add_argument('--out',type=Path,default=HERE.parents[1]/'apps/web/src/components/atlas/prototypes/buildings3d/landmarks')
    ap.add_argument('--preview',action='store_true')
    args=ap.parse_args(sys.argv[sys.argv.index('--')+1:])
    if not bpy.app.background or bpy.data.filepath:
        raise RuntimeError('Use a fresh --background --factory-startup session')
    output=args.out.resolve()
    output.mkdir(parents=True,exist_ok=True)
    scene_path=args.scene.resolve()
    scene_path.parent.mkdir(parents=True,exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene=bpy.context.scene
    scene.unit_settings.system='METRIC'
    collection=bpy.data.collections.new('Atlas · City maquettes')
    scene.collection.children.link(collection)
    materials=make_materials()
    report={}
    for build,x in zip(ARCHETYPES,(-800,-627,-440,-250,-60,130,295,485,838,654,670,679,686), strict=True):
        body=build()
        obj=body.finish(collection,materials)
        bpy.context.view_layer.update()
        mesh=obj.data
        mesh.calc_loop_triangles()
        triangles=len(mesh.loop_triangles)
        if triangles>10000 or any(tri.area<1.e-7 for tri in mesh.loop_triangles):
            raise ValueError(f'{obj.name} exceeds the mesh budget or has invalid triangles: {triangles}')
        target=output/(obj.name+'.glb')
        save_glb(obj,target)
        report[obj.name]=dict(vertices=len(mesh.vertices),triangles=triangles,
                              size=[round(v,3) for v in obj.dimensions],bytes=target.stat().st_size)
        # Editable cap outlines in the studio, evaluated as triangles like the GLBs.
        obj.modifiers.new("Planar caps", "TRIANGULATE").min_vertices = 5
        # Only the presentation copy is laid out as a line-up. Exported pivots remain at grade.
        obj.location=(x,-123 if obj.name in ('Canopy','PlaneTree','StreetLamp','Bench') else 0,0)
    # Share the same leaf bake in the editable studio. In the lightweight
    # runtime GLBs, the Foliage slot points to one shared texture in the shader.
    foliage=output.parent/'branch.webp'
    if foliage.is_file():
        mat=materials['Foliage Cluster']
        texture=mat.node_tree.nodes.new('ShaderNodeTexImage')
        texture.image=bpy.data.images.load(str(foliage))
        texture.image.pack()
        texture.location=(-410,220)
        bsdf=mat.node_tree.nodes['Principled BSDF']
        mat.node_tree.links.new(texture.outputs['Color'],bsdf.inputs['Base Color'])
        mat.node_tree.links.new(texture.outputs['Alpha'],bsdf.inputs['Alpha'])
    studio(scene,collection)
    # Preserve compact GLB materials. The editable Cycles scene receives
    # the same metre-scale curtain wall spacing as the gallery after export.
    from gallery import finish_glass
    finish_glass()
    sky=scene_path.parent/'kloppenheim_06_puresky_2k.hdr'
    if sky.is_file():
        world=scene.world.node_tree
        env=world.nodes.new('ShaderNodeTexEnvironment')
        env.location=(-410,80)
        env.image=bpy.data.images.load(str(sky))
        env.image.pack()
        background=world.nodes.get('Background')
        world.links.new(env.outputs['Color'],background.inputs['Color'])
        background.inputs['Strength'].default_value=.54
        scene.view_settings.look='AgX - Medium High Contrast'
    scene_path.with_suffix('.json').write_text(json.dumps(report,indent=2)+'\n')
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active=collection.objects.get('ShanghaiTower')
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':
                view=area.spaces.active
                view.clip_end=10000
                view.region_3d.view_perspective='CAMERA'
                view.shading.color_type='MATERIAL'
                view.overlay.show_overlays=False
    bpy.context.preferences.filepaths.save_version=0
    bpy.ops.wm.save_as_mainfile(filepath=str(scene_path),compress=True)
    print('Atlas exported',report)
    if args.preview:
        scene.render.filepath=str(scene_path.with_suffix('.png'))
        bpy.ops.render.render(write_still=True)


if __name__=='__main__':
    main()
