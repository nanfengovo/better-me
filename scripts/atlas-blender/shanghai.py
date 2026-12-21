"""Procedural Lujiazui silhouettes built from revolved and ruled surfaces."""
from math import cos, pi, sin, radians
from geometry import Tower, rect, ring, disk, rotate


def shanghai_tower():
    tower = Tower('ShanghaiTower')
    # A rounded triangular, continuously turning skin. The lantern rim sweeps
    # up past the occupied floors. Never revolve this shape around the map origin.
    def floor(z, offset=0., rim=0.):
        t = min(1.,z/632)
        spin = radians(-37+120*t)
        radius = (45.5-18.2*t-1.7*t*t)+offset
        row = []
        for i in range(36):
            a = i*pi/18
            r = radius*(1+.094*cos(3*a)+.009*cos(6*a))
            b = a+spin
            row.append((r*cos(b),r*sin(b),z+rim*sin(a+pi/3)))
        return [v for x,y,h in row for v in ring([(x,y)],h)]
    heights = [0,12,30,58,87,115,143,174,204,233,262,291,320,349,378,407,
               436,465,494,523,552,577,591,601,615]
    rows = [floor(z,rim=17. if z==615 else 0.) for z in heights]
    # The recessed inner crown shares the outer rim's vertices.
    inner = floor(615,-1.25,17.)
    tower.loft([*rows,inner,floor(589,-1.9)], lambda k,i:
               'Metal Titanium' if k==len(rows) else 'Metal Pearl' if k==len(rows)-1 else
               'Glass Ink' if i in (0,12,24) else 'Glass Lagoon' if k<21 else 'Glass Platinum',
               cap='Roof Charcoal',smooth=True)
    # The open crown shows its return ribs, inner maintenance ring and
    # recessed service deck at high angles. These are visual approximations.
    lower = floor(589,-2.15)
    for i in range(0,36,2):
        tower.beam(lower[i], inner[i]*.984+lower[i]*.016, .69, 'Metal Aluminium')
    tower.prism(disk(18.4,36),588.9,594,'Metal Titanium',cap='Metal Aluminium',smooth=True)
    tower.prism(disk(14.5,36),593.9,595.6,'Metal Slate',cap='Roof Zinc',smooth=True)
    tower.prism(disk(8.9,24),595.5,601.4,'Metal Aluminium',cap='Metal Titanium',smooth=True)
    tower.prism(disk(6.3,24),601.3,601.9,'Metal Slate',cap='Roof Charcoal',smooth=True)
    for i in range(12):
        a = i*pi/6
        tower.box(15.9*cos(a),15.9*sin(a),593.92,595.04,3.8,.65,'Metal Pearl',angle=a)
        tower.box(11.5*cos(a),11.5*sin(a),595.55,596.74,2.15,2.7,'Metal Titanium',
                  angle=a,cut=.23,cap='Metal Aluminium')
    for i in (0,1,12,13,24,25):
        for j,(a,b) in enumerate(zip(rows,rows[1:])):
            tower.beam(a[i],b[i],.96 if i%12==0 else .58,'Metal Aluminium' if i%12==0 else 'Metal Titanium')
    # Paired belt trusses articulate changes of zone. Slim mullions are
    # resolved by the facade shader, so they don't inflate the triangle count.
    for z in [12,87,174,233,291,349,407,465,523,577,591]:
        tower.loft([floor(z-.86,.42),floor(z+.76,.42)],
                   'Metal Titanium' if z<580 else 'Light Ice',smooth=True,cap=None,bottom=False)
    tower.loft([floor(5.6,3.),floor(6.9,3.15)],'Metal Aluminium',smooth=True)
    return tower


def financial_center():
    t = Tower('WorldFinancialCenter')
    angle=radians(49.9)
    def section(hw,hd,corner,z):
        # Diamond-shaped base, with two planar cuts growing progressively wider.
        xy=[(-hw,-corner),(-hw+hd-corner,-hd),(hw-hd+corner,-hd),(hw,-corner),
            (hw,corner),(hw-hd+corner,hd),(-hw+hd-corner,hd),(-hw,corner)]
        return ring([rotate(x,y,angle) for x,y in xy],z)
    spec = [(42.2,41.8,1.,0),(42.2,40.8,1.2,27),(42.2,36.,1.6,130),
            (42.2,28.2,2.7,230),(42.2,19.2,3.5,335),(42.2,12,5.6,412),
            (42.2,10.2,7.1,430)]
    rows = [section(*v) for v in spec]
    t.loft(rows,lambda k,i:'Glass Fjord' if i in (1,5) else 'Glass Lagoon',
           cap='Metal Titanium')
    for i in range(8):
        for a,b in zip(rows,rows[1:]):
            t.beam(a[i],b[i],.83,'Metal Aluminium')
    for w,d,c,z in spec[1:5]:
        t.loft([section(w+.3,d+.3,c,z-1.35),section(w+.3,d+.3,c,z+.18)],
               'Metal Titanium', bottom=False,cap=None)
    # The trapezoid is genuinely open from both sides. The two piers splay.
    def pier(sign,z,d,x):
        return ring([rotate(px+sign*(42.2+x)/2,py,angle)
                     for px,py in rect(42.2-x,d,1.)],z)
    for sign in (-1,1):
        t.loft([pier(sign,429.97,20.1,19.5),pier(sign,474.2,16.3,30.4)],
               'Glass Fjord',cap='Metal Titanium')
        for side in (-1,1):
            t.beam((*rotate(sign*19.5,side*9.,angle),430.),
                   (*rotate(sign*30.4,side*7.2,angle),474.1),1.08,'Metal Pearl')
    t.box(0,0,474.,491.9,84.5,16.4,'Glass Fjord',cut=1.1,angle=angle,cap='Roof Zinc')
    for z,mat in [(430,'Metal Aluminium'),(474.,'Metal Pearl'),(488.8,'Light Ice')]:
        t.box(0,0,z-.68,z+.7,85.,20.8 if z==430 else 16.95,mat,cut=1.15,angle=angle)
    return t


