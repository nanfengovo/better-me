"""Shenzhen. Original, low-poly interpretations of the silhouettes, in metres."""
from math import sin, cos, pi
from geometry import Tower, rect, ring, disk


def ping_an():
    t = Tower('PingAn')
    # Eight buttresses on chamfered corners. The ribs meet above the curtain
    # wall and form an open, faceted lantern over the top occupied floors.
    levels = [(0,38,10),(22,36.5,9),(187,34.8,8.4),(339,32.3,7.8),
              (407,30.8,7.4),(466,28.2,6.6),(507,24,5.7),(545,18,4.2),
              (560,15,3.7),(581,8.5,2),(594,3.8,1.2),(599.1,1.6,.54)]
    rows = [ring(rect(2*r,2*r,c),z) for z,r,c in levels]
    t.loft(rows, lambda k,i: ('Metal Slate' if i%2 else 'Glass Ink') if k>=8 else
           ('Glass Graphite' if i%2 else 'Glass Platinum'),cap='Metal Pearl')
    for i in range(8):
        for k,(a,b) in enumerate(zip(rows,rows[1:])):
            w = 3.7 if k<5 else 2.9 if k<8 else 1.7 if k<10 else .9
            t.beam(a[i],b[i],w,'Metal Aluminium',depth=w*.8)
    for i in range(0,8,2):
        # Metal blade at the centre of each long face, two recessed crown lines.
        for k,(a,b) in enumerate(zip(rows[:9],rows[1:10])):
            for f in ((.23,.5,.77) if k<7 else (.5,)):
                t.beam(a[i].lerp(a[i+1],f), b[i].lerp(b[i+1],f),
                       1.35 if f==.5 else .66, 'Metal Titanium' if f!=.5 else 'Metal Pearl')
    # Louvered refuge floors and a continuous aluminium entrance canopy.
    for z,r,c in levels[1:9]:
        t.box(0,0,z-1.85,z+.6,2*r+.86,2*r+.86,'Metal Slate',cut=c)
        t.box(0,0,z+.59,z+1.25,2*r+1.,2*r+1.,'Metal Aluminium',cut=c)
    t.box(0,0,8.4,9.8,80,80,'Metal Titanium',cut=12)
    t.box(0,0,7.8,8.45,79.7,79.7,'Light Warm',cut=12)
    return t


def spring_bamboo():
    t = Tower('SpringBamboo')
    # Express the 56 perimeter columns and their paired intersections at the heel and crown.
    profile = [(0,31.),(19,35.1),(48,36.3),(102,35.7),(174,33.3),
               (245,29.),(309,22.6),(351,16.4),(377,9.),(391.5,1.4)]
    rows = [ring(disk(r,56),z) for z,r in profile]
    t.loft(rows,'Glass Graphite', smooth=True, cap='Metal Pearl')
    for i in range(56):
        sign = 1 if i%2==0 else -1
        for k in range(len(rows)-1):
            start = rows[k][i]
            end = rows[k+1][i]
            if k==0:
                # Two distinct feet reset the paired columns on the podium.
                start = rows[0][i].lerp(rows[0][i+sign],.32)
            if k==7:
                end = rows[8][i].lerp(rows[8][i+sign],.5)
            if k==8:
                if sign==-1: continue
                start = rows[8][i].lerp(rows[8][i+1],.5)
            t.beam(start,end,.76 if k<7 else .48,'Metal Aluminium',depth=.78)
    for k in (1,2,6,7):
        z,r = profile[k]
        t.prism(disk(r+.46,56),z-.7,z+.2,'Metal Titanium',smooth=True)
    return t


def kk100():
    t = Tower('KK100')
    # Broad rounded east and west faces curl inwards at the crown.
    profile = [(0,29.,23.),(25,29.3,23.6),(180,29.1,23.6),(340,28.,22.7),
               (380,27.,21.),(404,25.,18.1),(423,22.,13.6),
               (437,18.,7.7),(441.8,14.,.73)]
    def plan(rx,ry):
        power = lambda v: (-1 if v<0 else 1)*abs(v)**.69
        return [(rx*power(cos(i*pi/16)),ry*power(sin(i*pi/16))) for i in range(32)]
    rows = [ring(plan(x,y),z) for z,x,y in profile]
    t.loft(rows, lambda k,i: 'Glass Ink' if i%16 in (6,7,8,9) else 'Glass Fjord',smooth=True)
    for i in (0,5,6,10,11,16,21,22,26,27):
        for a,b in zip(rows,rows[1:]):
            t.beam(a[i],b[i],1.1 if i%16 in (6,10) else .64,'Metal Aluminium')
    for k in (1,2,3,4):
        z,x,y = profile[k]
        t.prism(plan(x+.45,y+.45),z-.7,z+.45,'Metal Slate',smooth=True)
    return t


def civic_center():
    t=Tower('CivicCenter')
    # Thin, continuous undulating canopy. Span measured in plan. The west
    # drum and east tower actually penetrate it and have different sections.
    coords=[(-243,38),(-195,33),(-151,31),(-115,33),(-87,40),(-71,53),
            (-52,62),(-26,64),(0,58),(26,64),(52,62),(71,53),
            (87,40),(115,33),(151,31),(195,33),(243,38)]
    def stations(offset):
        return [t.add_vertices(ring([(x,-77),(x,76)],z+offset)) for x,z in coords]
    top,base=stations(0),stations(-2.55)
    for i in range(len(top)-1):
        a,b,c,d = top[i],top[i+1],base[i],base[i+1]
        t.face([a[0],b[0],b[1],a[1]],'Metal Azure')
        t.face([c[0],c[1],d[1],d[0]],'Metal Titanium')
        t.face([c[0],d[0],b[0],a[0]],'Metal Aluminium')
        t.face([a[1],b[1],d[1],c[1]],'Metal Aluminium')
        x,z=coords[i]
        for y in (-60,57):
            if abs(x)<75: continue
            t.beam((x,y,0),(x,y,z-1.8),2.48,'Stone Concrete',sides=6)
    t.face([base[0][0],top[0][0],top[0][1],base[0][1]],'Metal Aluminium')
    t.face([base[-1][1],top[-1][1],top[-1][0],base[-1][0]],'Metal Aluminium')
    for sign in (-1,1):
        for y in (-33,32):
            t.box(157*sign,y,0,26.,157,56,'Glass Ink',cut=1.5)
            for z in [6.,13.,20.,25.8]:
                t.box(157*sign,y,z,z+.9,158,58,'Stone Concrete')
        t.box(89*sign,0,.06,32,25,102,'Glass Fjord')
    t.box(0,4,.12,17.5,166,87,'Glass Graphite',cut=7)
    t.prism(disk(22.,32),17,90.,'Metal Ochre',x=-54.6,y=9.6,cap='Roof Zinc',smooth=True)
    t.box(51.4,10.,17,90.,43.,40.,'Metal Vermilion',cap='Roof Zinc')
    for z in [70,78,86]:
        t.prism(disk(22.25,32),z,z+.43,'Metal Copper',x=-54.6,y=9.6,smooth=True)
        t.box(51.4,10.,z,z+.43,43.33,40.33,'Metal Slate')
    return t
