"""Metre-scale, Z-up architectural primitives for Atlas. Only run in Blender."""
import math
from math import sin, cos, pi
import bpy
from mathutils import Vector

# Hex sRGB, metallic, roughness. The first word also identifies the realtime
# surface family. No photographic textures or proprietary models are required.
FINISHES = {
    'Glass Lagoon': ('498396', .56, .20),
    'Glass Fjord': ('447491', .53, .19),
    'Glass Ink': ('304a61', .60, .24),
    'Glass Graphite': ('566873', .48, .28),
    'Glass Platinum': ('788997', .57, .25),
    'Glass Honey': ('907955', .50, .28),
    'Metal Aluminium': ('cdd4d6', .77, .26),
    'Metal Titanium': ('83949d', .83, .25),
    'Metal Pearl': ('f0ede3', .62, .29),
    'Metal Copper': ('c29767', .69, .26),
    'Metal Slate': ('364453', .52, .30),
    'Metal Rose': ('a93553', .57, .23),
    "Metal Azure": ("205496", .52, .32),
    "Metal Vermilion": ("ae372f", .43, .36),
    "Metal Ochre": ("dea933", .45, .33),
    'Stone Sand': ('c2ae92', .04, .60),
    'Stone Concrete': ('b3b1a6', .03, .75),
    'Roof Zinc': ('758088', .42, .56),
    'Roof Charcoal': ('384653', .19, .64),
    'Light Warm': ('ebbe80', .35, .35),
    'Light Ice': ('bee7f0', .45, .29),
    'Foliage Cluster': ('70883b', .0, .87),
    'Leaf Canopy': ('688647', .0, .89),
    'Leaf Ash': ('566d38', .02, .84),
    'Leaf Fern': ('789541', .01, .78),
    'Leaf Sun': ('9ca955', .01, .77),
    'Wood Cedar': ('b77445', .0, .49),
    'Wood Teak': ('93512c', .0, .52),
    'Wood Bark': ('554638', .0, .92),
    'Wood Ash': ('8a7961', .0, .86),
}


def make_materials():
    mats = {}
    for name, (s, metal, rough) in FINISHES.items():
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        channels = [int(s[i:i + 2], 16) / 255 for i in (0, 2, 4)]
        rgba = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in channels] + [1.]
        mat.diffuse_color = rgba
        bsdf = mat.node_tree.nodes.get('Principled BSDF')
        for key, val in [('Base Color', rgba), ('Metallic', metal), ('Roughness', rough)]:
            bsdf.inputs[key].default_value = val
        if name.startswith('Light'):
            bsdf.inputs['Emission Color'].default_value = rgba
            bsdf.inputs['Emission Strength'].default_value = .27
        mats[name] = mat
    return mats


def rotate(x, y, angle):
    return (cos(angle) * x - sin(angle) * y, sin(angle) * x + cos(angle) * y)


def disk(r, sides=24, angle=0, ry=None):
    return [(r * cos(angle + i*2*pi/sides), (ry or r) * sin(angle + i*2*pi/sides)) for i in range(sides)]


def rect(w, d, chamfer=0, angle=0):
    x, y, c = w/2, d/2, chamfer
    points = [(-x,-y), (x,-y), (x,y), (-x,y)] if not c else [
        (-x+c,-y), (x-c,-y), (x,-y+c), (x,y-c), (x-c,y), (-x+c,y), (-x,y-c), (-x,-y+c)]
    return [rotate(a, b, angle) for a, b in points]


def ring(xy, z, x=0., y=0.):
    return [Vector((px+x, py+y, z)) for px, py in xy]


def strip_length(row):
    accum = [0.]
    for a, b in zip(row, row[1:]+row[:1]):
        accum.append(accum[-1] + (b-a).length)
    return accum


