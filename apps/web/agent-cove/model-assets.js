import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
const loader=new GLTFLoader()

// The packaged GLBs embed their buffers and textures. Bound each same-origin
// body read so a stalled asset cannot block the next seat in the upgrade queue.
export async function loadCoveModel(key, signal) {
 const url=new URL('./models/'+key+'.glb',location.href)
 const res=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(6500)]),redirect:'error'})
 if(!res.ok)throw new Error('Cove asset unavailable')
 const bytes=await res.arrayBuffer()
 signal.throwIfAborted()
 const scene=(await loader.parseAsync(bytes,new URL('.',url).href)).scene
 if(signal.aborted){
  disposeModel(scene)
  signal.throwIfAborted()
 }
 return scene
}

export function disposeModel(object){
 const textures=new Set(),materials=new Set()
 object.traverse(node=>{
  node.geometry?.dispose()
  for(const mat of [].concat(node.material??[])){
   materials.add(mat)
   for(const value of Object.values(mat))if(value?.isTexture)textures.add(value)
  }
 })
 textures.forEach(texture=>texture.dispose())
 materials.forEach(material=>material.dispose())
}
