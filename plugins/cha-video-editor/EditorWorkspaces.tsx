import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { RefObject } from "react";
import { useEffect } from "react";
import { Glyph } from "./EditorControls";

export const studios = [
  ["direct", "Режиссура и раскадровка"], ["motion", "Motion · графика"],
  ["library", "Библиотека · Cinema и Sound"], ["speech", "Речь и языки"],
  ["design", "Design · согласование"], ["game", "Game · playable"],
  ["scenarios", "Производственные сценарии"], ["platform", "Версии для площадок"],
  ["host", "Подключения BB"],
] as const;
const desks = [
  ["inspector", "Монтаж · Инспектор"], ["editdesk", "Монтаж исходника"],
  ["sequences", "Секвенции и скорость"], ["composition", "Композитинг и трекинг"],
  ["subtitles", "Субтитры"], ["mixer", "Микшер и запись"], ["grade", "Цветокоррекция"],
  ["export", "Экспорт и контроль"],
] as const;
export function WorkspaceSelect({ value, select }: { value: string; select: (id: string) => void }) {
  return <label className="cha-desk-switch"><Glyph name="PanelsTopLeft"/>
    <select aria-label="Рабочее место" value={value} onChange={e=>select(e.target.value)}>
      <option value="">Рабочее место</option>
      <optgroup label="Монтажная">{desks.map(([id,label])=><option key={id} value={id}>{label}</option>)}</optgroup>
      <optgroup label="Студии">{studios.map(([id,label])=><option key={id} value={"studio/"+id}>{label}</option>)}</optgroup>
    </select>
  </label>;
}

/** Route Escape to the control that owns the gesture, including when the pointer has left it. */
export function useCaptureCancellation(root: RefObject<HTMLDivElement | null>) {
  useEffect(()=>{
    const editor=root.current;
    if (!editor) return;
    let target: Element | null=null, pointerId=0;
    const captured=(e: PointerEvent)=>{target=e.target instanceof Element?e.target:null;pointerId=e.pointerId;};
    const released=(e: PointerEvent)=>{if(e.pointerId===pointerId)target=null;};
    const cancel=(e: KeyboardEvent)=>{
      if(e.key!=="Escape" || !target?.hasPointerCapture(pointerId))return;
      const el=target;
      e.preventDefault();e.stopImmediatePropagation();
      el.dispatchEvent(new PointerEvent("pointercancel",{bubbles:true,pointerId}));
      if(el.hasPointerCapture(pointerId))el.releasePointerCapture(pointerId);
      target=null;
    };
    editor.addEventListener("gotpointercapture",captured,true);
    editor.addEventListener("lostpointercapture",released,true);
    window.addEventListener("keydown",cancel,true);
    return ()=>{
      editor.removeEventListener("gotpointercapture",captured,true);
      editor.removeEventListener("lostpointercapture",released,true);
      window.removeEventListener("keydown",cancel,true);
    };
  },[root]);
}

/** Keep tab navigation inside a modal even when its last action is disabled. */
export function containDialogFocus(e: ReactKeyboardEvent<HTMLDialogElement>) {
  if (e.key !== "Tab") return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(
    'button:enabled,input:enabled:not([type=hidden]),textarea:enabled,select:enabled,a[href],[tabindex="0"]',
  )).filter(item => item.getClientRects().length > 0);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey ? document.activeElement === first : document.activeElement === last) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  }
}
