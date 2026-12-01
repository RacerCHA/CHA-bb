import { ScrubField } from "./InspectorControl";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { post, uploadFile } from "./client";
import { api, thumbUrl, previewUrl } from "./urls";
import { registry, emptyProduction } from "./production-model";
import type { Project, Clip, Operation } from "./model";
import { sequenceId } from "./sequences";
import type { SourceSpan, Edition, Shot } from "./production-model";
import { SpeechCapture } from "./SpeechCapture";
import { MotionPanel } from "./MotionPanel";
import { CreativeLibrary } from "./CreativeLibrary";
import { DesignGamePanel } from "./DesignGamePanel";
import "./production.css";
type Props = {
  project: Project;
  frame: number;
  playing?: boolean;
  seek: (f: number) => void;
  source?: string | null;
  openSource?: (media: string, frame: number, end: number) => void;
  range?: { first: number; last: number };
  track: string;
  clip?: Clip;
  edit: (ops: Operation[]) => Promise<void>;
  refresh: () => Promise<void>;
  select: (id: string, track: string) => void;
  tab: string;
  openChat: (text: string) => void;
};
type Action = (r: Record<string, unknown>) => Promise<any>;
const uid = () => crypto.randomUUID();
function Download({ out }: { out: any }) {
  return out?.url ? (
    <a download href={api + out.url}>
      Скачать {out.name}
    </a>
  ) : null;
}
function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      {children}
    </section>
  );
}
export function ProductionPanel(props: Props) {
  const { project: p, frame, clip, track, seek, edit, refresh, select } = props;
  const {tab}=props;
  const [message, setMessage] = useState(""),
    [working, setWorking] = useState(false);
  const busy = useRef(false);
  const run: Action = async (r) => {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setMessage("");
    try {
      const v = await post<any>("/production", {
        id: p.id,
        request: {
          revision: p.revision,
          requestId: uid(),
          ...r,
          ...([
            "prepareStep",
            "boardExport",
            "scenarioExport",
            "transcriptExport",
            "compare",
          ].includes(String(r.action))
            ? { requestId: undefined }
            : {}),
        },
      });
      await refresh();
      return v;
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
      busy.current = false;
    }
  };
  return (
    <div className="cha-production">
      {message && <p role="alert">{message}</p>}
      {working && <small role="status">Выполняется…</small>}
      {tab === "motion" ? (
        <MotionPanel
          project={p}
          clip={clip}
          frame={frame}
          track={track}
          edit={edit}
          onFrame={seek}
          onSelect={(id) =>
            select(
              id,
              p.timeline.clips.find((c) => c.id === id)?.track ?? track,
            )
          }
        />
      ) : tab === "library" ? (
        <CreativeLibrary project={p} refresh={refresh} onError={setMessage} />
      ) : tab === "design" || tab === "game" ? (
        <DesignGamePanel
          key={tab}
          project={p}
          frame={frame}
          seek={seek}
          refresh={refresh}
          initialMode={tab}
        />
      ) : (
        <fieldset disabled={working}>
          {tab === "direct" ? (
            <Director {...props} run={run} />
          ) : tab === "speech" ? (
            <Speech {...props} run={run} />
          ) : tab === "scenarios" ? (
            <Scenarios {...props} run={run} />
          ) : tab === "host" ? (
            <Host {...props} />
          ) : (
            <Platforms {...props} run={run} />
          )}
        </fieldset>
      )}
    </div>
  );
}
function ReferenceMonitor({
  project: p,
  shot,
  position,
  frame,
  playing,
  seek,
}: {
  project: Project;
  shot: Shot;
  position: number;
  frame: number;
  playing?: boolean;
  seek: (n: number) => void;
}) {
  const span = shot.reference ?? shot.source,
    m = p.media.find((v) => v.id === span.media),
    clip = p.timeline.clips.find((c) => c.id === shot.id),
    player = useRef<HTMLVideoElement>(null);
  const duration = clip?.duration ?? shot.source.last - shot.source.first,
    local = Math.max(0, Math.min(duration - 1, frame - position)),
    target =
      (span.first + (local * (span.last - span.first)) / duration) /
      p.timeline.fps;
  const sync = () => {
    const el = player.current;
    if (!el) return;
    if (Math.abs(el.currentTime - target) > (playing ? 0.12 : 0.008))
      el.currentTime = target;
    el.playbackRate = Math.max(
      0.0625,
      Math.min(16, (span.last - span.first) / duration),
    );
    if (playing && local < duration - 1) void el.play().catch(() => {});
    else el.pause();
  };
  useEffect(sync, [frame, playing, target, duration, span.media]);
  if (!m) return null;
  return (
    <figure className="cha-ref-monitor">
      {m.kind === "image" ? (
        <img src={previewUrl(p.id, m)} alt="Референс" />
      ) : (
        <video
          muted
          playsInline
          ref={player}
          src={previewUrl(p.id, m)}
          onLoadedMetadata={sync}
        />
      )}
      <figcaption>
        Референс · {Math.floor(target * p.timeline.fps)} / Program ·{" "}
        {position + local}
      </figcaption>
      <input
        aria-label="Синхронный кадр"
        type="range"
        min="0"
        max={duration - 1}
        value={local}
        onChange={(e) => seek(position + Number(e.target.value))}
      />
    </figure>
  );
}
function Director({
  project: p,
  source,
  range,
  run,
  frame,
  seek,
  playing,
}: Props & { run: Action }) {
  const boards = p.catalog?.production?.boards ?? [],
    [bid, setBoard] = useState(""),
    b = boards.find((v) => v.id === bid) ?? boards.at(-1),
    [sid, setShot] = useState(""),
    s = b?.shots.find((s) => s.id === sid) ?? b?.shots[0];
  const [name, setName] = useState(""),
    [brief, setBrief] = useState(""),
    [url, setUrl] = useState(""),
    [route, setRoute] = useState("brief"),
    [textOnly, setTextOnly] = useState(!p.media.length),
    [detect, setDetect] = useState(false),
    [media, setMedia] = useState(source ?? ""),
    m = p.media.find((m) => m.id === media) ?? p.media[0],
    [first, setFirst] = useState(0),
    [last, setLast] = useState(1),
    [list, setList] = useState<SourceSpan[]>([]),
    [refs, setRefs] = useState<SourceSpan[]>([]),
    [out, setOut] = useState<any>(),
    [cmp, setCmp] = useState<any>(),
    [delta, setDelta] = useState<Record<string, string>>({});
  useEffect(() => {
    setDelta({});
    setCmp(undefined);
  }, [b?.id, s?.id]);
  useEffect(() => {
    setFirst(m?.id === source && range ? range.first : 0);
    setLast(
      m?.id === source && range
        ? range.last
        : Math.max(1, Math.round((m?.seconds || 2) * p.timeline.fps)),
    );
  }, [m?.id, source, range?.first, range?.last]);
  const span = m ? { media: m.id, first, last } : undefined;
  const live = p.timeline.clips.find((c) => c.id === s?.id);
  const pick = (shot: Shot) => {
    setShot(shot.id);
    const c = p.timeline.clips.find((c) => c.id === shot.id);
    if (c) seek(c.start);
  };
  return (
    <>
      <Panel title="Бриф и референсы">
        <label>
          Название
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Бриф
          <textarea value={brief} onChange={(e) => setBrief(e.target.value)} />
        </label>
        <label>
          Маршрут
          <select value={route} onChange={(e) => setRoute(e.target.value)}>
            <option value="brief">Оригинал по брифу</option>
            <option value="recreate">Реконструкция референса</option>
            <option value="fromTemplate">Шаблон → ролик</option>
            <option value="toTemplate">Ролик → шаблон</option>
          </select>
        </label>
        {route === "brief" && (
          <label>
            <input
              type="checkbox"
              checked={textOnly}
              onChange={(e) => setTextOnly(e.target.checked)}
            />
            Раскадровать текст без исходников
          </label>
        )}
        <label>
          Ссылка на медиа
          <input
            type="url"
            value={url}
            placeholder="https://…"
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <button
          disabled={!url}
          onClick={async () => {
            const v = await run({ action: "referenceLink", url });
            if (v) setMedia(v.media);
          }}
        >
          Импортировать по ссылке
        </button>
        <select
          aria-label="Исходный материал"
          value={m?.id ?? ""}
          onChange={(e) => setMedia(e.target.value)}
        >
          {p.media.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <div className="cha-production-pair">
          <ScrubField draftOnly label="Начало" value={first} min={0} unit="кадр" onCommit={setFirst} />
          <ScrubField draftOnly label="Конец (исключая)" value={last} min={first+1} unit="кадр" onCommit={setLast} />
        </div>
        <div>
          <button
            disabled={!span}
            onClick={() => span && setList([...list, span])}
          >
            В планы
          </button>{" "}
          <button
            disabled={!span}
            onClick={() => span && setRefs([...refs, span])}
          >
            В референсы
          </button>
        </div>
        {[list, refs].map((values, k) => (
          <div key={k}>
            {values.map((v, i) => (
              <button
                title="Убрать диапазон"
                key={i}
                onClick={() =>
                  k
                    ? setRefs(values.filter((_, j) => j !== i))
                    : setList(values.filter((_, j) => j !== i))
                }
              >
                {k ? "Реф." : "План"}{" "}
                {p.media.find((m) => m.id === v.media)?.name} · {v.first}–
                {v.last} ×
              </button>
            ))}
          </div>
        ))}
        <label>
          <input
            type="checkbox"
            checked={detect}
            onChange={(e) => setDetect(e.target.checked)}
          />{" "}
          Найти склейки в исходниках
        </label>
        {route === "fromTemplate" ? (
          <label>
            Открыть файл раскадровки
            <input
              type="file"
              accept=".json"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                let body;
                try {
                  body = JSON.parse(await f.text());
                } catch {
                  e.target.setCustomValidity("Некорректный JSON");
                  e.target.reportValidity();
                  return;
                }
                const v = await run({
                  action: "templateBoard",
                  id: uid(),
                  name: name || body.name,
                  template: body,
                  sources: list.length ? list : undefined,
                });
                if (v) setBoard(v.board);
              }}
            />
          </label>
        ) : (
          <button
            disabled={
              !name.trim() ||
              (route === "brief" && textOnly
                ? !brief.trim()
                : route !== "toTemplate" &&
                  !span &&
                  !list.length &&
                  !refs.length)
            }
            onClick={async () => {
              const id = uid();
              const v = await run(
                route === "toTemplate"
                  ? { action: "captureBoard", id, name, brief }
                  : {
                      action: "board",
                      id,
                      name,
                      brief,
                      route,
                      sources:
                        route === "brief" && textOnly
                          ? []
                          : list.length
                            ? list
                            : span
                              ? [span]
                              : [],
                      reference: route === "brief" && textOnly ? [] : refs,
                      detect,
                    },
              );
              if (v) setBoard(id);
            }}
          >
            Создать раскадровку
          </button>
        )}
      </Panel>
      {b && (
        <Panel title="Раскадровка">
          <select
            aria-label="Раскадровка"
            value={b.id}
            onChange={(e) => setBoard(e.target.value)}
          >
            {boards.map((v) => (
              <option value={v.id} key={v.id}>
                {v.name}
              </option>
            ))}
          </select>
          <p>{b.brief}</p>
          <div className="cha-board-shots">
            {b.shots.map((v, i) => (
              <button
                aria-pressed={s?.id === v.id}
                key={v.id}
                onClick={() => pick(v)}
              >
                <img src={thumbUrl(p.id, v.source.media)} alt="" />
                <span>
                  План {i + 1} · {v.source.last - v.source.first} к.
                </span>
              </button>
            ))}
          </div>
          {s && (
            <>
              <small>
                {s.id} · In {s.source.first} / Out {s.source.last}
              </small>
              {Object.entries({
                text: "Текст в кадре",
                movement: "Движение",
                accent: "Монтажный акцент",
                pause: "Пауза",
                sound: "Звуковой ориентир",
              }).map(([k, v]) => (
                <label key={k}>
                  {v}
                  <textarea
                    value={
                      delta[k] ??
                      s[
                        k as keyof Pick<
                          Shot,
                          "text" | "movement" | "accent" | "pause" | "sound"
                        >
                      ]
                    }
                    onChange={(e) =>
                      setDelta({ ...delta, [k]: e.target.value })
                    }
                  />
                </label>
              ))}
              <div>
                <button
                  onClick={async () => {
                    if (
                      await run({
                        action: "shot",
                        board: b.id,
                        id: s.id,
                        patch: delta,
                      })
                    )
                      setDelta({});
                  }}
                >
                  Сохранить план
                </button>{" "}
                <button
                  disabled={!span}
                  onClick={() =>
                    run({
                      action: "shot",
                      board: b.id,
                      id: s.id,
                      patch: { source: span },
                    })
                  }
                >
                  Заменить диапазоном
                </button>{" "}
                <button
                  disabled={b.shots[0] === s}
                  onClick={() => {
                    const ids = b.shots.map((v) => v.id),
                      i = ids.indexOf(s.id);
                    [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
                    void run({ action: "order", board: b.id, shots: ids });
                  }}
                >
                  Раньше
                </button>
              </div>
            </>
          )}
          <div>
            <button
              disabled={!!b.sequence}
              onClick={() =>
                run({
                  action: "assemble",
                  board: b.id,
                  sequence: !p.timeline.clips.length
                    ? sequenceId(p.timeline)
                    : uid(),
                })
              }
            >
              Собрать в секвенцию
            </button>{" "}
            <button
              onClick={async () =>
                setOut(await run({ action: "boardExport", board: b.id }))
              }
            >
              Вывести шаблон
            </button>
          </div>
          <Download out={out} />
          {b.sequence && s && (
            <>
              {live && (
                <ReferenceMonitor
                  project={p}
                  shot={s}
                  position={live.start}
                  frame={frame}
                  playing={playing}
                  seek={seek}
                />
              )}
              <button
                onClick={async () =>
                  setCmp(
                    await run({
                      action: "compare",
                      board: b.id,
                      shot: s.id,
                      at: live
                        ? Math.max(
                            0,
                            Math.min(live.duration - 1, frame - live.start),
                          )
                        : 0,
                    }),
                  )
                }
              >
                Сравнить кадр курсора
              </button>
              {cmp?.probes?.map((x: any) => (
                <div key={x.timelineFrame} className="cha-frame-pair">
                  {[
                    [x.reference, "Референс", x.referenceFrame],
                    [x.program, "Программа", x.timelineFrame],
                  ].map(([src, label, f]) => (
                    <figure key={label}>
                      <img src={src} alt={label} />
                      <figcaption>
                        {label} · {f}
                      </figcaption>
                    </figure>
                  ))}
                  <small>
                    Средняя разница RGB8 {x.meanAbsoluteRGB8.toFixed(2)}
                  </small>
                </div>
              ))}
            </>
          )}
        </Panel>
      )}
    </>
  );
}
function Speech({
  project: p,
  refresh,
  source,
  run,
  seek,
  openSource,
}: Props & { run: Action }) {
  const list = p.catalog?.production?.editions ?? [],
    [id, setId] = useState(""),
    e = list.find((x) => x.id === id) ?? list.at(-1),
    [media, setMedia] = useState(source ?? p.media[0]?.id ?? ""),
    [lang, setLang] = useState("ru"),
    [format, setFormat] = useState("txt"),
    [content, setContent] = useState(""),
    [idx, setIndex] = useState(""),
    s = e?.segments.find((s) => s.id === idx) ?? e?.segments[0],
    [text, setText] = useState(""),
    [start, setStart] = useState(""),
    [end, setEnd] = useState(""),
    [speaker, setSpeaker] = useState(""),
    [phrases, setPhrases] = useState<{ edition: string; segment: string }[]>(
      [],
    ),
    [out, setOut] = useState<any>(),
    [translation, setTranslation] = useState(""),
    [pendingEdition, pending] = useState<{
      id: string;
      media: string;
      language: string;
    } | null>(null),
    [notice, setNotice] = useState("");
  useEffect(() => {
    setText(s?.text ?? "");
    setStart(String(s?.start ?? ""));
    setEnd(String(s?.end ?? ""));
    setSpeaker(s?.speaker ?? "");
  }, [s?.id, e?.id, e?.revision]);
  useEffect(() => {
    if (!pendingEdition) return;
    let active = true;
    async function poll() {
      try {
        const job = await post<{
          status: string;
          progress: number;
          error?: string;
        }>("/transcript", {
          id: p.id,
          media: pendingEdition!.media,
          action: "status",
          limit: 1,
        });
        if (!active) return;
        if (job.status === "done") {
          const project = await post<{ revision: number }>("/production", {
            id: p.id,
            request: { action: "read" },
          });
          if (!active) return;
          const saved = await post<{ edition: string }>("/production", {
            id: p.id,
            request: {
              action: "transcriptImport",
              format: "gigaam",
              ...pendingEdition,
              revision: project.revision,
              requestId: uid(),
            },
          });
          if (active) {
            setId(saved.edition);
            pending(null);
            setNotice("Редакция сохранена");
            await refresh();
          }
        } else if (["failed", "cancelled"].includes(job.status)) {
          pending(null);
          setNotice(job.error ?? job.status);
        } else {
          setNotice("GigaAM · " + Math.round(job.progress * 100) + " %");
          timer = setTimeout(poll, 1000);
        }
      } catch (err) {
        if (active) {
          pending(null);
          setNotice(err instanceof Error ? err.message : String(err));
        }
      }
    }
    let timer = setTimeout(poll, 800);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [p.id, pendingEdition]);
  return (
    <>
      <Panel title="Текст исходника">
        <SpeechCapture
          project={p.id}
          ready={async (id) => {
            await refresh();
            setMedia(id);
            setFormat("gigaam");
            setNotice("Запись сохранена в медиатеке");
          }}
        />
        <select
          aria-label="Медиа речи"
          value={media}
          onChange={(x) => setMedia(x.target.value)}
        >
          {p.media.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <label>
          Язык
          <input value={lang} onChange={(x) => setLang(x.target.value)} />
        </label>
        <select
          aria-label="Формат текста"
          value={format}
          onChange={(x) => setFormat(x.target.value)}
        >
          {["txt", "json", "srt", "vtt", "gigaam"].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        {format !== "gigaam" && (
          <>
            <input
              aria-label="Файл расшифровки"
              type="file"
              accept=".txt,.json,.srt,.vtt"
              onChange={async (x) => {
                const f = x.target.files?.[0];
                if (f) {
                  setContent(await f.text());
                  setFormat(f.name.split(".").pop()!.toLowerCase());
                }
              }}
            />
            <textarea
              aria-label="Расшифровка"
              value={content}
              onChange={(x) => setContent(x.target.value)}
            />
          </>
        )}
        <button
          disabled={!media || !!pendingEdition}
          onClick={async () => {
            const id = uid(),
              v = await run({
                action: "transcriptImport",
                id,
                media,
                format,
                language: lang,
                content,
              });
            if (v?.edition) setId(id);
            if (v?.pending && ["running", "queued"].includes(v.pending))
              pending({ id, media, language: lang });
            setNotice(
              v?.pending
                ? "GigaAM · " +
                    v.pending +
                    " · " +
                    Math.round(v.progress * 100) +
                    " %"
                : "",
            );
          }}
        >
          Получить редакцию
        </button>
        {format === "gigaam" && media && (
          <button
            onClick={async () => {
              try {
                const v = await post<any>("/transcript", {
                  id: p.id,
                  media,
                  action: "cancel",
                });
                pending(null);
                setNotice(
                  v.status === "cancelled"
                    ? "Распознавание остановлено"
                    : v.status,
                );
              } catch (e) {
                setNotice((e as Error).message);
              }
            }}
          >
            Остановить распознавание
          </button>
        )}
        {notice && <small>{notice}</small>}
      </Panel>
      {e && s && (
        <Panel title="Реплики">
          <select
            aria-label="Редакция"
            value={e.id}
            onChange={(x) => setId(x.target.value)}
          >
            {list.map((x) => (
              <option key={x.id} value={x.id}>
                {x.language} · {p.media.find((m) => m.id === x.media)?.name} · v
                {x.revision}
              </option>
            ))}
          </select>
          <select
            aria-label="Реплика"
            value={s.id}
            onChange={(x) => setIndex(x.target.value)}
          >
            {e.segments.map((x) => (
              <option key={x.id} value={x.id}>
                {x.text.slice(0, 80)}
              </option>
            ))}
          </select>
          <small>
            Оригинал · {e.original.find((x) => x.id === s.id)?.text}
          </small>
          <label>
            Редакция
            <textarea value={text} onChange={(x) => setText(x.target.value)} />
          </label>
          <div className="cha-production-pair">
            {[
              ["Начало · с", start, setStart],
              ["Конец · с", end, setEnd],
            ].map(([label, val, fn]) => (
              <ScrubField key={String(label)} draftOnly label={String(label)}
                value={Number(val) || 0} unit="с" min={0} step={0.001}
                onCommit={n => (fn as typeof setStart)(String(n))}/>
            ))}
          </div>
          <label>
            Подтверждённый спикер
            <input
              value={speaker}
              onChange={(x) => setSpeaker(x.target.value)}
            />
          </label>
          <button
            onClick={() =>
              run({
                action: "transcriptEdit",
                id: e.id,
                segment: s.id,
                patch: {
                  text,
                  speaker,
                  start: start === "" ? undefined : Number(start),
                  end: end === "" ? undefined : Number(end),
                },
              })
            }
          >
            Сохранить реплику
          </button>{" "}
          <button
            onClick={() =>
              setPhrases([...phrases, { edition: e.id, segment: s.id }])
            }
          >
            В черновик
          </button>{" "}
          <button
            disabled={s.start === undefined || s.end === undefined}
            onClick={() =>
              openSource?.(
                e.media,
                Math.round(s.start! * p.timeline.fps),
                Math.round(s.end! * p.timeline.fps),
              )
            }
          >
            К исходной фразе
          </button>{" "}
          <button
            onClick={async () => {
              const v = await post<any>("/production", {
                id: p.id,
                request: { action: "read", edition: e.id },
              });
              const f = v.placements.find((x: any) => x.segment === s.id)
                ?.frames?.[0];
              if (f) seek(f.start);
              else setNotice("Реплика ещё не размещена в активной секвенции");
            }}
          >
            К кадру монтажа
          </button>
          <button
            onClick={() =>
              run({
                action: "captionMap",
                editions: [e.id],
                track: "lang-" + e.id,
                language: e.language,
              })
            }
          >
            Создать/обновить дорожку
          </button>
          {phrases.length > 0 && (
            <>
              <ol>
                {phrases.map((x, i) => (
                  <li key={i}>
                    <button
                      onClick={() =>
                        setPhrases(phrases.filter((_, n) => n !== i))
                      }
                    >
                      {
                        list
                          .find((e) => e.id === x.edition)
                          ?.segments.find((s) => s.id === x.segment)?.text
                      }{" "}
                      ×
                    </button>
                  </li>
                ))}
              </ol>
              <button
                onClick={() =>
                  run({
                    action: "phrases",
                    id: uid(),
                    name: "Монтаж по речи",
                    selections: phrases,
                  })
                }
              >
                Собрать реплики
              </button>
            </>
          )}
          <details>
            <summary>Языковая версия</summary>
            <label>
              Перевод по одной строке на реплику
              <textarea
                value={translation}
                onChange={(x) => setTranslation(x.target.value)}
              />
            </label>
            <button
              onClick={() =>
                run({
                  action: "translate",
                  id: uid(),
                  from: e.id,
                  language: lang,
                  texts: translation
                    .split("\n")
                    .map((text, i) => ({ id: e.segments[i]?.id, text })),
                })
              }
            >
              Сохранить перевод · {lang}
            </button>
          </details>
          <div>
            {["txt", "json", "srt", "vtt"].map((format) => (
              <button
                key={format}
                onClick={async () =>
                  setOut(
                    await run({ action: "transcriptExport", id: e.id, format }),
                  )
                }
              >
                {format.toUpperCase()}
              </button>
            ))}
          </div>
          <Download out={out} />
        </Panel>
      )}
    </>
  );
}
const briefLabels: Record<string, string> = {
  idea:"Идея",audience:"Аудитория",tone:"Тон текста",language:"Язык текста",brandName:"Бренд",
  concept:"Замысел",durationSeconds:"Длительность, с",aspect:"Формат кадра",visualStyle:"Визуальный стиль",
  codeStyle:"Стиль анимации",productName:"Название продукта",valueProps:"Преимущества продукта",cta:"Призыв к действию",
  pageUrl:"Адрес страницы",productDescription:"Описание продукта",originalPrice:"Исходная цена",salePrice:"Цена со скидкой",
  discountPercent:"Скидка, %",promoCode:"Промокод",saleWindow:"Период акции",personaName:"Имя персонажа",
  niche:"Тематика",platformFocus:"Площадки",topic:"Тема выпуска",scriptOutline:"Заметки к сценарию",voiceStyle:"Подача голоса",
};
const stepLabels: Record<string, string> = {
  brief:"Бриф и сценарий",storyboard:"Раскадровка","motion-film":"Моушн-ролик",soundtrack:"Звуковая дорожка",
  social:"Посты для площадок","code-animation":"Анимация",stills:"Ключевые кадры",film:"Ролик и графика",
  "landing-page":"Лендинг","page-images":"Изображения страницы","embed-images":"Изображения для вставки",
  "promo-video":"Проморолик","product-images":"Изображения продукта","detail-page":"Карточка продукта",
  "sales-film":"Рекламный ролик, 30 с",persona:"Образ персонажа","home-page":"Страница ссылок",voice:"Речь и звук","talking-video":"Видео с ведущим",
};
function Scenarios({
  project: p,
  frame,
  run,
  openChat,
}: Props & { run: Action }) {
  const runs = p.catalog?.production?.runs ?? [],
    [rid, setRun] = useState(""),
    item = runs.find((v) => v.id === rid) ?? runs.at(-1);
  const [def, setDef] = useState(registry.scenarioDefinitions[0].id),
    spec = registry.scenarioDefinitions.find((s) => s.id === def)!;
  const [name, setName] = useState(""),
    [brief, setBrief] = useState<Record<string, string>>({}),
    [body, setBody] = useState(""),
    [candidateTitle, title] = useState(""),
    [resource, setResource] = useState(""),
    [notes, setNotes] = useState(""),
    [prepared, setPrepared] = useState<{
      direction: string;
      prompt: string;
    } | null>(null),
    [out, setOut] = useState<any>(),
    [selection, setSelection] = useState<string[]>([]);
  const active = registry.scenarioDefinitions.find(
      (v) => v.id === item?.scenario,
    ),
    step = item?.steps.find((s) => s.id === item.current),
    rule = active?.steps.find((s) => s.id === step?.id);
  useEffect(() => {
    setPrepared(null);
    setNotes(step?.notes ?? "");
    setBody("");
    setResource("");
  }, [item?.id, step?.id]);
  const choices: { id: string; label: string; r: any }[] = [];
  if (rule) {
    if (rule.produces.includes("text"))
      choices.push({
        id: "text",
        label: "Текст",
        r: { kind: "text", text: body },
      });
    if (rule.produces.includes("page"))
      choices.push({
        id: "html",
        label: "Исходник HTML",
        r: { kind: "html", html: body },
      });
    if (rule.produces.includes("motion"))
      choices.push({
        id: "sequence",
        label: "Активная секвенция · r" + p.revision,
        r: {
          kind: "sequence",
          sequence: sequenceId(p.timeline),
          revision: p.revision,
        },
      });
    for (const m of p.media) {
      if (rule.produces.includes(m.kind))
        choices.push({
          id: m.id,
          label: m.name,
          r: { kind: "media", media: m.id },
        });
      if (m.kind === "video" && rule.produces.includes("image"))
        choices.push({
          id: m.id + "-frame",
          label: m.name + " · кадр " + frame,
          r: { kind: "media", media: m.id, frame },
        });
    }
    for (const j of p.jobs.filter(
      (j) =>
        j.status === "done" &&
        rule.produces.includes(j.format === "wav" ? "audio" : "video"),
    ))
      choices.push({
        id: j.id,
        label: j.format.toUpperCase() + " · r" + j.revision,
        r: { kind: "job", job: j.id },
      });
  }
  const chosen = choices.find((v) => v.id === resource) ?? choices[0];
  const write = (params: any) =>
    run({ action: "scenarioStep", run: item!.id, step: step!.id, ...params });
  return (
    <>
      <Panel title="Новый сценарий">
        <select
          aria-label="Тип сценария"
          value={def}
          onChange={(e) => {
            setDef(e.target.value);
            setBrief({});
          }}
        >
          {registry.scenarioDefinitions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
        <label>
          Название
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {spec.briefFields.map((f) => (
          <label key={f.id}>
            {briefLabels[f.id] ?? f.label}
            <textarea
              value={brief[f.id] ?? ""}
              onChange={(e) => setBrief({ ...brief, [f.id]: e.target.value })}
            />
          </label>
        ))}
        <button
          onClick={async () => {
            const id = uid();
            if (
              await run({
                action: "scenarioStart",
                id,
                scenario: def,
                name: name || spec.title,
                brief,
              })
            )
              setRun(id);
          }}
        >
          Открыть черновик
        </button>
      </Panel>
      {item && active && step && rule && (
        <Panel title="Общий черновик">
          <select
            aria-label="Сохранённый сценарий"
            value={item.id}
            onChange={(e) => setRun(e.target.value)}
          >
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <nav>
            {active.steps.map((s) => (
              <button
                key={s.id}
                aria-pressed={s.id === step.id}
                onClick={() =>
                  run({ action: "scenarioStep", run: item.id, step: s.id })
                }
              >
                {item.steps
                  .find((v) => v.id === s.id)
                  ?.candidates.some((c) => c.status === "chosen")
                  ? "✓ "
                  : ""}
                {stepLabels[s.id] ?? s.title}
              </button>
            ))}
          </nav>
          <h4>{stepLabels[rule.id] ?? rule.title}</h4>
          <button
            onClick={async () =>
              setPrepared(
                (await run({
                  action: "prepareStep",
                  run: item.id,
                  step: step.id,
                })) ?? null,
              )
            }
          >
            Подготовить задание CHA-ve
          </button>
          {prepared && (
            <div>
              <label>
                Указания монтажёру
                <textarea
                  value={prepared.direction}
                  onChange={(e) =>
                    setPrepared({ ...prepared, direction: e.target.value })
                  }
                />
              </label>
              <button
                onClick={async () => {
                  const stored = await write({ prompt: prepared.direction });
                  if (!stored) return;
                  const next = await post<{ prompt: string }>("/production", {
                    id: p.id,
                    request: {
                      action: "prepareStep",
                      revision: stored.revision,
                      run: item.id,
                      step: step.id,
                    },
                  });
                  openChat(next.prompt);
                }}
              >
                Продолжить в чате
              </button>
            </div>
          )}
          <label>
            Заметки
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
          <button onClick={() => write({ notes })}>Сохранить заметки</button>
          <label>
            Источник результата
            <select
              value={chosen?.id ?? ""}
              onChange={(e) => setResource(e.target.value)}
            >
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          {chosen && ["text", "html"].includes(chosen.id) && (
            <textarea
              aria-label="Содержимое варианта"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          )}
          <label>
            Имя варианта
            <input
              value={candidateTitle}
              onChange={(e) => title(e.target.value)}
            />
          </label>
          <button
            disabled={!chosen}
            onClick={() =>
              write({
                candidate: {
                  id: uid(),
                  title: candidateTitle || rule.title,
                  resource: chosen?.r,
                },
              })
            }
          >
            Добавить вариант
          </button>
          {step.candidates.map((c) => (
            <div key={c.id}>
              <b>{c.title}</b>{" "}
              <small>
                {
                  {
                    chosen: "Выбран",
                    rejected: "Отклонён",
                    proposed: "На рассмотрении",
                  }[c.status]
                }
              </small>{" "}
              <button onClick={() => write({ select: c.id })}>Выбрать</button>
              <button onClick={() => write({ reject: c.id })}>Отклонить</button>
            </div>
          ))}
          <details>
            <summary>Комплект материалов</summary>
            {active.steps.map((s) => (
              <label key={s.id}>
                <input
                  type="checkbox"
                  checked={selection.includes(s.id)}
                  onChange={(e) =>
                    setSelection(
                      e.target.checked
                        ? [...selection, s.id]
                        : selection.filter((x) => x !== s.id),
                    )
                  }
                />
                {stepLabels[s.id] ?? s.title}
              </label>
            ))}
            <PackageQueue
              project={p}
              run={item.id}
              steps={selection.length ? selection : undefined}
              current={step.id}
            />
          </details>
        </Panel>
      )}
    </>
  );
}
function Platforms({ project: p, run }: Props & { run: Action }) {
  const [id, set] = useState(registry.platforms[0].id),
    spec = registry.platforms.find((v) => v.id === id)!,
    [aspect, setAspect] = useState(spec.aspect),
    [name, setName] = useState(""),
    [edge, setEdge] = useState(1080),
    [cover, setCover] = useState(true),
    [out, setOut] = useState("");
  return (
    <Panel title="Версия секвенции">
      <label>
        Площадка
        <select
          value={id}
          onChange={(e) => {
            set(e.target.value);
            setAspect(
              registry.platforms.find((v) => v.id === e.target.value)!.aspect,
            );
          }}
        >
          {registry.platforms.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Кадр
        <select value={aspect} onChange={(e) => setAspect(e.target.value)}>
          {["16:9", "9:16", "1:1", "4:5"].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <ScrubField draftOnly label="Короткая сторона" value={edge} min={64} max={2160} unit="px" onCommit={setEdge} />
      <label>
        Название
        <input
          placeholder={p.timeline.name + " · " + spec.label}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={cover}
          onChange={(e) => setCover(e.target.checked)}
        />{" "}
        Заполнить видеокадр
      </label>
      <button
        onClick={async () => {
          const v = await run({
            action: "platform",
            name: name || p.timeline.name + " · " + spec.label,
            platform: id,
            aspect,
            shortEdge: edge,
            cover,
          });
          if (v) setOut(v.project);
        }}
      >
        Создать платформенную версию
      </button>
      {out && (
        <a href={"/plugins/cha-video-editor/studio/edit/" + out}>
          Открыть версию для монтажа и экспорта
        </a>
      )}
      {p.catalog?.production?.origin && (
        <button
          onClick={() => run({ action: "reframe", cover, adaptMotion: true })}
        >
          Применить кадрирование к этой версии
        </button>
      )}
      {p.catalog?.production?.origin && (
        <small>
          Базовая секвенция {p.catalog.production.origin.sequence} · r
          {p.catalog.production.origin.revision}
        </small>
      )}
      <DeliveryKit project={p} />
    </Panel>
  );
}
function Host({ project: p }: Props) {
  const [v, set] = useState<any>(),
    [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    post<any>("/studio-host", { id: p.id, request: { action: "status" } })
      .then((v) => active && set(v))
      .catch((e) => active && fail(e.message));
    return () => {
      active = false;
    };
  }, [p.id, p.revision]);
  return (
    <Panel title="Подключения и диагностика BB">
      {error && <p role="alert">{error}</p>}
      {v && (
        <>
          <small>
            Проект {v.project} · r{v.revision}
          </small>
          {v.plugins.map((x: any) => (
            <div key={x.id}>
              <b>{x.id}</b> · {x.version} · {x.enabled ? "Включён" : "Выключен"}
            </div>
          ))}
          <details open>
            <summary>GSAP · локальный runtime</summary>
            <p>
              {v.motionRuntime?.available
                ? "Подключён · " + (v.motionRuntime.version ?? "версия хоста")
                : "Выберите локальный gsap.min.js 3.14.2 для анимаций OpenMotion."}
            </p>
            {v.motionRuntime?.sha256 && (
              <small>SHA-256 · {v.motionRuntime.sha256}</small>
            )}
            {v.motionRuntime?.source !== "environment" && (
              <>
                <label>
                  Лицензированный файл GSAP
                  <input
                    aria-label="Локальный файл GSAP"
                    type="file"
                    accept=".js"
                    onChange={async (e) => {
                      const input = e.currentTarget,
                        file = input.files?.[0];
                      if (!file) return;
                      fail("");
                      try {
                        let runtime;
                        await uploadFile(
                          p.id,
                          file,
                          () => {},
                          async (upload) => {
                            runtime = await post("/studio-host", {
                              id: p.id,
                              request: {
                                action: "attachGsap",
                                revision: p.revision,
                                upload,
                              },
                            });
                          },
                        );
                        set({ ...v, motionRuntime: runtime });
                      } catch (err) {
                        fail(String(err));
                      } finally {
                        input.value = "";
                      }
                    }}
                  />
                </label>
                {v.motionRuntime?.available && (
                  <button
                    onClick={async () => {
                      try {
                        const runtime = await post("/studio-host", {
                          id: p.id,
                          request: {
                            action: "detachGsap",
                            revision: p.revision,
                          },
                        });
                        set({ ...v, motionRuntime: runtime });
                      } catch (err) {
                        fail(String(err));
                      }
                    }}
                  >
                    Отключить локальный runtime
                  </button>
                )}
              </>
            )}
            <small>
              Общая зависимость этой машины. В архиве проекта сохраняется
              ссылка.
            </small>
          </details>
          <details>
            <summary>Маршруты BB</summary>
            {Object.values(v.entrypoints).map((x) => (
              <p key={String(x)}>{String(x)}</p>
            ))}
          </details>
        </>
      )}
    </Panel>
  );
}
function PackageQueue({
  project: p,
  run,
  steps,
  current,
}: {
  project: Project;
  run: string;
  steps?: string[];
  current: string;
}) {
  const [jobs, setJobs] = useState<any[]>([]),
    [e, setError] = useState("");
  const request = (request: Record<string, unknown>) =>
    post<any>("/production-job", { id: p.id, request });
  useEffect(() => {
    let live = true;
    const read = () =>
      request({ action: "list" })
        .then((v) => live && setJobs(v.jobs))
        .catch((err) => live && setError(err.message));
    void read();
    const timer = setInterval(read, 1900);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [p.id]);
  async function send(r: any) {
    try {
      const j = await request(r);
      setJobs((old) => [j, ...old.filter((x) => x.id !== j.id)]);
      setError("");
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <div>
      <button
        onClick={() =>
          send({
            action: "queue",
            revision: p.revision,
            requestId: uid(),
            run,
            steps,
          })
        }
      >
        Собрать ZIP
      </button>
      <button
        onClick={() =>
          send({
            action: "queue",
            revision: p.revision,
            requestId: uid(),
            run,
            steps: [current],
            single: true,
          })
        }
      >
        Файл шага
      </button>
      {e && <p role="alert">{e}</p>}
      {jobs.slice(0, 8).map((j) => (
        <div key={j.id}>
          <small>
            r{j.revision} ·{" "}
            {
              (
                {
                  queued: "В очереди",
                  running: "Сборка",
                  done: "Готово",
                  cancelled: "Отменено",
                  failed: "Ошибка",
                } as Record<string, string>
              )[j.state]
            }{" "}
            · {Math.round(100 * j.progress)} %
          </small>
          {j.error && <p>{j.error}</p>}
          <Download out={j.result} />
          {["queued", "running"].includes(j.state) ? (
            <button onClick={() => send({ action: "cancel", job: j.id })}>
              Отменить
            </button>
          ) : ["cancelled", "failed"].includes(j.state) ? (
            <button onClick={() => send({ action: "retry", job: j.id })}>
              Повторить
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
function DeliveryKit({ project: p }: { project: Project }) {
  const [items, set] = useState<
      { project: string; job: string; name: string }[]
    >([]),
    [selected, choose] = useState<string[]>([]),
    [job, setJob] = useState<any>(),
    [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    (async () => {
      const host = await post<any>("/studio-host", {
        id: p.id,
        request: { action: "status" },
      });
      const all = await Promise.all(
        [{ id: p.id, title: p.timeline.name }, ...host.variants].map(
          async (v) => {
            const q =
              v.id === p.id
                ? p
                : ((await fetch(
                    api + "/project?id=" + encodeURIComponent(v.id),
                  ).then((r) => r.json())) as Project);
            return q.jobs
              .filter((j) => j.status === "done")
              .map((j) => ({
                project: v.id,
                job: j.id,
                name:
                  v.title +
                  " · " +
                  j.format.toUpperCase() +
                  " · r" +
                  j.revision,
              }));
          },
        ),
      );
      if (active) set(all.flat());
    })().catch((e) => active && fail(e.message));
    return () => {
      active = false;
    };
  }, [p.id, p.revision, p.jobs.map((j) => j.id + j.status).join()]);
  const command = async (request: Record<string, unknown>) => {
    try {
      setJob(await post("/production-job", { id: p.id, request }));
      fail("");
    } catch (e) {
      fail((e as Error).message);
    }
  };
  useEffect(() => {
    if (!job || !["queued", "running"].includes(job.state)) return;
    const h = setTimeout(
      () => void command({ action: "status", job: job.id }),
      900,
    );
    return () => clearTimeout(h);
  }, [job]);
  return (
    <details>
      <summary>Мастера и исходники · ZIP</summary>
      {items.map((it) => (
        <label key={it.job}>
          <input
            type="checkbox"
            checked={selected.includes(it.job)}
            onChange={(e) =>
              choose(
                e.target.checked
                  ? [...selected, it.job]
                  : selected.filter((j) => j !== it.job),
              )
            }
          />
          {it.name}
        </label>
      ))}
      <button
        disabled={!selected.length}
        onClick={() =>
          command({
            action: "deliveryKit",
            revision: p.revision,
            requestId: uid(),
            outputs: items
              .filter((it) => selected.includes(it.job))
              .map(({ project, job }) => ({ project, job })),
            originals: true,
            proxies: true,
          })
        }
      >
        Упаковать выбранные мастера и проекты
      </button>
      {job && (
        <div>
          <small>
            {job.state} · {Math.round(job.progress * 100)} %
          </small>{" "}
          <Download out={job.result} />
          {["running", "queued"].includes(job.state) && (
            <button onClick={() => command({ action: "cancel", job: job.id })}>
              Отменить
            </button>
          )}
          {job.error && <p>{job.error}</p>}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
