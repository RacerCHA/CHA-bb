import { useEffect, useState } from "react";
import {
  timebase,
  rateLabel,
  rateString,
  sequenceRates,
  formatTimecode,
  parseTimecode,
  rescale,
  allowsDrop,
  type Timebase,
} from "./timebase";
export function TimebaseControls({
  value,
  onChange,
}: {
  value: Timebase;
  onChange: (b: Timebase) => void;
}) {
  const formatted = formatTimecode(0, value);
  const [draft, setDraft] = useState(formatted),
    [error, setError] = useState("");
  useEffect(() => {
    setDraft(formatted);
    setError("");
  }, [formatted]);
  const save = (text: string) => {
    try {
      const startFrame = parseTimecode(text, { ...value, startFrame: 0 });
      setError("");
      if (startFrame !== value.startFrame) onChange({ ...value, startFrame });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <>
      <label className="cha-field">
        <span>Частота</span>
        <select
          aria-label="Частота секвенции"
          value={rateString(value)}
          onChange={(e) => {
            const r = sequenceRates.find(
              (r) => rateString(r) === e.target.value,
            )!;
            const next = {
              ...timebase(r),
              dropFrame: allowsDrop(r) && value.dropFrame,
            };
            next.startFrame = rescale(value.startFrame, value, next);
            onChange(next);
          }}
        >
          {sequenceRates.map((r) => (
            <option key={r.num + "/" + r.den} value={rateString(r)}>
              {rateLabel(r)}
              {r.den !== 1 ? " (" + rateString(r) + ")" : ""}
            </option>
          ))}
        </select>
      </label>
      <label className="cha-field">
        <span>Таймкод</span>
        <select
          aria-label="Режим таймкода"
          value={value.dropFrame ? "DF" : "NDF"}
          onChange={(e) =>
            onChange({ ...value, dropFrame: e.target.value === "DF" })
          }
        >
          <option>NDF</option>
          <option disabled={!allowsDrop(value)}>DF</option>
        </select>
      </label>
      <label className="cha-field">
        <span>Начальный TC</span>
        <input
          aria-label="Начальный TC секвенции"
          aria-invalid={!!error}
          ref={(el) => {
            el?.setCustomValidity(error);
          }}
          value={draft}
          onChange={(e) => {
            const text = e.target.value;
            setDraft(text);
            if (text.length === 11) save(text);
          }}
          onBlur={(e) => save(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              save(draft);
            }
            if (e.key === "Escape") {
              setDraft(formatted);
              setError("");
            }
          }}
        />
      </label>
      {error && <small role="alert">{error}</small>}
    </>
  );
}
