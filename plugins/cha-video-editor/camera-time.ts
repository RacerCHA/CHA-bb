import type { Timeline } from "./model.ts";
export const origin = (t: Timeline, media: string) => {
  const a = t.cameras?.[media];
  return a ? a.timeline - a.source : 0;
};
export function cameraFrame(t: Timeline, media: string, frame: number) {
  const cfg = t.multicam;
  const master =
    cfg &&
    t.clips.find(
      (c) =>
        c.track === cfg.audioTrack &&
        c.media === cfg.master &&
        c.start <= frame &&
        frame < c.start + c.duration,
    );
  if (cfg && master)
    return (
      master.source +
      frame -
      master.start +
      origin(t, cfg.master) -
      origin(t, media)
    );
  return frame - origin(t, media);
}
