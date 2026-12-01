import { z } from "zod";
export const localDate = z.iso.date();
const name = z.string().trim().min(1).max(200),
  source = z.string().trim().min(1).max(500);
export const areas = [
  "family",
  "parents",
  "blog",
  "hobby",
  "work",
  "rest",
] as const;
export const area = z.enum(areas);
export const areaNames: Record<z.infer<typeof area>, string> = {
  family: "Семья",
  parents: "Родители",
  blog: "Блог",
  hobby: "Хобби и проекты",
  work: "Работа",
  rest: "Отдых",
};
export const categories = ["income", "expense", "tax"] as const;
const money = z.number().int().nonnegative().max(1e13);
export const balanceInput = z.object({
  opening: money,
  asOf: localDate,
  reserve: money,
  openingTax: money,
  rate: z.number().min(0).max(100).nullable(),
});
export type Balance = z.infer<typeof balanceInput>;
export const entryInput = z.object({
  key: name,
  title: name,
  kind: z.enum(categories),
  amount: money.positive(),
  day: localDate,
  stage: z.enum(["actual", "expected"]),
  taxable: z.boolean().default(false),
  rate: z.number().min(0).max(100).nullable().optional(),
  source,
});
export type Entry = z.infer<typeof entryInput>;
export const billInput = z.object({
  key: name,
  title: name,
  amount: money.positive(),
  firstDue: localDate,
  kind: z.enum(["expense", "tax"]).default("expense"),
  monthly: z.boolean().default(true),
  source,
});
export const birthdayInput = z
  .object({
    person: name,
    month: z.number().int().min(1).max(12),
    day: z.number().int().min(1).max(31),
    source,
  })
  .refine(
    (p) =>
      new Date(Date.UTC(2000, p.month - 1, p.day)).getUTCMonth() ===
      p.month - 1,
    "Проверь дату рождения",
  );
const optionalMinutes = z.number().int().min(0).max(1440).nullish();
export const planInput = z.object({
  key: name,
  title: name,
  area,
  day: localDate,
  minutes: optionalMinutes,
  promise: z.boolean().default(false),
  important: z.boolean().optional(),
  source,
});
export const planSchema = planInput.extend({
  evidence: z.array(z.string()).optional(),
  reminderIds: z.array(z.string()).optional(),
  important: z.boolean().default(false),
  done: z.number(),
  actual: z.number().nullable(),
  boardColumn: z.enum(["plan", "answer"]).default("plan"),
  finished: localDate.nullable(),
});
export const modeInput = z.object({ day: localDate, rest: z.boolean() });
export const goalsInput = z.object({
  area,
  minutes: z
    .number()
    .int()
    .min(0)
    .max(7 * 1440),
});
export const finishInput = z.object({
  key: name,
  day: localDate,
  minutes: optionalMinutes,
});
export const movePlanInput = z.object({
  key: name,
  column: z.enum(["plan", "answer", "done"]),
  day: localDate,
});
export const scenarioInput = z.object({
  cost: money,
  horizon: localDate,
  includeExpected: z.boolean().default(false),
});
export const projection = z.object({
  known: z.boolean(),
  unknownTax: z.boolean(),
  cash: z.number(),
  income: z.number(),
  spent: z.number(),
  tax: z.number(),
  reserve: z.number(),
  bills: z.number(),
  expected: z.number(),
  available: z.number(),
  after: z.number(),
  lowest: z.number(),
  firstShort: z.string().nullable(),
  rows: z.array(z.object({ day: localDate, free: z.number() })),
});
export const lifeSchema = z.object({
  balance: balanceInput.nullable(),
  entries: z.array(entryInput),
  bills: z.array(billInput),
  people: z.array(birthdayInput),
  plans: z.array(planSchema),
  rest: z.boolean(),
  goals: z.array(goalsInput),
  today: localDate,
  weekStart: localDate,
});
export type Life = z.infer<typeof lifeSchema>;
export const importInput = z.object({
  csv: z.string().min(1).max(220000),
  account: z.string().trim().min(1).max(80),
  mapping: z.object({
    day: z.number().int().min(0),
    title: z.number().int().min(0),
    amount: z.number().int().min(0),
    currency: z.number().int().min(-1),
    reference: z.number().int().min(-1),
  }),
  apply: z.boolean(),
});
export const importResult = z.object({
  headers: z.array(z.string()),
  count: z.number(),
  existing: z.number(),
  added: z.number(),
  preview: z.array(entryInput),
});

export const classifyInput = z.object({
  key: name,
  kind: z.enum(categories),
  taxable: z.boolean(),
  rate: z.number().min(0).max(100).nullable(),
});
export const matchInput = z.object({ expected: name, actual: name });
export const lifeContract = {
  statement: { input: importInput, output: importResult },
  classify: { input: classifyInput, output: z.null() },
  match: { input: matchInput, output: z.null() },
  life: { input: z.object({}), output: lifeSchema, tags: () => ["desk"] },
  cashSettings: { input: balanceInput, output: z.null() },
  entry: { input: entryInput, output: z.null() },
  bill: { input: billInput, output: z.null() },
  settle: { input: z.object({ key: name, day: localDate }), output: z.null() },
  birthday: { input: birthdayInput, output: z.null() },
  plan: { input: planInput, output: z.null() },
  dayMode: { input: modeInput, output: z.null() },
  planDone: { input: finishInput, output: z.null() },
  movePlan: { input: movePlanInput, output: z.null() },
  weekly: { input: goalsInput, output: z.null() },
  forecast: { input: scenarioInput, output: projection, tags: () => ["desk"] },
};
