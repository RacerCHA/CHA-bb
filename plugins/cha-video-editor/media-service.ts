import {deliverySpec,deliveryCommand,planDeliver,type DeliverySpec} from "./delivery.ts";
import {preflight,renderDelivery} from "./delivery-render.ts";
import {fullQC} from "./delivery-qc.ts";
import { fingerprint, inspectLink, safePath, type Link } from "./pool-files.ts";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";
import { z } from "zod";
import { endFrame, type Job, type Project, type Media } from "./model.ts";
import { Conflict, type projectStore } from "./store.ts";
import { proxyColorVersion } from "./color-sdr.ts";
import { prepareMedia, probe, exportTimeline } from "./engine.ts";
type DB = ReturnType<BbPluginApi["storage"]["database"]>;
type Store = ReturnType<typeof projectStore>;
type Upload = {
  id: string;
  project: string;
  name: string;
  bytes: number;
  state: string;
  error: string | null;
};
export const fileInfo = z.strictObject({
  name: z.string().trim().min(1).max(255),
  bytes: z
    .number()
    .int()
    .positive()
    .max(1024 ** 4),
});
export const exportFormat = z.enum(["mp4", "mov", "wav"]);
export const mediaMigrations = [
  "CREATE TABLE imports(id TEXT PRIMARY KEY, project TEXT NOT NULL, name TEXT NOT NULL, bytes INTEGER NOT NULL, state TEXT NOT NULL, error TEXT, updated INTEGER NOT NULL)",
];
export const chunkSize = 512 * 1024;

