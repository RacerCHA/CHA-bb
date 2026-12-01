import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

export function BarPopover({ name, label, color, brand, level, chip, children }: {
  name: string; label: string; color?: string; brand?: string; level?: string;
  chip: ReactNode; children: ReactNode;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  function place() {
    if (panel.current && button.current) {
      const width = Math.min(300, window.innerWidth - 16);
      panel.current.style.left = Math.max(8, Math.min(button.current.getBoundingClientRect().left, window.innerWidth - width - 8)) + "px";
    }
  }
  useEffect(() => {
    if (!open) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || !panel.current?.matches(":popover-open")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      panel.current.hidePopover();
      button.current?.focus();
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("resize", place);
    return () => { window.removeEventListener("keydown", escape, true); window.removeEventListener("resize", place); };
  }, [open]);
  return <div className="clb-item" data-provider={brand} style={color ? { "--brand": color } as CSSProperties : undefined}>
    <button ref={button} type="button" className={"clb-chip" + (brand ? " clb-wallet" : "")} data-level={level}
      aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open} popoverTarget={id} onClick={place}>{chip}</button>
    <div popover="auto" role="dialog" aria-label={name} ref={panel} id={id} className="clb-pop"
      onToggle={event => setOpen(event.currentTarget.matches(":popover-open"))}>
      {open && <><strong><i className="clb-dot"/>{name}</strong>{children}</>}
    </div>
  </div>;
}
