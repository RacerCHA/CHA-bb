import type {BbPluginApi} from "@get-bb/plugin-sdk";
import {createHash,randomUUID} from "node:crypto";
import {createReadStream} from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {promisify} from "node:util";
import {execFile} from "node:child_process";
import {writeArchive,readArchive} from "./project-archive.ts";
import {sequenceId} from "./sequences.ts";
import type {projectStore} from "./store.ts";
import type {mediaService} from "./media-service.ts";
import type {Project} from "./model.ts";
type DB=ReturnType<BbPluginApi["storage"]["database"]>;
const exec=promisify(execFile);
type Output={project:string;job:string};
export function pinDeliveryOutputs(db:DB,store:ReturnType<typeof projectStore>,owner:string,outputs:Output[]){
 const family=(db.prepare("SELECT root FROM variants WHERE id=?").get(owner) as {root:string}|undefined)?.root??owner;
 for(const v of outputs){
  if(!store.belongs(family,v.project))throw Error("Мастер принадлежит другому проекту");
  if(!db.prepare("SELECT id FROM jobs WHERE id=? AND project=? AND status='done'").get(v.job,v.project))throw Error("Для комплекта нужен готовый файл: "+v.job);
 }
 if(new Set(outputs.map(v=>v.job)).size!==outputs.length)throw Error("Повторный ID мастера");
}
async function sha(file:string,signal:AbortSignal){const h=createHash("sha256");for await(const b of createReadStream(file,{signal}))h.update(b as Buffer);return h.digest("hex");}
export async function handoff(p:Project,a:{outputs:Output[];originals:boolean;proxies:boolean},db:DB,store:ReturnType<typeof projectStore>,media:ReturnType<typeof mediaService>,root:string,signal:AbortSignal,progress:(n:number)=>void){
 const dir=path.join(root,p.id,randomUUID());await fs.mkdir(dir,{recursive:true});const work=path.join(dir,"delivery");await fs.mkdir(work);
 try{
  const files:{name:string;sha256:string;bytes:number}[]=[],versions=new Set<string>(),outputs=[];
  async function record(name:string){const file=path.join(work,name);files.push({name,sha256:await sha(file,signal),bytes:(await fs.stat(file)).size});}
  async function saveProject(snapshot:Project){
   const version=snapshot.id+"-r"+snapshot.revision;if(versions.has(version))return;versions.add(version);
   const fname="project-"+version+".chave",out=path.join(work,fname);
   await writeArchive(snapshot,await media.sources(snapshot,signal),media,store.links(snapshot.id),out,{name:snapshot.timeline.name,originals:a.originals,proxies:a.proxies},signal);await readArchive(out,signal);await record(fname);
   const timeline="timings-"+version+".json";await fs.writeFile(path.join(work,timeline),JSON.stringify({project:snapshot.id,revision:snapshot.revision,sequence:sequenceId(snapshot.timeline),fps:snapshot.timeline.fps,timebase:snapshot.timeline.timebase,dimensions:[snapshot.timeline.width,snapshot.timeline.height],tracks:snapshot.timeline.tracks.map(({captionBinding,...v})=>v),placements:snapshot.timeline.clips.map(c=>({id:c.id,track:c.track,media:c.media,sequence:c.sequence,sourceIn:c.source,start:c.start,end:c.start+c.duration,retime:c.retime,text:c.text,motion:c.motion?{entry:c.motion.entry,version:c.motion.version,assets:c.motion.assets}:undefined})),markers:snapshot.timeline.markers,media:snapshot.media.map(({id,name,kind,seconds})=>({id,name,kind,seconds})),brandSources:snapshot.catalog?.creative?.brands.map(b=>({id:b.id,version:b.version,sources:b.sources})),packages:snapshot.catalog?.creative?.packages.map(({id,version,origin,digest,parent})=>({id,version,origin,digest,parent}))},null,2));await record(timeline);
  }
  await saveProject(p);for(const [index,v] of a.outputs.entries()){
   const r=await media.deliver(v.project,{action:"inspect",job:v.job},signal) as {revision:number;status:string;output?:string;spec?:unknown;qc?:unknown;sidecars?:{filename:string;path:string}[]};
   if(!r.output||r.status!=="done")throw Error("Файл экспорта недоступен");
   const row=db.prepare("SELECT snapshot FROM jobs WHERE id=? AND project=?").get(v.job,v.project) as {snapshot:string};await saveProject(store.decodeSnapshot(row.snapshot));
   const name="master-"+(index+1)+"-"+v.job+path.extname(r.output);await fs.copyFile(r.output,path.join(work,name));await record(name);
   const qc=r.qc??await media.deliver(v.project,{action:"qc",job:v.job},signal);outputs.push({...v,revision:r.revision,file:name,settings:r.spec,qc});
   for(const [n,s] of (r.sidecars??[]).entries()){const file="subtitles-"+(index+1)+"-"+n+path.extname(s.filename);await fs.copyFile(s.path,path.join(work,file));await record(file);}
   progress((index+1)/(a.outputs.length+1));
  }
  const manifest={format:"CHA-Video-Editor delivery",version:1,owner:p.id,revision:p.revision,outputs,files};await fs.writeFile(path.join(work,"manifest.json"),JSON.stringify(manifest,null,2));
  const zip=path.join(dir,"delivery.zip");await exec("python3",["-m","zipfile","-c",zip,"manifest.json",...files.map(f=>f.name)],{cwd:work,signal,maxBuffer:1e6});
  return {file:zip,files,outputs,revision:p.revision};
 }catch(e){await fs.rm(dir,{force:true,recursive:true});throw e;}finally{await fs.rm(work,{force:true,recursive:true});}
}
