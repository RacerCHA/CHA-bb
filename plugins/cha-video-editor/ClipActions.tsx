import { useLayoutEffect, useRef } from "react";

export type ClipAction = "inspect" | "roll" | "slip" | "slide" | "cut" | "remove";
export function ClipActions({anchor, name, locked, choose, close}:{
  anchor:{x:number;y:number};name:string;locked:boolean;
  choose:(action:ClipAction)=>void;close:()=>void;
}){
  const ref=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const el=ref.current;
    if(!el)return;
    const previous=document.activeElement as HTMLElement|null;
    el.showPopover();
    const box=el.getBoundingClientRect();
    el.style.left=Math.max(4,Math.min(anchor.x,document.documentElement.clientWidth-box.width-6))+"px";
    el.style.top=Math.max(4,Math.min(anchor.y,document.documentElement.clientHeight-box.height-6))+"px";
    el.querySelector("button")?.focus({preventScroll:true});
    return ()=>{if(el.matches(":popover-open"))el.hidePopover();previous?.focus({preventScroll:true});};
  },[anchor]);
  const commands:[ClipAction,string,string][]=[["inspect","Открыть в инспекторе","↵"],["roll","Переместить стык","R"],["slip","Сдвинуть исходник","Y"],["slide","Сдвинуть клип","U"],["cut","Разрезать под курсором","S"],["remove","Удалить клип","⌫"]];
  return <div ref={ref} popover="auto" role="menu" className="cha-clip-actions" aria-label={"Действия с клипом "+name}
    onToggle={e=>{if(e.newState==="closed")close();}}
    onKeyDown={e=>{if(!["ArrowDown","ArrowUp","Home","End"].includes(e.key))return;e.preventDefault();e.stopPropagation();
      const list=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")),i=list.indexOf(document.activeElement as HTMLButtonElement);
      list[e.key==="Home"?0:e.key==="End"?list.length-1:(i+(e.key==="ArrowDown"?1:-1)+list.length)%list.length]?.focus();
    }}>
    <strong>{name}</strong>{locked&&<small>Дорожка заблокирована</small>}
    {commands.map(([action,label,key])=><button type="button" role="menuitem" key={action} disabled={action!=="inspect"&&locked}
      onClick={()=>{close();choose(action);}}>{label}<kbd>{key}</kbd></button>)}
  </div>;
}
