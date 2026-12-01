import { ScrubField } from "./InspectorControl";
import { useMemo, useRef, useState } from "react";
import type { Project, Operation } from "./model";
import { Fold } from "./EditorControls";
import { formatTimecode } from "./timebase";
import {
  cueRows,
  findSubtitleText,
  parseSubtitles,
  serializeSubtitles,
  subtitleIssues,
  subtitleTracks,
  type SubtitleFormat,
  type SubtitleClock,
} from "./subtitles";
import "./sequence-edit.css";

type Props = {
  project: Project;
  frame: number;
  track: string;
  select: (id: string, track: string, frame: number) => void;
  submit: (ops: Operation[]) => void;
  busy: boolean;
};
export function SubtitlePanel({
  project,
  frame,
  track,
  select,
  submit,
  busy,
}: Props) {
  const t = project.timeline,
    tracks = useMemo(() => subtitleTracks(t), [t]),
    picker = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState(""),
    [lang, setLang] = useState("ru"),
    [label, setLabel] = useState(""),
    [fmt, setFmt] = useState<SubtitleFormat>("srt"),
    [reference, setReference] = useState<SubtitleClock>("relative");
  const [mode, setMode] = useState<"new" | "append" | "replace">("new"),
    [file, setFile] = useState<{
      name: string;
      text: string;
      format: SubtitleFormat;
    } | null>(null),
    [error, setError] = useState("");
  const [query, setQuery] = useState(""),
    [replace, setReplace] = useState(""),
    [matchCase, setCase] = useState(false),
    [all, setAll] = useState(false),
    [limit, setLimit] = useState(17),
    [page, setPage] = useState(0);
  const lane = tracks.find((tr) => tr.id === (chosen || track)) ?? tracks[0],
    scope = all ? tracks.map((v) => v.id) : lane ? [lane.id] : [];
  const rows = useMemo(
    () =>
      query
        ? findSubtitleText(t, scope, query, matchCase)
        : lane
          ? cueRows(t, lane.id)
          : [],
    [t, query, all, lane?.id, matchCase],
  );
  const issues = useMemo(
    () => (lane ? subtitleIssues(t, lane.id, limit) : []),
    [t, lane?.id, limit],
  );
  const preview = useMemo(() => {
    if (!file) return;
    try {
      return {
        count: parseSubtitles(file.text, file.format, t, reference).cues.length,
      };
    } catch (e) {
      return { error: String((e as Error).message) };
    }
  }, [file, t.fps, t.timebase, reference]);
  const start = Math.min(page, Math.max(0, Math.floor((rows.length - 1) / 30))),
    show = rows.slice(start * 30, start * 30 + 30);
  const tc = (f: number) => formatTimecode(f, t);
  const jump = (id: string) => {
    const c = t.clips.find((v) => v.id === id);
    if (c) {
      setChosen(c.track);
      select(c.id, c.track, c.start);
    }
  };
  const download = () => {
    if (!lane) return;
    const blob = new Blob([serializeSubtitles(t, lane.id, fmt, reference)], {
        type:
          fmt === "vtt"
            ? "text/vtt;charset=utf-8"
            : "application/x-subrip;charset=utf-8",
      }),
      url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = t.name + "." + lane.subtitle.language + "." + fmt;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <section className="cha-editdesk" aria-label="Редактор субтитров">
      <label>
        Языковая дорожка
        <select
          aria-label="Языковая дорожка"
          value={lane?.id ?? ""}
          onChange={(e) => {
            setChosen(e.target.value);
            setPage(0);
          }}
        >
          {!tracks.length && <option value="">Пока нет</option>}
          {tracks.map((tr) => (
            <option key={tr.id} value={tr.id}>
              {tr.subtitle.language} · {tr.name}
            </option>
          ))}
        </select>
      </label>
      {lane && (
        <div className="cha-ed-buttons">
          <button
            disabled={busy}
            onClick={() =>
              submit(
                tracks.map((tr) => ({
                  op: "track",
                  id: tr.id,
                  patch: { muted: tr.id !== lane.id },
                })),
              )
            }
          >
            Смотреть этот язык
          </button>
          <button
            disabled={busy || lane.locked}
            onClick={() => {
              const id = crypto.randomUUID();
              submit([
                {
                  op: "add",
                  clip: {
                    id,
                    track: lane.id,
                    text: "Новая реплика",
                    start: frame,
                    duration: Math.max(1, Math.round(t.fps * 2)),
                    panY: 0.84,
                    size: 5.3,
                  },
                },
              ]);
            }}
          >
            Реплика у курсора
          </button>
        </div>
      )}
      <Fold label="Импорт и экспорт">
        <label>
          Язык (BCP 47)
          <input
            aria-label="Код языка субтитров"
            value={lang}
            onChange={(e) => setLang(e.target.value)}
            maxLength={35}
          />
        </label>
        <label>
          Название
          <input
            aria-label="Название языковой дорожки"
            placeholder={lang.toUpperCase()}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={120}
          />
        </label>
        <label>
          Отсчёт
          <select
            aria-label="Отсчёт субтитров"
            value={reference}
            onChange={(e) => setReference(e.target.value as SubtitleClock)}
          >
            <option value="relative">От нуля файла</option>
            <option value="timecode">От таймкода секвенции</option>
          </select>
        </label>
        <label>
          Импортировать
          <select
            value={mode}
            aria-label="Режим импорта субтитров"
            onChange={(e) => setMode(e.target.value as typeof mode)}
          >
            <option value="new">На новую дорожку</option>
            <option value="append" disabled={!lane}>
              Добавить на выбранную
            </option>
            <option value="replace" disabled={!lane}>
              Заменить выбранную
            </option>
          </select>
        </label>
        <input
          hidden
          ref={picker}
          type="file"
          accept=".srt,.vtt,text/vtt,application/x-subrip"
          aria-label="Файл SRT или WebVTT"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            try {
              if (f.size > 2_000_000) throw Error("Файл больше 2 МБ");
              let text: string;
              const bytes = await f.arrayBuffer();
              try {
                text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
              } catch {
                text = new TextDecoder("windows-1251").decode(bytes);
              }
              const format: SubtitleFormat = /^\s*WEBVTT(?:\s|$)/.test(text)
                ? "vtt"
                : "srt";
              setFile({ name: f.name, text, format });
              setError("");
            } catch (x) {
              setError(String((x as Error).message));
            }
          }}
        />
        <div className="cha-ed-buttons">
          <button onClick={() => picker.current?.click()}>
            Открыть SRT / WebVTT
          </button>
          {file && (
            <button
              disabled={
                busy ||
                !preview?.count ||
                !lang.trim() ||
                (mode !== "new" && (!lane || lane.locked))
              }
              onClick={() => {
                const id = mode === "new" ? crypto.randomUUID() : lane!.id;
                submit([
                  {
                    op: "subtitleImport",
                    track: id,
                    language: mode === "new" ? lang : lane!.subtitle.language,
                    label:
                      label.trim() || (mode === "new" ? file.name : lane!.name),
                    format: file.format,
                    clock: reference,
                    mode,
                    text: file.text,
                  },
                ]);
                setChosen(id);
              }}
            >
              Импортировать {preview?.count ?? 0} реплик
            </button>
          )}
        </div>
        {(file || error) && (
          <small role="status">{error || preview?.error || file?.name}</small>
        )}
        {!file && (
          <button
            disabled={busy || !lang.trim()}
            onClick={() => {
              const id = crypto.randomUUID();
              submit([
                {
                  op: "subtitleTrack",
                  id,
                  language: lang,
                  label: label.trim() || lang.toUpperCase(),
                },
              ]);
              setChosen(id);
            }}
          >
            Создать дорожку
          </button>
        )}
        <label>
          Формат файла
          <select
            value={fmt}
            aria-label="Формат субтитров"
            onChange={(e) => setFmt(e.target.value as SubtitleFormat)}
          >
            <option value="srt">SubRip (.srt)</option>
            <option value="vtt">WebVTT (.vtt)</option>
          </select>
        </label>
        <button disabled={!lane} onClick={download}>
          Скачать {fmt.toUpperCase()}
        </button>
      </Fold>
      <Fold label="Текст и поиск">
        <input
          type="search"
          aria-label="Найти в субтитрах"
          placeholder="Найти в субтитрах"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(0);
          }}
        />
        <label>
          <input
            type="checkbox"
            checked={all}
            onChange={(e) => setAll(e.target.checked)}
          />{" "}
          Все языки
        </label>
        <label>
          <input
            type="checkbox"
            checked={matchCase}
            onChange={(e) => setCase(e.target.checked)}
          />{" "}
          Учитывать регистр
        </label>
        {query && (
          <>
            <input
              aria-label="Заменить текст субтитров"
              placeholder="Заменить на"
              value={replace}
              onChange={(e) => setReplace(e.target.value)}
            />
            <button
              disabled={busy || !rows.length}
              onClick={() =>
                submit([
                  {
                    op: "subtitleReplace",
                    tracks: scope,
                    find: query,
                    replace,
                    caseSensitive: matchCase,
                  },
                ])
              }
            >
              Заменить во всех найденных ({rows.length})
            </button>
          </>
        )}
        <div className="cha-ed-index">
          {show.map((c) => (
            <button key={c.id} onClick={() => jump(c.id)}>
              <span>
                {tc(c.start)} – {tc(c.start + c.duration - 1)}
              </span>
              <b style={{ whiteSpace: "pre-line" }}>{c.text}</b>
            </button>
          ))}
        </div>
        {rows.length > 30 && (
          <div className="cha-ed-buttons">
            <button disabled={!start} onClick={() => setPage(start - 1)}>
              Назад
            </button>
            <span>
              {start * 30 + 1}–{Math.min(rows.length, start * 30 + 30)} /{" "}
              {rows.length}
            </span>
            <button
              disabled={(start + 1) * 30 >= rows.length}
              onClick={() => setPage(start + 1)}
            >
              Далее
            </button>
          </div>
        )}
      </Fold>
      <Fold label={"Контроль · " + issues.length}>
        <ScrubField draftOnly label="Предел скорости чтения" value={limit} min={1} max={100} unit="симв/с" onCommit={setLimit} />
        {issues.length === 0 && lane && (
          <small>Наложений и превышений скорости нет.</small>
        )}
        <div className="cha-ed-index">
          {issues.map((v, i) => (
            <div key={v.id + i}>
              <button onClick={() => jump(v.id)}>
                {tc(v.at)} ·{" "}
                {v.kind === "speed"
                  ? v.cps + " зн./с"
                  : "Наложение " + v.frames + " к."}
              </button>
              {v.kind === "overlap" &&
                t.clips.find((c) => c.id === v.id)!.start < v.at && (
                  <button
                    disabled={busy || lane?.locked}
                    onClick={() =>
                      submit([
                        { op: "subtitleTrimOverlap", id: v.id, next: v.other! },
                      ])
                    }
                  >
                    Подрезать предыдущую
                  </button>
                )}
            </div>
          ))}
        </div>
      </Fold>
    </section>
  );
}
