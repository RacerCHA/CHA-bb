import React from "react";
import { applyPosePreset, createPose, edges, poseFolders } from "./pose.mjs";

const previews = new Map(
  poseFolders.flatMap(([, items]) =>
    items.map((preset) => {
      const p = applyPosePreset(
        createPose(100, 100),
        100,
        100,
        preset,
      ).points.map(([x, y]) => [x * 100, y * 100]);
      return [
        preset[0],
        {
          path: edges
            .map(([a, b]) => "M" + p[a].join(" ") + " L" + p[b].join(" "))
            .join(" "),
          head: p[0],
        },
      ];
    }),
  ),
);
export function PosePicker({ onPick, current }: any) {
  return (
    <details className="ph-pose-library">
      <summary>Готовые позы</summary>
      {poseFolders.map(([folder, items]) => (
        <details key={folder} className="ph-pose-folder">
          <summary>{folder}</summary>
          <div>
            {items.map((preset) => {
              const { path, head } = previews.get(preset[0]);
              return (
                <button
                  key={preset[0]}
                  type="button"
                  aria-pressed={current === preset[0]}
                  onClick={() => onPick(preset)}
                >
                  <svg aria-hidden="true" viewBox="0 0 100 100">
                    <path
                      d={path}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="3.3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <circle
                      cx={head[0]}
                      cy={head[1]}
                      r="4.5"
                      fill="currentColor"
                    />
                  </svg>
                  <span>{preset[0]}</span>
                </button>
              );
            })}
          </div>
        </details>
      ))}
    </details>
  );
}
