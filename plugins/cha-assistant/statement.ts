import { parse } from "csv-parse/sync";
import { createHash } from "node:crypto";
import { z } from "zod";
import { entryInput, importInput, type Entry } from "./life-contract";
export function decodeStatement(input: z.infer<typeof importInput>) {
  const raw = input.csv.replace(/^\uFEFF/, ""),
    first = raw.split(/\r?\n/, 1)[0];
  const delimiter = [";", "\t", ","].sort(
    (a, b) => first.split(b).length - first.split(a).length,
  )[0];
  const rows = parse(raw, {
    delimiter,
    bom: true,
    trim: true,
    skip_empty_lines: true,
    max_record_size: 30000,
  }) as string[][];
  const headers = rows.shift() || [];
  if (!headers.length || rows.length > 3000)
    throw Error("Нужен CSV с заголовком и до 3000 операций");
  const m = input.mapping,
    seen = new Map<string, number>();
  if (
    new Set([m.day, m.title, m.amount]).size < 3 ||
    Object.values(m).some((i) => i >= headers.length)
  )
    throw Error("Проверь привязку столбцов");
  const entries = rows.map((row, i): Entry => {
    const fail = (reason: string): never => {
      throw Error("Строка " + (i + 2) + ": " + reason);
    };
    if (m.currency >= 0 && !/^(RUB|RUR|643|₽|руб\.?)$/i.test(row[m.currency]))
      fail("ожидалась валюта RUB");
    const rawDate = row[m.day].trim().split(/[ T]/)[0],
      match = /^(\d\d)\.(\d\d)\.(\d{4})$/.exec(rawDate),
      day = match ? match[3] + "-" + match[2] + "-" + match[1] : rawDate;
    if (!z.iso.date().safeParse(day).success)
      fail("дата должна быть ДД.ММ.ГГГГ или ГГГГ-ММ-ДД");
    const num = row[m.amount]
      .replace(/[\s\u00a0₽]/g, "")
      .replace(",", ".")
      .replace("−", "-");
    if (!/^[+-]?\d+(\.\d{1,2})?$/.test(num) || Number(num) === 0)
      fail("нужна ненулевая сумма в рублях со знаком");
    const signed = Math.round(Number(num) * 100),
      title = row[m.title].trim();
    if (!title || !Number.isSafeInteger(signed))
      fail("проверь описание и сумму");
    const ref = m.reference < 0 ? "" : row[m.reference].trim(),
      rawKey = JSON.stringify([input.account, ref || [day, title, signed]]),
      ordinal = (seen.get(rawKey) || 0) + 1;
    seen.set(rawKey, ordinal);
    if (ref && ordinal > 1) fail("повторяется банковский ID операции");
    const key =
      "bank:" +
      createHash("sha256")
        .update(JSON.stringify([rawKey, ref ? 0 : ordinal]))
        .digest("hex");
    return entryInput.parse({
      key,
      title: title.slice(0, 200),
      amount: Math.abs(signed),
      kind: signed > 0 ? "income" : "expense",
      day,
      stage: "actual",
      taxable: false,
      source:
        "Выписка · " + input.account + (ref ? " · " + ref.slice(0, 100) : ""),
    });
  });
  return { headers, entries };
}