class Tower:
    def __init__(self, name):
        self.name, self.vertices, self.faces, self.slots, self.uvs, self.smooth = name, [], [], [], [], []

    def add_vertices(self, row):
        ids = list(range(len(self.vertices), len(self.vertices)+len(row)))
        self.vertices.extend(row)
        return ids

    def face(self, ids, mat, uvs=None, smooth=False):
        self.faces.append(ids)
        self.slots.append(mat)
        self.smooth.append(smooth)
        if uvs is None:
            pts = [self.vertices[i] for i in ids]
            normal = (pts[1]-pts[0]).cross(pts[2]-pts[0])
            omit = max(range(3), key=lambda a: abs(normal[a]))
            uvs = [tuple(v[a] for a in range(3) if a != omit) for v in pts]
        self.uvs.extend(uvs)

    def loft(self, rows, mat, *, smooth=False, cap='Roof Zinc', bottom=True, u_ref=None):
        """Closed stacks. A common U reference locks the bays through setbacks and twists."""
        sections = [self.add_vertices(row) for row in rows]
        n = len(rows[0])
        assert all(len(row) == n for row in rows)
        u = strip_length(rows[0] if u_ref is None else u_ref)
        for k, (lo, hi) in enumerate(zip(sections, sections[1:])):
            for i in range(n):
                j = (i+1) % n
                ids = [lo[i], lo[j], hi[j], hi[i]]
                points = [self.vertices[v] for v in ids]
                us = [u[i],u[i+1],u[i+1],u[i]]
                uv = list(zip(us, (p.z for p in points)))
                if abs(points[0].z-points[3].z)+abs(points[1].z-points[2].z) < .001:
                    uv = None
                self.face(ids, mat(k, i) if callable(mat) else mat, uv, smooth)
        if bottom:
            self.face(sections[0][::-1], 'Roof Charcoal')
        if cap:
            self.face(sections[-1], cap)

    def prism(self, xy, z0, z1, mat, *, x=0., y=0., cap=None, smooth=False):
        self.loft([ring(xy,z0,x,y),ring(xy,z1,x,y)], mat, cap=cap or mat, smooth=smooth)

    def box(self, x, y, z0, z1, w, d, mat, *, cut=0, angle=0, cap=None):
        self.prism(rect(w,d,cut,angle),z0,z1,mat,x=x,y=y,cap=cap)

    def beam(self, a, b, width, mat, *, depth=None, sides=4):
        # Orthogonal local basis, including horizontal trusses and inclined ribs.
        a, b = Vector(a), Vector(b)
        axis = (b-a).normalized()
        up = Vector((0,0,1)) if abs(axis.z)<.96 else Vector((0,1,0))
        u = up.cross(axis).normalized()
        v = axis.cross(u)
        shape = rect(width,depth or width) if sides==4 else disk(width/2,sides)
        delta = [u*x+v*y for x,y in shape]
        # Seat the feet of inclined ribs horizontally, inside the plinth.
        # The shoulder embeds into the preceding segment instead of leaving
        # two touching caps exactly coplanar at every change in slope.
        if a.z > 1 and b.z-a.z > 8:
            a = a-axis*.036
        foot = [a+d for d in delta]
        if a.z == 0 and b.z > 1:
            for point in foot:
                point.z = .032+.016*width
        lo, hi = self.add_vertices(foot), self.add_vertices([b+d for d in delta])
        for i in range(sides):
            j = (i+1)%sides
            self.face([lo[i],lo[j],hi[j],hi[i]],mat)
        self.face(lo[::-1],mat)
        self.face(hi,mat)

    def finish(self, collection, materials):
        mesh = bpy.data.meshes.new(self.name)
        mesh.from_pydata(self.vertices, [], self.faces)
        mesh.update()
        if mesh.validate(verbose=True):
            raise ValueError(f'{self.name}: mesh needed correction')
        uv = mesh.uv_layers.new(name="FacadeMetres")
        if len(uv.data) != len(self.uvs):
            raise ValueError(f'{self.name}: UV topology mismatch')
        uv.data.foreach_set("uv", [v for pair in self.uvs for v in pair])
        palette = list(dict.fromkeys(self.slots))
        for key in palette:
            mesh.materials.append(materials[key])
        for index, poly in enumerate(mesh.polygons):
            poly.material_index = palette.index(self.slots[index])
            poly.use_smooth = self.smooth[index]
            if poly.area < 1.e-6:
                raise ValueError(f'{self.name}: zero area at {index}')
        for edge in mesh.edges:
            z0, z1 = [mesh.vertices[i].co.z for i in edge.vertices]
            if abs(z0-z1)<.001:
                edge.use_edge_sharp=True
        mesh.update()
        obj = bpy.data.objects.new(self.name,mesh)
        collection.objects.link(obj)
        return obj
