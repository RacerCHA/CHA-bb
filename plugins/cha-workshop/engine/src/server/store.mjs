import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
const id=()=>crypto.randomUUID();
export const hash=async file=>crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
const validId=x=>{if(!/^[a-zA-Z0-9_-]{1,80}$/.test(x||''))throw Error('Недопустимый идентификатор');return x;};
export async function safeFile(root,relative){
 if(typeof relative!=='string'||!relative||path.isAbsolute(relative)||relative.split(/[\\/]/).includes('..'))throw Error('Недопустимый путь');
 const base=await fs.realpath(root),file=await fs.realpath(path.join(base,relative));
 if(!file.startsWith(base+path.sep))throw Error('Путь вне проекта');return file;
}
async function json(file){return JSON.parse(await fs.readFile(file,'utf8'));}
async function save(file,value){await fs.mkdir(path.dirname(file),{recursive:true});const tmp=file+'.'+id()+'.tmp';await fs.writeFile(tmp,JSON.stringify(value,null,2));await fs.rename(tmp,file);}
export function createStore(root){
 root=path.resolve(root);
 const projectDir=p=>path.join(root,'projects',validId(p));
 async function guarded(target,missing=false){
  await fs.mkdir(root,{recursive:true});const canonicalRoot=await fs.realpath(root);
  let relative=path.relative(root,target);if(relative.startsWith('..')||path.isAbsolute(relative))relative=path.relative(canonicalRoot,target);
  if(relative.startsWith('..')||path.isAbsolute(relative))throw Error('Путь вне хранилища');
  let current=canonicalRoot;
  for(const part of relative.split(path.sep).filter(Boolean)){current=path.join(current,part);try{const st=await fs.lstat(current);if(st.isSymbolicLink())throw Error('Символическая ссылка в пути хранилища запрещена');}catch(e){if(e.code==='ENOENT'&&missing)continue;throw e;}}
  return current;
 }
 const getProject=async p=>json(await guarded(path.join(projectDir(p),'project.json')));
 const getRevision=async(p,r)=>json(await guarded(path.join(projectDir(p),'revisions',validId(r),'revision.json')));
 async function locked(p,fn){
  const lock=await guarded(path.join(projectDir(p),'.write-lock'),true);let acquired=false;
  for(let n=0;n<100;n++){try{await fs.mkdir(lock);await fs.writeFile(path.join(lock,'owner.json'),JSON.stringify({pid:process.pid,createdAt:Date.now()}));acquired=true;break;}catch(e){if(e.code!=='EEXIST')throw e;await guarded(lock);try{const owner=await json(path.join(lock,'owner.json'));try{process.kill(owner.pid,0);}catch(dead){if(dead.code==='ESRCH'){await fs.rm(lock,{recursive:true,force:true});continue;}}}catch{}await new Promise(r=>setTimeout(r,100));}}
  if(!acquired)throw Error('Проект занят сохранением. Повторите после завершения текущей операции.');
  try{return await fn();}finally{await fs.rm(lock,{recursive:true,force:true});}
 }
 return {root,getProject,
  async createProject({name,profile='general',description='',sourceProject=null}){
   if(typeof name!=='string'||!name.trim()||name.length>160)throw Error('Введите название проекта до 160 символов');
   if(!['general','cockpit'].includes(profile))throw Error('Неизвестный профиль');
   const p={id:id(),name:name.trim(),profile,description,sourceProject,createdAt:new Date().toISOString(),latestRevision:null};await save(await guarded(path.join(projectDir(p.id),'project.json'),true),p);return p;
  },
  async listProjects(){const projectsPath=await guarded(path.join(root,'projects'),true);await fs.mkdir(projectsPath,{recursive:true});const names=await fs.readdir(projectsPath);const rows=await Promise.all(names.map(n=>getProject(n).catch(()=>null)));return rows.filter(Boolean).sort((a,b)=>a.createdAt.localeCompare(b.createdAt));},
  async listRevisions(p){const project=await getProject(p);const result=[],seen=new Set();let r=project.latestRevision;while(r){if(seen.has(r))throw Error('Повреждена цепочка версий');seen.add(r);const revision=await getRevision(p,r);result.push(revision);r=revision.parentId;}return result;},
  getRevision,
  async filePath(p,r,name){const rd=await guarded(path.join(projectDir(p),'revisions',validId(r)));return safeFile(rd,name);},
  async commitRevision(p,base,meta,producer){return locked(p,async()=>{
   const project=await getProject(p);if(project.latestRevision!==(base??null))throw Error('Конфликт версий: базовая версия устарела. Откройте последнюю версию перед изменением.');
   const rid=id(),dir=await guarded(path.join(projectDir(p),'revisions'),true),staging=path.join(dir,'.'+rid);await fs.mkdir(staging,{recursive:true});
   try{
    const result=await producer(staging);const previous=base?await json(path.join(dir,validId(base),'revision.json')):null;
    const files=[];for(const f of result.files??[]){const file=await safeFile(staging,f.name);files.push({...f,bytes:(await fs.stat(file)).size,sha256:await hash(file)});}
    const rev={...result,...meta,id:rid,projectId:p,number:(previous?.number??0)+1,parentId:base??null,createdAt:new Date().toISOString(),files};
    await save(path.join(staging,'revision.json'),rev);await fs.rename(staging,path.join(dir,rid));
    try{await save(path.join(projectDir(p),'project.json'),{...project,latestRevision:rid,updatedAt:rev.createdAt});}catch(e){await fs.rm(path.join(dir,rid),{recursive:true,force:true});throw e;}
    return rev;
   }catch(e){await fs.rm(staging,{recursive:true,force:true});throw e;}
  });},
  async addAttachment(p,r,source,role='reference',title=''){
   return locked(p,async()=>{const rd=await guarded(path.join(projectDir(p),'revisions',validId(r))),revision=await json(path.join(rd,'revision.json'));
    const name='attachments/'+id()+path.extname(source).toLowerCase();await fs.mkdir(await guarded(path.dirname(path.join(rd,name)),true),{recursive:true});await fs.copyFile(source,path.join(rd,name));
    const record={name,title:title||path.basename(source),role,bytes:(await fs.stat(source)).size,sha256:await hash(path.join(rd,name))};
    revision.files.push(record);await save(path.join(rd,'revision.json'),revision);return record;
   });
  }
 };
}
