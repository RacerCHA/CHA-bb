import { randomUUID } from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  registry,
  type ScenarioRun,
  type ProductionRequest,
} from "./production-model.ts";
import type { Project } from "./model.ts";
import { validateSavedTimeline } from "./timeline.ts";
import { atSequence, sequenceMap } from "./sequences.ts";
import { exportTimeline } from "./engine.ts";
import type { mediaService } from "./media-service.ts";
import type { projectStore } from "./store.ts";
import { scenarioStepPrompt } from "./vendor/openmotion-production/scenario-prompts.ts";
export function prepareStep(p: Project, run: ScenarioRun, id: string) {
  const definition = required(
    registry.scenarioDefinitions.find((d) => d.id === run.scenario),
    "Сценарий отсутствует",
  );
  const step = required(
    run.steps.find((s) => s.id === id),
    "Шаг отсутствует",
  );
  const spec = required(
    definition.steps.find((s) => s.id === id),
    "Описание шага отсутствует",
  );
  const previous = run.steps.slice(0, run.steps.indexOf(step));
  const inputs = previous.flatMap((s) =>
    s.candidates
      .filter((c) => c.status === "chosen")
      .map(({ id, title, resource }) => ({
        step: s.id,
        id,
        title,
        resource: resource.kind === "html" ? { kind: "html" } : resource,
      })),
  );
  const recipe =
    scenarioStepPrompt(
      definition,
      spec as { id: string; promptTemplate?: string },
      run.brief,
      "ru",
    ) || spec.hint;
  const direction = step.prompt ?? recipe;
  const prompt = [
    `Продолжи сценарий «${run.name}», шаг «${spec.title}», в этом проекте CHA-ve.`,
    direction,
    Object.entries(run.brief)
      .map(([k, v]) => k + " — " + v)
      .join("\n"),
    step.notes,
    `Проект ${p.id}, сценарий ${run.id}, шаг ${id}, исходная ревизия ${p.revision}.`,
    inputs.length
      ? "Выбранные входы: " + inputs.map((i) => i.step + "=" + i.id).join(", ")
      : "",
    "Прочитай сохранённый черновик. Добавь редактируемый вариант в этот шаг через scenarioStep, сохрани предыдущие варианты и проверь результат.",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    revision: p.revision,
    run: run.id,
    step: id,
    direction,
    recipe,
    skills: spec.skills,
    produces: spec.produces,
    inputs,
    prompt,
  };
}
const execute = promisify(execFile);
const required = <T>(v: T | undefined, msg: string) => {
  if (!v) throw Error(msg);
  return v;
};
export function startRun(
  a: Extract<ProductionRequest, { action: "scenarioStart" }>,
): ScenarioRun {
  const def = required(
    registry.scenarioDefinitions.find((v) => v.id === a.scenario),
    "Нет такого сценария",
  );
  return {
    id: a.id,
    name: a.name,
    scenario: a.scenario,
    brief: a.brief,
    current: def.steps[0].id,
    steps: def.steps.map((s) => ({ id: s.id, notes: "", candidates: [] })),
    createdAt: Date.now(),
  };
}
export function changeRun(
  p: Project,
  run: ScenarioRun,
  a: Extract<ProductionRequest, { action: "scenarioStep" }>,
  store: ReturnType<typeof projectStore>,
) {
  const step = required(
      run.steps.find((s) => s.id === a.step),
      "Шаг отсутствует",
    ),
    spec = required(
      registry.scenarioDefinitions
        .find((d) => d.id === run.scenario)
        ?.steps.find((s) => s.id === step.id),
      "Определение шага отсутствует",
    );
  run.current = a.step;
  if (a.brief) Object.assign(run.brief, a.brief);
  if (a.notes !== undefined) step.notes = a.notes;
  if (a.prompt !== undefined) step.prompt = a.prompt.trim() || undefined;
  if (a.candidate) {
    const dependencies: string[] =
      "dependsOn" in spec ? (spec.dependsOn ?? []) : [];
    const bindings = Object.fromEntries(
      dependencies.map((d) => [
        d,
        run.steps
          .find((s) => s.id === d)
          ?.candidates.filter((v) => v.status === "chosen")
          .map((v) => v.id) ?? [],
      ]),
    );
    const missing = Object.keys(bindings).filter((k) => !bindings[k].length);
    if (missing.length)
      throw Error("Сначала выберите результат шага: " + missing.join(", "));
    step.bindings = {
      ...step.bindings,
      [a.candidate.id]: Object.values(bindings).flat(),
    };
    if (step.candidates.some((c) => c.id === a.candidate!.id))
      throw Error("ID итерации уже существует");
    const r = a.candidate.resource;
    let kind: string = r.kind,
      snapshot: string | undefined;
    if (r.kind === "media") {
      const m = required(
        p.media.find((m) => m.id === r.media),
        "Медиа отсутствует",
      );
      kind = m.kind;
      if (r.frame !== undefined) {
        if (m.kind !== "video" || r.frame >= m.seconds * p.timeline.fps)
          throw Error("Кадр отсутствует");
        kind = "image";
      }
    }
    if (r.kind === "job") {
      const j = required(
        p.jobs.find((j) => j.id === r.job && j.status === "done"),
        "Нужен завершённый экспорт проекта",
      );
      kind = j.format === "wav" ? "audio" : "video";
    }
    if (r.kind === "html") kind = "page";
    if (r.kind === "sequence") {
      if (r.revision !== p.revision)
        throw Error("Секвенция изменилась, перечитайте проект");
      const t = atSequence(p.timeline, r.sequence);
      kind = "motion";
      snapshot = JSON.stringify({
        ...p,
        catalog: undefined,
        timeline: t,
        jobs: [],
      });
    }
    if (!spec.produces.includes(kind))
      throw Error("Этот шаг выдаёт " + spec.produces.join(", "));
    step.candidates.push({ ...a.candidate, snapshot, status: "proposed" });
  }
  if (a.select || a.reject) {
    const c = required(
      step.candidates.find((c) => c.id === (a.select ?? a.reject)),
      "Итерация отсутствует",
    );
    if (a.select)
      for (const it of step.candidates)
        if (it.status === "chosen") it.status = "proposed";
    c.status = a.select ? "chosen" : "rejected";
  }
  return run;
}
export async function exportRun(
  p: Project,
  run: ScenarioRun,
  a: Extract<ProductionRequest, { action: "scenarioExport" }>,
  store: ReturnType<typeof projectStore>,
  media: ReturnType<typeof mediaService>,
  root: string,
  signal: AbortSignal,
  progress: (n: number) => void = () => {},
) {
  const steps = a.steps
    ? run.steps.filter((s) => a.steps!.includes(s.id))
    : run.steps;
  if (!steps.length || a.steps?.some((id) => !steps.some((s) => s.id === id)))
    throw Error("Выберите существующие шаги");
  if (a.single && steps.length !== 1)
    throw Error("Для отдельного файла выберите один шаг");
  const selected = steps.map((s) => ({
    step: s.id,
    item: required(
      s.candidates.find((c) => c.status === "chosen"),
      "Нет выбранного результата шага " + s.id,
    ),
  }));
  const dir = path.join(root, p.id, randomUUID());
  await fs.mkdir(dir, { recursive: true });
  try {
    const resolve = await media.sources(p, signal),
      results = [];
    for (const { step, item } of selected) {
      const r = item.resource,
        base = step + "-" + item.id;
      let out: string;
      if (r.kind === "text" || r.kind === "html") {
        out = base + (r.kind === "text" ? ".txt" : ".html");
        await fs.writeFile(
          path.join(dir, out),
          r.kind === "text" ? r.text : r.html,
        );
      } else if (r.kind === "media") {
        const m = required(
          p.media.find((v) => v.id === r.media),
          "Утрачен выбранный исходник",
        );
        if (r.frame !== undefined) {
          out = base + ".png";
          await execute(
            "ffmpeg",
            [
              "-v",
              "error",
              "-nostdin",
              "-ss",
              String(r.frame / p.timeline.fps),
              "-i",
              resolve(m.id),
              "-frames:v",
              "1",
              path.join(dir, out),
            ],
            { signal },
          );
        } else {
          const ext = path.extname(m.name).replace(/[^a-z0-9.]/gi, "");
          out = base + (ext || ".media");
          await fs.copyFile(resolve(m.id), path.join(dir, out));
        }
      } else if (r.kind === "sequence") {
        const snapshot = item.snapshot
          ? (JSON.parse(item.snapshot) as Project)
          : undefined;
        if (!snapshot) throw Error("Снимок выбранной ревизии отсутствует");
        const pinned = {
          ...p,
          timeline: snapshot.timeline,
          revision: r.revision,
          catalog: undefined,
        };
        for (const id of Object.keys(sequenceMap(pinned.timeline)))
          validateSavedTimeline(atSequence(pinned.timeline, id), p.media);
        out = base + ".mp4";
        await exportTimeline(
          pinned,
          resolve,
          path.join(dir, out),
          "mp4",
          () => {},
          signal,
        );
        await fs.writeFile(
          path.join(dir, base + ".timeline.json"),
          JSON.stringify(snapshot.timeline),
        );
      } else {
        const job = (await media.deliver(
          p.id,
          { action: "inspect", job: r.job },
          signal,
        )) as { output?: string; status?: string };
        if (!job.output || job.status !== "done")
          throw Error("Готовый файл выбранного задания недоступен");
        out = base + path.extname(job.output);
        await fs.copyFile(job.output, path.join(dir, out));
      }
      results.push({ step, id: item.id, file: out });
      progress(results.length / (selected.length + 1));
    }
    await fs.writeFile(
      path.join(dir, "scenario.json"),
      JSON.stringify(
        {
          project: p.id,
          revision: p.revision,
          scenario: run.scenario,
          brief: run.brief,
          current: run.current,
          steps: run.steps.map((s) => ({
            ...s,
            candidates: s.candidates.map(({ snapshot, ...c }) => c),
          })),
          files: results,
        },
        null,
        2,
      ),
    );
    let target = results[0].file;
    if (!a.single) {
      target = "scenario.zip";
      const entries = await fs.readdir(dir);
      await execute("python3", ["-m", "zipfile", "-c", target, ...entries], {
        cwd: dir,
        signal,
      });
    }
    return {
      file: path.join(dir, target),
      files: results,
      revision: p.revision,
    };
  } catch (e) {
    await fs.rm(dir, { recursive: true, force: true });
    throw e;
  }
}