def jin_mao():
    t = Tower('JinMao')
    tiers = [(0,65.),(67,59.),(117,55.),(160,51.),(196,47.),(227,43.5),
             (254,40.),(278,37.),(298,34.),(315,31.),(330,27.),(343,23.),
             (353,19.),(361,15.),(368,11.),(374,8.),(380,5.)]
    a=radians(44.)
    for k, ((z,w),(top,next_w)) in enumerate(zip(tiers,tiers[1:])):
        cut = w*.19
        t.box(0,0,z,top+.04,w,w,'Glass Graphite' if k%3 else 'Glass Platinum',angle=a,cut=cut,cap='Roof Zinc')
        t.box(0,0,top-2.7,top-.8,w+.64,w+.64,'Metal Slate',angle=a,cut=cut)
        t.box(0,0,top-.84,top+.38,w+1.3,w+1.3,'Metal Aluminium' if k<8 else 'Light Warm',angle=a,cut=cut)
        for side in range(4):
            b = a+side*pi/2
            x,y = rotate(w*.49,0,b)
            t.box(x,y,z-.06 if z else .08,top-.44,max(1.2,w*.077),w*.23,'Metal Titanium',
                  angle=b,cut=.26)
            if k < 11:
                for v in (-1,1):
                    x,y = rotate(w*.505,v*w*.265,b)
                    t.box(x,y,z+.13,top+.1,1.4,1.15,'Metal Aluminium',angle=b)
    t.loft([ring(disk(r,8),z) for z,r in [(379,3.1),(386,2.3),(405,1.2),(420.5,.34)]],
           'Metal Pearl',cap='Light Warm')
    return t


def pearl():
    t=Tower('OrientalPearl')
    # Three reinforced concrete shafts. The landing struts are inclined.
    for i in range(3):
        a = i*2*pi/3+.48
        x,y=cos(a),sin(a)
        t.beam((9*x,9*y,.1),(9*x,9*y,275),8.7,'Stone Concrete',sides=10)
        t.beam((52*x,52*y,0),(10*x,10*y,94.),7.8,'Stone Concrete',sides=10)
        t.beam((46*x,46*y,0),(10*x,10*y,67.),4.2,'Metal Pearl',sides=8)
        t.prism(disk(6.,10),0,5.,'Stone Concrete',x=50*x,y=50*y)
    for z in (122.,145.,167.,189.,212.,234.):
        t.prism(disk(12.9,24),z-3.4,z+3.4,'Glass Ink',smooth=True)
        t.prism(disk(13.2,24),z-.7,z+.4,'Metal Rose',smooth=True)
    for cz,r in ((93.,24.5),(275.,19.8),(347.,8.4)):
        rings = [ring(disk(r*cos(a),32),cz+r*sin(a)) for a in [i*pi/14 for i in range(-6,7)]]
        t.loft(rings,lambda k,_i:'Glass Graphite' if k in (4,6) else
               'Metal Pearl' if k in (3,7) else 'Metal Rose',smooth=True)
        for offset in (-.1,.1):
            t.prism(disk(r*1.035,32),cz+offset*r-.62,cz+offset*r+.62,'Metal Pearl',smooth=True)
    t.prism(disk(6.1,16),277,348,'Metal Titanium',smooth=True)
    for z in [283.,303.,323.]:
        t.prism(disk(6.6,16),z,z+2.7,'Metal Rose',smooth=True)
    for k,(low,high) in enumerate([(351,372),(371.8,391),(390.8,410),(409.8,428),(427.8,447),(446.8,468)]):
        t.loft([ring(disk(4.24-k*.64,12),low),ring(disk(3.6-k*.64,12),high)],
               'Metal Rose' if k%2 else 'Metal Pearl',cap='Metal Pearl')
    return t
