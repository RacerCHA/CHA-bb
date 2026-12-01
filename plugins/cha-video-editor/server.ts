import {configureMotionRuntime} from "./motion-runtime.ts";
import {productionJobs,productionJobsMigration} from "./production-jobs.ts";
import {hostService} from "./studio-host.ts";
import {productionService,productionMigration} from "./production-service.ts";
import {motionService} from "./motion-service.ts";
import {creativeLibraryService,creativeMigration} from "./creative-library-service.ts";
import {createInteractiveService} from "./design-game-service.ts";
import {setCompositorRoot,compFrameInput,compPng,opticalTrack} from "./composition-service.ts";
import {trackInput} from "./composition.ts";
import {displayChunks} from "./managed-preview.ts";
import {captureLook} from "./look-service.ts";
import {serializeSubtitles,subtitleTracks} from "./subtitles.ts";
import {mixerCache} from "./mixer-service.ts";
import {measureMix} from "./mixer-render.ts";
import {busName} from "./mixer.ts";
import {shuttleAudio,shuttleInput} from "./shuttle-service.ts";
import { derivedPreviews } from "./derived-preview.ts";
import { dirname as dbDirectory, join as dbPath } from "node:path";
import { workMigration,workbenchService } from "./workbench-service.ts";
import { conformService } from "./conform.ts";
import { poolService } from "./pool-service.ts";
import { poolMigration,poolRootMigration } from "./pool-storage.ts";
import { setTitleRoot, titleFont } from "./title-raster.ts";
import { writeReference, referenceInput } from "./scope-service.ts";
import { lutMigration, scopeContentMigration } from "./lut-storage.ts";
import { measureInput, measureProject } from "./finishing-service.ts";
import {
  editorialService,
  editorialMigrations,
  correlationInput,
  transcriptInput,
} from "./editorial-service.ts";
import {
  interchangeService,
  interchangeInput,
  interchangeMigration,
} from "./interchange.ts";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Context } from "hono";
import { z } from "zod";
import { projectStore, migrations, Conflict } from "./store.ts";
import {
  mediaService,
  mediaMigrations,
  exportFormat,
  chunkSize,
  message,
  streamFile,
} from "./media-service.ts";
import { registerEditorTools } from "./agents.ts";
import { reviewService, speechMigrations, speechInput } from "./review.ts";
const id = z.uuid(),
  revision = z.number().int().positive();
