import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { spawn, execFile } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import {
  audioEnvelope,
  correlateEnvelopes,
  fftBinary,
} from "./audio-correlation.ts";
import { origin } from "./camera-time.ts";
import type { projectStore } from "./store.ts";
import type { mediaService } from "./media-service.ts";
import type {
  SyncMatch,
  TimedWord,
  TranscriptPage,
} from "./editorial-model.ts";
const exec = promisify(execFile);
type DB = ReturnType<BbPluginApi["storage"]["database"]>;
export const editorialMigrations = [
  "CREATE TABLE speech_jobs(media TEXT PRIMARY KEY,project TEXT NOT NULL,status TEXT NOT NULL,cursor REAL NOT NULL DEFAULT 0,seconds REAL NOT NULL,words INTEGER NOT NULL DEFAULT 0,error TEXT)",
  "CREATE TABLE speech_words(media TEXT NOT NULL,n INTEGER NOT NULL,text TEXT NOT NULL,start REAL NOT NULL,end REAL NOT NULL,PRIMARY KEY(media,n))",
];
export const correlationInput = z.strictObject({
  master: z.uuid(),
  angles: z.array(z.uuid()).min(1).max(32),
});
export const transcriptInput = z.strictObject({
  media: z.uuid(),
  action: z.enum(["start", "status","cancel"]),
  query: z.string().trim().max(240).optional(),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(1000).default(250),
});
const segmentScript = String.raw`
import sys,json,os,wave,array,torch,gigaam
torch.set_num_threads(3)
model=gigaam.load_model("v3_e2e_rnnt",device="cpu",fp16_encoder=False)
source,target,cursor=sys.argv[1:4]
rate=16000; total=os.path.getsize(source)//2; pos=round(float(cursor)*rate)
with open(source,"rb") as pcm:
 while pos<total:
  end=min(total,pos+19*rate)
  if total-end>rate and end-pos>=18*rate:
   # Put the split in a quiet 80 ms passage; the recognizer sees context on both sides.
   seek=end-2*rate; pcm.seek(seek*2); chunk=array.array("h",pcm.read(4*rate*2)); step=rate//12
   energy=[sum(v*v for v in chunk[j:j+step]) for j in range(0,len(chunk)-step+1,step)]
   if energy:end=seek+(min(range(len(energy)),key=energy.__getitem__)*step)+step//2
  lo=max(0,pos-rate);hi=min(total,end+rate)
  pcm.seek(lo*2)
  with wave.open(target,"wb") as wav:
   wav.setparams((1,2,rate,0,"NONE","not compressed"));wav.writeframes(pcm.read((hi-lo)*2))
  r=model.transcribe(target,word_timestamps=True)
  words=[]
  for w in (r.words or []):
   a=lo/rate+float(w.start);b=min(total/rate,lo/rate+float(w.end));mid=(a+b)/2
   if pos/rate <= mid < end/rate and b>a and w.text.strip():words.append({"text":w.text.strip(),"start":max(0,a),"end":b})
  print("@@"+json.dumps({"cursor":end/rate,"words":words},ensure_ascii=False),flush=True)
  pos=end
`;
type Job = {
  media: string;
  project: string;
  status: TranscriptPage["status"];
  cursor: number;
  seconds: number;
  words: number;
  error: string | null;
};
export function editorialService(
  bb: BbPluginApi,
  db: DB,
  store: ReturnType<typeof projectStore>,
  media: ReturnType<typeof mediaService>,
  signal: AbortSignal,
) {
  const job = (id: string) =>
    db.prepare("SELECT * FROM speech_jobs WHERE media=?").get(id) as
      | Job
      | undefined;
  const insert = db.prepare("INSERT INTO speech_words VALUES(?,?,?,?,?)");
  const checkpoint = db.transaction(
    (
      id: string,
      cursor: number,
      words: { text: string; start: number; end: number }[],
    ) => {
      const row = job(id)!;
      let n = row.words;
      let previous = db
        .prepare(
          "SELECT text,start,end FROM speech_words WHERE media=? AND n=?",
        )
        .get(id, n - 1) as TimedWord | undefined;
      for (const w of words) {
        if (
          previous &&
          w.text.toLocaleLowerCase() === previous.text.toLocaleLowerCase() &&
          Math.min(w.end, previous.end) > Math.max(w.start, previous.start)
        )
          continue;
        insert.run(id, n++, w.text, w.start, w.end);
        previous = { ...w, id: "" };
      }
      db.prepare("UPDATE speech_jobs SET cursor=?,words=? WHERE media=?").run(
        cursor,
        n,
        id,
      );
    },
  );
  const running=new Map<string,AbortController>();
  async function recognize(j: Job,signal:AbortSignal) {
    const py =
      process.env.CHA_VE_GIGAAM_PYTHON ??
      path.join(
        bb.server.experimental_dataDir,
        "plugins",
        "voice-input",
        "host-data",
        "venv-gigaam",
        "bin",
        "python",
      );
    if (
      !existsSync(py) ||
      !existsSync(
        path.join(os.homedir(), ".cache", "gigaam", "v3_e2e_rnnt.ckpt"),
      )
    )
      throw Error(
        "Для русской расшифровки установите GigaAM v3 в голосовом вводе BB",
      );
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cha-ve-transcript-"));
    try {
      const raw = path.join(dir, "source.s16"),
        wav = path.join(dir, "part.wav");
      await exec(
        fftBinary,
        [
          "-nostdin",
          "-v",
          "error",
          "-i",
          media.locate(j.project, j.media, "preview").file,
          "-vn",
          "-map",
          "0:a:0",
          "-ac",
          "1",
          "-ar",
          "16000",
          "-f",
          "s16le",
          raw,
        ],
        { signal },
      );
      const proc = spawn(
        py,
        ["-u", "-c", segmentScript, raw, wav, String(j.cursor)],
        { signal, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stderr = "";
      proc.stderr.on("data", (d) => {
        stderr = (stderr + d.toString()).slice(-1400);
      });
      const closed = new Promise<void>((ok, fail) => {
        proc.on("error", fail);
        proc.on("close", (n) =>
          n === 0
            ? ok()
            : fail(Error("GigaAM: " + stderr.trim().split("\n").at(-1))),
        );
      });
      void closed.catch(() => {});
      try {
        for await (const line of createInterface({ input: proc.stdout })) {
          if (!line.startsWith("@@")) continue;
          const r = JSON.parse(line.slice(2));
          checkpoint(j.media, r.cursor, r.words);
        }
        await closed;
      } finally {
        if (proc.exitCode === null) proc.kill();
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
  let busy = false;
  async function pump() {
    if (busy || signal.aborted) return;
    busy = true;
    try {
      while (!signal.aborted) {
        const j = db
          .prepare(
            "SELECT * FROM speech_jobs WHERE status='queued' ORDER BY rowid LIMIT 1",
          )
          .get() as Job | undefined;
        if (!j) break;
        db.prepare("UPDATE speech_jobs SET status='running' WHERE media=?").run(
          j.media,
        );
        const controller=new AbortController();running.set(j.media,controller);
        try {
          await recognize(j,AbortSignal.any([signal,controller.signal]));
          db.prepare(
            "UPDATE speech_jobs SET status='done',cursor=seconds,error=NULL WHERE media=? AND status='running'",
          ).run(j.media);
        } catch (e) {
          if (!signal.aborted)
            db.prepare(
              "UPDATE speech_jobs SET status='failed',error=? WHERE media=? AND status='running'",
            ).run(e instanceof Error ? e.message : String(e), j.media);
        }finally{running.delete(j.media);}
      }
    } finally {
      busy = false;
    }
  }
  db.prepare(
    "UPDATE speech_jobs SET status='queued' WHERE status='running'",
  ).run();
  void pump();
  async function transcript(
    project: string,
    input: unknown,
  ): Promise<TranscriptPage> {
    const req = transcriptInput.parse(input),
      p = store.get(project),
      m = p.media.find((m) => m.id === req.media);
    if (!m?.hasAudio) throw Error("У исходника нет звука");
    let j = job(m.id);
    if(req.action==="cancel"&&j&&["queued","running"].includes(j.status)){
      if(j.project!==project)throw Error("Распознавание запущено из другого проекта");
      db.prepare("UPDATE speech_jobs SET status='cancelled' WHERE media=?").run(m.id);running.get(m.id)?.abort();j=job(m.id);
    }
    if (req.action === "start" && (!j || j.status === "failed"||j.status==="cancelled")) {
      db.prepare(
        "INSERT INTO speech_jobs(media,project,status,seconds) VALUES(?,?,'queued',?) ON CONFLICT(media) DO UPDATE SET project=excluded.project,status='queued',error=NULL",
      ).run(m.id, project, m.seconds);
      void pump();
      j = job(m.id);
    }
    const patches = p.timeline.speechEdits?.[m.id]?.words ?? {};
    const read = (offset: number, limit: number): TimedWord[] => {
      const rows = db
        .prepare(
          "SELECT n,text,start,end FROM speech_words WHERE media=? AND n>=? ORDER BY n LIMIT ?",
        )
        .all(m.id, offset, limit) as {
        n: number;
        text: string;
        start: number;
        end: number;
      }[];
      return rows.map(({ n, ...w }) => {
        const id = "w" + n;
        return { ...w, ...patches[id], id };
      });
    };
    const result: TranscriptPage = {
      status: j?.status ?? "idle",
      progress:
        j?.status === "done"
          ? 1
          : Math.min(0.99, (j?.cursor ?? 0) / Math.max(0.01, m.seconds)),
      words: [],
      total: j?.words ?? 0,
      offset: req.offset,
      ...(j?.error ? { error: j.error } : {}),
    };
    if (req.query) {
      const norm = (s: string) =>
        s
          .toLocaleLowerCase()
          .replaceAll("ё", "е")
          .replace(/[^\p{L}\p{N}]+/gu, " ")
          .trim();
      const tokens = norm(req.query).split(/\s+/).filter(Boolean);
      const buffer: { word: TimedWord; token: string }[] = [];
      let previousRange = "";
      result.matches = [];
      result.matchCount = 0;
      if (tokens.length) {
        for (let n = 0; n < result.total; n += 1000) {
          for (const word of read(n, 1000)) {
            for (const token of norm(word.text).split(" ").filter(Boolean)) {
              buffer.push({ word, token });
              if (buffer.length > tokens.length) buffer.shift();
              if (
                buffer.length !== tokens.length ||
                !tokens.every((q, i) => buffer[i].token.includes(q))
              )
                continue;
              const first = buffer[0].word,
                range = first.id + "-" + word.id;
              if (range === previousRange) continue;
              previousRange = range;
              if (
                result.matchCount >= req.offset &&
                result.matches.length < req.limit
              ) {
                const words = buffer.filter(
                  (v, i) => i === 0 || v.word.id !== buffer[i - 1].word.id,
                );
                result.matches.push({
                  first,
                  last: word,
                  offset: Number(first.id.slice(1)),
                  text: words.map((v) => v.word.text).join(" "),
                });
              }
              result.matchCount++;
            }
          }
        }
      }
    } else result.words = read(req.offset, req.limit);
    return result;
  }
  async function correlate(project: string, input: unknown) {
    const req = correlationInput.parse(input),
      p = store.get(project);
    const file = (id: string) => {
      if (!p.media.find((m) => m.id === id)?.hasAudio)
        throw Error(
          "Для автоматического выравнивания нужна звуковая дорожка в каждом выбранном исходнике",
        );
      return media.locate(project, id, "preview").file;
    };
    const master = await audioEnvelope(file(req.master), signal),
      matches: SyncMatch[] = [];
    for (const id of new Set(req.angles)) {
      if (id === req.master) continue;
      const result = correlateEnvelopes(
        master,
        await audioEnvelope(file(id), signal),
      );
      const offset =
        origin(p.timeline, req.master) +
        Math.round(result.seconds * p.timeline.fps);
      matches.push({
        media: id,
        offset,
        source: Math.max(0, -offset),
        timeline: Math.max(0, offset),
        confidence: result.confidence,
        matched: result.matched,
        overlap: result.overlap,
      });
    }
    return { master: req.master, matches };
  }
  return { transcript, correlate };
}
