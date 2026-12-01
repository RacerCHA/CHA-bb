import { useEffect, useRef, useState } from "react";
import { uploadFile, request } from "./client";
import { openMic, wavTake } from "./Voiceover";
import type { Project } from "./model";

export function SpeechCapture({
  project,
  ready,
}: {
  project: string;
  ready: (id: string) => Promise<void>;
}) {
  const session = useRef<Awaited<ReturnType<typeof openMic>> | null>(null);
  const live = useRef(false);
  const [phase, setPhase] = useState<
    "idle" | "arming" | "recording" | "saving"
  >("idle");
  const [error, setError] = useState("");
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      void session.current?.close();
      session.current = null;
    };
  }, []);
  async function record() {
    setError("");
    try {
      if (phase === "idle") {
        setPhase("arming");
        const mic = await openMic();
        if (!live.current) {
          await mic.close();
          return;
        }
        session.current = mic;
        setPhase("recording");
        return;
      }
      if (!session.current || phase !== "recording") return;
      setPhase("saving");
      const samples = await session.current.stop();
      session.current = null;
      const name =
        "Речевая заметка " +
        new Date().toISOString().replaceAll(":", "-") +
        ".wav";
      await uploadFile(
        project,
        new File([wavTake(samples, 0)], name, { type: "audio/wav" }),
        () => {},
      );
      for (let i = 0; i < 100; i++) {
        const p = await request<Project>("/project?id=" + project);
        const m = p.media.find((x) => x.name === name);
        if (m) {
          if (live.current) await ready(m.id);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw Error("Запись загружена. Проверьте обработку в медиатеке.");
    } catch (e) {
      if (live.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (live.current && !session.current) setPhase("idle");
    }
  }
  return (
    <div>
      <button
        disabled={phase === "arming" || phase === "saving"}
        onClick={record}
      >
        {
          {
            idle: "Записать речевой исходник",
            arming: "Подключение микрофона…",
            recording: "Сохранить запись",
            saving: "Сохранение WAV…",
          }[phase]
        }
      </button>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
