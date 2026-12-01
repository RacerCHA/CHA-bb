import { ScrubField } from "./InspectorControl";
import { DeliveryColor } from "./ColorManagementPanel";
import { useState, type ReactNode } from "react";
import { post, request } from "./client";
import { api } from "./urls";
import { deliverySpec, presets, type DeliverySpec } from "./delivery";
import { endFrame, type Project, type Job } from "./model";
import { subtitleTracks } from "./subtitles";
import { Fold } from "./EditorControls";
type Pair = readonly [string, string];
function Choice({
  label,
  items,
  value,
  set,
}: {
  label: string;
  items: readonly (string | Pair)[];
  value: string;
  set: (v: string) => void;
}) {
  return (
    <label className="cha-field">
      <span>{label}</span>
      <select value={value} onChange={(e) => set(e.target.value)}>
        {items.map((i) => {
          const [key, name] = typeof i === "string" ? [i, i] : i;
          return (
            <option key={key} value={key}>
              {name}
            </option>
          );
        })}
      </select>
    </label>
  );
}
export function JobControls({ project, job }: { project: string; job: Job }) {
  const [busy, wait] = useState(false),
    [result, show] = useState<ReactNode>(null);
  async function run(action: string) {
    wait(true);
    try {
      const d = await post<any>("/deliver", {
        id: project,
        request: { action, job: job.id, ...(action==="delete"?{revision:(await request<Project>("/project?id="+project)).revision}:{}) },
      });
      if (action === "qc")
        show(
          <div>
            <p>
              {d.frames ?? "—"} кадр. · {d.durationSeconds} с · {d.channels}{" "}
              кан. · {d.integratedLUFS ?? "−∞"} LUFS · {d.truePeakDBTP ?? "−∞"}{" "}
              dBTP
            </p>
            {d.candidates.map((c: any, i: number) => (
              <div key={i}>
                {c.kind === "black" ? "Чёрный" : "Стоп-кадр"} · {c.inTC} —{" "}
                {c.outTC}
              </div>
            ))}
          </div>,
        );
      else if (action === "inspect")
        show(
          <div>
            <p>
              {d.spec
                ? presets[d.spec.preset as DeliverySpec["preset"]].name
                : "Быстрый экспорт"}{" "}
              · {d.spec?.stem ?? "master"} · {d.spec?.layout ?? "native"}
            </p>
            {d.output && <small>{d.output}</small>}
            {d.sidecars.map((f: any) => (
              <p key={f.track}>
                <a
                  download
                  href={
                    api +
                    "/delivery-caption?" +
                    new URLSearchParams({
                      project,
                      job: job.id,
                      track: f.track,
                    })
                  }
                >
                  {f.language} · {f.filename}
                </a>
              </p>
            ))}
          </div>,
        );
      else
        show(
          action === "retry" ? "Добавлена копия задания" : action === "delete" ? "Экспорт перемещён в корзину" : "Задание отменено",
        );
    } catch (e) {
      show(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="ve-deliver-job">
      <button disabled={busy} onClick={() => run("inspect")}>
        Параметры и файлы
      </button>
      {job.status === "done" && (
        <button disabled={busy} onClick={() => run("qc")}>
          Полный QC
        </button>
      )}
      <button
        disabled={busy}
        onClick={() =>
          run(["queued", "running"].includes(job.status) ? "cancel" : "retry")
        }
      >
        {["queued", "running"].includes(job.status) ? "Отменить" : "Повторить"}
      </button>
      {!(["queued","running"].includes(job.status))&&<button disabled={busy} onClick={()=>run("delete")}>В корзину</button>}
      {result && <output>{result}</output>}
    </div>
  );
}
function RemovedExports({p}:{p:Project}){
  const [jobs,set]=useState<{id:string;format:string;revision:number}[]>([]),[error,report]=useState("");
  const load=async()=>{try{set((await post<{jobs:typeof jobs}>("/deliver",{id:p.id,request:{action:"deleted"}})).jobs);}catch(e){report(String(e));}};
  return <details onToggle={e=>{if(e.currentTarget.open)void load();}}><summary>Корзина экспортов</summary>{!jobs.length&&<small>Пусто</small>}{jobs.map(j=><p key={j.id}>{j.format} · r{j.revision} <button onClick={async()=>{try{await post("/deliver",{id:p.id,request:{action:"restore",revision:p.revision,job:j.id}});await load();}catch(e){report(String(e));}}}>Восстановить</button></p>)}{error&&<small role="alert">{error}</small>}</details>;
}
export function DeliverPanel({ p }: { p: Project }) {
  const [colorOutput, setColorOutput] = useState("sequence");
  const t = p.timeline,
    [preset, setPreset] = useState<DeliverySpec["preset"]>("web"),
    [range, setRange] = useState("sequence"),
    [first, setFirst] = useState(t.sequenceRange?.in ?? 0),
    [last, setLast] = useState(t.sequenceRange?.out ?? endFrame(t)),
    [item, setItem] = useState(""),
    [handles, setHandles] = useState(0),
    [layout, setLayout] = useState("native"),
    [fps, setFps] = useState("source"),
    [hz, setHz] = useState("48000"),
    [channels, setChannels] = useState("stereo"),
    [pcm, setPcm] = useState("24"),
    [bitrate, setBitrate] = useState(0),
    [stem, setStem] = useState("master"),
    [mode, setMode] = useState("off"),
    [languages, langs] = useState<string[]>([]),
    [fmt, setFmt] = useState("srt"),
    [result, show] = useState(""),
    [busy, wait] = useState(false);
  const ids: Pair[] =
    range === "marker"
      ? t.markers.filter((m) => m.end !== undefined).map((m) => [m.id, m.label])
      : t.clips.map((c) => [
          c.id,
          (c.text || p.media.find((m) => m.id === c.media)?.name || c.id) +
            " · " +
            c.start,
        ]);
  const number = (label: string, value: number, set: (v: number) => void) => (
    <ScrubField draftOnly label={label} value={value} min={0} step={1} onCommit={set} />
  );
  async function submit(action: "preflight" | "queue") {
    wait(true);
    try {
      const spec = {
        preset,
        colorOutput: preset === "audio" ? "sequence" : colorOutput,
        range:
          range === "inout"
            ? { type: range, first, last }
            : range === "marker"
              ? { type: range, id: item || ids[0]?.[0] }
              : range === "clip"
                ? { type: range, id: item || ids[0]?.[0], handles }
                : { type: "sequence" },
        fps,
        audioRate: +hz,
        channels,
        pcm,
        bitrateKbps: bitrate || undefined,
        stem: preset === "audio" ? stem : "master",
        captions: { mode, tracks: languages, format: fmt },
      };
      const items = (
        layout === "both" ? ["horizontal", "vertical"] : [layout]
      ).map((l) => deliverySpec.parse({ ...spec, layout: l }));
      const r = await post<any>("/deliver", {
        id: p.id,
        request: {
          action,
          ...(action === "queue" ? { revision: p.revision } : {}),
          items,
        },
      });
      show(
        action === "queue"
          ? "В очереди · " + r.jobs.length
          : r.items
              .map(
                (v: any) =>
                  (v.ok ? "Готово к сдаче" : "Требует проверки") +
                  " · " +
                  v.width +
                  " × " +
                  v.height +
                  " · " +
                  v.frames +
                  " кадр. · свободно " +
                  (v.availableBytes / 2 ** 30).toFixed(1) +
                  " ГБ · оценка " +
                  Math.ceil(v.estimatedBytes / 2 ** 20) +
                  " МБ" +
                  (v.missing.length
                    ? " · offline " + v.missing.join(", ")
                    : ""),
              )
              .join("\n"),
      );
    } catch (e) {
      show(e instanceof Error ? e.message : String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <Fold label="Настройки сдачи">
      <RemovedExports p={p}/>
      <Choice
        label="Пресет"
        value={preset}
        set={(v) => setPreset(v as typeof preset)}
        items={Object.entries(presets).map(([id, p]) => [id, p.name])}
      />
      <Choice
        label="Диапазон"
        value={range}
        set={(v) => {
          setRange(v);
          setItem("");
        }}
        items={[
          ["sequence", "Вся секвенция"],
          ["inout", "In / Out"],
          ["marker", "Маркер диапазона"],
          ["clip", "Отдельный клип"],
        ]}
      />
      {range === "inout" && (
        <>
          {number("In · кадр", first, setFirst)}
          {number("Out · исключая", last, setLast)}
        </>
      )}
      {(range === "marker" || range === "clip") && (
        <Choice
          label="Объект"
          value={item || ids[0]?.[0] || ""}
          set={setItem}
          items={ids}
        />
      )}{" "}
      {range === "clip" && number("Запас · кадры", handles, setHandles)}
      {preset !== "audio" && (
        <>
          <DeliveryColor value={colorOutput} set={setColorOutput} />
          <Choice
            label="Кадр"
            value={layout}
            set={setLayout}
            items={[
              ["native", "Секвенция"],
              ["horizontal", "Горизонтальный"],
              ["vertical", "Вертикальный"],
              ["both", "Оба варианта"],
            ]}
          />
          <Choice
            label="Частота"
            value={fps}
            set={setFps}
            items={[
              ["source", "Секвенция"],
              "24",
              "25",
              "30",
              "50",
              "60",
              "24000/1001",
              "30000/1001",
              "60000/1001",
            ]}
          />
          {(preset === "web" || preset === "hevc") &&
            number("кбит/с · 0 авто", bitrate, setBitrate)}
        </>
      )}
      {preset === "audio" && (
        <Choice
          label="Шина"
          items={["master", "DX", "MX", "FX"]}
          value={stem}
          set={setStem}
        />
      )}
      <Choice
        label="Частота · Гц"
        items={["44100", "48000", "96000"]}
        value={hz}
        set={setHz}
      />
      <Choice
        label="Каналы"
        items={["mono", "stereo"]}
        value={channels}
        set={setChannels}
      />
      {["audio", "master", "alpha"].includes(preset) && (
        <Choice
          label="PCM · бит"
          items={["16", "24"]}
          value={pcm}
          set={setPcm}
        />
      )}
      <Choice
        label="Субтитры"
        value={mode}
        set={setMode}
        items={[
          ["off", "Выключить"],
          ["burn", "Прожечь"],
          ["embed", "Встроить"],
          ["sidecar", "Отдельный файл"],
        ]}
      />
      {mode !== "off" &&
        subtitleTracks(t).map((tr) => (
          <label key={tr.id}>
            <input
              type="checkbox"
              checked={languages.includes(tr.id)}
              onChange={(e) =>
                langs(
                  e.target.checked
                    ? [...languages, tr.id]
                    : languages.filter((id) => id !== tr.id),
                )
              }
            />
            {tr.name} · {tr.subtitle.language}
          </label>
        ))}
      {mode === "sidecar" && (
        <Choice label="Файл" items={["srt", "vtt"]} value={fmt} set={setFmt} />
      )}
      <div className="ve-deliver-job">
        <button disabled={busy} onClick={() => submit("preflight")}>
          Проверить сдачу
        </button>
        <button disabled={busy} onClick={() => submit("queue")}>
          В очередь
        </button>
      </div>
      <output>{result}</output>
    </Fold>
  );
}
