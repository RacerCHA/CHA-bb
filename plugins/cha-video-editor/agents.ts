import {productionJobRequest,type productionJobs} from "./production-jobs.ts";
import {hostRequest,type hostService} from "./studio-host.ts";
import {motionRequest,type motionService} from "./motion-service.ts";
import {productionRequest} from "./production-model.ts";
import type {productionService} from "./production-service.ts";
import {creativeAction} from "./creative-library-model.ts";
import type {creativeLibraryService} from "./creative-library-service.ts";
import {studioRequest,type createInteractiveService} from "./design-game-service.ts";
import {opticalTrack} from "./composition-service.ts";
import {trackInput} from "./composition.ts";
import {captureLook} from "./look-service.ts";
import {captureInput} from "./look-model.ts";
import {subtitleTracks,cueRows,findSubtitleText,serializeSubtitles,subtitleIssues} from "./subtitles.ts";
import {tmpdir} from "node:os";
import {renderMix,measureMix} from "./mixer-render.ts";
import {busName,defaultBus,stems} from "./mixer.ts";
import {deliveryCommand} from "./delivery.ts";
import {matchFrame,projectUsages,sourcePatching} from "./sequence-edit.ts";
import {timebase,frameAtSample,frameSamples,parseTimecode,formatTimecode,sourceTimecode,rescale,audioHz,rateOf} from "./timebase.ts";
import { sequenceIndex, sequenceId } from "./sequences.ts";
import { workAction } from "./workbench-model.ts";
import type { workbenchService } from "./workbench-service.ts";
import { conformAction,type conformService } from "./conform.ts";
import { poolAction,type poolService } from "./pool-service.ts";
import { readInspector } from "./inspector-context.ts";
import { gradeOp } from "./grade-ops.ts";
import {
  referenceInput,
  writeReference,
  withoutPixels,
  compareReference,
} from "./scope-service.ts";
import { randomUUID } from "node:crypto";
import { measureInput, measureProject } from "./finishing-service.ts";
import { capabilities } from "./capabilities.ts";
import {
  editorialService,
  transcriptInput,
  correlationInput,
} from "./editorial-service.ts";
import { interchangeInput, type interchangeService } from "./interchange.ts";
import type { BbPluginApi, PluginAgentToolContext } from "@get-bb/plugin-sdk";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { agentEditContext, type projectStore } from "./store.ts";
import { exportFormat, type mediaService } from "./media-service.ts";
import { programFrame,decodedColorProbe } from "./engine.ts";
import { operations } from "./timeline.ts";
import { speechInput, type reviewService } from "./review.ts";
export function registerEditorTools(
  workbench:ReturnType<typeof workbenchService>,
  conform:ReturnType<typeof conformService>,
  pool:ReturnType<typeof poolService>,
  bb: BbPluginApi,
  store: ReturnType<typeof projectStore>,
  media: ReturnType<typeof mediaService>,
  review: ReturnType<typeof reviewService>,
  exchange: ReturnType<typeof interchangeService>,
  editorial: ReturnType<typeof editorialService>,
  changed: (id: string) => void,
  focus: (
    id: string,
  ) => {
    frame: number;
    clip?: string | null;
    transition?: string | null;
    effect?: string | null;
  } | null,
  studios?:{packages:ReturnType<typeof productionJobs>;host:ReturnType<typeof hostService>;production:ReturnType<typeof productionService>;creative:ReturnType<typeof creativeLibraryService>;studio:ReturnType<typeof createInteractiveService>;motion:ReturnType<typeof motionService>},
) {
  const names: string[] = [];
  const contracts = new Map<string, { description: string; parameters: Record<string, unknown> }>();
  async function project(ctx: PluginAgentToolContext, target?: string) {
    const { editProject } = await bb.sdk.threads.getPluginMetadata({
      threadId: ctx.threadId,
    });
    if (typeof editProject !== "string")
      throw Error("Откройте чат из монтажного проекта");
    const owner = store.get(editProject);
    if (owner.thread && owner.thread !== ctx.threadId)
      throw Error("Для этого монтажа открыт другой тред");
    if (target && !store.belongs(editProject, target))
      throw Error("Эта версия находится вне проекта треда");
    return target ? store.get(target) : owner;
  }
  async function localFile(ctx: PluginAgentToolContext, file: string) {
    const th = await bb.sdk.threads.get({ threadId: ctx.threadId });
    if (!th.environmentId) throw Error("Нет рабочей папки треда");
    const env = await bb.sdk.environments.get({
      environmentId: th.environmentId,
    });
    const hostId = (
      await fs.readFile(
        path.join(bb.server.experimental_dataDir, "host-id"),
        "utf8",
      )
    ).trim();
    if (!env.path || env.hostId !== hostId)
      throw Error(
        "Для исходников с удалённой машины воспользуйтесь импортом файла в редакторе",
      );
    const root = await fs.realpath(env.path),
      source = await fs.realpath(path.resolve(root, file));
    const relative = path.relative(root, source);
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(".." + path.sep) ||
      path.isAbsolute(relative)
    )
      throw Error("Выберите файл внутри рабочей папки треда");
    return source;
  }
  function tool<S extends z.ZodObject>(
    name: string,
    description: string,
    parameters: S,
    handler: (
      input: z.infer<S>,
      ctx: PluginAgentToolContext,
      target?: string,
    ) => Promise<unknown>,
  ) {
    names.push(name);
    const schema = parameters.extend({
      variant: z
        .uuid()
        .optional()
        .describe(
          "Optional ID returned by cha_ve_variant. Omit for the project attached to the thread.",
        ),
    });
    const parametersJson = z.toJSONSchema(schema) as Record<string, unknown>;
    contracts.set(name, { description, parameters: parametersJson });
    bb.agents.registerTool({
      name,
      description,
      parameters: parametersJson,
      async execute(input, ctx) {
        const { variant, ...args } = schema.parse(input);
        const result = await agentEditContext.run(true, () => handler(
          args as z.infer<S>,
          ctx,
          variant as string | undefined,
        ));
        if (
          typeof result === "object" &&
          result !== null &&
          "content" in result
        )
          return result as {
            content: { type: "image"; mimeType: string; data: string }[];
          };
        return JSON.stringify(result);
      },
    });
  }
  if(studios){
    tool("cha_ve_production_jobs","Очередь пакетов сценария и сдачи. deliveryKit объединяет выбранные готовые masters по job ID, .chave их фиксированных ревизий, тайминги, SHA-256 и полный QC. queue фиксирует текущую ревизию, возвращает job ID, повторный запрос с тем же requestId продолжает тот же результат. list/status показывают прогресс 0…1, cancel/retry работают с тем же ID.",z.object({request:productionJobRequest}),async({request},ctx,target)=>studios.packages.run((await project(ctx,target)).id,request));

    tool("cha_ve_host","Открыть установленный редактор по точному клипу, кадру или объекту, прочитать фактические подключения BB, получить список загрузок (uploads), отменить временную передачу по ID (cancelUpload) и открыть диагностику, создать пустой связанный проект. Удаление из архива требует точного project ID и ревизии.",z.object({request:hostRequest}),async({request},ctx,target)=>studios.host.run((await project(ctx,target)).id,request));

    tool("cha_ve_production","Раскадровки, референсы, языковые редакции и сценарии OpenMotion. read/registry для ID; запись revision + уникальный requestId. Диапазоны [first,last) в кадрах секвенции, речь в секундах исходника. platform создаёт независимую версию; compare возвращает декодированные пары кадров и RGB MAE.",z.object({request:productionRequest}),async({request},ctx,target)=>{
      const r=await studios.production.run((await project(ctx,target)).id,request,ctx.signal);
      if(request.action!=="compare")return r;
      const probes=r.probes as {reference:string;program:string;meanAbsoluteRGB8:number;referenceFrame:number;timelineFrame:number}[];
      return {content:[{type:"text",text:JSON.stringify({...r,probes:probes.map(({reference,program,...p})=>p)})},...probes.flatMap(p=>[p.reference,p.program].map(v=>({type:"image",mimeType:"image/jpeg",data:v.split(",")[1]})))]};
    });
    tool("cha_ve_motion","Прочитать дерево HTML/CSS/JS и файл, изменить слой или исходники, согласовать конфликт, получить PNG. frame — абсолютный кадр исходной Motion-композиции. captionTracks читает дорожки HTML. Команда captionSource добавляет оформленные SRT/VTT или реплики с таймкодами, меняет стиль и видимость в исходнике. snap вычисляет направляющие, равные интервалы и предложенные left/top в пикселях композиции. Перед edit прочитайте revision, sequence и version клипа. Пакет является одной правкой и одной отменой.",z.object({request:motionRequest}),async({request},ctx,target)=>{
      const r=await studios.motion.run((await project(ctx,target)).id,request,ctx.signal);
      if("png" in r)return {content:[{type:"text",text:JSON.stringify({width:r.width,height:r.height,layers:r.layers})},{type:"image",mimeType:"image/png",data:r.png}]};return r;
    });
    tool("cha_ve_library","Каталог, компоненты, версии Motion Package, бренд-киты, Cinema и Sound. Читайте providers для фактически доступных моделей. submit, status, save, place — отдельные стадии. packageImportFile принимает ZIP внутри рабочего каталога.",z.object({request:z.union([creativeAction,z.strictObject({action:z.literal("packageImportFile"),revision:z.number().int().positive(),file:z.string()})])}),async({request:a},ctx,target)=>{
      const p=await project(ctx,target);
      if(a.action==="content"){
        const result=await studios.creative.run(p.id,a,ctx.signal) as {id:string;slot:string};
        const target=await studios.creative.file(p.id,result.id,result.slot);
        if(a.type==="frame"){const bytes=await fs.readFile(target.file);return {content:[{type:"text",text:JSON.stringify(result)},{type:"image",mimeType:target.mime,data:bytes.toString("base64")}]};}
        return {...result,path:target.file};
      }
      if(a.action!=="packageImportFile")return studios.creative.run(p.id,a,ctx.signal);
      const f=await localFile(ctx,a.file);if((await fs.stat(f)).size>16*1024*1024)throw Error("Пакет больше 16 МиБ");return studios.creative.run(p.id,{action:"packageImport",revision:a.revision,data:(await fs.readFile(f)).toString("base64")},ctx.signal);
    });
    tool("cha_ve_studio","Design, Game, ревью и передача исходников внутри открытого проекта. ID объекта и версии адресуют файлы; каждый запуск, экспорт/обложка/трейлер возвращает артефакт или job. Время симуляции в мс, кадры видео от нуля.",z.object({request:studioRequest}),async({request},ctx,target)=>studios.studio.run((await project(ctx,target)).id,request,ctx.signal));
  }
  tool("cha_ve_workbench","Set proxy/original, regenerate selected media, cache [first,last) on the active sequence, compare named snapshots, restore to a copy, create/verify/restore portable SHA256 archives. restoreFile imports a local archive in a new project. No existing edit is overwritten.",z.object({request:z.union([workAction,z.strictObject({action:z.literal("restoreFile"),revision:z.number().int(),file:z.string(),name:z.string().trim().min(1).max(160)})])}),async({request:a},ctx,target)=>{
    const p=await project(ctx,target);if(a.action==="restoreFile")return workbench.importBackup(p.id,a.revision,await localFile(ctx,a.file),a.name,ctx.signal);
    return workbench.run(p.id,a,ctx.signal);
  });
  tool("cha_ve_conform","Import OTIO/FCP7 as a new sequence: preview a local edit (file relative to this thread checkout), review per-item candidates, apply explicit choices (null = skip). Existing sequences are preserved.",z.object({request:z.union([z.strictObject({action:z.literal("previewFile"),file:z.string(),format:z.enum(["otio","fcp7"]),revision:z.number().int()}),conformAction])}),async({request:a},ctx,target)=>{
    const p=await project(ctx,target);if(a.action!=="previewFile")return conform.run(p.id,a,ctx.signal);
    const file=await localFile(ctx,a.file);if((await fs.stat(file)).size>16*1024*1024)throw Error("Файл обмена больше 16 МБ");
    return conform.run(p.id,{action:"preview",format:a.format,revision:a.revision,text:await fs.readFile(file,"utf8")},ctx.signal);
  });
  tool("cha_ve_pool","Manage the shared Media Pool. List/search metadata and offline originals, edit nested bins/smart bins, tags and source-frame subclips (first inclusive, last exclusive), place subclips, browse current BB checkout, import linked originals and preview/apply exact SHA-256 relinks. Always obtain revision before mutation. Ambiguous rows require an explicit chosen path from preview.",z.object({request:poolAction}),async({request},ctx,target)=>pool.run((await project(ctx,target)).id,request,ctx.signal,ctx.threadId));
  tool(
    "cha_ve_context",
    "Read the saved edit, tracks, media, markers, export jobs and revision. offset/limit page each collection independently. All timeline positions are integer project frames.",
    z.object({
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(80).optional(),
    }),
    async ({ offset = 0, limit = 40 }, ctx, target) => {
      const p = await project(ctx, target),
        { clips, markers, luts, scopeReference, speechEdits, looks, sequences, interactive, motionTracks, ...timeline } =
          p.timeline;
      return {
        ...p,
        catalog:p.catalog?{bins:p.catalog.bins,items:p.catalog.items,subclips:p.catalog.subclips,boards:p.catalog.production?.boards.length,runs:p.catalog.production?.runs.length,packages:p.catalog.creative?.packages.length}:undefined,
        activeSequence:sequenceId(p.timeline),sequences:sequenceIndex(p.timeline),
        variants: store.variants((await project(ctx)).id),
        editorFocus: focus(p.id),
        interchanges: exchange.list(p.id),
        timeline: {
          ...timeline,
          motionTracks:motionTracks?.map(({keys,...tr})=>({...tr,frames:keys.length,first:keys[0]?.frame,last:keys.at(-1)?.frame,lowConfidence:keys.filter(k=>k.confidence<.45).length})),
          looks:looks?.map(({image,look,...info})=>({...info,hasImage:!!image,nodeCount:look.graph?.nodes.length??0})),
          scopeReference: withoutPixels(scopeReference),
          luts: luts?.map(({ id, name }) => ({ id, name })),
          speechEdits: Object.fromEntries(
            Object.entries(speechEdits ?? {}).map(([id, e]) => [
              id,
              {
                wordsEdited: Object.keys(e.words).length,
                totalPhrases: e.phrases.length,
                phrases: e.phrases.slice(offset, offset + limit),
              },
            ]),
          ),
          interactive:interactive?{objects:interactive.objects.length,comments:interactive.comments.length}:undefined,
          clips: clips.slice(offset, offset + limit).map(({motion,...c})=>({...c,motion:motion?{entry:motion.entry,version:motion.version,layersTool:"cha_ve_motion"}:undefined})),
          markers: markers.slice(offset, offset + limit),
        },
        media: p.media.slice(offset, offset + limit),
        jobs: p.jobs.slice(0, 12),
        imports: media.imports(p.id),
        counts: {
          clips: clips.length,
          markers: markers.length,
          media: p.media.length,
        },
      };
    },
  );
  tool("cha_ve_composite","Inspect editable node graphs, adjustment clips and motion tracks from disk. Specify clip to read its graph, or track plus first/limit to read confidence and normalized corner keys in a bounded source-frame range.",z.object({clip:z.string().optional(),track:z.string().optional(),first:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(120).default(32)}),async(a,ctx,target)=>{const p=await project(ctx,target),c=p.timeline.clips.find(v=>v.id===a.clip),tr=p.timeline.motionTracks?.find(t=>t.id===a.track);return {revision:p.revision,clips:p.timeline.clips.filter(c=>c.composition||c.adjustment).map(c=>({id:c.id,start:c.start,duration:c.duration,track:c.track,adjustment:c.adjustment,nodes:c.composition?.nodes.length})),graph:c?.composition,tracks:p.timeline.motionTracks?.map(({keys,...v})=>({...v,first:keys[0]?.frame,last:keys.at(-1)?.frame,count:keys.length})),keys:tr?.keys.filter(k=>k.frame>=a.first).slice(0,a.limit)};});
  tool("cha_ve_motion_track","Track real point/planar motion in an original video with optical flow. Use normalized points; for a plane click TL,TR,BR,BL. first, last (inclusive), reference are source frames at sequence rate. Re-running id replaces the track and all bound nodes follow. Use cha_ve_edit to add composition graphs, masks, transforms, adjustment clips and attributes; Edit context includes motionTracks.",z.object({revision:z.number().int().positive(),request:trackInput}),async({revision,request},ctx,target)=>{const p=await project(ctx,target);if(p.revision!==revision)throw Error("Ревизия проекта изменилась");const tr=await opticalTrack(p,await media.sources(p,ctx.signal),request,ctx.signal);const saved=store.edit(p.id,revision,"CHA-ve · Трекинг",[{op:"motionTrack",track:tr}]);changed(p.id);return {revision:saved.revision,id:tr.id,frames:tr.keys.length,first:tr.keys[0],last:tr.keys.at(-1),low:tr.keys.filter(k=>k.confidence<.45).map(k=>k.frame).slice(0,150)};});
  tool("cha_ve_subtitles","Read language tracks, search editable cues, check overlapping cues and reading speed, export SRT/WebVTT, or import a caption file from this workspace at a known revision. Use cha_ve_edit for subtitleTrack/subtitleImport/subtitleReplace/subtitleTrimOverlap.",z.object({action:z.enum(["list","search","qc","export","importFile"]),track:z.string().optional(),query:z.string().max(800).optional(),caseSensitive:z.boolean().optional(),cps:z.number().min(1).max(100).optional(),format:z.enum(["srt","vtt"]).optional(),clock:z.enum(["relative","timecode"]).optional(),path:z.string().optional(),language:z.string().optional(),label:z.string().optional(),revision:z.number().int().positive().optional(),mode:z.enum(["new","append","replace"]).optional(),offset:z.number().int().min(0).optional(),limit:z.number().int().min(1).max(100).optional()}),async(a,ctx,target)=>{
    const p=await project(ctx,target),t=p.timeline,tr=subtitleTracks(t),offset=a.offset??0,n=a.limit??40,selected=a.track?[a.track]:tr.map(v=>v.id);
    if(a.action==="list")return {revision:p.revision,tracks:tr.map(v=>({id:v.id,name:v.name,language:v.subtitle.language,muted:v.muted,locked:v.locked,cues:cueRows(t,v.id).length}))};
    if(a.action==="importFile"){
      if(!a.path||!a.track||!a.language||!a.revision)throw Error("Укажите path, track, language и revision");
      const file=await localFile(ctx,a.path),size=(await fs.stat(file)).size;if(size>2000000)throw Error("Файл больше 2 МБ");
      const data=await fs.readFile(file);let value:string;try{value=new TextDecoder("utf-8",{fatal:true}).decode(data);}catch{value=new TextDecoder("windows-1251").decode(data);}
      const format=a.format??(/^\s*WEBVTT(?:\s|$)/.test(value)?"vtt":"srt");
      const out=store.edit(p.id,a.revision,"CHA-ve · Импорт субтитров",[{op:"subtitleImport",track:a.track,language:a.language,label:a.label,format,clock:a.clock,text:value,mode:a.mode??"new"}]);changed(p.id);return {revision:out.revision,track:a.track,cues:cueRows(out.timeline,a.track).length};
    }
    if(selected.some(id=>!tr.some(v=>v.id===id)))throw Error("Языковая дорожка отсутствует");
    if(a.action==="export"){
       if(!a.track)throw Error("Укажите языковую дорожку");
       const format=a.format??"srt",clock=a.clock??"relative",text=serializeSubtitles(t,a.track,format,clock);
       const q=new URLSearchParams({id:p.id,track:a.track,format,clock});
       return {revision:p.revision,url:"/api/v1/plugins/cha-video-editor/http/subtitle-file?"+q,bytes:Buffer.byteLength(text),...(text.length<=15000?{text}:{})};
    }
    const rows=a.action==="qc"?selected.flatMap(id=>subtitleIssues(t,id,a.cps??17).map(v=>({...v,track:id}))):findSubtitleText(t,selected,a.query??"",a.caseSensitive).map(c=>({id:c.id,track:c.track,start:c.start,end:c.start+c.duration,text:c.text}));
    return {revision:p.revision,total:rows.length,offset,rows:rows.slice(offset,offset+n)};
  });
  tool("cha_ve_source_map","Match the active sequence frame to original media and read source uses across sequences, including retimed clips. Frames are zero-based at the sequence rate.",z.object({frame:z.number().int().nonnegative().optional(),clip:z.string().optional(),media:z.string().optional(),sourceFrame:z.number().int().nonnegative().optional(),offset:z.number().int().nonnegative().optional(),limit:z.number().int().min(1).max(100).optional()}),async(a,ctx,target)=>{
    const p=await project(ctx,target),f=focus(p.id),match=matchFrame(p.timeline,a.frame??f?.frame??0,a.clip??f?.clip),id=a.media??match?.media;
    const uses=id?projectUsages(p.timeline,id,a.sourceFrame??match?.source):[],offset=a.offset??0;
    return {revision:p.revision,match,range:p.timeline.sequenceRange,patch:sourcePatching(p.timeline),uses:uses.slice(offset,offset+(a.limit??40)),total:uses.length};
  });
  tool(
    "cha_ve_edit",
    "Apply an atomic batch to the same timeline visible in the editor. Read revision first. State updates live. gain is dB, fades are frames, pan is -1..1, title size is percent of frame height. Supply a clip id on add to refer to it later.",
    z.object({
      revision: z.number().int().positive(),
      summary: z.string().min(1).max(120),
      operations,
    }),
    async (a, ctx, target) => {
      const p = await project(ctx, target);
      const result = store.edit(
        p.id,
        a.revision,
        "CHA-ve · " + a.summary,
        a.operations,
      );
      changed(p.id);
      return { revision: result.revision, lastEdit: result.lastEdit };
    },
  );
  tool(
    "cha_ve_history",
    "Undo or redo one saved timeline edit.",
    z.object({ revision: z.number().int(), mode: z.enum(["undo", "redo"]) }),
    async (a, ctx, target) => {
      const p = await project(ctx, target);
      const next = store.edit(
        p.id,
        a.revision,
        "CHA-ve · " + a.mode,
        null,
        a.mode,
      );
      changed(p.id);
      return { revision: next.revision };
    },
  );
  tool(
    "cha_ve_import",
    "Import a media file relative to this thread’s local BB checkout; returns a pending media ID. Use context to check proxy readiness.",
    z.object({ file: z.string().min(1).max(2048) }),
    async ({ file }, ctx, target) => {
      const p = await project(ctx, target);
      const source = await localFile(ctx, file);
      return media.importLocal(p.id, source);
    },
  );
  tool(
    "cha_ve_color_probe",
    "Measure a decoded original media or completed delivery at its native frame and normalized [0,1] point. Reports 10-bit scale YCbCr codes before monitor transforms, color matrix, primaries, transfer/range, pixel format and signalled HDR mastering/CLL metadata. Use for physical verification of SDR/PQ/HLG outputs.",
    z.object({kind:z.enum(["media","export"]),id:z.uuid(),frame:z.number().int().nonnegative().max(5184000).default(0),point:z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1)})}),
    async(a,ctx,target)=>{
      const p=await project(ctx,target),file=a.kind==="media"?(await media.sources(p,ctx.signal))(a.id):media.locate(p.id,a.id,"export").file;
      return {revision:p.revision,kind:a.kind,id:a.id,...await decodedColorProbe(file,a.frame,a.point,ctx.signal)};
    }
  );
  tool(
    "cha_ve_mixer",
    "Read persisted track/bus routing, sends, EQ, compressor/limiter, fader keys and DX→MX ducking; optional measure renders the specified full 48 kHz stereo bus and returns integrated EBU R128 LUFS-I and true peak in dBTP. Use cha_ve_edit op mixer (strip/key/duck/reset/dualMono) for CAS edits. Record microphone only through the explicit user-facing Record button.",
    z.object({action:z.enum(["read","measure"]),bus:busName.optional()}),
    async(a,ctx,target)=>{
      const p=await project(ctx,target),bus=a.bus??"master";
      if(a.action==="read")return {revision:p.revision,mixer:p.timeline.mixer??{tracks:{},buses:{}},stems,sourceTracks:p.timeline.tracks.filter(t=>t.kind!=="title").map(t=>({id:t.id,name:t.name,bus:p.timeline.mixer?.tracks[t.id]?.bus??defaultBus(t.kind)}))};
      const dir=await fs.mkdtemp(path.join(tmpdir(),"cha-mix-meter-")),file=path.join(dir,"bus.wav");
      try{await renderMix(p,await media.sources(p,ctx.signal),file,bus,ctx.signal);return {revision:p.revision,bus,...await measureMix(file,ctx.signal)}}finally{await fs.rm(dir,{recursive:true,force:true})}
    }
  );
  tool(
    "cha_ve_timecode",
    "Resolve an SMPTE timecode (DF ; or NDF :) or zero-based integer frame in the active sequence or a native media clock. Returns exact rational rate, absolute TC, frame, audio sample boundary at 48000 Hz and physical seconds. Set scope=media and media=id to interpret source TC. In sequence scope optional media supplies corresponding source TC for the same elapsed time. Use cha_ve_edit settings.patch.timebase for sequence settings and change.patch.audioOffsetSamples for sample slip.",
    z.object({scope:z.enum(["sequence","media"]).optional(),media:z.string().optional(),timecode:z.string().max(16).optional(),frame:z.number().int().nonnegative().max(4147200000).optional(),sample:z.number().int().nonnegative().max(4147200000).optional()}),
    async(a,ctx,target)=>{
      const p=await project(ctx,target), m=p.media.find(m=>m.id===a.media);
      if(a.media && !m || a.scope==="media"&&!m)throw Error("Укажите исходник секвенции");
      if([a.timecode,a.frame,a.sample].filter(v=>v!==undefined).length>1)throw Error("Выберите одно представление позиции");
      const clock=a.scope==="media"?(m?.sourceTimebase??timebase(p.timeline.fps)):timebase(p.timeline);
      const frame=a.timecode!==undefined?parseTimecode(a.timecode,clock):a.sample!==undefined?frameAtSample(a.sample,clock):a.frame??(a.scope==="media"?0:(focus(p.id)?.frame??0));
      return {scope:a.scope??"sequence",timebase:clock,frame,timecode:formatTimecode(frame,clock),seconds:frame*clock.den/clock.num,sample:frameSamples(frame,clock),sampleEndExclusive:frameSamples(frame+1,clock),sampleRate:audioHz,sourceTimecode:m && a.scope!=="media"?sourceTimecode(frame,m,clock):undefined,source:m?.sourceTimebase};
    }
  );
  tool(
    "cha_ve_frame",
    "See a composed timeline frame (default: the current editor cursor), source frame, or completed export frame. Audio sources return a waveform.",
    z.object({
      id: z.uuid().optional(),
      kind: z.enum(["timeline", "media", "export"]),
      seconds: z.number().min(0).max(86400).optional(),
    }),
    async (a, ctx, target) => {
      const p = await project(ctx, target);
      let data: Buffer;
      if (a.kind === "timeline") {
        const frame =
          a.seconds === undefined
            ? (focus(p.id)?.frame ?? 0)
            : Math.floor(a.seconds * p.timeline.fps + 1e-7);
        data = await programFrame(p, await media.sources(p,ctx.signal), frame, ctx.signal);
      } else {
        if (!a.id) throw Error("Укажите ID исходника или экспорта");
        data = await review.still(
          p.id,
          a.id,
          a.seconds ?? 0,
          a.kind,
          ctx.signal,
        );
      }
      return {
        content: [
          {
            type: "image",
            mimeType: "image/jpeg",
            data: data.toString("base64"),
          },
        ],
      };
    },
  );
  tool(
    "cha_ve_speech",
    "Transcribe a Russian source excerpt locally with GigaAM. Returns words with absolute source times in seconds. Maximum 24 seconds per request.",
    speechInput,
    async (a, ctx, target) =>
      review.speech(
        (await project(ctx, target)).id,
        { media: a.media, start: a.start, seconds: a.seconds },
        ctx.signal,
      ),
  );
  tool("cha_ve_still","Capture an actual Program frame together with the selected clip grade into the saved timeline gallery. Apply its ID to a clip or group using op look.",captureInput,async (a,ctx,target)=>{const p=await project(ctx,target);const v=await captureLook(store,p.id,a,await media.sources(p,ctx.signal),ctx.signal);changed(p.id);return v;});
  tool("cha_ve_deliver","Preflight or queue a batch of presets, ranges, aspect variants and stems against one frozen revision. Inspect, cancel, retry or decode a completed file for full loudness, true peak and candidate black/freeze intervals.",z.object({request:deliveryCommand}),async(a,ctx,target)=>media.deliver((await project(ctx,target)).id,a.request,ctx.signal));
  tool(
    "cha_ve_export",
    "Queue a background render of this exact revision. Check status via cha_ve_context; completed job IDs support frame review. MP4 H.264/AAC, MOV ProRes or WAV stereo.",
    z.object({ revision: z.number().int(), format: exportFormat }),
    async (a, ctx, target) =>
      media.queue((await project(ctx, target)).id, a.revision, a.format),
  );
  tool(
    "cha_ve_variant",
    "Duplicate a timeline and its media into a separately editable project. For example make a 9:16 cut without touching the horizontal original. Use the returned id in the variant parameter of subsequent tools.",
    z.object({
      revision: z.number().int(),
      name: z.string().trim().min(1).max(160),
      dimensions: z
        .strictObject({ width: z.number().int(), height: z.number().int() })
        .optional(),
    }),
    async (a, ctx, target) => {
      const root = await project(ctx),
        source = target ? await project(ctx, target) : root;
      const next = store.variant(
        root.id,
        source.id,
        a.revision,
        a.name,
        a.dimensions,
      );
      changed(root.id);
      return { id: next.id, revision: next.revision, name: next.timeline.name };
    },
  );
  tool(
    "cha_ve_qc",
    "Probe a completed export and measure integrated LUFS and true peak over up to 30 seconds from start. Times are seconds and measurements apply to the sampled interval.",
    z.object({ job: z.uuid(), start: z.number().min(0).max(86400).optional() }),
    async (a, ctx, target) =>
      review.qc(
        (await project(ctx, target)).id,
        a.job,
        a.start ?? 0,
        ctx.signal,
      ),
  );
  tool(
    "cha_ve_capabilities",
    "Discover registered tools and operations, units and bounds. Pass tool for its exact parameter schema, or clip for legal trim deltas including locks, handles and transitions.",
    z.object({ clip: z.string().optional(), tool: z.string().optional() }),
    async (a, ctx, target) => {
      const p = await project(ctx, target);
      if (a.tool) {
        const contract = contracts.get(a.tool);
        if (!contract) throw Error("Неизвестный инструмент CHA-ve: " + a.tool);
        return { revision: p.revision, name: a.tool, ...contract };
      }
      return { ...capabilities(p, a.clip), registeredTools: names };
    },
  );
  tool(
    "cha_ve_find",
    "Find clips by ID, track, media ID, text or filename and/or a project frame. All filters intersect. Returns editable IDs and exact ranges.",
    z.object({
      id: z.string().optional(),
      track: z.string().optional(),
      media: z.string().optional(),
      phrase: z.string().optional(),
      query: z.string().optional(),
      frame: z.number().int().nonnegative().optional(),
      offset: z.number().int().nonnegative().default(0),
      limit: z.number().int().min(1).max(100).default(40),
    }),
    async (a, ctx, target) => {
      const p = await project(ctx, target),
        assets = new Map(p.media.map((m) => [m.id, m.name]));
      const rows = p.timeline.clips
        .filter(
          (c) =>
            (!a.id || c.id === a.id) &&
            (!a.track || c.track === a.track) &&
            (!a.media || c.media === a.media) &&
            (!a.phrase || c.speech?.phrase === a.phrase) &&
            (a.frame === undefined ||
              (c.start <= a.frame && a.frame < c.start + c.duration)) &&
            (!a.query ||
              [c.id, c.text, assets.get(c.media ?? "")]
                .filter(Boolean)
                .join(" ")
                .toLowerCase()
                .includes(a.query.toLowerCase())),
        )
        .sort((x, y) => x.start - y.start);
      return {
        revision: p.revision,
        total: rows.length,
        clips: rows.slice(a.offset, a.offset + a.limit),
      };
    },
  );
  tool(
    "cha_ve_transcript",
    "Start or page the saved whole-source GigaAM transcript. Stable word IDs within media; timestamps are absolute source seconds. Status is async.",
    transcriptInput,
    async (a, ctx, target) =>
      editorial.transcript((await project(ctx, target)).id, a),
  );
  tool(
    "cha_ve_audio_sync",
    "Compare camera audio to a master. Returns candidate frame offsets, confidence, matching overlap and suitability. Persist accepted anchors with sync in cha_ve_edit.",
    correlationInput,
    async (a, ctx, target) =>
      editorial.correlate((await project(ctx, target)).id, a),
  );
  tool(
    "cha_ve_import_lut",
    "Import a named 3D .cube from a file in the local thread checkout. Returns a reusable LUT ID and new revision.",
    z.object({
      file: z.string().min(1).max(2048),
      name: z.string().trim().min(1).max(120).optional(),
      revision: z.number().int().positive(),
    }),
    async (a, ctx, target) => {
      const p = await project(ctx, target),
        file = await localFile(ctx, a.file);
      if (
        path.extname(file).toLowerCase() !== ".cube" ||
        (await fs.stat(file)).size > 16000000
      )
        throw Error("Выберите файл .cube до 16 МБ");
      const id = randomUUID(),
        name = a.name ?? path.basename(file).slice(0, 120);
      const result = store.edit(p.id, a.revision, "CHA-ve · Импорт LUT", [
        { op: "importLut", id, name, cube: await fs.readFile(file, "utf8") },
      ]);
      changed(p.id);
      return { revision: result.revision, id, name };
    },
  );
  tool(
    "cha_ve_inspector",
    "Read the selected object at the playhead or specify clip/frame. Returns evaluated values, ranges, units, keyframes, text formatting and color graph.",
    z.object({
      clip: z.string().optional(),
      transition: z.string().optional(),
      frame: z.number().int().nonnegative().optional(),
    }),
    async (a, ctx, target) => {
      const p = await project(ctx, target),
        f = focus(p.id);
      return readInspector(
        p,
        a.clip ?? f?.clip ?? undefined,
        a.frame ?? f?.frame ?? 0,
        a.transition ?? f?.transition,
      );
    },
  );
  tool(
    "cha_ve_grade",
    "Apply color graph edits to the named clip in one revision with one undo. add creates a serial node. To bypass an individual node use {action:'set',id,patch:{bypass:true}}. Read cha_ve_inspector to verify the graph and cha_ve_measure for the picture.",
    z.object({
      revision: z.number().int().positive(),
      clip: z.string(),
      summary: z.string().min(1).max(120),
      edits: z.array(gradeOp.shape.edit).min(1).max(128),
    }),
    async (a, ctx, target) => {
      const p = await project(ctx, target);
      const result = store.edit(
        p.id,
        a.revision,
        a.summary,
        a.edits.map((edit) => ({ op: "grade", clip: a.clip, edit })),
      );
      changed(p.id);
      return {
        revision: result.revision,
        graph: result.timeline.clips.find((c) => c.id === a.clip)?.gradeGraph,
      };
    },
  );
  tool(
    "cha_ve_measure",
    "Measure original media (source frame), a node or Program (timeline frame), in SDR Rec.709/sRGB. Select pipeline delivery8 (default, RGB24) or master10 (10-bit master before encoding, RGB48LE readback). The independent scale controls IRE/code display. Use normalized top-left point or region. Returns source, timecode, sample and storage precision, RGB codes, Y IRE, histogram and clipping fractions. Use audio:false for picture only or bypassGrade:true for before. Reference deltas use the same region.",
    measureInput
      .omit({ referencePixels: true })
      .extend({
        includeHistogram: z.boolean().optional(),
        includeGrids: z.boolean().optional(),
      }),
    async ({ includeGrids, includeHistogram, ...a }, ctx, target) => {
      const p = await project(ctx, target),
        result = await measureProject(p, await media.sources(p,ctx.signal), a, ctx.signal);
      const { parade, wave, vectors, cie, ycc, histogram, ...stats } =
        result.picture ?? {};
      return {
        ...result,
        picture: result.picture
          ? includeGrids
            ? result.picture
            : { ...stats, ...(includeHistogram ? { histogram } : {}) }
          : null,
        comparison:
          result.picture && p.timeline.scopeReference
            ? compareReference(result.picture, p.timeline.scopeReference)
            : null,
        units: {
          color: "RGB digital levels / luma percent; BT.709",
          integrated: "LUFS",
          momentary: "LUFS",
          shortTerm: "LUFS",
          truePeak: "dBTP",
          channels: "dBFS",
          frame: "project frames",
          spanSeconds: "seconds",
        },
      };
    },
  );
  tool(
    "cha_ve_reference",
    "Freeze or clear an immutable comparison frame on this project at a known revision. Subsequent measurements return deltas.",
    referenceInput,
    async (a, ctx, target) => {
      const p = await project(ctx, target),
        result = await writeReference(
          store,
          p.id,
          await media.sources(p,ctx.signal),
          a,
          ctx.signal,
        );
      changed(p.id);
      return result;
    },
  );
  tool(
    "cha_ve_interchange",
    "Write a verified OTIO timeline for Resolve or FCP 7 XML for Premiere, with paths and a per-element transfer report (inclusive In, exclusive Out, frames). Set bundle=true for a ZIP containing the timeline, all referenced originals and graphics, their hashes, and a relink helper.",
    interchangeInput,
    async (a, ctx, target) => {
      const p = await project(ctx, target);
      const result = await exchange.write(p.id, a, ctx.signal);
      changed(p.id);
      return {
        ...result,
        report: {
          ...result.report,
          total: result.report.entries.length,
          entries: result.report.entries.slice(0, 100),
        },
      };
    },
  );
  tool(
    "cha_ve_transfer_report",
    "Read a saved transfer report by export id. Page through every transferred, baked or omitted element.",
    z.object({
      id: z.uuid(),
      offset: z.number().int().nonnegative().default(0),
      limit: z.number().int().min(1).max(250).default(100),
    }),
    async (a, ctx, target) =>
      exchange.readReport(
        (await project(ctx, target)).id,
        a.id,
        a.offset,
        a.limit,
      ),
  );
  bb.agents.configure((ctx) => {
    const bound = typeof ctx.pluginMetadata.editProject === "string";
    return {
      tools: bound ? names : [],
      skills: bound ? ["cha-ve"] : [],
      instructions: bound
        ? "В этом треде работай как монтажёр CHA-ve. Открой навык cha-ve, затем вызови cha_ve_context. Каждую монтажную правку сохраняй в таймлайне этого проекта."
        : "",
    };
  });
}
