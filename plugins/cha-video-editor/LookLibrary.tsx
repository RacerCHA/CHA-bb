import { ScrubField, useInspectorGesture } from "./InspectorControl";
import { useState } from "react";
import { post } from "./client";
import type { Project, Clip, Operation } from "./model";
import {
  lookRanges,
  linearKey,
  nodeValue,
  type LookParam,
  type LookOp,
} from "./look-model";
const labels: Record<LookParam, string> = {
  strength: "Сила узла",
  windowX: "Центр окна X",
  windowY: "Центр окна Y",
  windowWidth: "Ширина окна",
  windowHeight: "Высота окна",
  windowRotation: "Угол окна",
  windowFeather: "Растушёвка",
};
export function LookLibrary({
  p,
  clip,
  frame,
  nodeId,
  submit,
}: {
  p: Project;
  clip: Clip;
  frame: number;
  nodeId?: string;
  submit: (ops: Operation[]) => void;
}) {
  const gesture = useInspectorGesture();
  const t = p.timeline,
    looks = t.looks ?? [],
    groups = t.lookGroups ?? [],
    node = clip.gradeGraph?.nodes.find((n) => n.id === nodeId),
    at = clip.source + frame - clip.start,
    inside = at >= clip.source && at < clip.source + clip.duration;
  const [name, rename] = useState("Грейд 1"),
    [selected, select] = useState(""),
    [members, setMembers] = useState<string[]>([]),
    [groupId, setGroup] = useState(""),
    [error, issue] = useState(""),
    [param, choose] = useState<LookParam>("strength"),
    [busy, wait] = useState(false);
  const state = looks.find((v) => v.id === selected) ?? looks.at(-1),
    group = groups.find((v) => v.id === groupId),
    keys = node?.motion?.[param],
    value = keys?.length ? linearKey(keys, at) : node && nodeValue(node, param),
    locked = t.tracks.find((tr) => tr.id === clip.track)?.locked;
  const dispatch = (edit: LookOp["edit"]) => submit([{ op: "look", edit }]);
  const capture = async () => {
    wait(true);
    try {
      const id = crypto.randomUUID();
      await post("/look-still", {
        project: p.id,
        request: { revision: p.revision, clip: clip.id, frame, name, id },
      });
      select(id);
      issue("");
    } catch (e) {
      issue(String(e));
    } finally {
      wait(false);
    }
  };
  return (
    <details className="ve-look-library">
      <summary>Версии, галерея и анимация</summary>
      <label>
        Название
        <input
          value={name}
          maxLength={120}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      <div className="grade-toolrow">
        <button
          disabled={!inside || !name}
          onClick={() => {
            const id = crypto.randomUUID();
            dispatch({
              action: "save",
              id,
              name,
              clip: clip.id,
              frame,
              kind: "version",
            });
            select(id);
          }}
        >
          Сохранить версию
        </button>
        <button disabled={!inside || !name || busy} onClick={capture}>
          Захватить стилл
        </button>
      </div>
      {looks.length > 0 && (
        <>
          <div className="ve-look-grid">
            {looks.map((v) => (
              <button
                key={v.id}
                aria-pressed={v.id === state?.id}
                onClick={() => select(v.id)}
              >
                {v.image && (
                  <img alt="" src={"data:image/jpeg;base64," + v.image} />
                )}
                <span>{v.name}</span>
              </button>
            ))}
          </div>
          {state && (
            <div className="grade-toolrow">
              <button
                disabled={locked}
                onClick={() =>
                  dispatch({ action: "apply", id: state.id, clips: [clip.id] })
                }
              >
                Применить к плану
              </button>
              <button
                onClick={() => dispatch({ action: "drop", id: state.id })}
              >
                Удалить версию
              </button>
            </div>
          )}
        </>
      )}
      <details>
        <summary>Группы планов</summary>
        <select
          value={groupId}
          onChange={(e) => {
            setGroup(e.target.value);
            setMembers(
              groups.find((g) => g.id === e.target.value)?.clips ?? [],
            );
          }}
        >
          <option value="">Новая группа</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
        {t.clips
          .filter(
            (c) => t.tracks.find((tr) => tr.id === c.track)?.kind === "video",
          )
          .map((c) => (
            <label key={c.id}>
              <input
                type="checkbox"
                checked={members.includes(c.id)}
                onChange={(e) =>
                  setMembers(
                    e.target.checked
                      ? [...members, c.id]
                      : members.filter((i) => i !== c.id),
                  )
                }
              />
              {p.media.find((m) => m.id === c.media)?.name ?? c.id} · {c.start}
            </label>
          ))}
        <div className="grade-toolrow">
          <button
            disabled={!members.length || !name}
            onClick={() => {
              const id = groupId || crypto.randomUUID();
              dispatch({ action: "group", id, name, clips: members });
              setGroup(id);
            }}
          >
            Сохранить группу
          </button>
          {group && state && (
            <button
              onClick={() =>
                dispatch({ action: "apply", id: state.id, group: group.id })
              }
            >
              Грейд на группу
            </button>
          )}
          {group && (
            <button
              onClick={() => {
                dispatch({ action: "ungroup", id: group.id });
                setGroup("");
                setMembers([]);
              }}
            >
              Удалить группу
            </button>
          )}
        </div>
      </details>
      {node && (
        <details>
          <summary>Ключи узла</summary>
          <label>
            Параметр
            <select
              value={param}
              onChange={(e) => {
                choose(e.target.value as LookParam);
                }}
            >
              {Object.entries(labels)
                .filter(([k]) => nodeValue(node, k as LookParam) !== undefined)
                .map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
            </select>
          </label>
          <small>Кадр источника {at}</small>
          <ScrubField
            label="Значение ключа"
            value={value ?? 0}
            min={lookRanges[param][0]}
            max={lookRanges[param][1]}
            step={0.01}
            disabled={!inside || locked || value === undefined}
            onPreview={(v) =>
              gesture.preview(
                v === null
                  ? null
                  : [
                      {
                        op: "look",
                        edit: {
                          action: "key",
                          clip: clip.id,
                          node: node.id,
                          param,
                          frame: at,
                          value: v,
                        },
                      },
                    ],
              )
            }
            onCommit={(v) => {
              dispatch({
                action: "key",
                clip: clip.id,
                node: node.id,
                param,
                frame: at,
                value: v,
              });
            }}
          />
          <div className="grade-toolrow">
            <button
              disabled={!inside || locked || value === undefined}
              onClick={() => {
                dispatch({
                  action: "key",
                  clip: clip.id,
                  node: node.id,
                  param,
                  frame: at,
                  value: value ?? 0,
                });
                }}
            >
              ◇ Записать ключ
            </button>
            <button
              disabled={locked || !keys?.some((k) => k.frame === at)}
              onClick={() =>
                dispatch({
                  action: "key",
                  clip: clip.id,
                  node: node.id,
                  param,
                  frame: at,
                  value: null,
                })
              }
            >
              Удалить ключ
            </button>
          </div>
          {keys?.length ? (
            <small>
              {keys
                .map((k) => k.frame + " · " + k.value.toFixed(2))
                .join("  /  ")}
            </small>
          ) : null}
          {node.correction?.window && (
            <label>
              Трекинг окна
              <select
                disabled={locked}
                value={node.windowTrack ?? ""}
                onChange={(e) =>
                  dispatch({
                    action: "track",
                    node: node.id,
                    clip: clip.id,
                    track: e.target.value || null,
                  })
                }
              >
                <option value="">Вручную</option>
                {t.motionTracks
                  ?.filter((v) => v.media === clip.media)
                  .map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name ?? v.id}
                    </option>
                  ))}
              </select>
            </label>
          )}
        </details>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