const focusSchema = z.strictObject({
  effect: z.string().max(96).nullable().optional(),
  frame: z.number().int().min(0).max(5184000),
  clip: z.string().max(96).nullable(),
  media: z.string().max(96).nullable(),
  track: z.string().max(96).nullable(),
  transition: z.string().max(96).nullable().optional(),
});
export default function videoEditor(bb: BbPluginApi) {
  const resolvedRoot=async () => {
    const meta = await bb.sdk.plugins.getSource({ pluginId: bb.pluginId });
    return typeof meta.resolved === "string" &&
      meta.resolved.startsWith("path:")
      ? meta.resolved.slice(5)
      : undefined;
  };setTitleRoot(resolvedRoot);setCompositorRoot(resolvedRoot);
  const db = bb.storage.database();
  configureMotionRuntime(db.name);
  bb.storage.migrate(db, [
    ...migrations,
    ...mediaMigrations,
    ...speechMigrations,
    "CREATE TABLE focus(project TEXT PRIMARY KEY,data TEXT NOT NULL)",
    "CREATE TABLE variants(root TEXT NOT NULL,id TEXT PRIMARY KEY,title TEXT NOT NULL)",
    interchangeMigration,
    ...editorialMigrations,
    lutMigration,
    scopeContentMigration,
    poolMigration,
    workMigration,
    poolRootMigration,productionMigration,creativeMigration,productionJobsMigration,
  ]);
  const store = projectStore(db);
  const changed = (id: string) => bb.realtime.publish("project", { id });
  const media = mediaService(bb, db, store, changed),
    review = reviewService(bb, db, media);
  const pool=poolService(bb,db,store,media,changed);
  const exchange = interchangeService(bb, db, store, media);
  const workbench=workbenchService(bb,db,store,media,changed);
  const conform=conformService(store,media,exchange,changed,db);
  const life = new AbortController();
  bb.onDispose(() => life.abort());
  const editorial = editorialService(bb, db, store, media, life.signal);
  function route(
    method: "GET" | "POST",
    url: string,
    fn: (c: Context) => Response | Promise<Response>,
  ) {
    bb.http.route(method, url, async (c) => {
      try {
        return await fn(c as Context);
      } catch (e) {
        return c.json({ error: message(e) }, e instanceof Conflict ? 409 : 400);
      }
    });
  }
  const creative=creativeLibraryService(bb,db,store,media,changed);
  const studio=createInteractiveService(store,media,resolvedRoot,dbPath(dbDirectory(db.name),"library"),changed);
  const production=productionService(db,store,media,editorial,changed),motion=motionService(store,media,changed);
  const packages=productionJobs(bb,db,store,media,changed);
  route("POST","/production-job",async c=>{const a=z.strictObject({id,request:z.unknown()}).parse(await c.req.json());return c.json(packages.run(a.id,a.request));});
  const host=hostService(bb,db,store,changed,media);
  route("POST","/studio-host",async c=>{const a=z.strictObject({id,request:z.unknown()}).parse(await c.req.json());return c.json(await host.run(a.id,a.request));});
  bb.onDispose(()=>studio.dispose());
  const signalFor=(c:Context)=>AbortSignal.any([life.signal,c.req.raw.signal]);
  for(const [endpoint,service] of [["/production",production],["/creative",creative],["/studio-interactive",studio],["/motion-source",motion]] as const){
    route("POST",endpoint,async c=>{const a=z.strictObject({id,request:z.unknown()}).parse(await c.req.json());return c.json(service===studio?await studio.run(a.id,a.request,signalFor(c),"Монтажёр"):await service.run(a.id,a.request,signalFor(c)));});
  }
  route("GET","/motion-frame",async c=>c.json(await motion.run(id.parse(c.req.query("project")),{action:"frame",clip:c.req.query("clip"),sequence:c.req.query("sequence"),revision:Number(c.req.query("revision")),frame:Number(c.req.query("frame"))},signalFor(c))));
  route("GET","/production-file",async c=>streamFile(production.file(id.parse(c.req.query("project")),id.parse(c.req.query("id"))),c.req.header("range")));
  route("GET","/creative-file",async c=>streamFile(await creative.file(id.parse(c.req.query("project")),z.string().min(1).max(220).parse(c.req.query("id")),z.string().min(1).max(700).parse(c.req.query("slot"))),c.req.header("range")));
  route("GET","/studio-output",async c=>streamFile(await studio.artifact(id.parse(c.req.query("project")),z.string().min(1).max(120).parse(c.req.query("id"))),c.req.header("range")));
  route("GET","/studio-play",async c=>studio.published(id.parse(c.req.query("project")),z.string().min(1).max(96).parse(c.req.query("object"))));
  const displayChunk=displayChunks(dbPath(dbDirectory(db.name),"library","color-preview"),media.sources,life.signal);
  route("GET","/color-preview",async c=>{
    const p=store.get(id.parse(c.req.query("project")));
    if(p.revision!==Number(c.req.query("revision")) || (p.timeline.sequences?.active??"main")!==c.req.query("sequence"))throw new Conflict();
    return streamFile({file:await displayChunk(p,z.coerce.number().int().nonnegative().parse(c.req.query("start"))),mime:"video/mp4"},c.req.header("range"));
  });
  const mixedFile=mixerCache(dbPath(dbDirectory(db.name),"library","mixes"),media.sources,life.signal);
  route("GET","/mix-preview",async c=>{
    const p=store.get(id.parse(c.req.query("project")));
    if(p.revision!==Number(c.req.query("revision")) || (p.timeline.sequences?.active??"main")!==c.req.query("sequence"))throw new Conflict();
    return streamFile({file:await mixedFile(p),mime:"audio/wav"},c.req.header("range"));
  });
  route("POST","/mix-levels",async c=>{
    const a=z.object({id,bus:busName}).parse(await c.req.json()),p=store.get(a.id);
    return c.json({revision:p.revision,bus:a.bus,...await measureMix(await mixedFile(p,a.bus),c.req.raw.signal)});
  });
  const derivedFile=derivedPreviews(dbPath(dbDirectory(db.name),"library","derived"),media.sources,life.signal);
  route("GET","/derived",async c=>{
    const p=store.get(id.parse(c.req.query("project"))),seq=z.string().max(96).parse(c.req.query("sequence"));
    const file=await derivedFile(p,seq,z.string().max(96).parse(c.req.query("clip")),z.coerce.number().int().positive().parse(c.req.query("revision")));
    return streamFile({file,mime:file.endsWith(".webm")?"video/webm":"video/mp4"},c.req.header("Range"));
  });
  route("POST","/composition-frame",async c=>{const a=compFrameInput.parse(await c.req.json()),p=store.get(a.id);if(a.revision!==p.revision)throw new Conflict();const signal=AbortSignal.any([life.signal,c.req.raw.signal]);const png=await compPng(p,await media.sources(p,signal),a.graph,a.frame,signal);return new Response(new Uint8Array(png),{headers:{"Content-Type":"image/png","Cache-Control":"no-store"}});});
  route("POST","/motion-track",async c=>{const a=z.strictObject({id,revision,request:trackInput}).parse(await c.req.json()),p=store.get(a.id);if(a.revision!==p.revision)throw new Conflict();const signal=AbortSignal.any([life.signal,c.req.raw.signal]);const tr=await opticalTrack(p,await media.sources(p,signal),a.request,signal);const saved=store.edit(p.id,a.revision,"Трекинг движения",[{op:"motionTrack",track:tr}]);changed(p.id);return c.json({revision:saved.revision,track:tr.id,keys:tr.keys.length,low:tr.keys.filter(k=>k.confidence<.45).length});});
  route("POST","/workbench",async c=>{const a=z.strictObject({id,request:z.unknown()}).parse(await c.req.json());return c.json(await workbench.run(a.id,a.request,AbortSignal.any([life.signal,c.req.raw.signal])));});
  route("GET","/work-file",async c=>streamFile(await workbench.locate(id.parse(c.req.query("project")),id.parse(c.req.query("id")),z.enum(["archive","cache"]).parse(c.req.query("kind"))),c.req.header("Range")));
  route("POST","/backup-upload",async c=>{const a=z.strictObject({id,upload:id,revision:z.number().int(),name:z.string().trim().min(1).max(160)}).parse(await c.req.json());return c.json(await media.consumeUpload(a.id,a.upload,f=>workbench.importBackup(a.id,a.revision,f,a.name,AbortSignal.any([life.signal,c.req.raw.signal]))));});
  route("POST","/conform",async c=>{const a=z.strictObject({id,request:z.unknown()}).parse(await c.req.json());return c.json(await conform.run(a.id,a.request,AbortSignal.any([life.signal,c.req.raw.signal])));});
  route("POST","/pool",async c=>{const a=z.strictObject({id,request:z.unknown()}).parse(await c.req.json());return c.json(await pool.run(a.id,a.request,AbortSignal.any([life.signal,c.req.raw.signal])));});
  route("POST", "/title-font", async (c) =>
    c.json(await titleFont(await c.req.json())),
  );
  route("GET", "/projects", (c) =>
    c.json(store.list(c.req.query("archive") === "1")),
  );
  route("POST", "/projects", async (c) =>
    c.json(store.create(await c.req.json())),
  );
  route("GET", "/project", (c) => {
    const project = id.parse(c.req.query("id"));
    const known = c.req.query("knownRevision");
    const status = known ? store.status(project) : null;
    const p =
      status && Number(known) === status.revision ? status : store.get(project);
    return c.json({
      ...p,
      ...("timeline" in p ? workbench.display(p as import("./model.ts").Project) : {playbackCache:workbench.readyCache(p.id)}),
      imports: media.imports(p.id),
      interchanges: exchange.list(p.id),
      variants: store.variants(p.id),
    });
  });
  route("POST","/shuttle-audio",async c=>{
    const a=shuttleInput.parse(await c.req.json()),p=store.get(a.id),signal=AbortSignal.any([life.signal,c.req.raw.signal]);
    const bytes=await shuttleAudio(p,await media.sources(p,signal),a,signal);
    return new Response(new Uint8Array(bytes),{headers:{"Content-Type":"application/octet-stream","Cache-Control":"no-store"}});
  });
  route("POST", "/measure", async (c) => {
    const { id: project, ...a } = measureInput
      .extend({ id })
      .parse(await c.req.json());
    return c.json(
      await measureProject(
        store.get(project),
        await media.sources(project,c.req.raw.signal),
        a,
        AbortSignal.any([life.signal, c.req.raw.signal]),
      ),
    );
  });
  route("POST", "/scope/reference", async (c) => {
    const { id: project, ...a } = referenceInput
      .extend({ id })
      .parse(await c.req.json());
    const result = await writeReference(
      store,
      project,
      await media.sources(project,c.req.raw.signal),
      a,
      AbortSignal.any([life.signal, c.req.raw.signal]),
    );
    changed(project);
    return c.json(result);
  });
  route("POST", "/transcript", async (c) => {
    const { id: project, ...a } = transcriptInput
      .extend({ id })
      .parse(await c.req.json());
    return c.json(await editorial.transcript(project, a));
  });
  route("POST", "/multicam/sync", async (c) => {
    const { id: project, ...a } = correlationInput
      .extend({ id })
      .parse(await c.req.json());
    return c.json(await editorial.correlate(project, a));
  });
  route("GET","/subtitle-file",c=>{
    const q=z.object({id,track:z.string(),format:z.enum(["srt","vtt"]),clock:z.enum(["relative","timecode"]).default("relative")}).parse(c.req.query()),p=store.get(q.id),tr=subtitleTracks(p.timeline).find(tr=>tr.id===q.track);
    if(!tr)throw Error("Языковая дорожка отсутствует");
    const text=serializeSubtitles(p.timeline,tr.id,q.format,q.clock);
    return new Response(text,{headers:{"content-type":q.format==="srt"?"application/x-subrip; charset=utf-8":"text/vtt; charset=utf-8","content-disposition":"attachment; filename*=UTF-8''"+encodeURIComponent(p.timeline.name+"."+tr.subtitle.language+"."+q.format),"cache-control":"no-store"}});
  });
  route("POST", "/interchange", async (c) => {
    const a = interchangeInput.extend({ id }).parse(await c.req.json());
    const result = await exchange.write(a.id, a, life.signal);
    changed(a.id);
    return c.json(result);
  });
  route("GET", "/interchange-file", async (c) => {
    const project = id.parse(c.req.query("project")), transfer = id.parse(c.req.query("id"));
    const result = c.req.query("bundle") === "1"
      ? await exchange.archive(project, transfer, life.signal)
      : exchange.file(project, transfer, c.req.query("report") === "1");
    return streamFile(result, c.req.header("range"));
  });
  route("POST", "/duplicate", async (c) =>
    c.json(store.create(null, id.parse((await c.req.json()).id))),
  );
  route("POST", "/archive", async (c) => {
    const a = z.object({ id, value: z.boolean(),revision:revision.optional() }).parse(await c.req.json());
    store.archive(a.id, a.value,a.revision);changed(a.id);
    return c.json({ ok: true });
  });
  route("POST", "/edit", async (c) => {
    const a = z
      .object({ id, revision, operations: z.unknown() })
      .parse(await c.req.json());
    const next = store.edit(a.id, a.revision, "Ручной монтаж", a.operations);
    changed(a.id);
    return c.json({ revision: next.revision });
  });
  route("POST", "/history", async (c) => {
    const a = z
      .object({ id, revision, mode: z.enum(["undo", "redo"]) })
      .parse(await c.req.json());
    const next = store.edit(
      a.id,
      a.revision,
      a.mode === "undo" ? "Отмена правки" : "Повтор правки",
      null,
      a.mode,
    );
    changed(a.id);
    return c.json({ revision: next.revision });
  });
  route("POST", "/focus", async (c) => {
    const a = z.object({ id, focus: focusSchema }).parse(await c.req.json());
    if (!db.prepare("SELECT 1 FROM projects WHERE id=?").get(a.id))
      throw Error("Проект не найден");
    db.prepare("INSERT OR REPLACE INTO focus VALUES(?,?)").run(
      a.id,
      JSON.stringify(a.focus),
    );
    return c.json({ ok: true });
  });
  route("POST", "/upload", async (c) =>
    c.json(
      await media.begin(id.parse(c.req.query("project")), await c.req.json()),
    ),
  );
  route("POST", "/chunk", async (c) => {
    const bytes = Number(c.req.header("content-length"));
    const maxEncoded = 4 * Math.ceil(chunkSize / 3);
    if (bytes > maxEncoded + 128) throw Error("Слишком большой блок файла");
    const { data } = z
      .object({
        data: z
          .string()
          .min(4)
          .max(maxEncoded)
          .regex(/^[A-Za-z0-9+/]+={0,2}$/),
      })
      .parse(await c.req.json());
    await media.append(
      id.parse(c.req.query("id")),
      Number(c.req.query("offset")),
      Buffer.from(data, "base64"),
    );
    return c.json({ ok: true });
  });
  route("POST","/abort-upload",async c=>{const a=z.strictObject({project:id,upload:id}).parse(await c.req.json());return c.json(await media.abortUpload(a.project,a.upload));});
  route("POST", "/finish", async (c) =>
    c.json(await media.finish(id.parse((await c.req.json()).id))),
  );
  route("GET","/delivery-caption",c=>streamFile(media.caption(id.parse(c.req.query("project")),id.parse(c.req.query("job")),z.string().max(96).parse(c.req.query("track"))),c.req.header("range")));
  route("POST","/look-still",async c=>{const a=z.strictObject({project:id,request:z.unknown()}).parse(await c.req.json()),signal=AbortSignal.any([life.signal,c.req.raw.signal]);const v=await captureLook(store,a.project,a.request,await media.sources(a.project,signal),signal);changed(a.project);return c.json(v);});
  route("POST","/deliver",async c=>{const a=z.strictObject({id,request:z.unknown()}).parse(await c.req.json());return c.json(await media.deliver(a.id,a.request,AbortSignal.any([life.signal,c.req.raw.signal])));});
  route("POST", "/export", async (c) => {
    const a = z
      .object({ id, revision, format: exportFormat })
      .parse(await c.req.json());
    return c.json(media.queue(a.id, a.revision, a.format));
  });
  route("GET", "/file", async (c) =>
    streamFile(
      await media.playback(
        id.parse(c.req.query("project")),
        id.parse(c.req.query("id")),
        c.req.query("type") ?? "",
      ),
      c.req.header("range"),
    ),
  );
  route("POST", "/speech", async (c) => {
    const a = speechInput.extend({ id }).parse(await c.req.json());
    const { id: project, ...params } = a;
    return c.json(
      await review.speech(
        project,
        params,
        AbortSignal.any([life.signal, c.req.raw.signal]),
      ),
    );
  });
  route("POST", "/qc", async (c) => {
    const a = z
      .object({ id, job: id, start: z.number().min(0).max(86400).default(0) })
      .parse(await c.req.json());
    return c.json(
      await review.qc(
        a.id,
        a.job,
        a.start,
        AbortSignal.any([life.signal, c.req.raw.signal]),
      ),
    );
  });
  route("GET", "/hosts", async (c) =>
    c.json(
      (await bb.sdk.projects.list()).map((p) => ({
        id: p.id,
        name: p.name,
        kind: p.kind,
      })),
    ),
  );
  bb.events.on("thread.deleted", ({ thread }) => {
    const row = db
      .prepare("SELECT id FROM projects WHERE thread=?")
      .get(thread.id) as { id: string } | undefined;
    if (row) {
      db.prepare("UPDATE projects SET thread=NULL WHERE id=?").run(row.id);
      changed(row.id);
    }
  });
  const pending = new Map<string, Promise<string>>();
  route("POST", "/chat/continue", async c=>{
    const a=z.strictObject({id,revision:z.number().int().positive(),prompt:z.string().trim().min(1).max(24000)}).parse(await c.req.json());
    const p=store.get(a.id);if(p.revision!==a.revision)throw new Conflict();
    if(!p.thread)throw Error("У проекта нет треда");
    const result=await bb.sdk.threads.send({threadId:p.thread,input:[{type:"text",text:a.prompt,mentions:[]}],mode:"queue-if-active"});
    return c.json({thread:p.thread,result});
  });
  route("POST", "/chat", async (c) => {
    const a = z
      .object({
        id,
        bbProject: z.string().min(1),
        prompt: z.string().trim().min(1).max(24000),
      })
      .parse(await c.req.json());
    const p = store.get(a.id);
    if (p.thread) return c.json({ thread: p.thread });
    if (pending.has(p.id)) throw Error("Для этого проекта уже создаётся тред");
    const task = (async () => {
      const th = await bb.sdk.threads.spawn({
        projectId: a.bbProject,
        environment: { type: "project-default" },
        title: p.timeline.name + " · CHA-ve",
        prompt: a.prompt,
        pluginMetadata: { editProject: p.id },
      });
      store.bindThread(p.id, th.id);
      changed(p.id);
      return th.id;
    })();
    pending.set(p.id, task);
    try {
      return c.json({ thread: await task });
    } finally {
      pending.delete(p.id);
    }
  });
  registerEditorTools(
    workbench,conform,pool,bb,
    store,
    media,
    review,
    exchange,
    editorial,
    changed,
    (project) => {
      const row = db
        .prepare("SELECT data FROM focus WHERE project=?")
        .get(project) as { data: string } | undefined;
      return row ? JSON.parse(row.data) : null;
    },{production,motion,creative,studio,host,packages},
  );
}
