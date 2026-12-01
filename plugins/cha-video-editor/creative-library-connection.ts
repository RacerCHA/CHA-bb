import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash } from "node:crypto";
import type { Generation } from "./creative-library-model.ts";
const short = z.string().min(1).max(160),
  num = z.number().finite();
const parameter = z.discriminatedUnion("type", [
  z.object({
    key: short,
    label: short,
    type: z.literal("choice"),
    values: z.array(short).min(1).max(64),
    required: z.boolean().default(false),
  }),
  z.object({
    key: short,
    label: short,
    type: z.literal("number"),
    min: num,
    max: num,
    step: num.positive().default(1),
    required: z.boolean().default(false),
  }),
  z.object({
    key: short,
    label: short,
    type: z.literal("boolean"),
    required: z.boolean().default(false),
  }),
]);
export type ConnectionParameter = z.infer<typeof parameter>;
const limits = z.object({
  options: z.array(parameter).max(32).optional(),
  refs: z.number().int().min(0).max(8).default(0),
  width: z.tuple([num, num]).optional(),
  height: z.tuple([num, num]).optional(),
  seconds: z.tuple([num, num]).optional(),
  speed: z.tuple([num, num]).optional(),
  voices: z.array(short).max(512).optional(),
  styles: z.array(short).max(48).optional(),
});
const profile = z.object({
  id: short,
  label: short,
  provider: short,
  kind: z.enum(["image", "video", "speech", "music", "sfx"]),
  model: short,
  available: z.boolean(),
  setup: z.string().max(500),
  parameters: limits,
});
const manifest = z.object({
  protocol: z.literal(1),
  profiles: z.array(profile).max(96),
});
const receipt = z.object({ job: short }),
  progress = z.object({
    state: z.enum(["queued", "running", "done", "failed", "cancelled"]),
    error: z.string().max(1300).optional(),
  });
const output = z.object({
  mime: z.enum(["image/png", "video/mp4", "audio/wav"]),
  base64: z
    .string()
    .min(1)
    .max(64 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const routes = [
  "cha_media_profiles_v1",
  "cha_media_submit_v1",
  "cha_media_status_v1",
  "cha_media_result_v1",
  "cha_media_cancel_v1",
] as const;
export const connectionSchemas = { manifest, receipt, progress, output };
const rid = (plugin: string, profile: string) =>
  "bb-media:" + plugin + ":" + encodeURIComponent(profile);
export async function connectedProfiles(bb: BbPluginApi) {
  const host = bb.sdk.plugins;
  if (!host.experimental_discoverRpc) return [];
  const methods = await host.experimental_discoverRpc({}).catch(() => []);
  const sources = [
    ...new Set(
      methods.filter((m) => m.method === routes[0]).map((m) => m.pluginId),
    ),
  ].sort();
  const found = await Promise.all(
    sources.map(async (plugin) => {
      if (
        !routes.every((method) =>
          methods.some((m) => m.pluginId === plugin && m.method === method),
        )
      )
        return [];
      try {
        const m = await host.callRpc({
          pluginId: plugin,
          method: routes[0],
          input: { protocol: 1 },
          outputSchema: manifest,
          signal: AbortSignal.timeout(6000),
        });
        return manifest
          .parse(m)
          .profiles.map((p) => ({
            id: rid(plugin, p.id),
            name: p.label + " · " + p.provider,
            kinds: [p.kind],
            model: p.model,
            available: p.available,
            setup: p.setup,
            parameters: p.parameters,
          }));
      } catch {
        return [];
      }
    }),
  );
  return found.flat();
}
const decode = (id: string) => {
  const parts = id.match(/^bb-media:([a-zA-Z0-9_-]+):(.+)$/);
  if (!parts) throw Error("Подключение недоступно");
  return { pluginId: parts[1], profile: decodeURIComponent(parts[2]) };
};
export function checkLimits(spec: Generation, args: Record<string, unknown>) {
  for (const key of ["width", "height", "seconds", "speed"] as const) {
    const range = args[key] as undefined | [number, number];
    if (range && (spec[key] < range[0] || spec[key] > range[1]))
      throw Error("Параметр вне диапазона подключения: " + key);
  }
  if (spec.refs.length > Number(args.refs ?? 0))
    throw Error("Слишком много референсов для этой модели");
  if (
    args.voices &&
    spec.voice &&
    !(args.voices as string[]).includes(spec.voice)
  )
    throw Error("Голос отсутствует у подключения");
  const rules = (args.options ?? []) as ConnectionParameter[],
    options = spec.options ?? {};
  for (const key of Object.keys(options))
    if (!rules.some((r) => r.key === key))
      throw Error("Неизвестный параметр " + key);
  for (const r of rules) {
    const v = options[r.key];
    if (v === undefined) {
      if (r.required) throw Error("Нужен параметр " + r.label);
      continue;
    }
    if (
      (r.type === "boolean" && typeof v !== "boolean") ||
      (r.type === "number" &&
        (typeof v !== "number" || v < r.min || v > r.max)) ||
      (r.type === "choice" && (typeof v !== "string" || !r.values.includes(v)))
    )
      throw Error("Недопустимое значение " + r.label);
  }
  if (args.styles && !(args.styles as string[]).includes(spec.style))
    throw Error("Стиль отсутствует у подключения");
}
export function mediaBridge(bb: BbPluginApi, id: string, signal?: AbortSignal) {
  const { pluginId, profile } = decode(id);
  const call = <T>(
    method: string,
    input: Record<string, unknown>,
    outputSchema: z.ZodType<T>,
  ) =>
    bb.sdk.plugins.callRpc({
      pluginId,
      method,
      input: JSON.parse(JSON.stringify(input)),
      outputSchema,
      signal,
    });
  return {
    submit: (
      requestId: string,
      spec: Generation,
      refs: { mime: "image/png"; base64: string }[],
    ) =>
      call(
        routes[1],
        {
          protocol: 1,
          requestId,
          profile,
          model: spec.model,
          kind: spec.kind,
          parameters: {
            prompt: spec.prompt,
            width: spec.width,
            height: spec.height,
            speed: spec.speed,
            seconds: spec.seconds,
            seed: spec.seed,
            style: spec.style,
            voice: spec.voice,
            options: spec.options,
          },
          refs,
        },
        receipt,
      ),
    status: (job: string) =>
      call(routes[2], { protocol: 1, profile, job }, progress),
    cancel: (job: string) =>
      call(routes[4], { protocol: 1, profile, job }, progress),
    async result(job: string, kind: Generation["kind"]) {
      const r = await call(routes[3], { protocol: 1, profile, job }, output);
      const expected =
        kind === "image"
          ? "image/png"
          : kind === "video"
            ? "video/mp4"
            : "audio/wav";
      if (r.mime !== expected) throw Error("Подключение вернуло другой формат");
      const bytes = Buffer.from(r.base64, "base64");
      if (createHash("sha256").update(bytes).digest("hex") !== r.sha256)
        throw Error("SHA-256 результата не совпала");
      return bytes;
    },
  };
}
