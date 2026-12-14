import * as T from 'three'

export function createExchange(scene,english){
 const v=(...xyz)=>new T.Vector3(...xyz)
 const page=document.createElement('canvas')
 page.width=1024;page.height=530
 const ink=page.getContext('2d')
 const texture=new T.CanvasTexture(page)
 texture.colorSpace=T.SRGBColorSpace
 const glass=new T.Mesh(new T.PlaneGeometry(3.8,1.97),
  new T.MeshBasicMaterial({map:texture,transparent:true,toneMapped:false,depthWrite:false}))
 glass.position.set(0,2.32,-2.35)
 scene.add(glass)
 glass.visible=false;glass.material.opacity=0
 let pageKey=''
 function paint(actors,active){
  const key=JSON.stringify([actors.map(a=>[a.name,a.action,a.status]),active])
  if(pageKey===key)return
  pageKey=key
  ink.clearRect(0,0,1024,530)
  const wash=ink.createLinearGradient(0,0,890,460)
  wash.addColorStop(0,'#164555');wash.addColorStop(1,'#101832')
  ink.fillStyle=wash;ink.strokeStyle='#89efd6';ink.lineWidth=5
  ink.beginPath();ink.roundRect(6,6,1012,518,34);ink.fill();ink.stroke()
  ink.fillStyle='#8bfadf';ink.font='bold 35px system-ui'
  ink.fillText('AGENT OS   /   '+(english?'SHARED VIEW':'协作看板'),55,78)
  const p=actors.find(a=>a.slot===active)||actors[0]
  ink.font='bold 58px system-ui';ink.fillStyle='#fff0cc'
  ink.fillText(p.name,52,171,920)
  ink.font='46px system-ui';ink.fillStyle='#fff'
  ink.fillText(p.action,52,251,920)
  const w=920/actors.length
  actors.forEach((a,i)=>{
   const x=52+i*w
   ink.fillStyle=a.slot===active?'#62f2cb':'#abc3db'
   ink.fillRect(x,314,w-18,6)
   ink.font='bold 34px system-ui'
   ink.fillText(a.name,x,386,w-19)
   ink.font='32px system-ui'
   ink.fillText(a.label,x,451,w-19)
  })
  texture.needsUpdate=true
 }
 const count=64
 const points=Array.from({length:count},()=>v())
 const geometry=new T.BufferGeometry().setFromPoints(points)
 const wire=new T.Line(geometry,new T.LineBasicMaterial({color:0x72f7de,transparent:true,opacity:.68,toneMapped:false}))
 wire.frustumCulled=false
 const relay=new T.Group()
 scene.add(relay);relay.add(wire)
 const tail=Array.from({length:19},(_,i)=>{
  const star=new T.Mesh(new T.SphereGeometry(.09-i*.004,10,8),new T.MeshBasicMaterial({color:i?0x5dffeb:0xfffdea,toneMapped:false}))
  relay.add(star);return star
 })
 const marker=new T.Mesh(new T.RingGeometry(.58,.615,64),new T.MeshBasicMaterial({color:0x88ffe2,transparent:true,toneMapped:false}))
 marker.rotation.x=-Math.PI/2
 scene.add(marker)
 const arc=new T.QuadraticBezierCurve3()
 return (director,actors,active,dt)=>{
  const {group,mode,link,time,age,moving}=director
  const shared=mode==='screen'&&!moving
  glass.material.opacity=T.MathUtils.damp(glass.material.opacity,shared?.965:0,8,dt)
  glass.visible=shared||glass.visible&&glass.material.opacity>.025
  if(glass.visible)paint(actors,active)
  const center=group.find(p=>p.id===active)
  marker.visible=!!center&&mode!=='home'
  if(marker.visible){
   marker.position.set(center.x,.055,center.z)
   marker.material.opacity=.65+.28*Math.cos(4*time)
  }
  relay.visible=!!link
  if(!link)return
  const a=group.find(p=>p.id===link.from),b=group.find(p=>p.id===link.to)
  arc.v0.set(a.x,2.86+.35*a.stand,a.z)
  arc.v2.set(b.x,2.86+.35*b.stand,b.z)
  arc.v1.lerpVectors(arc.v0,arc.v2,.5);arc.v1.y+=1.14+arc.v0.distanceTo(arc.v2)*.14
  for(let i=0;i<count;i++)arc.getPoint(i/(count-1),points[i])
  geometry.setFromPoints(points)
  tail.forEach((star,i)=>arc.getPoint((age*.56+1-i*.013)%1,star.position))
 }
}
