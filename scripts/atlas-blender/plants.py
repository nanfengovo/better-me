"""Compact branching street canopies, instanced only within mapped green cover."""
from math import sin, cos, pi
from geometry import Tower, ring, disk
from mathutils import Vector


def sprays(tree, center, radius, orientation, count):
    """Curved sprays fan outward from a branch in fixed model space.
    Only the leaf detail is baked. The sprays never follow the camera."""
    for i in range(count):
        angle=orientation+i*2.39996
        slope=.15+.72*((i+.25)/count)
        side=Vector((-sin(angle),cos(angle),.24*sin(angle*3.1))).normalized()
        up=Vector((slope*cos(angle),slope*sin(angle),1.-.54*slope)).normalized()
        bend=side.cross(up).normalized()
        pivot=center+bend*radius*.26
        l=side*radius*1.23
        h=up*radius*1.29
        corners=[pivot-l-h,pivot+l-h,pivot+l+h,pivot-l+h]
        ids=tree.add_vertices([*corners,pivot+bend*radius*.28])
        uv=[(0,0),(1,0),(1,1),(0,1)]
        for j in range(4):
            k=(j+1)%4
            tree.face([ids[j],ids[k],ids[4]],'Foliage Cluster',[uv[j],uv[k],(.5,.5)],smooth=True)


def canopy():
    t=Tower('Canopy')
    t.loft([ring(disk(r,5),z) for z,r in ((0,.21),(3.6,.145))], 'Wood Bark',cap='Wood Bark')
    for k,(x,y,z,r) in enumerate([(.5,-.3,6.,2.65),(-1.3,.7,4.85,1.86),(.4,1.42,5.,1.47)]):
        sprays(t,Vector((x,y,z)),r*.77,.81*k,4)
        r*=.57
        rows=[]
        if k:
            t.beam((0,0,2.43),(x*.75,y*.75,z-.68),.17,'Wood Bark')
        for j,(height,spread) in enumerate(((-.83,.54),(-.08,1.),(.69,.7),(1.,.23))):
            a=pi*.47*k+.41*j
            rows.append(ring([(px*(1.+.16*sin(i*9+j)),py*(1.+.23*cos(i*3+k)))
                             for i,(px,py) in enumerate(disk(r*spread,6,a))],z+r*height,x,y))
        t.loft(rows,'Leaf Canopy',cap='Leaf Canopy',smooth=True,bottom=False)
        t.face([len(t.vertices)-24+i for i in reversed(range(6))],'Leaf Canopy')
    return t


def plane_tree():
    """Close LOD. Forked plane tree with five leaders, twig fans, leaf masses
    and scattered leaf pairs catching light around the silhouette."""
    from random import Random
    rnd=Random(3128)
    tree=Tower('PlaneTree')
    wood='Wood Ash'
    leaf=['Leaf Ash','Leaf Canopy','Leaf Fern','Leaf Sun']
    tree.loft([ring(disk(r,9,.05*j),z,x,y) for j,(z,r,x,y) in enumerate([
        (0.,.38,0.,0.),(.38,.23,-.01,.02),(2.14,.19,.08,.06),(3.31,.143,.02,.04),(4.75,.082,.14,.1),
        (6.,.052,.28,.14)])],wood,cap=wood,smooth=True)

    def clump(center, radius, shade):
        sprays(tree,center,radius,rnd.random()*2*pi,6)
        radius*=.53
        rows=[]
        for j,(z,spread) in enumerate([(-.8,.46),(-.2,.98),(.52,.92),(.86,.38)]):
            row=[]
            for i in range(6):
                theta=(i+.28*j)*pi/3.
                x=radius*spread*cos(theta)*rnd.uniform(.78,1.18)
                y=radius*spread*sin(theta)*rnd.uniform(.78,1.18)
                row.append(center+Vector((x,y,radius*(z+rnd.uniform(-.12,.12)))))
            rows.append(row)
        tree.loft(rows,lambda j,i:leaf[min(3,shade+(1 if j>1 else 0))],
                  bottom=False,cap=leaf[min(3,shade+1)],smooth=True)
        tree.face([len(tree.vertices)-24+i for i in reversed(range(6))],leaf[0])

    for j in range(6):
        angle=j*2.39996+.17
        out=Vector((cos(angle),sin(angle),0))
        right=Vector((-sin(angle),cos(angle),0))
        foot=Vector((.05,.06,2.45+j*.37))
        fork=out*rnd.uniform(.67,.92)+Vector((0,0,4.31+j*.33))
        tree.beam(foot,fork,.195-j*.014,wood,sides=6)
        for i in range(2):
            bend=fork+right*(i-.5)*1.03+out*.32+Vector((0,0,.78))
            crown=bend+out*rnd.uniform(.28,.55)+Vector((0,0,.64+i*.67))
            tree.beam(fork,bend,.102,wood,sides=5)
            tree.beam(bend,crown,.065,wood,sides=5)
            clump(crown,rnd.uniform(.98,1.33),rnd.choice([0,1,1,2]))
    clump(Vector((.05,.08,7.86)),1.51,1)
    clump(Vector((-.26,-.16,8.81)),1.23,2)
    return tree


