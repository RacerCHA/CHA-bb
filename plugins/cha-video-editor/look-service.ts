import { captureInput } from "./look-model.ts";
import { programFrame } from "./engine.ts";
import { Conflict, type projectStore } from "./store.ts";
type Store = ReturnType<typeof projectStore>;
export async function captureLook(
  store: Store,
  project: string,
  input: unknown,
  source: (id: string) => string,
  signal: AbortSignal,
) {
  const a = captureInput.parse(input),
    p = store.get(project);
  if (a.revision !== p.revision) throw new Conflict();
  const clip = p.timeline.clips.find((c) => c.id === a.clip);
  if (!clip || a.frame < clip.start || a.frame >= clip.start + clip.duration)
    throw Error("Для захвата установите курсор внутри клипа");
  const jpeg = await programFrame(p, source, a.frame, signal),
    { revision, ...data } = a;
  const after = store.edit(project, revision, "Сохранить стилл и грейд", [
    {
      op: "look",
      edit: {
        action: "save",
        kind: "still",
        ...data,
        image: jpeg.toString("base64"),
      },
    },
  ]);
  return {
    revision: after.revision,
    id: a.id,
    frame: a.frame,
    clip: a.clip,
    bytes: jpeg.byteLength,
  };
}
