import { proxyColorVersion } from "./color-sdr.ts";
import type { Media } from "./model";
export const api = "/api/v1/plugins/cha-video-editor/http";
const fileUrl = (project: string, id: string, type: string) =>
  api + "/file?" + new URLSearchParams({ project, id, type });
export function previewUrl(project: string, media: Media) {
  if (media.colorPreview)
    return (
      api +
      "/color-preview?" +
      new URLSearchParams({
        project,
        sequence: media.colorPreview.sequence,
        start: String(media.colorPreview.start),
        revision: String(media.colorPreview.revision),
      })
    );
  if (media.cacheFile)
    return (
      api +
      "/work-file?" +
      new URLSearchParams({ project, id: media.cacheFile, kind: "cache" })
    );
  if (media.mixPreview)
    return (
      api +
      "/mix-preview?" +
      new URLSearchParams({
        project,
        sequence: media.mixPreview.sequence,
        revision: String(media.mixPreview.revision),
      })
    );
  if (media.derivedPreview)
    return (
      api +
      "/derived?" +
      new URLSearchParams({
        project,
        clip: media.derivedPreview.clip,
        sequence: media.derivedPreview.sequence,
        revision: String(media.derivedPreview.revision),
      })
    );
  return (
    fileUrl(project, media.id, media.playbackProfile ?? "preview") +
    "&color=" +
    proxyColorVersion
  );
}
export const thumbUrl = (project: string, id: string) =>
  fileUrl(project, id, "thumb") + "&color=" + proxyColorVersion;
export const exportUrl = (project: string, id: string) =>
  fileUrl(project, id, "export");