def street_lamp():
    """A tapered graphite pole with a single cantilever and recessed diffuser."""
    lamp=Tower("StreetLamp")
    slate,trim='Metal Slate','Metal Titanium'
    lamp.prism(disk(.24,8),0,.124,slate)
    lamp.loft([ring(disk(r,8),z) for z,r in ((.12,.145),(.75,.14),(.78,.091),(7.21,.058))],
              slate,cap=trim,smooth=True)
    lamp.prism(disk(.092,8),1.65,1.83,trim)
    lamp.prism(disk(.083,8),6.83,7.12,trim)
    lamp.beam((0.,0.,7.),(1.57,0.,7.28),.08,slate,sides=6)
    lamp.box(1.67,0.,7.19,7.33,.84,.37,slate,cut=.094)
    lamp.box(1.7,0.,7.135,7.195,.64,.299,'Light Warm',cut=.05)
    return lamp


def bench():
    """Timber seat with two cast stone planters, local +X faces the path."""
    unit=Tower("Bench")
    steel, stone = "Metal Slate", "Stone Concrete"
    # Slats project beyond the supports. Leave real gaps so sunlight reaches
    # the ground. Tilt the back toward -X, with a steel spine at each end.
    for y in (-.67,.67):
        for x in (-.163,.205):
            unit.box(x,y,0,.383,.082,.071,steel,cut=.012)
        unit.box(.04,y,.35,.411,.573,.077,steel)
        unit.beam((-.16,y,.34),(-.288,y,.914),.055,steel,depth=.063)
    for i in range(5):
        unit.box(-.161+.107*i,0,.406,.46,.098,1.71,
                 'Wood Cedar' if i%3 else 'Wood Teak',cut=.011)
    for i in range(3):
        z=.614+.107*i
        x=-.177-.024*i
        unit.beam((x,-.85,z),(x,.85,z),.044,
                  'Wood Teak' if i==1 else 'Wood Cedar',depth=.097)
    for sign in (-1,1):
        y=sign*1.075
        unit.box(0,y,0,.07,.667,.41,steel,cut=.049)
        unit.box(0,y,.061,.527,.78,.53,stone,cap='Stone Sand',cut=.053)
        unit.box(0,y,.525,.534,.697,.452,'Wood Bark',cut=.047)
        for j in range(3):
            x=(j-1)*.203
            center=Vector((x,y,.656))
            unit.prism(disk(.101,7),.511,.708,'Leaf Ash',x=x,y=y,cap='Leaf Fern')
            sprays(unit,center,.113,.43*j+.67*sign,6)
        unit.prism(disk(.017,6),.64,.95,'Leaf Fern',y=y)
        sprays(unit,Vector((0,y,.795)),.087,2.42*sign,5)
    return unit
