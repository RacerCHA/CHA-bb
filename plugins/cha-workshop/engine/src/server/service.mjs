import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import crypto from 'node:crypto';
import {runCad} from './cad.mjs';
import {createStore,safeFile,hash} from './store.mjs';import {runBlender,findBlender} from './blender.mjs';
export const dataRoot=process.env.CAD_DATA_ROOT||path.join(os.homedir(),'Documents/Codex/3Dcad');
export const pluginRoot=process.env.CAD_PLUGIN_ROOT||path.resolve(import.meta.dirname,'../..');
export const store=createStore(dataRoot);
const knowledgeRoot=path.join(pluginRoot,'skills/cha-3d-engineering');
const supported=['.blend','.obj','.glb','.step','.stp','.fcstd'];
export const profile={printer:'Creality K2 Plus',volumeMm:[350,350,350],partLimitMm:[300,300,300],slicer:'Creality Print',material:'PLA — обычный; конкретный выбирает пользователь',inserts:{M3:{outside:4.5,length:5,pilot:4,depth:5.6},M4:{outside:6,length:6,pilot:5.4,depth:6.8}},design:'Изящный sci-fi, плавные переходы, реальные соединения',preview:'GLB из рабочей сцены Blender',print:'STL — финальный экспорт',edit:'Настоящий STEP для Plasticity'};
async function inherited(p,r,dir,roles=['reference','concept']){if(!r)return [];const previous=await store.getRevision(p,r),files=[];for(const f of previous.files.filter(f=>roles.includes(f.role))){await fs.mkdir(path.dirname(path.join(dir,f.name)),{recursive:true});await fs.copyFile(await store.filePath(p,r,f.name),path.join(dir,f.name));files.push(f);}return files;}
const baseFiles=[{name:'scene.blend',role:'native',title:'Рабочая сцена Blender'},{name:'preview.glb',role:'preview',title:'Предпросмотр этой версии'},{name:'geometry.json',role:'checks',title:'Цифровая проверка геометрии'},{name:'operation.json',role:'operation',title:'Параметры операции'}];
export async function importModel({projectId,baseRevision=null,sourcePath,label='Импорт модели',units='mm',description=''}){
 const ext=path.extname(sourcePath).toLowerCase();if(!supported.includes(ext))throw Error('Импорт модели: .blend, .obj, .glb, .step, .stp или .FCStd. STL — финальный файл печати.');
 const source=await fs.realpath(sourcePath);if(!(await fs.stat(source)).isFile())throw Error('Выберите файл модели');
 return store.commitRevision(projectId,baseRevision,{label,description,origin:{path:source,sha256:await hash(source)},kind:ext==='.blend'?'blender':'mesh-import'},async dir=>{
  const original='original'+ext;await fs.copyFile(source,path.join(dir,original));
  const isCad=['.step','.stp','.fcstd'].includes(ext);
  const result=isCad?await runCad({inputPath:source,outputDir:dir}):await runBlender({inputPath:source,outputDir:dir,units});
  return {...result,files:[...baseFiles,...await inherited(projectId,baseRevision,dir),...(isCad?cadFiles(result):[]),{name:original,role:'source',title:path.basename(source)}]};
 });
}
export async function modelEdit({projectId,baseRevision=null,code,label='Изменение модели',description=''}){
 if(!code||code.length>150000)throw Error('Нужен код моделирования до 150000 символов');
 const source=baseRevision?await store.filePath(projectId,baseRevision,'scene.blend'):undefined;
 return store.commitRevision(projectId,baseRevision,{label,description,kind:'blender'},async dir=>{
  const result=await runBlender({inputPath:source,outputDir:dir,code});await fs.writeFile(path.join(dir,'modeling.py'),code);
  return {...result,files:[...baseFiles,...await inherited(projectId,baseRevision,dir),{name:'modeling.py',role:'operation',title:'Построение этой версии'}]};
 });
}
export async function exportPrint({projectId,baseRevision,objectNames}){
 if(!objectNames?.length)throw Error('Выберите печатные детали');
 const source=await store.filePath(projectId,baseRevision,'scene.blend');
 return store.commitRevision(projectId,baseRevision,{label:'Экспорт на печать',kind:'print-export'},async dir=>{
  const result=await runBlender({inputPath:source,outputDir:dir,exportStl:true,objectNames});
  return {...result,files:[...baseFiles,...await inherited(projectId,baseRevision,dir,['reference','concept','cad']),...result.printFiles.map(name=>({name,role:'print',title:path.basename(name)}))]};
 });
}
const uploadId=id=>{if(!/^[a-f0-9-]{36}$/.test(id||''))throw Error('Неверный номер загрузки');return id;};
const cadFiles=r=>[{name:'source.FCStd',role:'cad',title:'Нативный CAD'},{name:'assembly.step',role:'cad',title:'STEP сборки для Plasticity'},{name:'cad-checks.json',role:'checks',title:'Проверка CAD и STEP'},...(r.cadPartFiles||[]).map(name=>({name,role:'cad',title:path.basename(name)}))];
export const handlers={
 'cad.browse':async()=>({page:'library',projects:await store.listProjects(),profile}),
 'cad.workspace':async({projectId,revisionId}={})=>{
  const projects=await store.listProjects();const project=projectId?await store.getProject(projectId):null;
  const revisions=project?await store.listRevisions(project.id):[];
  return {viewRequestId:crypto.randomUUID(),entrypoint:'thread',page:project?'workspace':'library',projects,project,revisions,revision:project&&(revisionId||project.latestRevision)?await store.getRevision(project.id,revisionId||project.latestRevision):null,profile};
 },
 'cad.list_projects':async()=>({projects:await store.listProjects()}),
 'cad.create_project':async args=>({project:await store.createProject(args)}),
 'cad.import_model':async args=>({revision:await importModel(args)}),
 'cad.blender_edit':async args=>({revision:await modelEdit(args)}),
 'cad.cad_edit':async({projectId,baseRevision=null,code,label='Изменение CAD',description=''})=>{
  if(!code||code.length>150000)throw Error('Нужен код CAD до 150000 символов');
  const source=baseRevision?await store.filePath(projectId,baseRevision,'source.FCStd'):undefined;
  return {revision:await store.commitRevision(projectId,baseRevision,{label,description,kind:'cad'},async dir=>{const r=await runCad({inputPath:source,outputDir:dir,code});await fs.writeFile(path.join(dir,'modeling.py'),code);return {...r,files:[...baseFiles,...await inherited(projectId,baseRevision,dir),...cadFiles(r),{name:'modeling.py',role:'operation'}]};})};
 },
 'cad.export_stl':async args=>({revision:await exportPrint(args)}),
 'cad.read_revision':async({projectId,revisionId})=>({project:await store.getProject(projectId),revision:await store.getRevision(projectId,revisionId)}),
 'cad.asset_read':async({projectId,revisionId,name,offset=0,length=524288,knowledge=false})=>{
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<1||length>1048576)throw Error('Недопустимый диапазон файла');
  const file=knowledge?await safeFile(knowledgeRoot,name):await store.filePath(projectId,revisionId,name);const size=(await fs.stat(file)).size;
  const buffer=Buffer.alloc(Math.min(length,Math.max(0,size-offset)));const handle=await fs.open(file,'r');let bytesRead;try{({bytesRead}=await handle.read(buffer,0,buffer.length,offset));}finally{await handle.close();}
  return {size,offset,bytesRead,_private:{blob:buffer.subarray(0,bytesRead).toString('base64')}};
 },
 'cad.file_location':async({projectId,revisionId,name})=>({path:await store.filePath(projectId,revisionId,name)}),
 'cad.add_file':async({projectId,revisionId,sourcePath,role='reference',title=''})=>{
  const ext=path.extname(sourcePath).toLowerCase();if(!['.png','.jpg','.jpeg','.webp','.pdf','.step','.stp','.fcstd','.plasticity','.obj','.blend','.stl','.json','.txt','.md'].includes(ext))throw Error('Неподдерживаемый тип вложения');
  if(ext==='.stl')role='print';else if(['.step','.stp','.fcstd','.plasticity'].includes(ext))role='cad';else if(['.png','.jpg','.jpeg','.webp'].includes(ext)&&role==='cad')role='reference';else if(ext==='.pdf')role='source';
  return {file:await store.addAttachment(projectId,revisionId,await fs.realpath(sourcePath),role,title)};
 },
 'cad.knowledge':async({topic='SKILL.md'}={})=>{if(!/\.(md|json|txt|csv)$/i.test(topic))throw Error('Выберите текстовую тему; изображения открываются через asset_read');const file=await safeFile(knowledgeRoot,topic);const size=(await fs.stat(file)).size;if(size>500000)throw Error('Большой файл доступен через asset_read');return {topic,text:await fs.readFile(file,'utf8')};},
 'cad.status':async()=>({dataRoot,blender:await findBlender().catch(e=>e.message),projects:(await store.listProjects()).length,version:'0.1.3'}),
 'cad.upload_begin':async({name,bytes})=>{
  if(!Number.isSafeInteger(bytes)||bytes<1||bytes>250*1024*1024)throw Error('Файл должен быть от 1 байта до 250 МБ');
  const ext=path.extname(name).toLowerCase();if(![...supported,'.png','.jpg','.jpeg','.webp','.step','.stp','.fcstd','.pdf','.stl'].includes(ext))throw Error('Неподдерживаемый формат');
  const id=crypto.randomUUID(),dir=path.join(dataRoot,'uploads',id);await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'meta.json'),JSON.stringify({name:path.basename(name),bytes}));await fs.writeFile(path.join(dir,'data'+ext),'');return {id};
 },
 'cad.upload_chunk':async({id,offset,blob})=>{
  const dir=path.join(dataRoot,'uploads',uploadId(id)),meta=JSON.parse(await fs.readFile(path.join(dir,'meta.json'),'utf8'));const file=path.join(dir,'data'+path.extname(meta.name).toLowerCase());
  if(typeof blob!=='string'||blob.length>1500000||!Number.isSafeInteger(offset)||offset!==(await fs.stat(file)).size)throw Error('Неверный блок загрузки');
  const buffer=Buffer.from(blob,'base64');if(offset+buffer.length>meta.bytes)throw Error('Размер загрузки превышен');await fs.appendFile(file,buffer);return {received:offset+buffer.length};
 },
 'cad.upload_finish':async({id,projectId,baseRevision=null,role='model',units='mm'})=>{
  const dir=path.join(dataRoot,'uploads',uploadId(id)),meta=JSON.parse(await fs.readFile(path.join(dir,'meta.json'),'utf8'));const file=path.join(dir,'data'+path.extname(meta.name).toLowerCase());
  if((await fs.stat(file)).size!==meta.bytes)throw Error('Загрузка не завершена');
  let result;if(role==='model')result={revision:await importModel({projectId,baseRevision,sourcePath:file,label:meta.name,units})};
  else{if(!baseRevision)throw Error('Сначала создайте версию модели');const extension=path.extname(meta.name).toLowerCase();if(extension==='.stl')role='print';else if(['.step','.stp','.fcstd'].includes(extension))role='cad';else if(['.png','.jpg','.jpeg','.webp'].includes(extension)&&role==='cad')role='reference';else if(extension==='.pdf')role='source';result={file:await store.addAttachment(projectId,baseRevision,file,role,meta.name)};}
  await fs.rm(dir,{recursive:true,force:true});return result;
 }
};
export async function dispatch(name,args={}){if(!handlers[name])throw Error('Неизвестная операция');return handlers[name](args);}
export function toolResult(value){const {_private,...data}=value;return {content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data,...(_private?{_meta:_private}:{})};}
