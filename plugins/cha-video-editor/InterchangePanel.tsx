import { useState } from "react";
import { Action, Fold } from "./EditorControls";
import { post, request } from "./client";
import { api } from "./urls";
import type { Project } from "./model";
import type {
  DeliveryFile,
  TransferReport,
  TransferEntry,
} from "./interchange";
const stateLabels: Record<string, string> = {
  transferred: "Передано",
  flattened: "Разложено на склейки",
  omitted: "Пропущено",
  metadata: "В метаданных",
  baked: "Растрировано",
};
function entryDetails(e: TransferEntry) {
  const parts = [e.id];
  if (typeof e.start === "number")
    parts.push("на таймлайне " + e.start + " кадр");
  if (typeof e.duration === "number") parts.push(e.duration + " кадр.");
  if (typeof e.sourceIn === "number" && typeof e.sourceOut === "number")
    parts.push("исходник [" + e.sourceIn + ", " + e.sourceOut + ")");
  if (typeof e.frame === "number")
    parts.push(
      typeof e.end === "number" && e.end > e.frame
        ? "диапазон [" + e.frame + ", " + e.end + ")"
        : "кадр " + e.frame,
    );
  if (Array.isArray(e.parameters)) parts.push(e.parameters.join(", "));
  if (e.cameraLut) parts.push("LUT " + e.cameraLut);
  return parts.join(" · ");
}
export function InterchangePanel({
  project,
}: {
  project: Project & { interchanges?: DeliveryFile[] };
}) {
  const [format, setFormat] = useState<"otio" | "fcp7">("otio"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [result, setResult] = useState<TransferReport | null>(null);
  async function write() {
    setBusy(true);
    setError("");
    try {
      const data = await post<{ report: TransferReport }>("/interchange", {
        id: project.id,
        revision: project.revision,
        format,
      });
      setResult(data.report);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Fold label="Передача монтажа">
      <label className="cha-field">
        <span>Редактор</span>
        <select
          value={format}
          onChange={(e) => setFormat(e.target.value as typeof format)}
        >
          <option value="otio">Resolve · OTIO</option>
          <option value="fcp7">Premiere · FCP 7 XML</option>
        </select>
      </label>
      <Action
        label="Подготовить таймлайн"
        disabled={busy || !project.timeline.clips.length}
        onClick={() => void write()}
      >
        {busy ? "Подготовка…" : "Подготовить таймлайн"}
      </Action>
      {error && <p role="alert">{error}</p>}
      {result && (
        <details open>
          <summary>
            Отчёт {result.format === "otio" ? "OTIO" : "XML"} · рев.{" "}
            {result.revision}
          </summary>
          <small className="cha-transfer-path">{result.file}</small>
          <div className="cha-transfer-report">
            {result.entries.map((v, i) => (
              <p key={i}>
                <b>{stateLabels[v.state] ?? v.state}</b> · {v.detail}
                <small
                  title={
                    typeof v.original === "string" ? v.original : undefined
                  }
                >
                  {entryDetails(v)}
                </small>
              </p>
            ))}
          </div>
        </details>
      )}
      {project.interchanges?.map((f) => {
        const url =
          api +
          "/interchange-file?" +
          new URLSearchParams({ id: f.id, project: project.id });
        return (
          <div className="cha-job" key={f.id}>
            <div>
              <strong>{f.format === "otio" ? "OTIO" : "FCP 7 XML"}</strong>
              <span>вер. {f.revision}</span>
            </div>
            <a href={url} download>
              Скачать таймлайн
            </a>
            <a href={url + "&bundle=1"} download>
              ZIP с медиа
            </a>
            <Action
              label={"Открыть отчёт " + f.format + " ревизии " + f.revision}
              disabled={busy}
              onClick={async () => {
                setError("");
                setBusy(true);
                try {
                  setResult(
                    await request<TransferReport>(
                      url.slice(api.length) + "&report=1",
                    ),
                  );
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Открыть отчёт
            </Action>
            <a href={url + "&report=1"} download>
              Отчёт о передаче · особенностей {f.omitted}
            </a>
          </div>
        );
      })}
    </Fold>
  );
}
