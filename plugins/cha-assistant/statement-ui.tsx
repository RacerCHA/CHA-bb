import { useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { parse } from "csv-parse/browser/esm/sync";
import { contract } from "./contract";
import type { Act } from "./life-ui";
const labels = {
  day: "Дата",
  title: "Описание",
  amount: "Сумма со знаком",
  currency: "Валюта",
  reference: "ID операции",
};
export function Statement({ act }: { act: Act }) {
  const rpc = useRpc<typeof contract>(),
    [csv, setCsv] = useState(""),
    [headers, setHeaders] = useState<string[]>([]),
    [account, setAccount] = useState(""),
    [map, setMap] = useState({
      day: 0,
      title: 1,
      amount: 2,
      currency: -1,
      reference: -1,
    });
  const [preview, setPreview] = useState<Awaited<
    ReturnType<typeof calculate>
  > | null>(null);
  async function calculate(apply: boolean) {
    return rpc.call("statement", { csv, account, mapping: map, apply });
  }
  return (
    <div className="pa-form pa-box">
      <h2>Выписка в рублях</h2>
      <label>
        Счёт или карта
        <input
          value={account}
          placeholder="Название для сверки повторов"
          onChange={(e) => {
            setAccount(e.target.value);
            setPreview(null);
          }}
        />
      </label>
      <label>
        CSV с подписанной суммой
        <input
          type="file"
          accept=".csv,.tsv,text/csv"
          onChange={(e) => {
            const f = e.target.files?.[0];
            setCsv("");
            setPreview(null);
            setHeaders([]);
            if (!f) return;
            void act(async () => {
              if (f.size > 220000) throw Error("Выбери файл до 220 КБ");
              const buffer = await f.arrayBuffer();
              let str: string;
              try {
                str = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
              } catch {
                str = new TextDecoder("windows-1251").decode(buffer);
              }
              const first = str.split(/\r?\n/, 1)[0],
                d = [";", "\t", ","].sort(
                  (a, b) => first.split(b).length - first.split(a).length,
                )[0];
              const h = (
                parse(str, {
                  delimiter: d,
                  to_line: 1,
                  bom: true,
                  trim: true,
                }) as string[][]
              )[0];
              if (!h || h.length < 3)
                throw Error("Нужны столбцы даты, описания и суммы");
              setHeaders(h);
              setCsv(str);
              function find(re: RegExp, otherwise: number) {
                const i = h.findIndex((c) => re.test(c));
                return i < 0 ? otherwise : i;
              }
              setMap({
                day: find(/дата|date/i, 0),
                title: find(/описание|назначение|description/i, 1),
                amount: find(/сумма|amount/i, 2),
                currency: find(/валюта|currency/i, -1),
                reference: find(/^id$|номер операции|reference/i, -1),
              });
            });
          }}
        />
      </label>
      {csv &&
        Object.entries(labels).map(([k, v]) => {
          const key = k as keyof typeof map;
          return (
            <label key={k}>
              {v}
              <select
                value={map[key]}
                onChange={(e) => {
                  setMap({ ...map, [key]: Number(e.target.value) });
                  setPreview(null);
                }}
              >
                {(k === "currency" || k === "reference") && (
                  <option value={-1}>
                    {k === "currency"
                      ? "Все суммы в рублях"
                      : "Без банковского ID"}
                  </option>
                )}
                {headers.map((h, i) => (
                  <option key={i} value={i}>
                    {h}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
      <button
        disabled={!csv || !account.trim()}
        onClick={() => act(async () => setPreview(await calculate(false)))}
      >
        Проверить выписку
      </button>
      {preview && (
        <>
          <b>
            Операций {preview.count} · уже учтено {preview.existing}
          </b>
          {preview.preview.map((r) => (
            <small key={r.key}>
              {r.day} · {r.title} · {r.kind === "expense" ? "−" : "+"}
              {r.amount / 100} ₽
            </small>
          ))}
          <small>
            Поступления из выписки по умолчанию без начисления налога. Отметь
            облагаемые операции после импорта.
          </small>
          <button
            disabled={preview.count === preview.existing}
            onClick={() =>
              act(async () => {
                const r = await calculate(true);
                setPreview({ ...r, existing: r.count });
              }, "Выписка учтена")
            }
          >
            Добавить новые операции
          </button>
        </>
      )}
    </div>
  );
}
