import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { mediaService } from "./media-service.ts";
import { z } from "zod";
const exec = promisify(execFile);
type DB = ReturnType<BbPluginApi["storage"]["database"]>;
const ffmpeg =
  ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find(existsSync) ??
  "ffmpeg";
export const speechInput = z.strictObject({
  media: z.uuid(),
  start: z.number().min(0).max(86400),
  seconds: z.number().min(0.1).max(24),
});
export type Speech = {
  text: string;
  words: { text: string; start: number; end: number }[];
};
export const speechMigrations = [
  "CREATE TABLE transcripts(media TEXT,start REAL,seconds REAL,result TEXT NOT NULL,PRIMARY KEY(media,start,seconds))",
];
const script = `
from dataclasses import asdict
import json,sys,torch,gigaam
torch.set_num_threads(3)
model=gigaam.load_model("v3_e2e_rnnt",device="cpu",fp16_encoder=False)
r=model.transcribe(sys.argv[1],word_timestamps=True)
print(json.dumps({"text":r.text,"words":[asdict(w) for w in (r.words or [])]},ensure_ascii=False))
`;
export function reviewService(
  bb: BbPluginApi,
  db: DB,
  media: ReturnType<typeof mediaService>,
) {
  let recognizing = false;
  async function speech(project: string, raw: unknown, signal: AbortSignal) {
    const { media: id, start, seconds } = speechInput.parse(raw);
    const preview = media.locate(project, id, "preview");
    const cached = db
      .prepare(
        "SELECT result FROM transcripts WHERE media=? AND start=? AND seconds=?",
      )
      .get(id, start, seconds) as { result: string } | undefined;
    if (cached) return JSON.parse(cached.result) as Speech;
    if (recognizing)
      throw Error(
        "Идёт распознавание другого отрывка. Повторите через несколько секунд",
      );
    const python =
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
    const weights = path.join(os.homedir(), ".cache", "gigaam");
    if (
      !existsSync(python) ||
      !["v3_e2e_rnnt.ckpt", "v3_e2e_rnnt_tokenizer.model"].every((f) =>
        existsSync(path.join(weights, f)),
      )
    )
      throw Error(
        "Локальная русская расшифровка требует установленный движок GigaAM v3 из голосового ввода BB",
      );
    recognizing = true;
    let dir: string | undefined;
    try {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), "cha-ve-speech-"));
      const wav = path.join(dir, "audio.wav");
      await exec(
        ffmpeg,
        [
          "-nostdin",
          "-v",
          "error",
          "-ss",
          String(start),
          "-i",
          preview.file,
          "-t",
          String(seconds),
          "-vn",
          "-ac",
          "1",
          "-ar",
          "16000",
          wav,
        ],
        { signal, timeout: 60000 },
      );
      const { stdout } = await exec(python, ["-c", script, wav], {
        signal,
        timeout: 120000,
        maxBuffer: 2 * 1024 * 1024,
      });
      const result: Speech = JSON.parse(stdout.trim().split("\n").at(-1)!);
      for (const word of result.words) {
        word.start += start;
        word.end += start;
      }
      db.prepare("INSERT OR REPLACE INTO transcripts VALUES(?,?,?,?)").run(
        id,
        start,
        seconds,
        JSON.stringify(result),
      );
      return result;
    } finally {
      recognizing = false;
      if (dir) await fs.rm(dir, { recursive: true, force: true });
    }
  }
  async function still(
    project: string,
    id: string,
    sec: number,
    kind: "media" | "export",
    signal: AbortSignal,
  ) {
    const file = await media.playback(
      project,
      id,
      kind === "media" ? "preview" : "export",
    );
    if (file.mime.startsWith("audio/")) {
      if (kind === "media")
        return fs.readFile(media.locate(project, id, "thumb").file);
      const { stdout } = await exec(
        ffmpeg,
        [
          "-nostdin",
          "-v",
          "error",
          "-ss",
          String(sec),
          "-t",
          "2",
          "-i",
          file.file,
          "-filter_complex",
          "showwavespic=s=640x180:colors=0x74d7bd",
          "-frames:v",
          "1",
          "-c:v",
          "mjpeg",
          "-f",
          "image2pipe",
          "pipe:1",
        ],
        { encoding: "buffer", signal, timeout: 30000 },
      );
      if (!stdout.length) throw Error("За этим таймкодом нет звука");
      return stdout;
    }
    const { stdout } = await exec(
      ffmpeg,
      [
        "-nostdin",
        "-v",
        "error",
        "-ss",
        String(file.mime.startsWith("image/") ? 0 : sec),
        "-i",
        file.file,
        "-frames:v",
        "1",
        "-vf",
        "scale=800:800:force_original_aspect_ratio=decrease:out_color_matrix=bt601:out_range=pc",
        "-c:v",
        "mjpeg",
        "-q:v",
        "4",
        "-f",
        "image2pipe",
        "pipe:1",
      ],
      {
        encoding: "buffer",
        signal,
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    if (!stdout.length) throw Error("За этим таймкодом нет кадра");
    return stdout;
  }
  async function qc(
    project: string,
    id: string,
    start: number,
    signal: AbortSignal,
  ) {
    const { file } = media.locate(project, id, "export");
    const ffprobe =
      ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe"].find(
        existsSync,
      ) ?? "ffprobe";
    const { stdout } = await exec(
      ffprobe,
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration,size:stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,sample_rate,channels",
        "-of",
        "json",
        file,
      ],
      { signal, timeout: 20000 },
    );
    const info = JSON.parse(stdout);
    const duration = Number(info.format.duration);
    if (start >= duration)
      throw Error("Выбранный таймкод выходит за конец файла");
    const span = Math.min(30, duration - start);
    const { stderr } = await exec(
      ffmpeg,
      [
        "-nostdin",
        "-hide_banner",
        "-ss",
        String(start),
        "-i",
        file,
        "-t",
        String(span),
        "-map",
        "0:a:0",
        "-vn",
        "-af",
        "ebur128=peak=true",
        "-f",
        "null",
        "-",
      ],
      { signal, timeout: 45000, maxBuffer: 2 * 1024 * 1024 },
    );
    const summary = stderr.split("Summary:").at(-1) ?? "";
    const value = (re: RegExp) => {
      const x = re.exec(summary)?.[1];
      return x && Number.isFinite(Number(x)) ? Number(x) : null;
    };
    return {
      duration,
      bytes: Number(info.format.size),
      streams: info.streams,
      start,
      span,
      lufs: value(/I:\s+([-\d.]+) LUFS/),
      peak: value(/Peak:\s+([-\d.]+) dBFS/),
    };
  }
  return { speech, still, qc };
}
