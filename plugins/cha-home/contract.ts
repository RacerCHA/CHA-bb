import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { socialRow, repository } from "./platforms";

export const relevance = z.enum(["current", "neutral", "old"]);
export type Relevance = z.infer<typeof relevance>;
const id = z.string().min(1).max(128);
export const labels: Record<Relevance, string> = {
  current: "Актуально",
  neutral: "Нейтрально",
  old: "Устарело",
};
const preference = z.enum(["showProject", "showStatus", "hideAssistantThreads"]);
const state = z.object({
  marks: z.record(id, relevance),
  pinnedGroups: z.array(id),
  showProject: z.boolean(),
  showStatus: z.boolean(),
  hideAssistantThreads: z.boolean(),
});
export type State = z.infer<typeof state>;
const video = z.object({
  title: z.string(),
  views: z.string(),
  url: z.string().url(),
});
export const channel = z.object({
  videos: z.array(video),
  checked: z.number().nullable(),
  failed: z.boolean(),
});
export type Channel = z.infer<typeof channel>;
export const contract = defineRpcContract({
  repositories: { input: z.object({}), output: z.array(repository) },
  socials: {
    input: z.object({}),
    output: z.array(socialRow.pick({ platform: true, followers: true, attempted: true, checked: true })),
    tags: () => ["socials"],
  },
  syncSocials: { input: z.object({}), output: z.null() },
  organizer: { input: z.object({}), output: state, tags: () => ["organizer"] },
  mark: { input: z.object({ id, value: relevance }), output: z.null() },
  pinGroup: { input: z.object({ id, pinned: z.boolean() }), output: z.null() },
  preference: {
    input: z.object({ key: preference, value: z.boolean() }),
    output: z.null(),
  },
  media: {
    input: z.object({ source: z.enum(["youtube", "telegram"]) }),
    output: channel,
  },
});
export const github = defineRpcContract({
  pullRequests: {
    input: z.object({ keys: z.array(z.string()) }),
    output: z.record(
      z.string(),
      z.discriminatedUnion("outcome", [
        z.object({
          outcome: z.literal("available"),
          pullRequest: z.object({
            number: z.number(),
            title: z.string(),
            url: z.string(),
            state: z.string(),
            checks: z.object({ state: z.string() }),
          }),
        }),
        z.object({ outcome: z.literal("absent") }),
        z.object({ outcome: z.literal("unavailable") }),
      ]),
    ),
  },
});


export const assistantContract = defineRpcContract({
  homeBrief: {
    input: z.object({}),
    output: z.object({
      workspace: z.string().nullable(),
      next: z.object({
        kind: z.enum(["reminder", "departure", "event", "overdue"]),
        title: z.string(),
        at: z.string().datetime({ offset: true }),
      }).nullable(),
      decision: z.object({
        kind: z.enum(["approval", "delivery", "decision", "question"]),
        title: z.string(),
      }).nullable(),
      metrics: z.object({
        important: z.number(), unread: z.number(), pending: z.number(), running: z.number(),
      }),
    }),
    tags: () => ["desk"],
  },
});
