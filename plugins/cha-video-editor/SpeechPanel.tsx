import { sourceTimecode } from "./timebase";
import {ScrubField} from "./InspectorControl";
import { useEffect, useRef, useState } from "react";
import { post } from "./client";
import type { Project, Media, Operation } from "./model";
import { endFrame, timecode } from "./model";
import { previewUrl } from "./urls";
import type { Phrase, TimedWord, TranscriptPage } from "./editorial-model";
import "./editorial.css";

const pageSize = 64;
const index = (w: TimedWord) => Number(w.id.slice(1));
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
function PhraseRow({
  phrase,
  n,
  total,
  disabled,
  save,
  move,
  remove,
  listen,
}: {
  phrase: Phrase;
  n: number;
  total: number;
  disabled: boolean;
  save: (p: Phrase) => void;
  move: (dir: number) => void;
  remove: () => void;
  listen: () => void;
}) {
  const [text, setText] = useState(phrase.text),
    [source, setSourceInput] = useState(String(phrase.source)),
    [end, setEndInput] = useState(String(phrase.source + phrase.duration));
  useEffect(() => {
    setText(phrase.text);
    setSourceInput(String(phrase.source));
    setEndInput(String(phrase.source + phrase.duration));
  }, [phrase.text, phrase.source, phrase.duration]);
  const valid =
    text.trim() &&
    Number.isInteger(+source) &&
    +source >= 0 &&
    Number.isInteger(+end) &&
    +end > +source;
  return (
    <div className="sp-phrase">
      <div>
        <b>Фраза {n + 1}</b>
        <button aria-label={"Прослушать фразу " + (n + 1)} onClick={listen}>
          ▶
        </button>
        <button
          aria-label="Выше"
          disabled={disabled || !n}
          onClick={() => move(-1)}
        >
          ↑
        </button>
        <button
          aria-label="Ниже"
          disabled={disabled || n === total - 1}
          onClick={() => move(1)}
        >
          ↓
        </button>
        <button aria-label="Удалить фразу" disabled={disabled} onClick={remove}>
          ×
        </button>
      </div>
      <textarea
        aria-label={"Текст фразы " + (n + 1)}
        maxLength={800}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="sp-fields">
        <ScrubField label="In" unit="кадр" value={Number(source)} min={0} max={Number(end)-1} disabled={disabled} onPreview={()=>{}} onCommit={v=>setSourceInput(String(v))}/>
        <ScrubField label="Out" unit="кадр" value={Number(end)} min={Number(source)+1} disabled={disabled} onPreview={()=>{}} onCommit={v=>setEndInput(String(v))}/>
      </div>
      {(text !== phrase.text ||
        +source !== phrase.source ||
        +end !== phrase.source + phrase.duration) && (
        <button
          disabled={disabled || !valid}
          onClick={() =>
            save({
              ...phrase,
              text: text.trim(),
              source: +source,
              duration: +end - +source,
            })
          }
        >
          Сохранить фразу
        </button>
      )}
    </div>
  );
}
export function SpeechPanel({
  project,
  media,
  edit,
  frame = 0,
  onAudition,
}: {
  project: Project;
  media?: Media | null;
  sourceFrame?: number;
  frame?: number;
  edit: (ops: Operation[]) => Promise<void>;
  onAudition?: () => void;
}) {
  const [open, show] = useState(false),
    [offset, setOffset] = useState(0),
    [page, setPage] = useState<TranscriptPage | null>(null),
    [refresh, setRefreshTick] = useState(0);
  const [query, setSearchInput] = useState(""),
    [search, setSearchQuery] = useState(""),
    [searchPage, setSearchOffset] = useState(0),
    [found, setSearchResults] = useState<TranscriptPage | null>(null);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [first, setFirstWord] = useState<TimedWord | null>(null),
    [last, setLastWord] = useState<TimedWord | null>(null),
    [extend, setExtendSelection] = useState(false),
    [wordText, setWordText] = useState("");
  const [captions, setIncludeCaptions] = useState(true),
    [placement, setPlacement] = useState("append"),
    [conform, setConform] = useState(true),
    [listening, setListening] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [expanded]);
  const player = useRef<HTMLAudioElement>(null),
    until = useRef(0),
    mounted = useRef(true);
  const fps = project.timeline.fps,
    id = media?.id,
    phrases = (id && project.timeline.speechEdits?.[id]?.phrases) || [];
  const cfg = project.timeline.multicam;
  const isMaster = !!id && cfg?.master === id;
  const grouped = isMaster && conform;
  const groupStart = cfg
    ? project.timeline.clips
        .filter((c) => c.track === cfg.audioTrack)
        .reduce((a, c) => Math.min(a, c.start), Infinity)
    : 0;
  const get = (o: number, n: number, action = "status", q?: string) =>
    post<TranscriptPage>("/transcript", {
      id: project.id,
      media: id,
      action,
      offset: o,
      limit: n,
      query: q,
    });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!open || !id) return;
    let live = true,
      timer: number | undefined;
    async function load() {
      try {
        const v = await get(offset, pageSize);
        if (!live) return;
        setPage(v);
        if (v.status === "failed") setError(v.error ?? "Ошибка распознавания");
        if (v.status === "running" || v.status === "queued")
          timer = window.setTimeout(load, 1300);
      } catch (e) {
        if (live) setError(errorText(e));
      }
    }
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [project.id, project.revision, id, open, offset, refresh]);
  useEffect(() => {
    if (!open || !id || !search) {
      setSearchResults(null);
      return;
    }
    let live = true;
    get(searchPage, 12, "status", search)
      .then((result) => {
        if (live) setSearchResults(result);
      })
      .catch((e) => {
        if (live) setError(errorText(e));
      });
    return () => {
      live = false;
    };
  }, [open, id, project.revision, search, searchPage, page?.total]);
  useEffect(() => {
    if (!listening) return;
    let raf = 0;
    const tick = () => {
      const el = player.current;
      if (!el) return;
      if (el.currentTime >= until.current || el.ended) {
        el.pause();
        setListening(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [listening]);
  function choose(w: TimedWord, shift: boolean) {
    if ((shift || extend) && first) setLastWord(w);
    else {
      setFirstWord(w);
      setLastWord(w);
      setWordText(w.text);
    }
  }
  const lo = first && last && (index(first) < index(last) ? first : last),
    hi = first && last && (index(first) < index(last) ? last : first);
  async function task(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      if (mounted.current) setError(errorText(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function listen(start: number, end: number) {
    const el = player.current;
    if (!el) return;
    try {
      onAudition?.();
      el.pause();
      until.current = end;
      el.currentTime = start;
      await el.play();
      setListening(true);
    } catch (e) {
      setError(errorText(e));
    }
  }
  const save = (list: Phrase[]) =>
    task(() => edit([{ op: "speechEdit", media: id!, phrases: list }]));
  async function readWords(start: number, end: number) {
    const list: TimedWord[] = [];
    for (let n = start; n <= end; ) {
      const result = await get(n, Math.min(1000, end - n + 1));
      if (!result.words.length) break;
      list.push(...result.words);
      n += result.words.length;
    }
    return list;
  }
  async function add() {
    if (!lo || !hi || !media) return;
    const words = await readWords(index(lo), index(hi));
    const text = words.map((w) => w.text).join(" ");
    if (!text || text.length > 800)
      throw Error("Выберите фразу длиной до 800 символов");
    const start = Math.floor(words[0].start * fps),
      end = Math.min(
        Math.ceil(media.seconds * fps - 1e-7),
        Math.max(start + 1, Math.ceil(words.at(-1)!.end * fps)),
      );
    await edit([
      {
        op: "speechEdit",
        media: media.id,
        phrases: [
          ...phrases,
          {
            id: crypto.randomUUID(),
            first: lo.id,
            last: hi.id,
            source: start,
            duration: end - start,
            text,
          },
        ],
      },
    ]);
  }
  async function titleExisting() {
    if (!media || !page?.total) return;
    const words = await readWords(0, page.total - 1),
      track = crypto.randomUUID(),
      ops: Operation[] = [
        {
          op: "addTrack",
          id: track,
          kind: "title",
          name: "Субтитры · " + media.name.slice(0, 130),
        },
      ];
    let edge = 0;
    for (const c of project.timeline.clips
      .filter((c) => c.media === media.id)
      .sort((a, b) => a.start - b.start)) {
      const local = words.filter(
        (w) => w.end * fps > c.source && w.start * fps < c.source + c.duration,
      );
      let group: TimedWord[] = [];
      function flush() {
        if (!group.length) return;
        const start = Math.max(
            edge,
            c.start,
            c.start + Math.floor(group[0].start * fps) - c.source,
          ),
          end = Math.min(
            c.start + c.duration,
            c.start + Math.ceil(group.at(-1)!.end * fps) - c.source,
          );
        if (end > start) {
          ops.push({
            op: "add",
            clip: {
              track,
              start,
              duration: end - start,
              text: group.map((w) => w.text).join(" "),
              size: 5,
              panY: 0.74,
            },
          });
          edge = end;
        }
        group = [];
      }
      for (const w of local) {
        if (
          group.length >= 7 ||
          (group.length &&
            (w.start - group.at(-1)!.end > 0.65 ||
              /[.!?]$/.test(group.at(-1)!.text)))
        )
          flush();
        group.push(w);
      }
      flush();
    }
    if (ops.length === 1)
      throw Error("Добавьте фрагмент этой записи на таймлайн");
    await edit(ops);
  }
  if (!media?.hasAudio) return null;
  return (
    <details
      className={"ve-speech" + (expanded ? " sp-expanded" : "")}
      open={open}
      onToggle={(e) => {
        const v = e.currentTarget.open;
        show(v);
        if (!v) {
          player.current?.pause();
          setListening(false);
          setExpanded(false);
        }
      }}
    >
      <summary>Монтаж по расшифровке</summary>
      {open && (
        <div className="sp-body">
          <button type="button" onClick={() => setExpanded((v) => !v)}>
            {expanded ? "Свернуть расшифровку" : "Развернуть расшифровку"}
          </button>
          <audio
            ref={player}
            src={previewUrl(project.id, media)}
            preload="metadata"
            onEnded={() => setListening(false)}
          />
          {(!page || page.status === "idle" || page.status === "failed") && (
            <button
              disabled={busy}
              onClick={() =>
                void task(async () => {
                  setPage(await get(offset, pageSize, "start"));
                  setRefreshTick((n) => n + 1);
                })
              }
            >
              Распознать весь исходник
            </button>
          )}
          {page && ["queued", "running"].includes(page.status) && (
            <p role="status">
              Распознавание · {Math.round(page.progress * 100)}%
            </p>
          )}
          {page?.status === "done" && !page.total && <p>Речь не обнаружена</p>}
          {!!page?.total && (
            <>
              <form
                className="sp-search"
                onSubmit={(e) => {
                  e.preventDefault();
                  setSearchOffset(0);
                  setSearchQuery(query.trim());
                }}
              >
                <input
                  type="search"
                  aria-label="Поиск по всему исходнику"
                  placeholder="Слово или фраза…"
                  value={query}
                  onChange={(e) => {
                    setSearchInput(e.target.value);
                    if (!e.target.value) setSearchQuery("");
                  }}
                />
                <button type="submit">Найти</button>
              </form>
              {found && search && (
                <div className="sp-hits">
                  <small>Совпадений · {found.matchCount}</small>
                  {found.matches?.map((hit) => (
                    <button
                      key={hit.first.id}
                      onClick={() => {
                        setOffset(Math.floor(hit.offset / pageSize) * pageSize);
                        setFirstWord(hit.first);
                        setLastWord(hit.last);
                        setWordText(hit.first.text);
                        setExtendSelection(false);
                      }}
                    >
                      {sourceTimecode(Math.floor(hit.first.start * fps), media, project.timeline)} ·{" "}
                      {hit.text}
                    </button>
                  ))}
                  {((found.matchCount ?? 0) > 12 || searchPage > 0) && (
                    <div className="sp-pagination">
                      <button
                        disabled={!searchPage}
                        onClick={() =>
                          setSearchOffset((v) => Math.max(0, v - 12))
                        }
                      >
                        ‹
                      </button>
                      <small>
                        {searchPage + 1}–
                        {Math.min(searchPage + 12, found.matchCount ?? 0)}
                      </small>
                      <button
                        disabled={searchPage + 12 >= (found.matchCount ?? 0)}
                        onClick={() => setSearchOffset((v) => v + 12)}
                      >
                        ›
                      </button>
                    </div>
                  )}
                </div>
              )}
              <div className="sp-pagination">
                <button
                  aria-label="Предыдущие слова"
                  disabled={!offset}
                  onClick={() => setOffset(Math.max(0, offset - pageSize))}
                >
                  ‹
                </button>
                <small>
                  {offset + 1}–{Math.min(offset + pageSize, page.total)} /{" "}
                  {page.total}
                </small>
                <button
                  aria-label="Следующие слова"
                  disabled={offset + pageSize >= page.total}
                  onClick={() => setOffset(offset + pageSize)}
                >
                  ›
                </button>
              </div>
              <div className="sp-words">
                {page.words.map((w) => (
                  <button
                    key={w.id}
                    aria-pressed={
                      !!lo &&
                      !!hi &&
                      index(w) >= index(lo) &&
                      index(w) <= index(hi)
                    }
                    title={sourceTimecode(Math.floor(w.start * fps), media, project.timeline)}
                    onClick={(e) => choose(w, e.shiftKey)}
                  >
                    {w.text}
                  </button>
                ))}
              </div>
              {lo && hi && (
                <>
                  <div className="sp-actions">
                    <button
                      aria-pressed={extend}
                      onClick={() => setExtendSelection(!extend)}
                    >
                      До слова…
                    </button>
                    <button onClick={() => void listen(lo.start, hi.end)}>
                      ▶ Выделение
                    </button>
                    <button disabled={busy} onClick={() => void task(add)}>
                      + Фраза
                    </button>
                  </div>
                  {lo.id === hi.id && (
                    <label>
                      Текст слова
                      <div className="sp-fields">
                        <input
                          value={wordText}
                          onChange={(e) => setWordText(e.target.value)}
                          maxLength={160}
                        />
                        <button
                          disabled={
                            busy ||
                            !wordText.trim() ||
                            wordText.trim() === lo.text
                          }
                          onClick={() =>
                            void task(async () => {
                              const text = wordText.trim();
                              await edit([
                                {
                                  op: "speechEdit",
                                  media: media.id,
                                  words: [{ id: lo.id, text }],
                                },
                              ]);
                              setFirstWord({ ...lo, text });
                              setLastWord({ ...lo, text });
                              setRefreshTick((n) => n + 1);
                            })
                          }
                        >
                          ✓
                        </button>
                      </div>
                    </label>
                  )}
                </>
              )}
              {page.status === "done" && (
                <button
                  disabled={busy}
                  onClick={() => void task(titleExisting)}
                >
                  Субтитры для клипов на таймлайне
                </button>
              )}
            </>
          )}
          {listening && (
            <button
              onClick={() => {
                player.current?.pause();
                setListening(false);
              }}
            >
              Стоп прослушивания
            </button>
          )}
          {phrases.map((p, i) => (
            <PhraseRow
              key={p.id}
              phrase={p}
              n={i}
              total={phrases.length}
              disabled={busy}
              listen={() =>
                void listen(p.source / fps, (p.source + p.duration) / fps)
              }
              save={(v) =>
                void save(phrases.map((row) => (row.id === p.id ? v : row)))
              }
              remove={() => void save(phrases.filter((row) => row.id !== p.id))}
              move={(d) => {
                const copy = [...phrases];
                [copy[i], copy[i + d]] = [copy[i + d], copy[i]];
                void save(copy);
              }}
            />
          ))}
          {!!phrases.length && (
            <>
              {isMaster && (
                <label>
                  <input
                    type="checkbox"
                    checked={conform}
                    onChange={(e) => setConform(e.target.checked)}
                  />{" "}
                  Заменить монтаж мультикамерной группы выбранными фразами
                </label>
              )}
              {!grouped && (
                <label>
                  Собрать на новой дорожке
                  <select
                    value={placement}
                    onChange={(e) => setPlacement(e.target.value)}
                  >
                    <option value="append">В конце монтажа</option>
                    <option value="cursor">С текущего кадра</option>
                  </select>
                </label>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={captions}
                  onChange={(e) => setIncludeCaptions(e.target.checked)}
                />{" "}
                Создать субтитры из фраз
              </label>
              <button
                disabled={busy}
                onClick={() =>
                  void task(() =>
                    edit([
                      {
                        op: "speechAssemble",
                        media: media.id,
                        track: crypto.randomUUID(),
                        start:
                          grouped && Number.isFinite(groupStart)
                            ? groupStart
                            : placement === "cursor"
                              ? frame
                              : endFrame(project.timeline),
                        captions,
                        conformMulticam: grouped,
                      },
                    ]),
                  )
                }
              >
                Собрать фразы на таймлайне
              </button>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </details>
  );
}
