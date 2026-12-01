import {GradeInspector} from "./GradeInspector";
import { useRef, useState } from "react";
import type { Clip, Operation, Project } from "./model";
import { parseCube } from "./finishing";
import { CurveGraph } from "./CurveGraph";
import { SignalScopes } from "./SignalScopes";
import "./finishing.css";
type Props = {
  project: Project;
  clip?: Clip;
  frame: number;
  onFrame: (n: number) => void;
  submit: (ops: Operation[]) => void;
  locked?: boolean;
};
export function FinishingInspector({
  project,
  clip,
  frame,
  onFrame,
  submit,
  locked,
}: Props) {
  const [tab, setTab] = useState<"curve" | "color" | "grade" | "scopes">("curve"),
    [issue, setIssue] = useState(""),
    [library, setLibrary] = useState("");
  const input = useRef<HTMLInputElement>(null),
    asset = project.media.find((m) => m.id === clip?.media),
    track = project.timeline.tracks.find((t) => t.id === clip?.track);
  const tables = project.timeline.luts ?? [];
  const active =
    library && tables.some((t) => t.id === library)
      ? library
      : (tables[0]?.id ?? "");
  const importFile = async (file?: File) => {
    if (!file) return;
    try {
      if (file.size > 16e6) throw Error("Файл больше 16 МБ");
      const cube = await file.text();
      parseCube(cube);
      const id = crypto.randomUUID(),
        ops: Operation[] = [
          { op: "importLut", id, name: file.name.slice(0, 120), cube },
        ];
      if (clip && track?.kind === "video" && !locked)
        ops.push({ op: "change", id: clip.id, patch: { lut: id } });
      setIssue("");
      setLibrary(id);
      submit(ops);
    } catch (e) {
      setIssue((e as Error).message);
    }
  };
  return (
    <section className="cha-finishing" aria-label="Анимация, цвет и измерения">
      <div className="cha-finish-tabs">
        {(["curve", "grade", "color", "scopes"] as const).map((k) => (
          <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
            {{ curve: "Ключи", grade:"Грейд", color: "3D LUT", scopes: "Приборы" }[k]}
          </button>
        ))}
      </div>
      {tab === "curve" &&
        (clip ? (
          <CurveGraph
            key={clip.id}
            clip={clip}
            frame={frame}
            onFrame={onFrame}
            locked={locked}
            audio={!!asset?.hasAudio}
            visual={track?.kind !== "audio"}
            commit={(patch) => submit([{ op: "change", id: clip.id, patch }])}
          />
        ) : (
          <p>Выберите клип на таймлайне для анимации.</p>
        ))}
      {tab==="grade"&&(clip&&track?.kind==="video"?<GradeInspector key={clip.id} project={project} clip={clip} frame={frame} locked={locked} submit={submit}/>:<p>Выберите видеоклип для цветокоррекции.</p>)}
      {tab === "color" && (
        <div className="cha-lut-panel">
          <input
            type="file"
            accept=".cube"
            ref={input}
            hidden
            onChange={(e) => {
              void importFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <div className="cha-finish-tools">
            <button onClick={() => input.current?.click()}>Импорт .cube</button>
            <button
              disabled={!active}
              onClick={() => submit([{ op: "removeLut", id: active }])}
            >
              Удалить LUT из проекта
            </button>
          </div>
          {tables.length > 0 && (
            <label>
              Библиотека
              <select
                value={active}
                onChange={(e) => setLibrary(e.target.value)}
              >
                {tables.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {asset && clip && track?.kind === "video" && (
            <fieldset disabled={locked}>
              <label>
                Для этого клипа
                <select
                  value={
                    clip.lut === undefined ? "$camera" : (clip.lut ?? "$off")
                  }
                  onChange={(e) => {
                    const v = e.target.value;
                    submit(
                      v === "$camera"
                        ? [{ op: "inheritLut", id: clip.id }]
                        : [
                            {
                              op: "change",
                              id: clip.id,
                              patch: { lut: v === "$off" ? null : v },
                            },
                          ],
                    );
                  }}
                >
                  <option value="$camera">LUT камеры</option>
                  <option value="$off">Без LUT</option>
                  {tables.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Камера · {asset.name}
                <select
                  value={project.timeline.cameraLuts?.[asset.id] ?? ""}
                  onChange={(e) =>
                    submit([
                      {
                        op: "cameraLut",
                        media: asset.id,
                        lut: e.target.value || null,
                      },
                    ])
                  }
                >
                  <option value="">Без LUT</option>
                  {tables.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
            </fieldset>
          )}
          {issue && <small role="alert">{issue}</small>}
        </div>
      )}
      {tab === "scopes" && (
        <SignalScopes submit={submit} project={project} clip={clip} frame={frame} />
      )}
    </section>
  );
}
