import { useEffect, useMemo, useState } from "react";
import { captionWriter } from "./motion-captions";
import { ScrubField } from "./InspectorControl";
import type { CaptionSettings } from "./vendor/openmotion/shared/caption-style";
import type { MotionCommand, MotionDocument } from "./motion-schema";
import type { Edition } from "./production-model";

type Change = Extract<MotionCommand, { kind: "captionSource" }>["change"];
export function MotionCaptions({
  doc,
  file,
  editions,
  save,
  disabled,
}: {
  doc: MotionDocument;
  file: string;
  editions: Edition[];
  save: (cmd: MotionCommand) => void;
  disabled: boolean;
}) {
  const [open, show] = useState(false),
    [track, select] = useState(""),
    [origin, source] = useState("srt"),
    [content, text] = useState(""),
    [preset, setPreset] = useState<CaptionSettings["preset"]>("bar"),
    [position, setPosition] = useState<CaptionSettings["position"]>("bottom"),
    [scale, setScale] = useState(1),
    [words, setWords] = useState(false),
    [textKind, setKind] = useState<"caption" | "text">("caption"),
    [issue, notify] = useState("");
  const tracks = useMemo(() => {
    try {
      return open ? captionWriter.captionTracks(doc.files[file] ?? "") : [];
    } catch {
      return [];
    }
  }, [open, doc.files, file]);
  const current = tracks.find((t) => t.id === track);
  useEffect(() => {
    if (current) {
      setPreset(current.settings.preset);
      setPosition(current.settings.position);
      setScale(current.settings.scale);
      setWords(current.settings.pacing === "word");
    }
  }, [current]);
  const apply = (change: Change, id = track || crypto.randomUUID()) => {
    notify("");
    select(id);
    save({ kind: "captionSource", file, track: id, change });
  };
  const write = () => {
    const settings = { preset, position, scale };
    if (origin === "srt") {
      apply({ action: "subtitles", content, textKind, offset: 0, settings });
      return;
    }
    const e = editions.find((v) => v.id === origin);
    if (!e) return;
    const cues = e.segments.flatMap((s) =>
      s.start === undefined || s.end === undefined
        ? []
        : [{ ...s, start: s.start, end: s.end }],
    );
    if (!cues.length || cues.length !== e.segments.length) {
      notify("Задайте таймкоды каждой реплики в рабочем месте «Речь».");
      return;
    }
    apply({
      action: "segments",
      label: e.language,
      cues,
      settings: { ...settings, pacing: words ? "word" : "sentence" },
    });
  };
  return (
    <details
      onToggle={(e) => show(e.currentTarget.open)}
      className="cha-motion-caption-panel"
    >
      <summary>Субтитры в HTML-композиции</summary>
      {open && (
        <fieldset disabled={disabled}>
          <label>
            Дорожка композиции
            <select
              value={current ? track : ""}
              onChange={(e) => select(e.target.value)}
            >
              <option value="">Новая дорожка</option>
              {tracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label} · {t.cueCount} · {t.id.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Источник реплик
            <select value={origin} onChange={(e) => source(e.target.value)}>
              <option value="srt">SRT / WebVTT</option>
              {editions.map((e) => (
                <option value={e.id} key={e.id}>
                  {e.language} · {e.id}
                </option>
              ))}
            </select>
          </label>
          {origin === "srt" ? (
            <>
              <label>
                Текст SRT / VTT
                <textarea
                  value={content}
                  onChange={(e) => text(e.target.value)}
                  rows={4}
                />
              </label>
              <label>
                Роль
                <select
                  value={textKind}
                  onChange={(e) =>
                    setKind(e.target.value as "caption" | "text")
                  }
                >
                  <option value="caption">Субтитры</option>
                  <option value="text">Текст</option>
                </select>
              </label>
            </>
          ) : (
            <label>
              <input
                type="checkbox"
                checked={words}
                onChange={(e) => setWords(e.target.checked)}
              />
              Выделять слово по его таймкоду
            </label>
          )}
          <label>
            Оформление дорожки
            <select
              value={preset}
              onChange={(e) =>
                setPreset(e.target.value as CaptionSettings["preset"])
              }
            >
              {Object.entries({
                bar: "Плашка",
                clean: "Белый",
                outline: "Обводка",
                yellow: "Жёлтый",
                card: "Карточка",
                cinema: "Кино",
              }).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Положение дорожки
            <select
              value={position}
              onChange={(e) =>
                setPosition(e.target.value as CaptionSettings["position"])
              }
            >
              <option value="bottom">Снизу</option>
              <option value="center">По центру</option>
              <option value="top">Сверху</option>
            </select>
          </label>
          <ScrubField
            label="Масштаб субтитров"
            value={scale}
            unit="×"
            min={0.5}
            max={2}
            step={0.05}
            defaultValue={1}
            draftOnly
            onCommit={setScale}
          />
          <button
            type="button"
            disabled={current?.locked || (origin === "srt" && !content.trim())}
            onClick={write}
          >
            {current ? "Заменить реплики" : "Добавить реплики в HTML"}
          </button>
          {current && (
            <>
              <button
                disabled={current.locked}
                onClick={() =>
                  apply({
                    action: "style",
                    settings: { preset, position, scale },
                  })
                }
              >
                Применить оформление
              </button>
              <button
                disabled={current.locked}
                onClick={() =>
                  apply({
                    action: "style",
                    settings: { visible: !current.settings.visible },
                  })
                }
              >
                {current.settings.visible
                  ? "Скрыть дорожку"
                  : "Показать дорожку"}
              </button>
              <button
                disabled={current.locked}
                onClick={() => apply({ action: "remove" })}
              >
                Удалить дорожку
              </button>
            </>
          )}
          <button
            onClick={() =>
              apply({
                action: "toggle",
                visible: !tracks.some(
                  (t) => t.kind === "caption" && t.settings.visible,
                ),
              })
            }
          >
            Переключить видимость всех субтитров
          </button>
          {issue && <small role="status">{issue}</small>}
        </fieldset>
      )}
    </details>
  );
}
