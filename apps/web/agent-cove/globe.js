import * as THREE from 'three'
import land from './land.json'

const rad = Math.PI / 180
const center = 117, tilt = 24 * rad
const xAxis = new THREE.Vector3(1, 0, 0)

// Longitude increases to the right, just as in the equirectangular atlas.
function point(lon, lat, radius = 1) {
  const a = (lon - center) * rad, b = lat * rad
  const r = radius * Math.cos(b)
  return new THREE.Vector3(r * Math.sin(a), radius * Math.sin(b), r * Math.cos(a))
    .applyAxisAngle(xAxis, tilt)
}

// Red encodes Natural Earth land and shelf. Green and blue are illustrative
// mountain belts and arid regions, not measured elevations or climate data.
function createAtlas() {
  const canvas = document.createElement('canvas')
  canvas.width = 2048
  canvas.height = 1024
  const c = canvas.getContext('2d')
  c.fillStyle = '#000000'
  c.fillRect(0, 0, 2048, 1024)
  c.scale(2048 / 360, 1024 / 180)
  c.translate(180, 90)
  const coast = new Path2D()
  for (const ring of land) {
    coast.moveTo(ring[0][0], -ring[0][1])
    for (const [lon, lat] of ring) coast.lineTo(lon, -lat)
    coast.closePath()
  }
  c.lineJoin = 'round'
  for (const [width, red] of [[10, 10], [6, 24], [3, 55], [1.55, 105], [.72, 164]]) {
    c.lineWidth = width
    c.strokeStyle = 'rgb(' + red + ',0,0)'
    c.stroke(coast)
  }
  c.fillStyle = '#ff0000'
  c.fill(coast)
  c.globalCompositeOperation = 'lighter'
  const stamp = (lon, lat, w, h, angle, color) => {
    c.save()
    c.translate(lon, -lat)
    c.rotate(angle * rad)
    c.scale(w, h)
    const gradient = c.createRadialGradient(0, 0, 0, 0, 0, 1)
    gradient.addColorStop(0, color)
    gradient.addColorStop(1, '#000000')
    c.fillStyle = gradient
    c.fillRect(-1, -1, 2, 2)
    c.restore()
  }
  for (const region of [
    [88, 32, 20, 9, 8], [79, 33, 11, 5, 28], [94, 29, 12, 4, -7],
    [75, 39, 11, 5, -20], [92, 47, 11, 4, 20], [102, 29, 10, 3, 73],
    [136, 36, 9, 2, -39], [146, -6, 12, 3, 12], [171, -43, 7, 2, -37],
    [11, 46, 10, 3, -6], [43, 42, 8, 3, 10], [47, 33, 10, 3, 26],
    [-116, 48, 25, 6, 51], [-142, 62, 21, 6, 9], [-107, 27, 11, 3, 54],
    [-75, -7, 18, 4, 71], [-68, -21, 13, 6, 80], [-71, -40, 20, 4, 95],
    [37, 9, 8, 5, 39], [37, -3, 6, 3, 88], [11, 64, 11, 3, -39],
  ]) stamp(...region, '#00ff00')
  for (const region of [
    [7, 24, 38, 14, 1], [31, 24, 27, 15, 4], [46, 21, 20, 13, 27],
    [68, 33, 20, 11, 20], [101, 43, 29, 10, -4], [132, -25, 25, 15, 8],
    [-113, 35, 12, 13, 10], [20, -22, 15, 11, -19], [-65, -39, 8, 14, 10],
  ]) stamp(...region, '#0000ff')
  const result = new THREE.CanvasTexture(canvas)
  result.wrapS = THREE.RepeatWrapping
  result.anisotropy = 4
  return result
}

