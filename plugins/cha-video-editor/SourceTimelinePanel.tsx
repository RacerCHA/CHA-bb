import { ScrubField } from "./InspectorControl";
import { useState } from "react";
import type { Clip, Media, Operation, Project } from "./model";
import { Fold, Action } from "./EditorControls";
import {
  sourcePatching,
  projectUsages,
  type SourceEdit,
} from "./sequence-edit";
import { formatTimecode, sourceTimecode } from "./timebase";
import "./sequence-edit.css";
type Props = {
  project: Project;
  source?: Media;
  cursor?: number;
  frame: number;
  clip?: Clip;
  group: string[];
  busy: boolean;
  execute: (kind: SourceEdit["kind"], resolve?: SourceEdit["resolve"]) => void;
  conflict?: SourceEdit["kind"] | null;
  match: () => void;
  seek: (f: number) => void;
  mark: (side: "in" | "out") => void;
  use: (clip: string, track: string, frame: number, sequence: string) => void;
  submit: (ops: Operation[]) => void;
  tab: "edit" | "uses";
  setTab: (s: "edit" | "uses") => void;
};
const modes = {
  insert: "Вставить",
  overwrite: "Перезаписать",
  append: "В конец",
  replace: "Заменить клип",
  top: "Поверх",
};
const answers: { key: NonNullable<SourceEdit["resolve"]>; text: string }[] = [
  { key: "fit", text: "Уместить по скорости" },
  { key: "sourceOut", text: "Пересчитать Source OUT" },
  { key: "sourceIn", text: "Пересчитать Source IN" },
  { key: "sequenceOut", text: "Пересчитать Sequence OUT" },
  { key: "sequenceIn", text: "Пересчитать Sequence IN" },
];
export function SourceTimelinePanel({
  project,
  source,
  cursor,
  frame,
  clip,
  group,
  busy,
  execute,
  match,
  seek,
  mark,
  use: jump,
  submit,
  tab,
  setTab,
  conflict,
}: Props) {
  const { timeline: t } = project,
    r = t.sequenceRange ?? {},
    route = sourcePatching(t);
  const complete = r.in !== undefined && r.out !== undefined;
  const [name, setName] = useState(""),
    [search, setSearch] = useState(""),
    [onlyHere, setOnly] = useState(false),
    [n, setN] = useState(1),
    [gain, setGain] = useState(0);
  const [edge, setEdge] = useState<"in" | "out">("out"),
    [linked, setLinked] = useState(true),
    [roll, setRoll] = useState(true);
  const tc = (n: number) => formatTimecode(n, t),
    usage = source ? projectUsages(t, source.id, cursor) : [];
  const button = (label: string, click: () => void, disabled = false) => (
    <button type="button" disabled={busy || disabled} onClick={click}>
      {label}
    </button>
  );
  return (
    <div className="cha-editdesk">
      <nav aria-label="Исходник и таймлайн">
        <button aria-pressed={tab === "edit"} onClick={() => setTab("edit")}>
          Монтаж
        </button>
        <button aria-pressed={tab === "uses"} onClick={() => setTab("uses")}>
          Использование
        </button>
      </nav>
      {tab === "uses" ? (
        <>
          <b>{source?.name ?? "Выберите исходник"}</b>
          <label>
            <input
              type="checkbox"
              checked={onlyHere}
              onChange={(e) => setOnly(e.target.checked)}
            />{" "}
            Только этот кадр исходника
          </label>
          <div className="cha-ed-index">
            {usage
              .filter((u) => !onlyHere || u.match !== null)
              .map((u) => (
                <button
                  key={u.sequence + u.clip}
                  onClick={() =>
                    jump(u.clip, u.track, u.match ?? u.start, u.sequence)
                  }
                >
                  <b>
                    {u.sequenceName} · {u.trackName}
                  </b>
                  <span>
                    {formatTimecode(u.start, u.tcBase)} –{" "}
                    {formatTimecode(u.end - 1, u.tcBase)}
                  </span>
                  <small>
                    Source {sourceTimecode(u.sourceIn, source, u.tcBase)} –{" "}
                    {sourceTimecode(u.sourceOut - 1, source, u.tcBase)}
                  </small>
                </button>
              ))}
          </div>
          {!usage.some((u) => !onlyHere || u.match !== null) && (
            <small>Вхождений в проекте нет.</small>
          )}
        </>
      ) : (
        <>
          <Fold label="Диапазон секвенции">
            <div className="cha-ed-bound">
              {(["in", "out"] as const).map((key) => (
                <div key={key}>
                  {button(key.toUpperCase(), () => mark(key))}
                  {button(
                    r[key] === undefined
                      ? "—"
                      : tc(r[key]! - (key === "out" ? 1 : 0)),
                    () => seek(r[key]! - (key === "out" ? 1 : 0)),
                    r[key] === undefined,
                  )}
                </div>
              ))}
            </div>
            <div className="cha-ed-buttons">
              {button(
                "Сбросить IN / OUT",
                () => submit([{ op: "sequenceRange", range: null }]),
                !Object.keys(r).length,
              )}
              {button("Match Frame · F", match)}
            </div>
          </Fold>
          <Fold label="Патчинг источника">
            <small>{source?.name ?? "Выберите исходник из медиатеки"}</small>
            {(["video", "audio"] as const).map((k, i) => (
              <label key={k}>
                <b>{i ? "A" : "V"}</b>
                <select
                  aria-label={i ? "Патч аудио" : "Патч видео"}
                  value={route[k] ?? ""}
                  onChange={(e) =>
                    submit([
                      {
                        op: "sourcePatch",
                        patch: { ...route, [k]: e.target.value || null },
                      },
                    ])
                  }
                >
                  <option value="">Отключён</option>
                  {t.tracks
                    .filter((l) => l.kind === k)
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                        {l.locked ? " · замок" : ""}
                      </option>
                    ))}
                </select>
              </label>
            ))}
            <div className="cha-ed-buttons">
              {(Object.keys(modes) as SourceEdit["kind"][]).map((k) => (
                <button
                  type="button"
                  key={k}
                  disabled={!source || busy}
                  onClick={() => execute(k)}
                >
                  {modes[k]}
                </button>
              ))}
            </div>
            {conflict && (
              <div
                className="cha-ed-conflict"
                role="group"
                aria-label="Разные длительности"
              >
                <b>Разные длительности исходника и секвенции</b>
                {answers.map((a) => (
                  <button key={a.key} onClick={() => execute(conflict, a.key)}>
                    {a.text}
                  </button>
                ))}
              </div>
            )}
          </Fold>
          <Fold label="Lift / Extract">
            <div className="cha-ed-buttons">
              {button(
                "Lift · оставить зазор",
                () => submit([{ op: "rangeEdit", kind: "lift" }]),
                !complete,
              )}
              {button(
                "Extract · сомкнуть",
                () => submit([{ op: "rangeEdit", kind: "extract" }]),
                !complete,
              )}
            </div>
            <small>
              T выбирает содержимое дорожки. S включает сдвиг при вставке и
              Extract. Замок защищает дорожку.
            </small>
          </Fold>
          <Fold label="Кромка и J/L-склейка" open={false}>
            <b>
              {clip
                ? (project.media.find((m) => m.id === clip.media)?.name ??
                  clip.text)
                : "Выберите клип"}
            </b>
            <label>
              Кромка
              <select
                aria-label="Кромка клипа"
                value={edge}
                onChange={(e) => setEdge(e.target.value as typeof edge)}
              >
                <option value="in">Вход</option>
                <option value="out">Выход</option>
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={linked}
                onChange={(e) => setLinked(e.target.checked)}
              />{" "}
              Связанный трим V/A
            </label>
            <label>
              <input
                type="checkbox"
                checked={roll}
                onChange={(e) => setRoll(e.target.checked)}
              />{" "}
              Сдвигать смежную склейку
            </label>
            <ScrubField draftOnly label="Сдвиг кромки" value={n} unit="кадр" onCommit={setN} />
            {button(
              "Применить трим",
              () =>
                clip &&
                submit([
                  { op: "edgeTrim", id: clip.id, edge, delta: n, linked, roll },
                ]),
              !clip || !n,
            )}
          </Fold>
          <Fold label={"Групповая правка · " + group.length} open={false}>
            <small>Shift или ⌘/Ctrl + щелчок меняет выделение клипов.</small>
            <ScrubField draftOnly label="Сдвиг выделенных" value={n} unit="кадр" onCommit={setN} />
            {button(
              "Сдвинуть выделенные",
              () =>
                submit([
                  {
                    op: "groupEdit",
                    ids: group,
                    change: { kind: "move", delta: n },
                  },
                ]),
              !group.length || !n,
            )}
            <ScrubField draftOnly label="Усиление, дБ" value={gain} min={-60} max={12} step={0.1} unit="дБ" onCommit={setGain} />
            {button(
              "Установить усиление",
              () =>
                submit([
                  {
                    op: "groupEdit",
                    ids: group,
                    change: { kind: "gain", gain },
                  },
                ]),
              !group.length,
            )}
            {button(
              "Удалить выделенные",
              () =>
                submit([
                  { op: "groupEdit", ids: group, change: { kind: "remove" } },
                ]),
              !group.length,
            )}
          </Fold>
          <Fold label="Индекс маркеров">
            <label>
              Название
              <input
                aria-label="Название маркера диапазона"
                maxLength={160}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {button(
              "Маркер диапазона",
              () => {
                submit([
                  {
                    op: "marker",
                    frame: r.in!,
                    end: r.out!,
                    label: name.trim(),
                  },
                ]);
                setName("");
              },
              !complete || !name.trim(),
            )}
            <input
              type="search"
              aria-label="Поиск маркеров"
              placeholder="Найти маркер"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="cha-ed-index">
              {t.markers
                .filter((m) =>
                  m.label.toLowerCase().includes(search.toLowerCase()),
                )
                .map((m) => (
                  <button
                    key={m.id}
                    onClick={() => {
                      seek(m.frame);
                      if (m.end !== undefined)
                        submit([
                          {
                            op: "sequenceRange",
                            range: { in: m.frame, out: m.end },
                          },
                        ]);
                    }}
                  >
                    <b>{m.label}</b>
                    <span>
                      {tc(m.frame)}
                      {m.end !== undefined ? " – " + tc(m.end - 1) : ""}
                    </span>
                  </button>
                ))}
            </div>
          </Fold>
        </>
      )}
    </div>
  );
}
