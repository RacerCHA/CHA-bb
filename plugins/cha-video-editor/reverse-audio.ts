import { useEffect, useRef } from "react";
import { api } from "./urls";
import { endFrame, type Project } from "./model";
// Reverse shuttle is a series of bounded stereo windows. Each buffer is scheduled on the
// audio clock and shortened by the actual decode latency, keeping it aligned with picture.
export function useReverseAudio(
  p: Project,
  frame: number,
  rate: number,
  media?: string,
  onFailure?: (s: string) => void,
) {
  const cursor = useRef(frame),
    failure = useRef(onFailure);
  cursor.current = frame;
  failure.current = onFailure;
  const fps = p.timeline.fps,
    project = p.id,
    revision = p.revision;
  useEffect(() => {
    if (rate >= 0) return;
    const abort = new AbortController(),
      ctx = new AudioContext(),
      work = new Set<AudioBufferSourceNode>();
    const speed = Math.abs(rate),
      span = Math.max(1, Math.ceil(fps * Math.min(8, 2.25 * speed)));
    let end = Math.min(
        cursor.current + 1,
        media ? Infinity : endFrame(p.timeline),
      ),
      scheduled = 0,
      timer = 0;
    async function load() {
      if (abort.signal.aborted || end <= 0) return;
      const start = Math.max(0, end - span),
        stop = end;
      const res = await fetch(api + "/shuttle-audio", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: project, revision, media, start, end }),
        signal: abort.signal,
      });
      if (!res.ok)
        throw Error(
          "Не удалось прослушать реверс: " +
            ((await res.json().catch(() => null))?.error ?? res.status),
        );
      const raw = new Int16Array(await res.arrayBuffer());
      if (abort.signal.aborted) return;
      const frames = raw.length / 2;
      if (!frames) return;
      const buffer = ctx.createBuffer(2, frames, 48000);
      for (let j = 0; j < 2; j++) {
        const ch = buffer.getChannelData(j);
        for (let i = 0; i < frames; i++)
          ch[i] = raw[(frames - 1 - i) * 2 + j] / 32768;
      }
      const now = ctx.currentTime,
        at = Math.max(scheduled, now),
        skip =
          scheduled > now ? 0 : Math.max(0, (stop - 1 - cursor.current) / fps);
      if (skip < buffer.duration) {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = speed;
        source.connect(ctx.destination);
        work.add(source);
        source.onended = () => {
          work.delete(source);
          source.disconnect();
        };
        source.start(at, skip);
        scheduled = at + (buffer.duration - skip) / speed;
      }
      end = start;
      timer = window.setTimeout(
        next,
        Math.max(
          0,
          (scheduled -
            ctx.currentTime -
            Math.min(1, (span / fps / speed) * 0.7)) *
            1000,
        ),
      );
    }
    function next() {
      void load().catch((e) => {
        if (!abort.signal.aborted) failure.current?.(String(e.message ?? e));
      });
    }
    void ctx
      .resume()
      .then(next)
      .catch((e) => {
        if (!abort.signal.aborted) failure.current?.(String(e));
      });
    return () => {
      abort.abort();
      clearTimeout(timer);
      for (const src of work) {
        src.stop();
        src.disconnect();
      }
      void ctx.close();
    };
  }, [project, revision, fps, rate, media]);
}
