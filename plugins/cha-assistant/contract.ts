import { defaultTelegramSignature } from "./telegram-signature";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { commitment, commitmentColumn, report } from "./report-contract";
import { lifeContract, planSchema } from "./life-contract";

export const lane = z.enum(["check", "draft", "analysis"]);
export type Lane = z.infer<typeof lane>;
export const laneNames: Record<Lane, string> = {
  check: "Сбор и проверки",
  draft: "Письма и сводки",
  analysis: "ТЗ и сложные поручения",
};
const str = z.string();
const text = (max: number) => str.trim().min(1).max(max);
export const id = text(180);
export const iso = z.string().datetime({ offset: true });
export const settingsSchema = z.object({
  models: z.object({ check: id, draft: id, analysis: id }),
  signTelegram: z.boolean().default(true),
  telegramSignature: text(300)
    .regex(
      /^[^\r\n\u0000-\u001f\u007f]+$/u,
      "Подпись должна занимать одну строку",
    )
    .default(defaultTelegramSignature),
  watches: z.array(str.regex(/^-?\d+$/)).max(30),
  adaptiveWake: z.boolean().default(true),
  morning: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  scanMinutes: z.number().int().min(5).max(1440),
  automatic: z.boolean(),
  awakeOnAC: z.boolean().default(true),
  home: str.max(300),
  buffer: z.number().int().min(0).max(180),
  rules: str.max(5000),
});
export type Settings = z.infer<typeof settingsSchema>;
export const defaults: Settings = {
  models: {
    check: "gpt-6-luna",
    draft: "gpt-6.2-sol",
    analysis: "gpt-6.2-astra",
  },
  signTelegram: true,
  telegramSignature: defaultTelegramSignature,
  watches: [],
  adaptiveWake: true,
  morning: "07:30",
  scanMinutes: 30,
  automatic: false,
  awakeOnAC: true,
  home: "",
  buffer: 15,
  rules: "",
};
export const taskInput = z.object({
  text: text(12000),
  lane: lane.optional(),
  key: id.optional(),
});
export const noteInput = z.object({
  title: text(300),
  detail: str.max(4000).default(""),
  due: iso,
  commitmentId: id.optional(),
  important: z.boolean().default(true),
  source: text(500),
});
export const memoryInput = z.object({
  name: text(140),
  value: text(1800),
  source: text(500),
});
export const eventInput = z
  .object({
    title: text(300),
    periodId: id.optional(),
    meeting: z.boolean().optional(),
    existingEventId: id.optional(),
    start: iso,
    end: iso,
    place: str.max(350).default(""),
    source: text(500),
    key: id,
  })
  .refine(
    (v) => Date.parse(v.end) > Date.parse(v.start),
    "Конец должен быть позже начала",
  );
export const periodInput = z
  .object({
    key: id,
    title: text(300),
    firstDay: z.iso.date(),
    lastDay: z.iso.date(),
    source: text(500),
    place: str.max(350).optional(),
    existingEventId: id.optional(),
  })
  .refine(
    (p) => p.firstDay <= p.lastDay,
    "Последний день должен быть не раньше первого",
  );
