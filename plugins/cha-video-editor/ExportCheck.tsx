import { useState } from "react";
import { post } from "./client";
type Result = {
  duration: number;
  span: number;
  lufs: number | null;
  peak: number | null;
  streams: {
    codec_name: string;
    width?: number;
    height?: number;
    sample_rate?: string;
  }[];
};
export function ExportCheck({
  project,
  job,
}: {
  project: string;
  job: string;
}) {
  const [data, setData] = useState<Result | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <details className="ve-qc">
      <summary>Проверить файл</summary>
      <button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            setData(await post<Result>("/qc", { id: project, job, start: 0 }));
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Идёт анализ…" : "Измерить параметры"}
      </button>
      {data && (
        <dl>
          <dt>Длительность</dt>
          <dd>{data.duration.toFixed(2)} с</dd>
          {data.streams.map((s, i) => (
            <div key={i}>
              <dt>{s.width ? "Видео" : "Аудио"}</dt>
              <dd>
                {s.codec_name} ·{" "}
                {s.width ? s.width + " × " + s.height : s.sample_rate + " Гц"}
              </dd>
            </div>
          ))}
          <dt>Первые {data.span.toFixed(1)} с</dt>
          <dd>
            {data.lufs ?? "−∞"} LUFS · {data.peak ?? "−∞"} dBTP
          </dd>
        </dl>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
