import { z } from "zod";

export const commitmentColumn = z.enum(["plan", "answer", "done"]);
export type CommitmentColumn = z.infer<typeof commitmentColumn>;
export const commitment = z.object({
  id: z.string(),
  kind: z.enum(["action", "decision"]),
  title: z.string(),
  detail: z.string(),
  source: z.string(),
  evidence: z.array(z.string()).optional(),
  thread: z.string(),
  day: z.string(),
  plannedDay: z.iso.date().nullable().optional(),
  links: z.array(z.object({ label: z.string(), url: z.string() })),
  reminderIds: z.array(z.string()),
  column: commitmentColumn,
  done: z.boolean(),
  finished: z.iso.date().nullable().default(null),
  important: z.boolean().default(false),
});
export type Commitment = z.infer<typeof commitment>;

export const report = z.object({
  id: z.string(),
  thread: z.string().nullable(),
  noticeIds: z.array(z.string()).optional(),
  title: z.string(),
  kind: z.enum(["morning", "shift", "requested"]),
  created: z.number(),
  day: z.string(),
  text: z.string(),
  sections: z.array(
    z.object({
      title: z.string(),
      items: z.array(
        z.object({
          kind: z.enum(["action", "decision", "schedule", "info"]),
          text: z.string(),
          done: z.boolean().optional(),
          planKey: z.string().optional(),
          commitmentId: z.string().optional(),
          headline: z.string().optional(),
          detail: z.string().optional(),
          links: z.array(z.object({ label: z.string(), url: z.string() })),
        }),
      ),
    }),
  ),
});
export type Report = z.infer<typeof report>;