export const draftInput = z.object({
  channel: z.enum(["telegram", "gmail"]),
  recipient: text(254),
  subject: str.max(250).default(""),
  body: text(10000),
  files: z.array(id).max(12).default([]),
});
export const fileMeta = z.object({ id: str, name: str, bytes: z.number() });
export const job = z.object({
  id: str,
  title: str,
  lane,
  status: str,
  thread: str.nullable(),
  origin: str.nullable().optional(),
  result: str,
  created: z.number(),
  finishedAt: z.number().nullable().optional(),
});
export const reminder = z.object({
  id: str,
  title: str,
  detail: str,
  due: str,
  important: z.number(),
  source: str,
  done: z.number(),
  delivery: str,
});
export const event = z.object({
  id: str,
  title: str,
  start: str,
  end: str,
  place: str,
  source: str,
  sync: str,
  allDay: z.number(),
  projectId: str.nullable().optional(),
  isProject: z.boolean().optional(),
  isShift: z.boolean().optional(),
});
export const memory = z.object({ name: str, value: str, source: str });
export const draft = z.object({
  id: str,
  channel: str,
  recipient: str,
  label: str,
  account: str,
  subject: str,
  body: str,
  signature: str.optional(),
  files: z.array(fileMeta),
  status: str,
  created: z.number(),
  digest: str,
});
export type Draft = z.infer<typeof draft>;
export const metrics = z.object({
  important: z.number(),
  unread: z.number(),
  pending: z.number(),
  running: z.number(),
});
const homeBrief = z.object({
  workspace: str.nullable(),
  next: z
    .object({
      kind: z.enum(["reminder", "departure", "event", "overdue"]),
      title: str,
      at: iso,
    })
    .nullable(),
  decision: z
    .object({
      kind: z.enum(["approval", "delivery", "decision", "question"]),
      title: str,
    })
    .nullable(),
  metrics,
});
export type HomeBrief = z.infer<typeof homeBrief>;
const count = z.number().int().nonnegative();
const workCounts = z.object({
  completed: count,
  byLane: z.object({ check: count, draft: count, analysis: count }),
  byExecutor: z.array(z.object({ name: str, count })),
  subagents: z.object({
    completed: count,
    pendingThreads: count,
    unavailableThreads: count,
  }),
});
export type WorkCounts = z.infer<typeof workCounts>;
export const state = z.object({
  workspace: str.nullable(),
  settings: settingsSchema,
  jobs: z.array(job),
  reports: z.array(report),
  commitments: z.array(commitment),
  reminders: z.array(reminder),
  events: z.array(event),
  memory: z.array(memory),
  drafts: z.array(draft),
  metrics,
  workCounts,
  notices: z.array(
    z.object({
      id: str,
      title: str,
      body: str,
      seen: z.number(),
      created: z.number(),
    }),
  ),
  accounts: z.object({
    telegram: str,
    gmail: str,
    calendar: z.boolean(),
    drive: z.boolean(),
    routes: z.boolean(),
    checked: z.number(),
    bot: z.boolean(),
  }),
  sleep: z.object({ quiet: z.boolean(), wake: z.number(), reason: str }),
  lastTick: z.number(),
  health: z.record(str, str),
  background: z.array(str),
});
export type State = z.infer<typeof state>;
const query = { input: z.object({}), tags: () => ["desk"] };
export const contract = defineRpcContract({
  ...lifeContract,
  activity: { input: z.object({}), output: z.null() },
  telegramWizard: { input: z.object({ bot: z.boolean() }), output: z.null() },
  checkConnections: { input: z.object({}), output: z.null() },
  telegramApprovedDraft: {
    input: z.object({ draftId: id, digest: str }),
    output: draft,
  },
  overview: { ...query, output: state },
  homeBrief: { ...query, output: homeBrief },
  boardPriority: {
    input: z.object({
      entity: z.enum(["plan", "commitment"]),
      id,
      important: z.boolean(),
    }),
    output: z.null(),
  },
  boardArchive: {
    ...query,
    output: z.object({
      commitments: z.array(commitment),
      plans: z.array(planSchema),
    }),
  },
  refreshCalendar: { input: z.object({}), output: z.null() },
  submitMarked: {
    input: z.object({ origin: id, token: id }),
    output: z.object({ job: job.nullable(), redirect: z.boolean() }).nullable(),
  },
  handoff: {
    input: z.object({ origin: id, id }),
    output: job.nullable(),
    tags: ({ id }) => ["handoff:" + id],
  },
  completeCommitment: {
    input: z.object({ id, done: z.boolean() }),
    output: z.null(),
  },
  moveCommitment: {
    input: z.object({ id, column: commitmentColumn }),
    output: z.null(),
  },
  reportTask: {
    input: z.object({ reportId: id, text: str.min(1), done: z.boolean() }),
    output: z.null(),
  },
  metrics: { ...query, output: metrics },
  models: { input: z.object({}), output: z.array(str) },
  task: { input: taskInput, output: job },
  remind: { input: noteInput, output: str },
  done: { input: z.object({ id }), output: z.null() },
  save: { input: settingsSchema, output: z.null() },
  forget: { input: z.object({ name: id }), output: z.null() },
  remember: { input: memoryInput, output: z.null() },
  read: { input: z.object({ id }), output: z.null() },
  sync: { input: z.object({}), output: z.null() },
  editDraft: {
    input: z.object({
      id,
      digest: id,
      subject: str.max(250),
      body: str.min(1).max(10000),
    }),
    output: id,
  },
  beginDraftReview: { input: z.object({ id, digest: id }), output: id },
  cancelDraftReview: { input: z.object({ id, token: id }), output: z.null() },
  decide: {
    input: z.discriminatedUnion("send", [
      z.object({ id, digest: id, send: z.literal(false) }),
      z.object({ id, digest: id, send: z.literal(true), token: id }),
    ]),
    output: z.null(),
  },
  chatDirectory: {
    input: z.object({
      addresses: z
        .array(
          str.regex(
            /^(?:-?\d{1,20}|@[a-zA-Z][a-zA-Z0-9_]{3,31}|title:[^\r\n]{1,100})$/,
          ),
        )
        .max(150),
    }),
    output: z.record(
      str,
      z.object({ id: str, name: str, username: str.optional() }),
    ),
  },
  chats: {
    input: z.object({}),
    output: z.array(z.object({ id: str, name: str, username: str.optional() })),
  },
  attachment: {
    input: z.object({ id }),
    output: z.object({ name: str, base64: str }),
  },
});
