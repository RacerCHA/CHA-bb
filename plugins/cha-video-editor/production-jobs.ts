import {handoff,pinDeliveryOutputs} from "./production-handoff.ts";
import { z } from "zod";
import { randomUUID, createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import path from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { projectStore } from "./store.ts";
import { Conflict } from "./store.ts";
import type { mediaService } from "./media-service.ts";
import { exportRun } from "./production-scenarios.ts";
import { getItem } from "./production-boards.ts";
type DB = ReturnType<BbPluginApi["storage"]["database"]>;
export const productionJobsMigration =
  "CREATE TABLE production_job(id TEXT PRIMARY KEY,project TEXT NOT NULL,token TEXT NOT NULL,digest TEXT NOT NULL,snapshot TEXT NOT NULL,request TEXT NOT NULL,state TEXT NOT NULL,progress REAL NOT NULL DEFAULT 0,result TEXT,error TEXT,UNIQUE(project,token))";
export const productionJobRequest = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("queue"),
    revision: z.number().int().positive(),
    requestId: z.uuid(),
    run: z.string().max(95),
    steps: z.array(z.string().max(95)).max(60).optional(),
    single: z.boolean().default(false),
  }),
  z.strictObject({action:z.literal("deliveryKit"),revision:z.number().int().positive(),requestId:z.uuid(),outputs:z.array(z.strictObject({project:z.uuid(),job:z.uuid()})).min(1).max(24),originals:z.boolean().default(true),proxies:z.boolean().default(true)}),
  z.strictObject({ action: z.literal("list") }),
  ...(["status", "cancel", "retry"] as const).map((action) =>
    z.strictObject({ action: z.literal(action), job: z.uuid() }),
  ),
]);
type Job = {
  id: string;
  project: string;
  token: string;
  digest: string;
  snapshot: string;
  request: string;
  state: string;
  progress: number;
  result?: string;
  error?: string;
};
export function productionJobs(
  bb: BbPluginApi,
  db: DB,
  store: ReturnType<typeof projectStore>,
  media: ReturnType<typeof mediaService>,
  changed: (id: string) => void,
) {
  const root = path.join(path.dirname(db.name), "library", "production"),
    controllers = new Map<string, AbortController>();
  function view(j: Job) {
    const { id, project, state, progress, result, error, request } = j;
    return {
      id,
      project,
      state,
      progress,
      result: result ? JSON.parse(result) : undefined,
      error,
      revision: JSON.parse(request).revision,
    };
  }
  const get = (p: string, id: string) => {
    const j = db
      .prepare("SELECT * FROM production_job WHERE id=? AND project=?")
      .get(id, p) as Job | undefined;
    if (!j) throw Error("Задание отсутствует");
    return j;
  };
  bb.background.service("production-packages", {
    async start(life) {
      db.prepare(
        "UPDATE production_job SET state='queued',progress=0 WHERE state='running'",
      ).run();
      while (!life.aborted) {
        const j = db
          .prepare(
            "SELECT * FROM production_job WHERE state='queued' ORDER BY rowid LIMIT 1",
          )
          .get() as Job | undefined;
        if (!j) {
          await pause(400, undefined, { signal: life }).catch(() => {});
          continue;
        }
        if (
          !db
            .prepare(
              "UPDATE production_job SET state='running' WHERE id=? AND state='queued'",
            )
            .run(j.id).changes
        )
          continue;
        const ctrl = new AbortController();
        controllers.set(j.id, ctrl);
        const signal = AbortSignal.any([life, ctrl.signal]);
        try {
          const p=store.decodeSnapshot(j.snapshot),request=JSON.parse(j.request);
          const progress=(n:number)=>db.prepare("UPDATE production_job SET progress=? WHERE id=? AND state='running'").run(n,j.id);
          const output=request.action==="deliveryKit"?await handoff(p,request,db,store,media,root,signal,progress):await exportRun(p,getItem(p.catalog?.production?.runs??[],request.run),{...request,action:"scenarioExport"},store,media,root,signal,progress);
          signal.throwIfAborted();
          db.transaction(() => {
            const id = randomUUID(),
              mime = request.single
                ? "application/octet-stream"
                : "application/zip";
            db.prepare("INSERT INTO production_files VALUES(?,?,?,?)").run(
              id,
              j.project,
              output.file,
              mime,
            );
            const result = {
              ...output,
              id,
              name: path.basename(output.file),
              url: "/production-file?project=" + p.id + "&id=" + id,
            };
            db.prepare(
              "UPDATE production_job SET state='done',progress=1,result=? WHERE id=?",
            ).run(JSON.stringify(result), j.id);
          })();
        } catch (e) {
          if (!life.aborted)
            db.prepare(
              "UPDATE production_job SET state='failed',error=? WHERE id=? AND state='running'",
            ).run(e instanceof Error ? e.message : String(e), j.id);
        } finally {
          controllers.delete(j.id);
          changed(j.project);
        }
      }
    },
  });
  function run(p: string, input: unknown) {
    const a = productionJobRequest.parse(input);
    store.status(p);
    if (a.action === "list")
      return {
        jobs: (
          db
            .prepare(
              "SELECT * FROM production_job WHERE project=? ORDER BY rowid DESC LIMIT 50",
            )
            .all(p) as Job[]
        ).map(view),
      };
    if (a.action === "queue" || a.action === "deliveryKit") {
      const text = JSON.stringify(a),
        digest = createHash("sha256").update(text).digest("hex");
      return db.transaction(() => {
        const prior = db
          .prepare("SELECT * FROM production_job WHERE project=? AND token=?")
          .get(p, a.requestId) as Job | undefined;
        if (prior) {
          if (prior.digest !== digest)
            throw Error("Request ID использован для другого комплекта");
          return view(prior);
        }
        const proj = store.get(p);
        if (proj.revision !== a.revision) throw new Conflict();
        let snapshot:string;const id=randomUUID();
        if(a.action==="deliveryKit"){pinDeliveryOutputs(db,store,p,a.outputs);snapshot=store.encodeSnapshot(proj);}
        else {const run=getItem(proj.catalog?.production?.runs??[],a.run),steps=a.steps??run.steps.map(s=>s.id);
          if(!steps.length||a.single&&steps.length!==1||new Set(steps).size!==steps.length||steps.some(id=>!run.steps.find(s=>s.id===id)?.candidates.some(v=>v.status==="chosen")))throw Error("Выберите готовые шаги сценария");
          snapshot=store.encodeSnapshot({...proj,jobs:[],catalog:{bins:[],items:{},subclips:[],production:{boards:[],editions:[],runs:[run]}}});}
        db.prepare(
          "INSERT INTO production_job(id,project,token,digest,snapshot,request,state) VALUES(?,?,?,?,?,?,'queued')",
        ).run(id, p, a.requestId, digest, snapshot, text);
        return view(get(p, id));
      })();
    }
    const j = get(p, a.job);
    if (a.action === "cancel" && ["queued", "running"].includes(j.state)) {
      db.prepare("UPDATE production_job SET state='cancelled' WHERE id=?").run(
        j.id,
      );
      controllers.get(j.id)?.abort();
      changed(p);
    }
    if (a.action === "retry" && ["failed", "cancelled"].includes(j.state)) {
      db.prepare(
        "UPDATE production_job SET state='queued',progress=0,error=NULL WHERE id=?",
      ).run(j.id);
      changed(p);
    }
    return view(get(p, a.job));
  }
  return { run };
}
