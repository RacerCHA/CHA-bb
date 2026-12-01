import { useState } from "react";
import { ScrubField } from "./InspectorControl";
import {
  defaultBus,
  faderAt,
  stems,
  type Bus,
  type Stem,
  type Strip,
  type MixerOperation,
} from "./mixer";
import { Voiceover } from "./Voiceover";
import { post } from "./client";
import { timecode, type Clip, type Operation, type Project } from "./model";
import "./mixer.css";
type Props = {
  project: Project;
  frame: number;
  clip?: Clip;
  submit: (ops: Operation[]) => void;
  play: (v: boolean) => void;
  refresh: () => Promise<void>;
  seek: (n: number) => void;
};
export function MixerPanel({
  project,
  frame,
  clip,
  submit,
  play,
  refresh,
  seek,
}: Props) {
  const t = project.timeline,
    m = t.mixer ?? { tracks: {}, buses: {} };
  const [choice, select] = useState("bus/master"),
    [meter, setMeter] = useState(""),
    [pending, setPending] = useState(false);
  const rows = [
    ...t.tracks
      .filter((tr) => tr.kind !== "title")
      .map((tr) => ({
        id: tr.id,
        label: tr.name,
        scope: "track" as const,
        strip: m.tracks[tr.id] ?? {},
        locked: tr.locked,
        kind: tr.kind,
      })),
    ...([...stems, "master"] as const).map((id) => ({
      id,
      label: id === "master" ? "Master" : id,
      scope: "bus" as const,
      strip: m.buses[id] ?? {},
      locked: false,
      kind: "audio",
    })),
  ];
  const r = rows.find((r) => choice === r.scope + "/" + r.id) ?? rows.at(-1)!,
    s = r.strip;
  const send = (edit: MixerOperation["edit"]) =>
    submit([{ op: "mixer", edit }]);
  const patch = (p: Partial<Strip>) =>
    send({ action: "strip", scope: r.scope, id: r.id, patch: p });
  const hasKey = s.keys?.some((k) => k.frame === frame),
    key = (db: number | null) =>
      send({ action: "key", scope: r.scope, id: r.id, frame, db });
  const value = (
    label: string,
    n: number,
    min: number,
    max: number,
    unit: string,
    save: (v: number) => void,
    step = 0.1,
  ) => (
    <ScrubField
      label={label}
      value={n}
      min={min}
      max={max}
      step={step}
      unit={unit}
      onCommit={save}
    />
  );
  const eq = s.eq ?? { low: 0, mid: 0, high: 0 },
    comp = s.compressor ?? {
      threshold: -18,
      ratio: 4,
      attack: 15,
      release: 180,
      makeup: 0,
    };
  const duck = m.duck ?? { threshold: -30, ratio: 6, attack: 12, release: 350 };
  const media = project.media.find((a) => a.id === clip?.media);
  async function measure() {
    setPending(true);
    setMeter("");
    try {
      const bus = (
        r.scope === "bus" ? r.id : (r.strip.bus ?? defaultBus(r.kind))
      ) as Bus;
      const v = await post<{
        integratedLUFS: number | null;
        truePeakDBTP: number | null;
        revision: number;
      }>("/mix-levels", { id: project.id, bus });
      setMeter(
        bus +
          " · " +
          (v.integratedLUFS ?? "−∞") +
          " LUFS-I · " +
          (v.truePeakDBTP ?? "−∞") +
          " dBTP · рев. " +
          v.revision,
      );
    } catch (e) {
      setMeter((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="cha-mixer" aria-label="Аудиомикшер">
      <div className="cha-mix-strips">
        {rows.map((k) => (
          <button
            key={k.scope + k.id}
            type="button"
            aria-pressed={k === r}
            onClick={() => {
              select(k.scope + "/" + k.id);
              setMeter("");
            }}
          >
            <i
              style={{
                height:
                  Math.max(
                    2,
                    Math.min(66, (faderAt(k.strip, frame) + 60) * 0.82),
                  ) + "px",
              }}
            />
            <b>{k.label}</b>
            <small>
              {k.strip.mute
                ? "MUTE"
                : k.strip.solo
                  ? "SOLO"
                  : faderAt(k.strip, frame).toFixed(1) + " dB"}
            </small>
          </button>
        ))}
      </div>
      <fieldset disabled={r.locked}>
        <div className="cha-mix-actions">
          <strong>{r.label}</strong>
          <button
            aria-pressed={!!s.mute}
            onClick={() => patch({ mute: !s.mute })}
          >
            Mute
          </button>
          {r.id !== "master" && (
            <button
              aria-pressed={!!s.solo}
              onClick={() => patch({ solo: !s.solo })}
            >
              Solo
            </button>
          )}
          <button
            title="Сбросить полосу и автоматизацию"
            onClick={() => send({ action: "reset", id: r.id, scope: r.scope })}
          >
            Сброс
          </button>
        </div>
        {value("Фейдер", faderAt(s, frame), -90, 24, "dB", (v) =>
          s.keys?.length ? key(v) : patch({ fader: v }),
        )}
        {value(
          "Панорама",
          (s.pan ?? 0) * 100,
          -100,
          100,
          "%",
          (v) => patch({ pan: v / 100 }),
          1,
        )}
        <div className="cha-mix-actions">
          <button
            title="Предыдущий ключ"
            disabled={!s.keys?.some((k) => k.frame < frame)}
            onClick={() =>
              seek(s.keys!.filter((k) => k.frame < frame).at(-1)!.frame)
            }
          >
            ‹
          </button>
          <button
            aria-pressed={!!hasKey}
            onClick={() => key(hasKey ? null : faderAt(s, frame))}
          >
            {hasKey ? "◆ Удалить ключ" : "◇ Ключ фейдера"}
          </button>
          <button
            title="Следующий ключ"
            disabled={!s.keys?.some((k) => k.frame > frame)}
            onClick={() => seek(s.keys!.find((k) => k.frame > frame)!.frame)}
          >
            ›
          </button>
          <small>{timecode(frame, t)}</small>
        </div>
        {r.scope === "track" && (
          <details open className="cha-mix-block">
            <summary>Маршрут и посылы</summary>
            <label>
              Выход{" "}
              <select
                aria-label="Выход дорожки"
                value={s.bus ?? defaultBus(r.kind)}
                onChange={(e) => patch({ bus: e.target.value as Stem })}
              >
                {stems.map((b) => (
                  <option key={b}>{b}</option>
                ))}
              </select>
            </label>
            {stems.map((b) => (
              <div key={b}>
                <label>
                  <input
                    type="checkbox"
                    checked={s.sends?.[b] != null}
                    onChange={(e) =>
                      patch({ sends: { [b]: e.target.checked ? -12 : null } })
                    }
                  />{" "}
                  Посыл в {b}
                </label>
                {s.sends?.[b] != null &&
                  value("Посыл " + b, s.sends[b]!, -90, 12, "dB", (v) =>
                    patch({ sends: { [b]: v } }),
                  )}
              </div>
            ))}
          </details>
        )}
        <details className="cha-mix-block">
          <summary>Эквалайзер и динамика</summary>
          <label>
            <input
              type="checkbox"
              checked={!!s.eq}
              onChange={(e) => patch({ eq: e.target.checked ? eq : null })}
            />{" "}
            Эквалайзер
          </label>
          {s.eq &&
            (["low", "mid", "high"] as const).map((b, i) => (
              <div key={b}>
                {value(
                  ["НЧ · 100 Гц", "СЧ · 1 кГц", "ВЧ · 8 кГц"][i],
                  eq[b],
                  -18,
                  18,
                  "dB",
                  (v) => patch({ eq: { ...eq, [b]: v } }),
                )}
              </div>
            ))}
          <label>
            <input
              type="checkbox"
              checked={!!s.compressor}
              onChange={(e) =>
                patch({ compressor: e.target.checked ? comp : null })
              }
            />{" "}
            Компрессор
          </label>
          {s.compressor && (
            <>
              {value("Порог", comp.threshold, -60, 0, "dB", (threshold) =>
                patch({ compressor: { ...comp, threshold } }),
              )}
              {value("Ratio", comp.ratio, 1, 20, ":1", (ratio) =>
                patch({ compressor: { ...comp, ratio } }),
              )}
              {value("Атака", comp.attack, 0.1, 200, "мс", (attack) =>
                patch({ compressor: { ...comp, attack } }),
              )}
              {value(
                "Восстановление",
                comp.release,
                5,
                2000,
                "мс",
                (release) => patch({ compressor: { ...comp, release } }),
                1,
              )}
              {value("Make-up", comp.makeup, 0, 24, "dB", (makeup) =>
                patch({ compressor: { ...comp, makeup } }),
              )}
            </>
          )}
          <label>
            <input
              type="checkbox"
              checked={s.limiter != null}
              onChange={(e) => patch({ limiter: e.target.checked ? -1 : null })}
            />{" "}
            Лимитер
          </label>
          {s.limiter != null &&
            value("Потолок", s.limiter, -24, 0, "dBFS", (limiter) =>
              patch({ limiter }),
            )}
        </details>
      </fieldset>
      {clip && media?.hasAudio && (
        <details className="cha-mix-block">
          <summary>Каналы выбранного клипа</summary>
          <label>
            {media.name}
            <select
              aria-label="Исходные аудиоканалы"
              value={clip.audioMap ?? "stereo"}
              disabled={t.tracks.find((tr) => tr.id === clip.track)?.locked}
              onChange={(e) =>
                submit([
                  {
                    op: "change",
                    id: clip.id,
                    patch: { audioMap: e.target.value as Clip["audioMap"] },
                  },
                ])
              }
            >
              <option value="stereo">Стерео L/R</option>
              <option value="left">Моно L</option>
              <option value="right">Моно R</option>
              <option value="mono">Сумма L+R</option>
            </select>
          </label>
          <button
            onClick={() =>
              send({
                action: "dualMono",
                clip: clip.id,
                left: crypto.randomUUID(),
                right: crypto.randomUUID(),
              })
            }
          >
            Разложить L/R на две монодорожки
          </button>
        </details>
      )}
      <details className="cha-mix-block">
        <summary>Ducking музыки по речи</summary>
        <label>
          <input
            type="checkbox"
            checked={!!m.duck}
            onChange={(e) =>
              send({ action: "duck", settings: e.target.checked ? duck : null })
            }
          />{" "}
          Приглушать MX от DX
        </label>
        {m.duck && (
          <>
            {value("Порог речи", duck.threshold, -60, 0, "dB", (threshold) =>
              send({ action: "duck", settings: { ...duck, threshold } }),
            )}
            {value("Ratio", duck.ratio, 1, 20, ":1", (ratio) =>
              send({ action: "duck", settings: { ...duck, ratio } }),
            )}
            {value("Атака", duck.attack, 0.1, 500, "мс", (attack) =>
              send({ action: "duck", settings: { ...duck, attack } }),
            )}
            {value(
              "Возврат музыки",
              duck.release,
              5,
              2000,
              "мс",
              (release) =>
                send({ action: "duck", settings: { ...duck, release } }),
              1,
            )}
          </>
        )}
      </details>
      <Voiceover
        project={project}
        frame={frame}
        play={play}
        refresh={refresh}
      />
      <button type="button" onClick={() => void measure()} disabled={pending}>
        {pending ? "Измерение…" : "Измерить шину · LUFS / True Peak"}
      </button>
      {meter && <output>{meter}</output>}
    </section>
  );
}