export function mediaService(
  bb: BbPluginApi,
  db: DB,
  store: Store,
  changed: (id: string) => void,
) {
  const root = path.join(path.dirname(db.name), "library");
  const assetDir = (id: string) => path.join(root, "media", z.uuid().parse(id));
  const original = (id: string) => path.join(assetDir(id), "original");
  const output = (id: string, format: string) =>
    path.join(
      root,
      "exports",
      z.uuid().parse(id) + "." + exportFormat.parse(format),
    );
  const active = new Set<string>();
  const row = (id: string) => {
    const r = db.prepare("SELECT * FROM imports WHERE id=?").get(id) as
      | Upload
      | undefined;
    if (!r) throw Error("Загрузка не найдена");
    return r;
  };
  const imports = (project: string) =>
    db
      .prepare(
        "SELECT id,name,state,error FROM imports WHERE project=? AND state IN ('queued','running','failed') ORDER BY rowid DESC LIMIT 50",
      )
      .all(project);
  async function begin(project: string, info: unknown) {
    store.get(project);
    const { name, bytes } = fileInfo.parse(info);
    const id = randomUUID();
    await fs.mkdir(assetDir(id), { recursive: true });
    try {
      await fs.writeFile(original(id), "", { flag: "wx", mode: 0o600 });
      db.prepare("INSERT INTO imports VALUES(?,?,?,?,'uploading',NULL,?)").run(
        id,
        project,
        path.basename(name),
        bytes,
        Date.now(),
      );
      return { id, chunkSize };
    } catch (e) {
      await fs.rm(assetDir(id), { recursive: true, force: true });
      throw e;
    }
  }
  async function abortUpload(project:string,id:string) {
    store.status(project);
    const record=db.prepare("SELECT project,state FROM imports WHERE id=?").get(id) as {project:string;state:string}|undefined;
    if(!record)return {id,cancelled:true};
    if(record.project!==project)throw Error("Загрузка относится к другому проекту");
    if(!["uploading","queued","cancelled"].includes(record.state))throw Error("Файл уже принят в обработку");
    db.prepare("UPDATE imports SET state='cancelled' WHERE project=? AND id=?").run(project,id);
    if(!active.has(id)){await fs.rm(assetDir(id),{recursive:true,force:true});db.prepare("DELETE FROM imports WHERE id=? AND state='cancelled'").run(id);}
    changed(project);return {id,cancelled:true};
  }
  async function append(id: string, offset: number, part: Uint8Array) {
    const r = row(id);
    if (
      active.has(id) ||
      r.state !== "uploading" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !part.length ||
      part.length > chunkSize ||
      offset + part.length > r.bytes
    )
      throw Error("Некорректный блок загрузки");
    active.add(id);
    try {
      const file = await fs.open(original(id), "r+");
      try {
        const { size } = await file.stat();
        if (size >= offset && size <= offset + part.length) {
          let written = 0;
          while (written < part.length) {
            const result = await file.write(
              part,
              written,
              part.length - written,
              offset + written,
            );
            if (!result.bytesWritten)
              throw Error("Не удалось записать блок файла");
            written += result.bytesWritten;
          }
        } else throw Error("Неверное смещение блока. Начните загрузку заново");
      } finally {
        await file.close();
      }
      db.prepare("UPDATE imports SET updated=? WHERE id=?").run(Date.now(), id);
    } finally {
      active.delete(id);
      if(db.prepare("SELECT 1 FROM imports WHERE id=? AND state='cancelled'").get(id))await abortUpload(r.project,id);
    }
  }
  async function finish(id: string) {
    const r = row(id);
    if (r.state !== "uploading") return { id, state: r.state };
    if (active.has(id) || (await fs.stat(original(id))).size !== r.bytes)
      throw Error("Файл ещё не загружен полностью");
    db.prepare(
      "UPDATE imports SET state='queued',updated=? WHERE id=? AND state='uploading'",
    ).run(Date.now(), id);
    changed(r.project);
    return { id, state: "queued" };
  }
  async function consumeUpload<T>(project:string,id:string,read:(file:string)=>Promise<T>){
    const record=row(id);
    if(record.project!==project||record.state!=="uploading"||active.has(id))throw Error("Загрузка недоступна");
    active.add(id);
    try{
      const file=original(id);if((await fs.stat(file)).size!==record.bytes)throw Error("Архив загружен не полностью");
      return await read(file);
    }finally{db.prepare("DELETE FROM imports WHERE id=?").run(id);await fs.rm(assetDir(id),{recursive:true,force:true});active.delete(id);}
  }
  async function importLocal(project: string, file: string) {
    const stat = await fs.stat(file);
    if (!stat.isFile()) throw Error("Укажите файл");
    const { id } = await begin(project, {
      name: path.basename(file),
      bytes: stat.size,
    });
    try {
      await fs.copyFile(file, original(id));
      return await finish(id);
    } catch (e) {
      db.prepare("DELETE FROM imports WHERE id=?").run(id);
      await fs.rm(assetDir(id), { recursive: true, force: true });
      throw e;
    }
  }
  async function importLinked(project:string,revision:number,root:string,relative:string,signal?:AbortSignal) {
    if(store.status(project).revision!==revision)throw new Conflict();
    const link=await fingerprint(root,relative,signal),id=randomUUID();
    await fs.mkdir(assetDir(id),{recursive:true});
    try {
      db.transaction(()=>{
        if(store.status(project).revision!==revision)throw new Conflict();
        store.setLink(project,id,link);
        db.prepare("INSERT INTO imports VALUES(?,?,?,?,'queued',NULL,?)").run(id,project,path.basename(relative),link.size,Date.now());
        db.prepare("UPDATE projects SET revision=revision+1,updated=?,lastEdit=? WHERE id=?").run(new Date().toISOString(),"Связанный импорт",project);
      })();
      changed(project);
      return {id,state:"queued"};
    }catch(e){await fs.rm(assetDir(id),{recursive:true,force:true});throw e;}
  }
  async function sources(project:Project|string,signal?:AbortSignal){
    const p=typeof project==="string"?store.get(project):project;
    const links=store.links(p.id),allowed=new Set(p.media.map(m=>m.id));
    const checked=new Map<string,string|Error>();
    for(const [id,link] of Object.entries(links)){
      if(!allowed.has(id))continue;
      const state=await inspectLink(link,signal);
      checked.set(id,state.status==="online"?path.join(link.root,link.relative):Error("Исходник offline: "+state.path+" · "+(state.status==="changed"?"содержимое изменилось":"файл отсутствует")));
    }
    return (id:string)=>{
      if(!allowed.has(id))throw Error("Исходник отсутствует в проекте");
      const result=checked.get(id);
      if(result instanceof Error)throw result;
      return result??original(id);
    };
  }
  async function stageGraphic(input:string,name:string,signal:AbortSignal){
    const id=randomUUID(),dir=assetDir(id);await fs.mkdir(dir,{recursive:true});
    try{
      await fs.copyFile(input,original(id));const m={...await probe(original(id),name,signal),id};

      await prepareMedia(original(id),m,dir,signal);const link=await fingerprint(await fs.realpath(dir),"original",signal,name);
      return {m,link,discard:()=>fs.rm(dir,{recursive:true,force:true})};
    }catch(e){await fs.rm(dir,{recursive:true,force:true});throw e;}
  }
  async function importOne(signal: AbortSignal) {
    const r = db
      .prepare(
        "SELECT * FROM imports WHERE state='queued' ORDER BY rowid LIMIT 1",
      )
      .get() as Upload | undefined;
    if (!r) return false;
    db.prepare("UPDATE imports SET state='running' WHERE id=?").run(r.id);
    changed(r.project);
    try {
      const candidate=store.links(r.project)[r.id];
      if(candidate && (await inspectLink(candidate,signal)).status!=="online")throw Error("Исходник offline или изменился до импорта");
      const file=candidate?await safePath(candidate.root,candidate.relative):original(r.id);
      const m: Media = {
        ...(await probe(file, r.name, signal)),
        id: r.id,
      };
      await prepareMedia(file, m, assetDir(r.id), signal);
      if(candidate && (await inspectLink(candidate,signal)).status!=="online")throw Error("Содержимое исходника изменилось во время импорта");
      const identity=candidate??await fingerprint(await fs.realpath(assetDir(r.id)),"original",signal,r.name);
      signal.throwIfAborted();
      db.transaction(() => {
        store.setLink(r.project,r.id,identity);
        store.addMedia(r.project, m);
        db.prepare("UPDATE imports SET state='done' WHERE id=?").run(r.id);
      })();
    } catch (e) {
      if (signal.aborted) return false;
      db.prepare("UPDATE imports SET state='failed',error=? WHERE id=?").run(
        message(e),
        r.id,
      );
      await fs.rm(assetDir(r.id), { recursive: true, force: true });
    }
    changed(r.project);
    return true;
  }
  const deliverySchema=(s:string)=>deliverySpec.parse(JSON.parse(s));
  db.exec("CREATE TABLE IF NOT EXISTS delivery_items(job TEXT PRIMARY KEY, spec TEXT, qc TEXT)");
  db.exec("CREATE TABLE IF NOT EXISTS delivery_captions(job TEXT PRIMARY KEY, files TEXT NOT NULL)");
  const controllers=new Map<string,AbortController>();
  function enqueue(p:Project,format:Job["format"],spec?:DeliverySpec) {
    const job=randomUUID();
    db.prepare("INSERT INTO jobs VALUES(?,?,?,?,'queued',0,NULL,?)").run(job,p.id,p.revision,format,store.encodeSnapshot({...p,jobs:[]}));
    if(spec)db.prepare("INSERT INTO delivery_items(job,spec) VALUES(?,?)").run(job,JSON.stringify(spec));
    return {id:job,revision:p.revision,format};
  }
  function queue(id:string,revision:number,format:Job["format"]) {
    const p=store.get(id);
    if(p.revision!==revision)throw new Conflict();
    if(!endFrame(p.timeline))throw Error("Таймлайн пуст");
    const job=enqueue(p,exportFormat.parse(format));changed(id);return job;
  }
  function jobInfo(project:string,id:string){
    const row=db.prepare("SELECT j.*,d.spec,d.qc FROM jobs j LEFT JOIN delivery_items d ON d.job=j.id WHERE j.project=? AND j.id=?").get(project,id) as (Job & {snapshot:string|null;spec:string|null;qc:string|null})|undefined;
    if(!row)throw Error("Задание отсутствует в очереди проекта");
    return row;
  }
  function captionFiles(job:string){
    const r=db.prepare("SELECT files FROM delivery_captions WHERE job=?").get(job) as {files:string}|undefined;
    return r?JSON.parse(r.files) as import("./subtitle-delivery.ts").CaptionFile[]:[];
  }
  function caption(project:string,job:string,track:string){
    if(jobInfo(project,job).status!=="done")throw Error("Экспорт ещё не готов");
    const f=captionFiles(job).find(c=>c.track===track);if(!f)throw Error("Файл субтитров отсутствует в задании");
    return {file:f.path,mime:f.mime,download:f.filename};
  }
  const qcWork=new Map<string,Promise<Awaited<ReturnType<typeof fullQC>>>>();
  async function deliver(id:string,input:unknown,signal:AbortSignal) {
    const cmd=deliveryCommand.parse(input);
    if(cmd.action==="preflight"||cmd.action==="queue"){
      const p=store.get(id);
      if(cmd.action==="queue"&&p.revision!==cmd.revision)throw new Conflict();
      const paths=await sources(p,signal);
      const checked=await Promise.all(cmd.items.map(s=>preflight(p,s,paths,path.dirname(db.name))));
      const batchEstimatedBytes=checked.reduce((sum,c)=>sum+c.estimatedBytes,0),batchFits=batchEstimatedBytes<=checked[0].availableBytes;
      if(cmd.action==="preflight")return {revision:p.revision,items:checked,batchEstimatedBytes,batchFits};
      if(!batchFits)throw Error("Недостаточно места для пакета сдачи");
      if(checked.some(c=>!c.ok))throw Error("Экспорт не прошёл проверку носителей или свободного места: "+JSON.stringify(checked.filter(c=>!c.ok)));
      const jobs=db.transaction(()=>{
        if(store.status(id).revision!==cmd.revision)throw new Conflict();
        return cmd.items.map(s=>enqueue(p,planDeliver(p,s).format,s));
      })();
      changed(id);return {jobs};
    }
    if(cmd.action==="wait"){
      const deadline=Date.now()+cmd.seconds*1000;
      for(;;){
        const jobs=cmd.jobs.map(job=>{const {id:jobId,status,progress,error,revision}=jobInfo(id,job);return {id:jobId,status,progress,error,revision};});
        const finished=jobs.every(j=>!["running","queued"].includes(j.status));
        if(finished||Date.now()>=deadline)return {finished,jobs};
        await pause(Math.min(400,Math.max(1,deadline-Date.now())),undefined,{signal});
      }
    }
    if(cmd.action==="deleted")return {jobs:db.prepare("SELECT j.id,j.revision,j.format,j.status FROM jobs j JOIN dismissed_exports x ON x.job=j.id WHERE j.project=? ORDER BY j.rowid DESC").all(id)};
    if(cmd.action==="delete" || cmd.action==="restore"){
      if(store.status(id).revision!==cmd.revision)throw new Conflict();
      const r=jobInfo(id,cmd.job);
      if(["running","queued"].includes(r.status))throw Error("Сначала отмените выполняющийся экспорт");
      if(cmd.action==="delete")db.prepare("INSERT OR IGNORE INTO dismissed_exports VALUES(?,?)").run(r.id,id);
      else db.prepare("DELETE FROM dismissed_exports WHERE project=? AND job=?").run(id,r.id);
      changed(id);return {job:r.id,deleted:cmd.action==="delete",revision:cmd.revision};
    }
    const r=jobInfo(id,cmd.job);
    if(cmd.action==="cancel"){
      const n=db.prepare("UPDATE jobs SET status='cancelled' WHERE project=? AND id=? AND status IN ('queued','running')").run(id,r.id).changes;
      if(!n)throw Error("Это задание уже завершено");
      controllers.get(r.id)?.abort();changed(id);return {id:r.id,status:"cancelled"};
    }
    if(cmd.action==="retry"){
      if(r.status==="running"||r.status==="queued")throw Error("Задание ещё выполняется");
      const p=r.snapshot?store.decodeSnapshot(r.snapshot):store.get(id);
      if(p.revision!==r.revision)throw Error("У этого старого задания не сохранился снимок");
      const copy=db.transaction(()=>enqueue(p,r.format,r.spec?deliverySchema(r.spec):undefined))();changed(id);return copy;
    }
    if(cmd.action==="qc" && !r.qc){
      if(r.status!=="done")throw Error("Готовый файл пока отсутствует");
      let work=qcWork.get(r.id);
      if(!work){
        work=fullQC(output(r.id,r.format),workerSignal??signal).then(qc=>{
          db.prepare("INSERT INTO delivery_items(job,qc) VALUES(?,?) ON CONFLICT(job) DO UPDATE SET qc=excluded.qc").run(r.id,JSON.stringify(qc));return qc;
        }).finally(()=>qcWork.delete(r.id));qcWork.set(r.id,work);
      }
      return await work;
    }
    if(cmd.action==="qc")return JSON.parse(r.qc!);
    const {snapshot,spec,qc,...job}=r;
    return {...job,sidecars:captionFiles(r.id),spec:spec?deliverySchema(spec):null,qc:qc?JSON.parse(qc):null,output:r.status==="done"?output(r.id,r.format):null};
  }
  async function renderOne(worker:AbortSignal){
    const next=db.prepare("SELECT id,project FROM jobs WHERE status='queued' ORDER BY rowid LIMIT 1").get() as {id:string;project:string}|undefined;
    if(!next)return false;
    const r=jobInfo(next.project,next.id),controller=new AbortController(),signal=AbortSignal.any([worker,controller.signal]);
    controllers.set(r.id,controller);
    db.prepare("UPDATE jobs SET status='running', progress=0 WHERE id=?").run(r.id);changed(next.project);
    const target=output(r.id,r.format);
    try{
      await fs.mkdir(path.dirname(target),{recursive:true});
      const project=store.decodeSnapshot(r.snapshot!),paths=await sources(project,signal);
      let last=-1;
      const progress=(value:number)=>{
        const pc=Math.min(99,Math.max(0,Math.floor(value*100)));
        if(pc!==last&&!signal.aborted){last=pc;db.prepare("UPDATE jobs SET progress=? WHERE id=?").run(pc/100,r.id);changed(next.project);}
      };
      if(r.spec){
        const sidecars=await renderDelivery(project,deliverySchema(r.spec),paths,target,signal,progress);
        if(sidecars.length)db.prepare("INSERT OR REPLACE INTO delivery_captions VALUES(?,?)").run(r.id,JSON.stringify(sidecars));
      }
      else await exportTimeline(project,paths,target,r.format,progress,signal);
      signal.throwIfAborted();
      db.prepare("UPDATE jobs SET status='done',progress=1 WHERE id=? AND status='running'").run(r.id);
    }catch(e){
      await fs.rm(target,{force:true}).catch(()=>{});
      if(!signal.aborted)db.prepare("UPDATE jobs SET status='failed',error=? WHERE id=? AND status='running'").run(message(e),r.id);
    }finally{controllers.delete(r.id);changed(next.project);}
    return true;
  }
  const recover = async (
    signal: AbortSignal,
    work: (signal: AbortSignal) => Promise<boolean>,
  ) => {
    while (!signal.aborted) {
      if (!(await work(signal)))
        await pause(850, undefined, { signal }).catch(() => {});
    }
  };
  let workerSignal: AbortSignal | undefined;
  bb.background.service("media-worker", {
    async start(signal) {
      workerSignal = signal;
      db.prepare(
        "UPDATE jobs SET status='queued' WHERE status='running'",
      ).run();
      db.prepare(
        "UPDATE imports SET state='queued' WHERE state='running'",
      ).run();
      const abandoned = db
        .prepare("SELECT id FROM imports WHERE state='cancelled' OR (state='uploading' AND updated<?)")
        .all(Date.now() - 86400000 * 2) as { id: string }[];
      for (const { id } of abandoned) {
        await fs.rm(assetDir(id), { force: true, recursive: true });
        db.prepare("DELETE FROM imports WHERE id=?").run(id);
      }
      await Promise.all([
        recover(signal, importOne),
        recover(signal, renderOne),
      ]);
    },
  });
  function asset(project: string, id: string): Media {
    const row = db
      .prepare(
        "SELECT m.data FROM media m JOIN pool p ON p.media=m.id WHERE p.project=? AND m.id=?",
      )
      .get(project, id) as { data: string } | undefined;
    if (!row) throw Error("Медиафайл не найден");
    return JSON.parse(row.data) as Media;
  }
  function locate(project: string, id: string, type: string, known?: Media) {
    if (type === "export") {
      const job = db
        .prepare(
          "SELECT format,revision FROM jobs WHERE project=? AND id=? AND status='done'",
        )
        .get(project, id) as Pick<Job, "format" | "revision"> | undefined;
      if (!job) throw Error("Экспорт ещё не готов");
      return {
        file: output(id, job.format),
        mime: { mp4: "video/mp4", mov: "video/quicktime", wav: "audio/wav" }[
          job.format
        ],
        download:
          store.get(project).timeline.name +
          "-r" +
          job.revision +
          "." +
          job.format,
      };
    }
    const m = known ?? asset(project, id);
    if (type === "thumb")
      return { file: path.join(assetDir(id), "thumb.jpg"), mime: "image/jpeg" };
    if (type !== "preview") throw Error("Неизвестный тип файла");
    const image = m.kind === "image";
    return {
      file: path.join(
        assetDir(id),
        image ? "preview.png" : m.alpha ? "preview.webm" : "preview.mp4",
      ),
      mime: image
        ? "image/png"
        : m.alpha
          ? "video/webm"
          : m.kind === "audio"
            ? "audio/mp4"
            : "video/mp4",
    };
  }
  const proxyPending=new Map<string,Promise<void>>();
  async function regenerate(project:string,id:string,quality:"low"|"standard"|"high"|"full",signal?:AbortSignal){
    const m=asset(project,id),dir=quality==="standard"?assetDir(id):path.join(assetDir(id),quality);
    const key=id+"/"+quality,old=proxyPending.get(key);
    if(old){await old;return;}
    const task=(async()=>{
      const file=(await sources(project,signal))(id);
      await prepareMedia(file,m,dir,signal,quality==="low"?480:quality==="high"?1920:quality==="full"?Math.max(m.width,m.height,960):960);
    })().finally(()=>proxyPending.delete(key));
    proxyPending.set(key,task);await task;
  }
  // Rebuild legacy visual proxies from originals once. Parallel HTTP ranges share a
  // single job; scrub requests across many assets cannot launch unbounded encoders.
  const upgrades = new Map<string, Promise<void>>();
  const oldMetadata=new Set<string>();
  function upgradeClock(project:string,m:Media){
    if(oldMetadata.has(m.id) || m.kind==="image" || (m.kind==="audio"?m.audioSampleRate:m.sourceTimebase))return;
    oldMetadata.add(m.id);
    queueTail=queueTail.then(async()=>{
      const file=(await sources(project,workerSignal))(m.id),info=await probe(file,m.name,workerSignal);
      const latest=asset(project,m.id);
      db.prepare("UPDATE media SET data=? WHERE id=?").run(JSON.stringify({...latest,...info}),m.id);
      changed(project);
    }).catch(()=>{oldMetadata.delete(m.id)});
  }
  let queueTail = Promise.resolve();
  async function playback(project: string, id: string, type: string) {
    if(["original","low","high"].includes(type)){
      const m=asset(project,id);
      if(type==="original"){
        const file=(await sources(project,workerSignal))(id),extension=path.extname(m.name).toLowerCase();
        const native:Record<string,string>={".mp4":"video/mp4",".m4v":"video/mp4",".mov":"video/quicktime",".webm":"video/webm",".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".wav":"audio/wav",".mp3":"audio/mpeg",".m4a":"audio/mp4"};
        if(native[extension] && (m.kind!=="video"||["h264","vp8","vp9","av1"].includes(m.codec??"")))return {file,mime:native[extension]};
      }
      const q=type==="original"?"full":type as "low"|"high";
      const target=locate(project,id,"preview",m),file=path.join(assetDir(id),q,path.basename(target.file));
      try{await fs.access(file);}catch{await regenerate(project,id,q,workerSignal);}
      return {...target,file};
    }
    if (type !== "preview" && type !== "thumb")
      return locate(project, id, type);
    const m = asset(project, id),
      target = locate(project, id, type, m);
    if (m.kind === "audio"){try{await fs.access(target.file);}catch{await regenerate(project,id,"standard",workerSignal);}return target;}
    const marker = path.join(assetDir(id), "." + proxyColorVersion);
    try {
      await Promise.all([fs.access(marker),fs.access(target.file)]);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      let job = upgrades.get(id);
      if (!job) {
        job = queueTail
          .then(async () => {
            const signal = workerSignal;
            signal?.throwIfAborted();
            const source=(await sources(project,signal))(id);
            const data = {
              ...m,
              ...(await probe(source, m.name, signal)),
            };
            await prepareMedia(source, data, assetDir(id), signal);
            db.prepare("UPDATE media SET data=? WHERE id=?").run(
              JSON.stringify(data),
              id,
            );
          })
          .finally(() => upgrades.delete(id));
        upgrades.set(id, job);
        queueTail = job.catch(() => {});
      }
      await job;
    }
    return target;
  }
  return {
    playback,
    regenerate,
    consumeUpload,
    stageGraphic,
    begin,
    abortUpload,
    append,
    finish,
    imports,
    importLocal,
    importLinked,
    sources,
    queue,
    deliver,
    caption,
    locate,
    original,
  };
}
export function message(e: unknown) {
  return (
    e instanceof z.ZodError
      ? e.issues.map((i) => i.path.join(".") + " " + i.message).join(", ")
      : e instanceof Error
        ? e.message
        : String(e)
  ).slice(0, 1200);
}
export async function streamFile(
  target: { file: string; mime: string; download?: string },
  range: string | undefined,
) {
  const { size } = await fs.stat(target.file);
  const headers = new Headers({
    "content-type": target.mime,
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=86400",
    "x-content-type-options": "nosniff",
  });
  if (target.download)
    headers.set(
      "content-disposition",
      "attachment; filename*=UTF-8''" +
        encodeURIComponent(target.download.replace(/[\r\n]/g, " ")),
    );
  let start = 0,
    end = size - 1;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m || (!m[1] && !m[2]))
      return new Response(null, {
        status: 416,
        headers: { "content-range": "bytes */" + size },
      });
    start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end || start >= size)
      return new Response(null, {
        status: 416,
        headers: { "content-range": "bytes */" + size },
      });
    headers.set("content-range", `bytes ${start}-${end}/${size}`);
  }
  headers.set("content-length", String(end - start + 1));
  return new Response(
    Readable.toWeb(
      createReadStream(target.file, { start, end }),
    ) as ReadableStream,
    { status: range ? 206 : 200, headers },
  );
}
