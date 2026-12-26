export const SOURCE_DRAFT_PREFIX="betterme:design-studio:source-draft:v1:";
export const MAX_SOURCE_CHARS=160_000;
export interface LibraryFile {path:string;kind:"source"|"docs"|"config"|"license";content?:string}
export interface LibrarySource {id:string;name:string;repository:string;commit:string|null;license:string|null;status:"available"|"unavailable";description:string;category:string;files:LibraryFile[]}
export interface LibraryManifest {version:1;sources:LibrarySource[]}
export interface SourceDraft {version:1;sourceId:string;commit:string;path:string;original:string;content:string}
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==="object"&&!Array.isArray(value);}
function short(value:unknown,max=600):value is string {return typeof value==="string"&&value.length>0&&value.length<=max;}
function safePath(value:unknown):value is string {
  return short(value,500)&&!value.startsWith("/")&&!value.includes("\\")
    &&!Array.from(value).some(char=>char.charCodeAt(0)<32||char.charCodeAt(0)===127)
    &&value.split("/").every(part=>part!==""&&part!=="."&&part!=="..");
}
function githubRepository(value:unknown):value is string {return typeof value==="string"&&/^https:\/\/github\.com\/[a-z\d_.-]+\/[a-z\d_.-]+\/?$/i.test(value);}
export function parseLibraryManifest(raw:unknown):LibraryManifest{
  if(!record(raw)||raw.version!==1||!Array.isArray(raw.sources)||raw.sources.length>50)throw new Error("Invalid library manifest");
  const ids=new Set<string>();
  const sources=raw.sources.map((source:unknown):LibrarySource=>{
    if(!record(source)||!short(source.id,80)||!/^[a-z0-9-]+$/i.test(source.id)||ids.has(source.id)||!short(source.name,120)||!githubRepository(source.repository)
      ||!(source.commit===null||typeof source.commit==="string"&&/^[a-f0-9]{40}$/i.test(source.commit))
      ||!(source.license===null||short(source.license,300))
      ||!(source.status==="available"||source.status==="unavailable")||!short(source.description,1400)||!short(source.category,120)||!Array.isArray(source.files)||source.files.length>150)throw new Error("Invalid source record");
    ids.add(source.id);
    const paths=new Set<string>();
    const files=source.files.map((file:unknown):LibraryFile=>{
      if(!record(file)||!safePath(file.path)||paths.has(file.path)||!(file.kind==="source"||file.kind==="docs"||file.kind==="config"||file.kind==="license")
         ||!(file.content===undefined||typeof file.content==="string"&&file.content.length<=MAX_SOURCE_CHARS))throw new Error("Invalid source file");
      paths.add(file.path);return {path:file.path,kind:file.kind,...(source.status==="available"&&source.commit&&source.license&&typeof file.content==="string"?{content:file.content}:{})};
    });
    return {id:source.id,name:source.name,repository:source.repository,commit:source.commit,license:source.license,status:source.status,description:source.description,category:source.category,files};
  });
  return {version:1,sources};
}
export function searchLibraryFiles(source:LibrarySource,query:string):LibraryFile[]{
  const q=query.trim().toLowerCase();return source.files.filter(file=>!q||file.path.toLowerCase().includes(q)||file.kind.includes(q));
}
export function canEditLibraryFile(source:LibrarySource,file:LibraryFile):boolean{
  return (source.id==="shadcn"||source.id==="shadcn-ui")&&source.repository.replace(/\/$/,"")==="https://github.com/shadcn-ui/ui"&&source.status==="available"
    &&!!source.commit&&/^[a-f0-9]{40}$/i.test(source.commit)&&!!source.license&&file.kind==="source"&&safePath(file.path)
    &&typeof file.content==="string"&&file.content.length>0&&file.content.length<=MAX_SOURCE_CHARS;
}
export function sourceDraftKey(source:LibrarySource,file:LibraryFile):string{
  return SOURCE_DRAFT_PREFIX+JSON.stringify([source.id,source.commit,file.path]);
}
export function createSourceDraft(source:LibrarySource,file:LibraryFile,content=file.content??""):SourceDraft{
  if(!canEditLibraryFile(source,file)||content.length>MAX_SOURCE_CHARS)throw new Error("Source is not an editable full snapshot");
  return {version:1,sourceId:source.id,commit:source.commit!,path:file.path,original:file.content!,content};
}
export function parseSourceDraft(raw:string|null,source:LibrarySource,file:LibraryFile):SourceDraft|null{
  if(!raw||raw.length>MAX_SOURCE_CHARS*8+3000||!canEditLibraryFile(source,file))return null;
  try{
    const x:unknown=JSON.parse(raw);
    if(!record(x)||Object.keys(x).length!==6||x.version!==1||x.sourceId!==source.id||x.commit!==source.commit||x.path!==file.path||x.original!==file.content
      ||typeof x.content!=="string"||x.content.length>MAX_SOURCE_CHARS)return null;
    return createSourceDraft(source,file,x.content);
  }catch{return null;}
}
export function buildSourceCandidate(source:LibrarySource,file:LibraryFile,draft:SourceDraft) {
  if(!parseSourceDraft(JSON.stringify(draft),source,file))throw new Error("Candidate does not match its source");
  return {version:1,status:"unreviewed" as const,upstream:{repository:source.repository,sourceId:source.id,commit:source.commit!,license:source.license!,path:file.path},
    original:draft.original,source:draft.content,
    licenseNotice:source.files.find(f=>f.kind==="license"&&typeof f.content==="string")??null,reviewRequired:true};
}
/** One exact, bounded line replacement; unchanged prefix/suffix omitted. Equal
 * lines inside the changed range are retained rather than guessed as moves. */
export function sourceLineDifference(original:string,edited:string){
  const before=original.split("\n"),after=edited.split("\n");
  let unchangedBefore=0,unchangedAfter=0;
  while(unchangedBefore<before.length&&unchangedBefore<after.length&&before[unchangedBefore]===after[unchangedBefore])unchangedBefore++;
  while(unchangedAfter<before.length-unchangedBefore&&unchangedAfter<after.length-unchangedBefore&&before[before.length-1-unchangedAfter]===after[after.length-1-unchangedAfter])unchangedAfter++;
  return {unchangedBefore,unchangedAfter,removed:before.slice(unchangedBefore,before.length-unchangedAfter),added:after.slice(unchangedBefore,after.length-unchangedAfter)};
}
