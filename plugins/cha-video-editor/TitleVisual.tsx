import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent } from "react";
import type { Clip, Operation } from "./model";
import { post } from "./client";
import {
  characters,
  titleLayout,
  type TitleAtlas,
  type TitleRect,
} from "./title-layout";
import { textStyle } from "./typography";
import {
  geometryCSS,
  inverse,
  keyPatch,
  matrixAt,
  transformPoint,
} from "./geometry";
import { useInspectorGesture } from "./InspectorControl";

const fonts = new Map<string, TitleAtlas>(),
  requests = new Map<string, Promise<TitleAtlas>>();
const contains = (atlas: TitleAtlas, text: string) =>
  characters(text).every(
    (g) => g === "\n" || g === "\t" || Object.hasOwn(atlas.glyphs, g),
  );
function useFont(clip: Clip) {
  const family = clip.font ?? "Arial",
    face = clip.face ?? "normal",
    key = family + ":" + face;
  const [loaded, set] = useState<{ key: string; atlas: TitleAtlas } | null>(
      null,
    ),
    [failure, fail] = useState("");
  const cached = fonts.get(key),
    atlas =
      loaded?.key === key && contains(loaded.atlas, clip.text)
        ? loaded.atlas
        : cached && contains(cached, clip.text)
          ? cached
          : null;
  useEffect(() => {
    if (atlas) {
      fail("");
      return;
    }
    let active = true;
    const requestKey = key + "\0" + clip.text;
    let promise = requests.get(requestKey);
    if (!promise) {
      promise = post<TitleAtlas>("/title-font", {
        font: family,
        face,
        text: clip.text,
      });
      requests.set(requestKey, promise);
      void promise.finally(() => requests.delete(requestKey)).catch(() => {});
    }
    void promise
      .then((result) => {
        const old = fonts.get(key);
        const next = old
          ? {
              ...result,
              glyphs: { ...old.glyphs, ...result.glyphs },
              kern: { ...old.kern, ...result.kern },
            }
          : result;
        fonts.set(key, next);
        if (active) {
          fail("");
          set({ key, atlas: next });
        }
      })
      .catch((e) => {
        if (active) fail(String(e.message ?? e));
      });
    return () => {
      active = false;
    };
  }, [key, clip.text, atlas, family, face]);
  return { atlas, failure };
}
function BoxHandles({
  pose,
  raw,
  width,
  height,
  frame,
  rect,
}: {
  pose: Clip;
  raw: Clip;
  width: number;
  height: number;
  frame: number;
  rect: TitleRect;
}) {
  const gesture = useInspectorGesture();
  const drag = useRef<{
    id: number;
    edge: -1 | 1;
    x: number;
    rect: TitleRect;
    pose: Clip;
    clip: Clip;
    ops: Operation[] | null;
  } | null>(null);
  const preview = useRef(gesture.preview);
  preview.current = gesture.preview;
  useEffect(() => {
    const cancel = () => {
      if (drag.current) {
        drag.current = null;
        preview.current(null);
      }
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && drag.current) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("keydown", escape, true);
      cancel();
    };
  }, [gesture.identity]);
  const shape = matrixAt(pose, width, height);
  const point = (e: PointerEvent<HTMLButtonElement>, base: Clip) => {
    const r = e.currentTarget
      .closest(".cha-monitor-picture")!
      .getBoundingClientRect();
    return transformPoint(inverse(matrixAt(base, width, height)), {
      x: ((e.clientX - r.left) * width) / r.width,
      y: ((e.clientY - r.top) * height) / r.height,
    });
  };
  const change = (
    clip: Clip,
    base: TitleRect,
    edge: number,
    delta: number,
  ): Operation[] => {
    const w = Math.max(
        width * 0.05,
        Math.min(width, base.width + edge * delta),
      ),
      margin = Math.max(0, Math.min(width * 0.04, (width - w) / 2));
    const x = edge > 0 ? base.x : base.x + base.width - w,
      span = width - w - 2 * margin;
    const panX =
      span > 0
        ? Math.max(-1, Math.min(1, (2 * (x - margin)) / span - 1))
        : pose.panX;
    return [
      {
        op: "change",
        id: clip.id,
        patch: keyPatch(clip, frame, { boxWidth: w / width, panX }),
      },
    ];
  };
  return (
    <>
      {([-1, 1] as const).map((edge) => {
        const p = transformPoint(shape, {
          x: rect.x + (edge === 1 ? rect.width : 0),
          y: rect.y + rect.height / 2,
        });
        return (
          <button
            key={edge}
            type="button"
            className="cha-title-width-handle"
            style={{
              left: (p.x / width) * 100 + "%",
              top: (p.y / height) * 100 + "%",
            }}
            aria-label={
              "Ширина рамки · " + (edge < 0 ? "левый" : "правый") + " край"
            }
            title="Ширина текстовой рамки"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = {
                id: e.pointerId,
                edge,
                x: point(e, pose).x,
                rect,
                pose,
                clip: raw,
                ops: null,
              };
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d || d.id !== e.pointerId) return;
              e.stopPropagation();
              d.ops = change(d.clip, d.rect, d.edge, point(e, d.pose).x - d.x);
              gesture.preview(d.ops);
            }}
            onPointerUp={(e) => {
              const d = drag.current;
              if (!d || d.id !== e.pointerId) return;
              e.stopPropagation();
              drag.current = null;
              if (d.ops) gesture.commit(d.ops);
            }}
            onPointerCancel={() => {
              drag.current = null;
              gesture.preview(null);
            }}
            onLostPointerCapture={() => {
              if (drag.current) {
                drag.current = null;
                gesture.preview(null);
              }
            }}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.stopPropagation();
              e.preventDefault();
              gesture.commit(
                change(
                  raw,
                  rect,
                  edge,
                  (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1),
                ),
              );
            }}
          />
        );
      })}
    </>
  );
}
export function TitleVisual({
  clip,
  raw,
  width,
  height,
  frame,
  alpha,
  black,
  visible,
  editable,
}: {
  clip: Clip;
  raw: Clip;
  width: number;
  height: number;
  frame: number;
  alpha: number;
  black: number;
  visible: boolean;
  editable: boolean;
}) {
  const { atlas, failure } = useFont(clip),
    canvas = useRef<HTMLCanvasElement>(null);
  const key = JSON.stringify([clip.text, clip.layoutMode, textStyle(clip)]);
  const shape = useMemo(
    () => (atlas ? titleLayout(clip, width, height, atlas) : null),
    [atlas, width, height, key],
  );
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    el.dataset.titleReady = "false";
    if (!shape) {
      el.getContext("2d")?.clearRect(0, 0, width, height);
      return;
    }
    let active = true;
    const img = new Image();
    const url = URL.createObjectURL(
      new Blob([shape.svg], { type: "image/svg+xml" }),
    );
    img.onload = () => {
      if (active) {
        const ctx = el.getContext("2d")!;
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0);
        el.dataset.titleReady = "true";
        el.dispatchEvent(new Event("titlepaint", { bubbles: true }));
      }
      URL.revokeObjectURL(url);
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
    return () => {
      active = false;
      URL.revokeObjectURL(url);
    };
  }, [shape, width, height]);
  const r = shape?.rect;
  return (
    <>
      <canvas
        ref={canvas}
        width={width}
        height={height}
        data-signal-clip={clip.id}
        data-signal-layer="title"
        data-title-layer=""
        data-content-bounds={
          r ? [r.x, r.y, r.width, r.height].join(",") : undefined
        }
        className="cha-monitor-title"
        hidden={!visible}
        style={{
          ...geometryCSS(clip, width, height),
          opacity: alpha,
          filter: black < 1 ? `brightness(${black})` : undefined,
        }}
      />
      {failure && visible && (
        <span className="cha-monitor-notice" role="alert">
          {failure}
        </span>
      )}
      {visible && editable && r && clip.layoutMode === "box" && (
        <BoxHandles
          pose={clip}
          raw={raw}
          width={width}
          height={height}
          frame={frame}
          rect={r}
        />
      )}
    </>
  );
}
