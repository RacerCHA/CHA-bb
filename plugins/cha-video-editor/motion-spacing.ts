import {
  buildCompositionSnapTarget,
  buildGridSnapEdges,
  extractSnapTargets,
  resolveEquidistanceGuides,
  resolveSnapAdjustment,
  snapEngagedForTravel,
} from "./vendor/openmotion/snapEngine.ts";
import type { MotionBox, MotionFrame } from "./motion-capture.ts";

export type SnapMode = "off" | "edges" | "grid" | "both";

export function motionSnap(
  frame: Pick<MotionFrame, "width" | "height" | "layers">,
  layer: MotionBox,
  dx: number,
  dy: number,
  mode: SnapMode,
  zoom: number,
  bypass = false,
) {
  const area = { left: 0, top: 0, width: frame.width, height: frame.height };
  const rect = (b: MotionBox) => ({
    left: b.x,
    top: b.y,
    width: b.w,
    height: b.h,
  });
  if (mode === "off" || bypass || !snapEngagedForTravel(dx * zoom, dy * zoom))
    return { dx, dy, guides: [], spacingGuides: [] };
  const others =
    mode === "grid"
      ? []
      : extractSnapTargets(
          frame.layers
            .filter((b) => b !== layer)
            .map((b) => ({ id: b.file + "#" + b.id, rect: rect(b) })),
        );
  const threshold = 6 / zoom;
  const snap = resolveSnapAdjustment({
    movingRect: rect(layer),
    proposedDx: dx,
    proposedDy: dy,
    threshold,
    disabled: false,
    targets:
      mode === "grid" ? [] : [buildCompositionSnapTarget(area), ...others],
    gridEdges: mode === "edges" ? undefined : buildGridSnapEdges(area, 32, 1),
  });
  const movingRect = {
    ...rect(layer),
    left: layer.x + snap.dx,
    top: layer.y + snap.dy,
  };
  // A containing stage contributes alignment edges, but has no gap to its own children.
  const neighbors = others.filter(
    (b) =>
      !(
        b.left <= layer.x &&
        b.top <= layer.y &&
        b.right >= layer.x + layer.w &&
        b.bottom >= layer.y + layer.h
      ),
  );
  return {
    ...snap,
    spacingGuides: resolveEquidistanceGuides({
      movingRect,
      targets: neighbors,
      threshold,
    }),
  };
}
