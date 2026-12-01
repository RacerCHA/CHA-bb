import {
  validateSegments,
  parseTranscriptSubtitles,
  exportSubtitleSegments,
  transcriptText,
  timedSegment,
} from "./vendor/openmotion-production/transcript.ts";
import type { Edition, ProductionRequest } from "./production-model.ts";
import type { editorialService } from "./editorial-service.ts";
import type { Project, Track, Timeline } from "./model.ts";
import { getItem } from "./production-boards.ts";
import { captionBinding, refreshCaptions } from "./production-captions.ts";
import { sequenceMap } from "./sequences.ts";
export async function importEdition(
  p: Project,
  a: Extract<ProductionRequest, { action: "transcriptImport" }>,
  editorial: ReturnType<typeof editorialService>,
) {
  const m = getItem(p.media, a.media);
  let segments: Edition["segments"],
    original: Edition["original"] | undefined,
    manual: string[] = [];
  if (a.format === "gigaam") {
    let page = await editorial.transcript(p.id, {
      media: m.id,
      action: "start",
      limit: 1000,
    });
    if (page.status !== "done")
      return {
        pending: page.status,
        progress: page.progress,
        job: m.id,
        error: page.error,
      };
    const collected = [...page.words];
    while (collected.length < page.total) {
      page = await editorial.transcript(p.id, {
        media: m.id,
        action: "status",
        offset: collected.length,
        limit: 1000,
      });
      if (!page.words.length) throw Error("Фрагмент распознавания недоступен");
      collected.push(...page.words);
    }
    // Recognizer endpoint padding may extend the final word past the last audio sample.
    const words = collected
      .map((w) => ({
        ...w,
        start: Math.max(0, w.start),
        end: Math.min(m.seconds, w.end),
      }))
      .filter((w) => w.end > w.start);
    segments = [];
    let line: typeof words = [];
    for (let i = 0; i < words.length; i++) {
      line.push(words[i]);
      if (
        line.length >= 14 ||
        !words[i + 1] ||
        words[i + 1].start - words[i].end > 0.55 ||
        /[.!?]$/.test(words[i].text)
      ) {
        segments.push({
          id: line[0].id,
          start: line[0].start,
          end: line.at(-1)!.end,
          text: line.map((w) => w.text).join(" "),
          words: line.map(({ id, text, start, end }) => ({
            id,
            text,
            start,
            end,
          })),
        });
        line = [];
      }
    }
  } else if (a.format === "json") {
    const body = JSON.parse(a.content);
    segments = validateSegments(Array.isArray(body) ? body : body.segments);
    if (body.original) original = validateSegments(body.original);
    if (Array.isArray(body.manual))
      manual = body.manual.filter((id: unknown) =>
        segments.some((s) => s.id === id),
      );
  } else if (a.format === "txt")
    segments = validateSegments(
      a.content
        .split(/\r?\n/)
        .filter((s) => s.trim())
        .map((text) => ({ text })),
    );
  else segments = validateSegments(parseTranscriptSubtitles(a.content));
  if (!segments.length) throw Error("Реплик нет");
  const edition: Edition = {
    id: a.id,
    media: m.id,
    language: a.language,
    model: a.format === "gigaam" ? "GigaAM v3_e2e_rnnt" : a.format,
    revision: 1,
    createdAt: Date.now(),
    manual,
    original: original ?? structuredClone(segments),
    segments,
  };
  checkEdition(edition, p);
  return { edition };
}
export function checkEdition(e: Edition, p: Project) {
  const m = getItem(p.media, e.media);
  for (const s of validateSegments(e.segments)) {
    if (s.end !== undefined && s.end > m.seconds + 0.001)
      throw Error("Тайминг за концом исходника: " + s.id);
  }
}
export function editEdition(
  p: Project,
  e: Edition,
  a: Extract<ProductionRequest, { action: "transcriptEdit" }>,
) {
  const s = getItem(e.segments, a.segment);
  if (a.patch.text !== undefined && a.patch.text !== s.text && !a.patch.words)
    delete s.words;
  Object.assign(s, a.patch);
  checkEdition(e, p);
  if (!e.manual.includes(s.id)) e.manual.push(s.id);
  e.revision++;
}
export function translated(
  parent: Edition,
  prior: Edition | undefined,
  a: Extract<ProductionRequest, { action: "translate" }>,
): Edition {
  if (
    a.id === a.from ||
    (prior && (prior.parent !== a.from || prior.language !== a.language))
  )
    throw Error("Несовместимая языковая версия");
  const map = new Map(a.texts.map((row) => [row.id, row.text]));
  if (
    map.size !== a.texts.length ||
    [...map.keys()].some((id) => !parent.segments.some((s) => s.id === id))
  )
    throw Error("Неизвестный или повторный ID перевода");
  const segments = parent.segments.map((s) => {
    const old = prior?.segments.find((x) => x.id === s.id);
    if (old && prior!.manual.includes(s.id)) return old;
    const text = map.get(s.id) ?? old?.text;
    if (!text?.trim()) throw Error("Нет перевода реплики " + s.id);
    const { words, ...v } = s;
    return { ...v, text };
  });
  return {
    id: a.id,
    parent: parent.id,
    language: a.language,
    media: parent.media,
    original: prior?.original ?? structuredClone(parent.segments),
    segments,
    revision: (prior?.revision ?? 0) + 1,
    model: "translation",
    manual: prior?.manual ?? [],
    createdAt: prior?.createdAt ?? Date.now(),
  };
}
function bound(e: Edition) {
  return {
    edition: e.id,
    media: e.media,
    segments: e.segments.map((s) => {
      if (!timedSegment(s))
        throw Error(
          "Задайте начало и конец реплики " + s.id + " в секундах исходника",
        );
      return { id: s.id, text: s.text, start: s.start, end: s.end };
    }),
  };
}
export function bindCaptions(
  t: Timeline,
  editions: Edition[],
  a: Extract<ProductionRequest, { action: "captionMap" }>,
) {
  const list = a.editions.map((id) => getItem(editions, id));
  if (list.some((e) => e.language !== a.language))
    throw Error("Выберите редакции одного языка");
  if (a.clips?.some((id) => !t.clips.some((c) => c.id === id)))
    throw Error("Размещение исходника отсутствует");
  let track = t.tracks.find((tr) => tr.id === a.track);
  if (!track) {
    track = {
      id: a.track,
      name: "Субтитры · " + a.language,
      kind: "title",
      muted: false,
      locked: false,
      subtitle: { language: a.language },
    };
    t.tracks.push(track);
  }
  if (
    track.locked ||
    track.kind !== "title" ||
    !track.subtitle ||
    track.subtitle.language !== a.language
  )
    throw Error("Нужна доступная дорожка субтитров выбранного языка");
  track.captionBinding = captionBinding.parse({
    clips: a.clips,
    sources: list.map(bound),
  });
  refreshCaptions(t, track);
  return track;
}
export function propagateEdition(t: Timeline, e: Edition) {
  for (const seq of [t, ...Object.values(t.sequences?.others ?? {})])
    for (const tr of seq.tracks) {
      const binding = tr.captionBinding;
      if (!binding || !binding.sources.some((s) => s.edition === e.id))
        continue;
      if (tr.locked) throw Error("Связанная дорожка субтитров заблокирована");
      binding.sources = binding.sources.map((s) =>
        s.edition === e.id ? bound(e) : s,
      );
      refreshCaptions(seq, tr);
    }
}
export function exportEdition(
  e: Edition,
  format: "json" | "srt" | "vtt" | "txt",
) {
  if (format === "json") return JSON.stringify(e, null, 2);
  if (format === "txt") return transcriptText(e.segments) + "\n";
  if (e.segments.some((s) => !timedSegment(s)))
    throw Error("Укажите тайминги всех реплик перед выводом субтитров");
  return exportSubtitleSegments(e.segments, format).content;
}
