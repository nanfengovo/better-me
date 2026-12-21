"""Setbacks and an independently articulated mast for midtown."""
from math import radians
from geometry import Tower, disk, ring, rotate


def empire_state():
    t=Tower('EmpireState')
    a=radians(-29)
    # A limestone podium, slender vertical spandrels and Art Deco shoulders.
    tiers = [(0,129.,58.),(24,110.,55.),(49,89.,52.),(74,69.,47.),
             (90,61.,43.),(115,55.,40.),(255,50.,36.),(290,43.,31.),
             (310,35.,27.),(320,28.,23.),(330,20.,19.),(338,16.,16.)]
    for k, ((z,w,d),(top,_,_)) in enumerate(zip(tiers,tiers[1:])):
        mat = 'Stone Sand' if k<1 or k>7 else 'Glass Honey'
        t.box(0,0,z,top+.09,w,d,mat,cut=min(w,d)*.067,angle=a,cap='Roof Zinc')
        t.box(0,0,top-1.16,top+.16,w+.67,d+.7,'Light Warm' if k>6 else 'Stone Sand',
              cut=min(w,d)*.069,angle=a)
        for side in range(4):
            span, length = (w,d) if side%2==0 else (d,w)
            b = a+side*1.57079632679
            count = max(3, min(13, round(length/4)))
            for j in range(count):
                x,y=rotate(span*.5,length*.78*(j/(count-1)-.5),b)
                t.box(x,y,z+.12,top-.16,1.08,1.86 if j in (0,count-1) else 1.09,
                      'Stone Sand',angle=b)
    t.loft([ring(disk(r,16),z) for z,r in [(337.8,8.),(347,6.7),(370,6.),(379,5.7),(381,4.)]],
           'Metal Aluminium',cap='Metal Titanium')
    for z in (344.,351.,359.,367.,378.):
        t.prism(disk(7.22 if z<355 else 6.6,16),z-.67,z+.81,'Light Warm')
    t.loft([ring(disk(r,8),z) for z,r in [(380.9,2.8),(390,2.),(422,1.12),(443.2,.38)]],
           'Metal Pearl',cap='Light Warm')
    return t