function randomSource() {
  let seed = 59297
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

function noiseTexture() {
  const random = randomSource()
  const pixels = new Uint8Array(256 * 256 * 4)
  for (let i = 0; i < pixels.length; i++) pixels[i] = Math.floor(256 * random())
  const tex = new THREE.DataTexture(pixels, 256, 256)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  tex.needsUpdate = true
  return tex
}

const vertex = `
varying vec3 n, eye;
varying vec2 vUv;
void main() {
  vec4 p = modelViewMatrix * vec4(position, 1.);
  vUv = uv;
  eye = -p.xyz;
  n = normalMatrix * normal;
  gl_Position = projectionMatrix * p;
}`

const surface = `
varying vec3 n, eye;
varying vec2 vUv;
uniform sampler2D atlas, grain;
uniform float time;

vec4 fbm(vec2 p) {
  return texture2D(grain,p)*.42 + texture2D(grain,p*2.)*.27
       + texture2D(grain,p*4.)*.17 + texture2D(grain,p*8.)*.09
       + texture2D(grain,p*16.)*.05;
}

// Curved cloud fronts drift slowly east and fade away near the poles.
vec2 swirl(vec2 p, vec2 center, float angle) {
  vec2 q=p-center;
  float a=angle*exp(-dot(q,q)*145.);
  return center+mat2(cos(a),-sin(a),sin(a),cos(a))*q;
}
float clouds(vec2 uv) {
  vec2 p=vec2(uv.x*2.-sin(time*.017)*.074,uv.y);
  p=swirl(p,vec2(1.86,.725),2.9);
  p=swirl(p,vec2(.68,.645),-3.2);
  p=swirl(p,vec2(1.3,.29),2.6);
  p.y+=.02*sin(p.x*18.85+uv.y*21.);
  vec2 dist=texture2D(grain,p*.0625).rg-.5;
  p+=dist*.022;
  vec4 f=fbm(p*vec2(.125,.245));
  float density=f.x*.72+f.z*.28;
  return smoothstep(.593,.715,density)*smoothstep(.025,.21,min(uv.y,1.-uv.y));
}

void main() {
  vec3 N=normalize(n), V=normalize(eye), L=normalize(vec3(-.66,.64,.66));
  float day=dot(N,L), rim=1.-max(0.,dot(N,V));
  vec3 data=texture2D(atlas,vUv).rgb;
  float continent=smoothstep(.76,.91,data.r);
  float lat=abs(vUv.y-.5)*2.;
  vec2 uv=vUv*vec2(1.,.5);
  vec4 climate=fbm(uv*.125);
  vec4 detail=fbm(uv*1.5);
  float arid=smoothstep(.08,.89,data.b+.48*(climate.g-.5));
  float ice=smoothstep(.706,.91,lat+.13*(climate.a-.5));
  vec4 fold=fbm(uv*.5);
  float ridge=abs(fold.a+fold.g*.55-.763);
  float relief=data.g*(.75+.82*(fold.b-.54)-1.23*ridge+.29*(detail.r-.5));
  float high=smoothstep(.08,.68,relief);
  float snow=max(ice,smoothstep(.44,.77,relief));
  vec3 land=mix(vec3(.027,.52,.43),vec3(.59,.84,.39),clamp(.45+(climate.r-.5)*1.98,0.,1.));
  land=mix(land,vec3(.94,.76,.42),arid);
  land=mix(land,vec3(.43,.57,.49),high);
  land=mix(land,vec3(.93,.99,.98),snow);
  land+=(detail.r-.5)*.13;
  vec2 slope=vec2(dFdx(relief),dFdy(relief));
  land*=1.+.27*clamp(dot(slope,vec2(3.,-5.)),-1.,1.);
  vec3 sea=mix(vec3(.023,.18,.52),vec3(.04,.53,.81),.6+.28*day+(.5-lat)*.23+(climate.z-.5)*.44);
  sea+=.05*(detail.a-.5);
  sea=mix(sea,vec3(.18,.84,.84),smoothstep(.01,.48,data.r));
  sea=mix(sea,vec3(.90,1.,.94),smoothstep(.48,.86,data.r));
  sea=mix(sea,vec3(.74,.92,.98),smoothstep(.874,.985,lat+.13*(climate.g-.5)));
  vec3 color=mix(sea,land,continent);
  float shine=max(dot(reflect(-L,N),V),0.);
  color+=vec3(.82,.97,1.)*(.18*pow(shine,20.)+.27*pow(shine,95.))*(1.-continent);
  float cloud=clouds(vUv);
  float shadow=clouds(vUv+vec2(-.0018,.0039));
  color*=1.-.19*shadow;
  color=mix(color,vec3(.996,1.,1.),cloud*.91);
  color*=mix(vec3(.19,.33,.57),vec3(1.08,1.08,1.03),smoothstep(-.5,.91,day));
  color+=vec3(.06,.16,.21)*pow(rim,1.7);
  color=mix(color,vec3(.44,.91,1.),pow(rim,4.)*.94);
  gl_FragColor=vec4(pow(max(color,vec3(0.)),vec3(2.2)),1.);
  #include <colorspace_fragment>
}`

const halo = `
varying vec3 n, eye;
void main() {
  float a=abs(dot(normalize(n), normalize(eye)));
  float glow=pow(clamp(a/.48,0.,1.),5.);
  gl_FragColor=vec4(.095,.55,1.,glow*.59);
  #include <colorspace_fragment>
}`

function cities() {
  const random = randomSource()
  const positions = [], sizes = []
  for (const [lon, lat] of [
    [121.47,31.23],[116.4,39.9],[114.06,22.54],[104.07,30.57],[114.3,30.59],
    [106.55,29.56],[120.16,30.25],[113.26,23.13],[121.56,25.03],[139.69,35.68],
    [135.5,34.69],[126.98,37.56],[103.82,1.35],[100.5,13.75],[106.85,-6.21],
    [121,14.6],[106.7,10.8],[77.2,28.61],[72.88,19.08],[90.4,23.8],
    [77.59,12.97],[55.27,25.2],[151.2,-33.87],[144.96,-37.81],[174.76,-36.85],
    [2.35,48.86],[-.12,51.51],[13.4,52.52],[37.62,55.75],[29,41],[12.5,41.9],
    [31.24,30.04],[3.38,6.52],[28.05,-26.2],[-46.63,-23.55],[-58.38,-34.6],
    [-74,40.71],[-118.24,34.05],[-122.4,37.78],[-87.63,41.88],[-99.13,19.43],
  ]) {
    for (let j = 0; j < 9; j++) {
      const r = j ? random() * 2.04 : 0, a = random() * 2 * Math.PI
      positions.push(...point(lon + r*Math.cos(a), lat + .65*r*Math.sin(a), 1.002).toArray())
      sizes.push(j ? .004 + .006*random() : .026)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('size', new THREE.Float32BufferAttribute(sizes, 1))
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false,
    blending: THREE.AdditiveBlending,
    uniforms: { resolution: { value: new THREE.Vector2() } },
    vertexShader: `
      attribute float size;
      uniform vec2 resolution;
      varying float alpha;
      void main() {
        vec4 p=modelViewMatrix*vec4(position,1.);
        gl_Position=projectionMatrix*p;
        float scale=length(modelViewMatrix[0].xyz)*projectionMatrix[1][1]*resolution.y*.5/gl_Position.w;
        float facing=dot(normalize(normalMatrix*position),normalize(-p.xyz));
        alpha=smoothstep(.1,.48,facing)*smoothstep(38.,180.,scale);
        gl_PointSize=clamp(size*scale,1.45,15.);
      }`,
    fragmentShader: `
      varying float alpha;
      void main() {
        float d=length(gl_PointCoord-.5)*2.;
        float glow=.58*exp(-6.*d*d)+.39*exp(-20.*d*d);
        gl_FragColor=vec4(1.,.68,.18,glow*alpha);
        #include <colorspace_fragment>
      }`,
  })
  const lights = new THREE.Points(geo, material)
  lights.onBeforeRender = renderer => renderer.getDrawingBufferSize(material.uniforms.resolution.value)
  return lights
}

function routes() {
  const positions = [], fractions = []
  const paths = [
    [121.47,31.23,151.2,-33.87], [121.47,31.23,103.82,1.35],
    [139.69,35.68,-122.4,37.78], [116.4,39.9,2.35,48.86],
    [103.82,1.35,55.27,25.2], [2.35,48.86,-74,40.71],
    [-74,40.71,-46.63,-23.55], [55.27,25.2,28.05,-26.2],
  ]
  paths.forEach(([a,b,c,d], i) => {
    const from = point(a,b), to = point(c,d)
    const height = Math.min(.16, .13*from.distanceTo(to))
    for (let j = 0; j < 48; j++) {
      for (const t of [j/48, (j+1)/48]) {
        const p = from.clone().lerp(to,t).normalize().multiplyScalar(1.003 + height*Math.sin(t*Math.PI))
        positions.push(...p.toArray())
        fractions.push(t+i*.368)
      }
    }
  })
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('fraction', new THREE.Float32BufferAttribute(fractions, 1))
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false,
    uniforms: { time: { value: 0 } },
    vertexShader: `
      attribute float fraction;
      varying float v;
      void main() {
        v=fraction;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader: `
      varying float v;
      uniform float time;
      void main() {
        float wave=pow(fract(v-time*.19),6.);
        gl_FragColor=vec4(.43+wave*.5,.93,1.,.3+wave*.66);
        #include <colorspace_fragment>
      }`,
  })
  return new THREE.LineSegments(geo, mat)
}

export function createGlobe() {
  const group = new THREE.Group()
  const geometry = new THREE.SphereGeometry(1, 128, 80, -Math.PI/2-center*rad).rotateX(tilt)
  const globe = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, atlas: { value: createAtlas() }, grain: { value: noiseTexture() } },
    vertexShader: vertex, fragmentShader: surface, toneMapped: false,
  }))
  const air = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    vertexShader: vertex, fragmentShader: halo, side: THREE.BackSide, depthWrite: false,
    transparent: true, blending: THREE.AdditiveBlending, toneMapped: false,
  }))
  air.scale.setScalar(1.14)
  const links = routes(), lights = cities()
  group.name = '岗位星球'
  globe.name = '地球'
  air.name = '大气辉光'
  links.name = '航线'
  lights.name = '城市灯光'
  for (const mesh of [air, links, lights]) mesh.raycast = () => {}
  group.add(globe, air, links, lights)

  function update(seconds) {
    globe.material.uniforms.time.value = seconds
    links.material.uniforms.time.value = seconds
  }
  return { group, update, point }
}
