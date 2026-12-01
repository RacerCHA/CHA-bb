import { ScrubField } from "./InspectorControl";
import { useEffect, useRef, useState } from "react";
import { post, request, uploadFile } from "./client";
import type { Project, Operation } from "./model";
import { timecode } from "./model";
import { audioHz } from "./timebase";
type Session = {
  stop: () => Promise<Float32Array>;
  close: () => Promise<void>;
};
export async function openMic(): Promise<Session> {
  if (!navigator.mediaDevices?.getUserMedia)
    throw Error("Микрофон доступен в защищённом окне BB");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    },
  });
  const ctx = new AudioContext({ sampleRate: audioHz }),
    source = ctx.createMediaStreamSource(stream),
    silent = ctx.createGain();
  silent.gain.value = 0;
  const chunks: Float32Array[] = [];
  const close = async () => {
    stream.getTracks().forEach((tr) => tr.stop());
    if (ctx.state !== "closed") await ctx.close();
  };
  try {
    const code = `
      class Voice extends AudioWorkletProcessor {
        constructor() {
          super(); this.active = true; this.buffer = new Float32Array(4096); this.length = 0;
          this.port.onmessage = () => { this.active = false; this.flush(); this.port.postMessage(null); };
        }
        flush() {
          if (!this.length) return;
          const block = this.buffer.slice(0, this.length);
          this.port.postMessage(block, [block.buffer]); this.length = 0;
        }
        process(inputs) {
          const channel = inputs[0]?.[0];
          if (this.active && channel) {
            let read = 0;
            while (read < channel.length) {
              const count = Math.min(channel.length - read, this.buffer.length - this.length);
              this.buffer.set(channel.subarray(read, read + count), this.length);
              read += count; this.length += count;
              if (this.length === this.buffer.length) this.flush();
            }
          }
          return this.active;
        }
      }
      registerProcessor("cha-voice", Voice);
    `;
    const url = URL.createObjectURL(
      new Blob([code], { type: "text/javascript" }),
    );
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    const node = new AudioWorkletNode(ctx, "cha-voice");
    let stopped: () => void = () => {};
    node.port.onmessage = (e) => {
      if (e.data === null) stopped();
      else chunks.push(e.data);
    };
    source.connect(node).connect(silent).connect(ctx.destination);
    await ctx.resume();
    return {
      close,
      stop: async () => {
        await new Promise<void>((resolve) => {
          stopped = resolve;
          node.port.postMessage("stop");
        });
        await close();
        const count = chunks.reduce((n, c) => n + c.length, 0),
          samples = new Float32Array(count);
        let at = 0;
        for (const c of chunks) {
          samples.set(c, at);
          at += c.length;
        }
        return samples;
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}
export function wavTake(samples: Float32Array, adjust: number) {
  const first = Math.max(0, -adjust),
    pad = Math.max(0, adjust),
    length = Math.max(0, samples.length - first) + pad;
  if (!length) throw Error("Запись пуста");
  const binary = new ArrayBuffer(44 + length * 3),
    v = new DataView(binary);
  const tag = (offset: number, s: string) =>
    [...s].forEach((c, i) => v.setUint8(offset + i, c.charCodeAt(0)));
  tag(0, "RIFF");
  v.setUint32(4, binary.byteLength - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, audioHz, true);
  v.setUint32(28, audioHz * 3, true);
  v.setUint16(32, 3, true);
  v.setUint16(34, 24, true);
  tag(36, "data");
  v.setUint32(40, length * 3, true);
  for (let i = first; i < samples.length; i++) {
    const n = Math.round(Math.max(-1, Math.min(1, samples[i])) * 8388607),
      b = 44 + (pad + i - first) * 3;
    v.setUint8(b, n);
    v.setUint8(b + 1, n >> 8);
    v.setUint8(b + 2, n >> 16);
  }
  return new Blob([binary], { type: "audio/wav" });
}
export function Voiceover({
  project,
  frame,
  play,
  refresh,
}: {
  project: Project;
  frame: number;
  play: (v: boolean) => void;
  refresh: () => Promise<void>;
}) {
  const session = useRef<Session | null>(null),
    begin = useRef({ frame: 0, seq: "main" }),
    alive = useRef(true);
  const [state, setState] = useState<
      "idle" | "arming" | "recording" | "saving"
    >("idle"),
    [adjust, setAdjust] = useState(0),
    [message, setMessage] = useState("");
  const finishOnClose = useRef<() => void>(() => {});
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (session.current) finishOnClose.current();
    };
  }, []);
  async function capture() {
    setMessage("");
    if (state === "recording" && session.current) {
      play(false);
      setState("saving");
      try {
        const mic = session.current;
        session.current = null;
        const samples = await mic.stop(),
          blob = wavTake(samples, adjust);
        const filename =
          "Закадр " +
          timecode(begin.current.frame, project.timeline).replace(
            /[:;]/g,
            "-",
          ) +
          " " +
          Date.now() +
          ".wav";
        const id = await uploadFile(
          project.id,
          new File([blob], filename, { type: "audio/wav" }),
          () => {},
        );
        let saved: Project | undefined;
        for (let i = 0; i < 240; i++) {
          const p = await request<
            Project & {
              imports: { id: string; state: string; error?: string }[];
            }
          >("/project?id=" + project.id);
          if (p.media.some((m) => m.id === id)) {
            saved = p;
            break;
          }
          const job = p.imports.find((j) => j.id === id);
          if (job?.state === "failed")
            throw Error(job.error || "Ошибка подготовки записи");
          await new Promise((r) => setTimeout(r, 250));
        }
        if (
          !saved ||
          (saved.timeline.sequences?.active ?? "main") !== begin.current.seq
        )
          throw Error(
            "Запись сохранена в медиатеке. Откройте исходную секвенцию для размещения",
          );
        const track = crypto.randomUUID(),
          clip = crypto.randomUUID(),
          duration = Math.max(
            1,
            Math.ceil(
              (((blob.size - 44) / 3) * saved.timeline.fps) / audioHz - 1e-8,
            ),
          );
        const ops: Operation[] = [
          { op: "addTrack", id: track, kind: "audio", name: "Закадр" },
          {
            op: "add",
            clip: {
              id: clip,
              track,
              media: id,
              start: begin.current.frame,
              duration,
            },
          },
          {
            op: "mixer",
            edit: {
              action: "strip",
              scope: "track",
              id: track,
              patch: { bus: "DX" },
            },
          },
        ];
        await post("/edit", {
          id: project.id,
          revision: saved.revision,
          operations: ops,
        });
        await refresh();
        setMessage(
          "Записано " +
            ((blob.size - 44) / 3).toLocaleString("ru") +
            " сэмплов · DX",
        );
      } catch (e) {
        setMessage((e as Error).message);
      } finally {
        if (alive.current) setState("idle");
      }
      return;
    }
    setState("arming");
    play(false);
    try {
      const mic = await openMic();
      if (!alive.current) {
        await mic.close();
        return;
      }
      session.current = mic;
      begin.current = {
        frame,
        seq: project.timeline.sequences?.active ?? "main",
      };
      setState("recording");
      play(true);
    } catch (e) {
      setState("idle");
      setMessage((e as Error).message);
    }
  }
  finishOnClose.current = () => {
    void capture();
  };
  return (
    <details className="cha-mix-block">
      <summary>Запись закадра</summary>
      <small>
        Моно PCM · 48 кГц · 24 бит · старт{" "}
        {timecode(
          state === "recording" ? begin.current.frame : frame,
          project.timeline,
        )}
      </small>
      <ScrubField draftOnly label="Компенсация" value={adjust} min={-48000} max={48000} unit="сэмпл" disabled={state!=="idle"} onCommit={setAdjust} />
      <button
        type="button"
        disabled={state === "arming" || state === "saving"}
        onClick={() => void capture()}
      >
        {state === "idle"
          ? "Записать с микрофона"
          : state === "recording"
            ? "Остановить и сохранить"
            : state === "arming"
              ? "Подключение микрофона…"
              : "Сохранение…"}
      </button>
      {message && <output>{message}</output>}
    </details>
  );
}
