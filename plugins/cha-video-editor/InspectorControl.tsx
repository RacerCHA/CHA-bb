import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import type { Operation } from "./model";
import "./inspector.css";

type Gesture = {
  identity: string;
  focusEffect: (id: string | null) => void;
  preview: (ops: Operation[] | null) => void;
  commit: (ops: Operation[]) => void;
  simulate: (fn: () => void) => void;
};
export const InspectorGesture = createContext<Gesture>({
  identity: "",
  focusEffect: () => {},
  preview: () => {},
  commit: () => {},
  simulate: () => {},
});
export const useInspectorGesture = () => useContext(InspectorGesture);
export type ScrubProps = {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  defaultValue?: number;
  disabled?: boolean;
  onPreview?: (v: number | null) => void;
  onCommit: (v: number) => void;
  draftOnly?: boolean;
  exactInput?: boolean;
  actions?: ReactNode;
};

export function ScrubField({
  label,
  value,
  min = -Infinity,
  max = Infinity,
  step = 1,
  unit,
  defaultValue,
  disabled,
  onPreview,
  onCommit,
  draftOnly = false,
  exactInput = false,
  actions,
}: ScrubProps) {
  const gesture = useInspectorGesture(),
    input = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false),
    [text, setText] = useState(String(value)),
    [dragging, setDragging] = useState(false);
  const transaction = useRef<{
    identity: string;
    initial: number;
    last: number;
    downX?: number;
    dragged: boolean;
  } | null>(null);
  const callbacks = useRef({ onCommit, onPreview, gesture });
  callbacks.current = { onCommit, onPreview, gesture };
  const precision = Math.min(
    7,
    Math.max(0, (String(step).split(".")[1] ?? "").length),
  );
  const formatted = (v: number) => exactInput ? String(v) : String(Number(v.toFixed(precision)));
  function bounded(v: number) {
    return Math.min(
      max,
      Math.max(min, Number((Math.round(v / step) * step).toFixed(precision))),
    );
  }
  function begin(x?: number) {
    transaction.current ??= {
      identity: gesture.identity,
      initial: value,
      last: value,
      downX: x,
      dragged: false,
    };
  }
  function sample(v: number) {
    const active = transaction.current;
    if (!active || active.identity !== gesture.identity) return;
    active.last = v;
    if (onPreview) onPreview(v);
    else if (!draftOnly) gesture.simulate(() => onCommit(v));
  }
  function finish(save: boolean) {
    const active = transaction.current;
    transaction.current = null;
    setDragging(false);
    setEditing(false);
    if (!active) return;
    if (
      save &&
      active.identity === gesture.identity &&
      active.last !== active.initial
    )
      onCommit(active.last);
    else if (onPreview) onPreview(null);
    else gesture.preview(null);
  }
  useLayoutEffect(() => {
    if (!transaction.current) setText(formatted(value));
  }, [value, editing, dragging, precision]);
  useEffect(() => {
    function cancel(e: KeyboardEvent) {
      if (e.key === "Escape" && transaction.current) {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
        input.current?.blur();
      }
    }
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  });
  useEffect(() => {
    if (
      transaction.current &&
      transaction.current.identity !== gesture.identity
    ) {
      finish(false);
      input.current?.blur();
    }
  }, [gesture.identity]);
  useEffect(
    () => () => {
      if (transaction.current) {
        const o = callbacks.current;
        if (o.onPreview) o.onPreview(null);
        else o.gesture.preview(null);
      }
    },
    [],
  );
  function startEditing(selectAll = false) {
    begin();
    setEditing(true);
    if (selectAll) input.current?.select();
  }
  function typed(raw: string) {
    setText(raw);
    if (raw.trim() && Number.isFinite(Number(raw.replace(",", "."))))
      sample(exactInput ? Math.max(min, Math.min(max, Number(raw.replace(",", ".")))) : bounded(Number(raw.replace(",", "."))));
  }
  function reset() {
    if (
      defaultValue !== undefined &&
      !disabled &&
      !input.current?.matches(":disabled")
    ) {
      if (transaction.current) finish(false);
      onCommit(defaultValue);
    }
  }
  return (
    <div className={"cha-scrub" + (dragging ? " is-dragging" : editing ? " is-editing" : "")}>
      <span
        className="cha-scrub-label"
        onDoubleClick={reset}
        title={defaultValue !== undefined ? "Двойной щелчок — сброс" : label}
      >
        {label}
      </span>
      <span className="cha-scrub-value">
        <input
          ref={input}
          type="text"
          inputMode="decimal"
          aria-label={label}
          aria-valuemin={Number.isFinite(min) ? min : undefined}
          aria-valuemax={Number.isFinite(max) ? max : undefined}
          aria-valuenow={value}
          role="spinbutton"
          title={label+" · Тяните влево или вправо. Shift — медленно. Двойной щелчок — точный ввод. Шаг "+step+(unit?" "+unit:"")+(Number.isFinite(min)&&Number.isFinite(max)?" · "+min+"…"+max:"")}
          aria-valuetext={formatted(value)+(unit?" "+unit:"")}
          value={editing || dragging ? text : formatted(value)}
          disabled={disabled}
          readOnly={!editing}
          onFocus={(e) => {
            if (e.currentTarget.matches(":focus-visible")) startEditing(true);
          }}
          onDoubleClick={(e) => {
            e.preventDefault();
            startEditing(true);
          }}
          onPointerDown={(e) => {
            if (
              e.button !== 0 ||
              editing ||
              e.currentTarget.matches(":disabled")
            )
              return;
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            setEditing(false);
            begin(e.clientX);
            if (transaction.current) transaction.current.downX = e.clientX;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const a = transaction.current;
            if (
              !a ||
              a.downX === undefined ||
              !e.currentTarget.hasPointerCapture(e.pointerId)
            )
              return;
            const dx = e.clientX - a.downX;
            if (!a.dragged && Math.abs(dx) < 2) return;
            a.dragged = true;
            const v = bounded(
              a.initial + dx * step * (e.shiftKey ? 0.1 : e.altKey ? 10 : 1),
            );
            setText(formatted(v));
            setDragging(true);
            sample(v);
          }}
          onPointerUp={(e) => {
            const a = transaction.current;
            if (!a || a.downX === undefined) return;
            if (a.dragged) finish(true);
            else transaction.current = null;
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              e.currentTarget.releasePointerCapture(e.pointerId);
          }}
          onPointerCancel={() => finish(false)}
          onLostPointerCapture={() => {
            if (transaction.current?.downX !== undefined) finish(false);
          }}
          onChange={(e) => typed(e.target.value)}
          onBlur={() => {
            if (transaction.current)
              finish(
                !!text.trim() &&
                  Number.isFinite(Number(text.replace(",", "."))),
              );
          }}
          onKeyDown={(e) => {
            if (e.key === "Tab") {
              const el = e.currentTarget,
                group = el.closest(
                  ".cha-inspector,.cha-ve-transition-editor,.cha-precision-panel,.cha-editor",
                );
              const fields = [
                ...(group?.querySelectorAll<HTMLInputElement>(
                  ".cha-scrub input:not(:disabled)",
                ) ?? []),
              ].filter(
                (n) => n.getClientRects().length && n.offsetParent !== null,
              );
              const target = fields[fields.indexOf(el) + (e.shiftKey ? -1 : 1)];
              if (target) {
                e.preventDefault();
                target.focus();
                target.select();
              }
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              if (editing) e.currentTarget.blur();
              else startEditing(true);
              return;
            }
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            e.preventDefault();
            startEditing();
            const el = e.currentTarget,
              raw = el.value.replace(",", "."),
              end = el.selectionEnd ?? raw.length;
            const start = el.selectionStart ?? end,
              all = start === 0 && end === raw.length,
              selected = start !== end;
            const decimal =
              raw.indexOf(".") < 0 ? raw.length : raw.indexOf(".");
            // A caret addresses the digit to its left; a selection addresses its least significant digit.
            let digit = end - 1;
            while (digit >= start && selected && !/\d/.test(raw[digit]))
              digit--;
            const place =
              digit < decimal ? decimal - 1 - digit : decimal - digit;
            const amount =
              all || digit < 0 || !/\d/.test(raw[digit])
                ? step
                : Math.max(step, 10 ** place);
            const v = bounded(
              (Number(raw) || 0) + amount * (e.key === "ArrowUp" ? 1 : -1),
            );
            const next = v.toFixed(
              Math.max(precision, (raw.split(".")[1] ?? "").length),
            );
            typed(next);
            const delta = next.length - raw.length;
            // React's controlled text replacement moves the caret to the end. Restore the
            // selected decimal position before the next keyboard event.
            queueMicrotask(() => {
              if (document.activeElement !== el) return;
              if (all) el.select();
              else
                el.setSelectionRange(
                  Math.max(0, start + delta),
                  Math.max(0, end + delta),
                );
            });
          }}
          onCopy={(e) => {
            const el = e.currentTarget;
            if (el.selectionStart === el.selectionEnd) {
              e.clipboardData.setData("text/plain", el.value);
              e.preventDefault();
            }
          }}
          onPaste={(e) => {
            const raw = e.clipboardData
              .getData("text")
              .trim()
              .replace(",", ".");
            if (!raw || !Number.isFinite(Number(raw))) return;
            e.preventDefault();
            const el = e.currentTarget;
            const text = editing
              ? el.value.slice(0, el.selectionStart ?? 0) +
                raw +
                el.value.slice(el.selectionEnd ?? el.value.length)
              : raw;
            if (!Number.isFinite(Number(text))) return;
            startEditing();
            typed(text);
          }}
        />
        {unit && <small>{unit}</small>}
      </span>
      {defaultValue !== undefined && (
        <button
          type="button"
          className="cha-inspector-reset"
          title={"Сбросить · " + label}
          aria-label={"Сбросить · " + label}
          onClick={reset}
          disabled={disabled}
        >
          ↺
        </button>
      )}
      {actions}
    </div>
  );
}
