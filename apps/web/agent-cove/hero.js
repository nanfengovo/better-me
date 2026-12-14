import {makeWalk} from './walk.js'
import {cast,partKey} from './cast.js'


import {animateAgent} from './acting.js'
import {applyToon} from './toon.js'
import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
export async function seatAgent(id){
 const loader=new GLTFLoader()
 const get=async key=>(await loader.loadAsync('./models/'+key+'.glb')).scene
 const [body,head]=await Promise.all([get(partKey(id,'body')),get(partKey(id,'head'))])
 const group=new T.Group();group.name=cast[id].key+' · 3D'
 group.add(body)
 const bone=(k,root=body)=>{
  const b=root.getObjectByName(k)
  if(!b)throw new Error('缺少关节 '+k)
  return b
 }
 const waist=bone('Waist'),headBase=new T.Group()
 waist.add(headBase);headBase.position.set(0,.592,0)
 headBase.add(head);head.position.set(0,.238,.025)
 const eye=bone('EyeOpen',head),shut=bone('EyeClosed',head),mouth=bone('MouthOpen',head),smile=bone('MouthClosed',head)
 const hair=['HairL','HairR'].map(n=>bone(n,head))
 const pupils=['PupilL','PupilR'].map(n=>bone(n,head))
 const arms=['R','L'].map(side=>['Shoulder','Elbow','Wrist','Fingers'].map(n=>bone(n+side)))
 const profile=cast[id]
 const rig={group,waist,headBase,eye,shut,mouth,smile,hair,pupils,arms,head}
 const follow=makeWalk(body,rig,profile)
 group.traverse(o=>{
   if(!o.isMesh)return
   o.castShadow=true;o.receiveShadow=true
   if(o.material?.name==='Porcelain'||o.name==='Porcelain')o.receiveShadow=false
 })
 head.traverse(o=>{
  if(!o.isMesh)return
  o.receiveShadow=false
  if(/Pupil|Eyeliner|Mouth|EyeClosed/.test(o.name))o.castShadow=false
  o.material.side=T.DoubleSide
 })
 const updateToon=applyToon(head,body,id)

 const pose=animateAgent(id,rig)
 const face=bone('Porcelain',head)
 const faceY=1.51
 group.updateMatrixWorld(true)
 const box=new T.Box3().setFromObject(head)
 const height=Math.max(1.944,box.max.y+.032)
 const update=(time,cue)=>{
   const {emote}=pose(time,cue)
   follow(time,cue)

   updateToon(time,cue.night,emote)
 }
 return {group,actor:body,head,face,faceY,profile,update,height}
}
