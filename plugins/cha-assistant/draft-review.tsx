import { useEffect, useRef, useState } from "react";
import { Check, Pencil } from "lucide-react";
import {
  useRpc,
  experimental_saveFile as saveFile,
} from "@get-bb/plugin-sdk/app";
import { contract, type Draft, type State } from "./contract";
import { telegramDraftBody } from "./telegram-signature";
import { TelegramChat } from "./telegram-display";

type Act = (f: () => Promise<unknown>, success?: string) => Promise<void>;
const statusNames: Record<string, string> = {
  pending: "На согласовании",
  sent: "Отправлено",
  sending: "Отправляется",
  unknown: "Проверь доставку",
  rejected: "Отклонено",
};

function DraftCard({
  draft: d,
  focus,
  act,
}: {
  draft: Draft;
  focus: boolean;
  act: Act;
}) {
  const rpc = useRpc<typeof contract>();
  const [edit, setEdit] = useState<{
      digest: string;
      subject: string;
      body: string;
    } | null>(null),
    [approval, setApproval] = useState<{
      digest: string;
      token: string;
    } | null>(null),
    [busy, setBusy] = useState(false);
  const card = useRef<HTMLElement>(null),
    lock = useRef(false);
  useEffect(() => {
    if (focus) {
      card.current?.scrollIntoView({ block: "nearest" });
      card.current?.focus({ preventScroll: true });
    }
  }, [focus]);
  const pending = d.status === "pending";
  const armed = approval?.digest === d.digest ? approval : null;
  const telegram = d.channel === "telegram";
  const startEdit = () => {
    setApproval(null);
    setEdit({ digest: d.digest, body: d.body, subject: d.subject });
  };
  async function run(f: () => Promise<unknown>, message?: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await act(f, message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <article className="pa-draft" ref={card} tabIndex={focus ? -1 : undefined}>
      <header className="pa-line">
        <h3>
          {telegram ? (
            <TelegramChat id={d.recipient} name={d.label} />
          ) : (
            d.label
          )}
        </h3>
        <small>{statusNames[d.status] ?? d.status}</small>
      </header>
      <small>
        {telegram
          ? "С личного аккаунта Telegram"
          : "Gmail · " + d.account + " → " + d.recipient}
      </small>
      {edit && pending ? (
        <div className="pa-draft-editor">
          {!telegram && (
            <label>
              Тема письма
              <input
                maxLength={250}
                value={edit.subject}
                onChange={(e) => setEdit({ ...edit, subject: e.target.value })}
              />
            </label>
          )}
          <label>
            Текст сообщения
            <textarea
              autoFocus
              rows={6}
              maxLength={telegram ? 4096 : 10000}
              value={edit.body}
              onChange={(e) => setEdit({ ...edit, body: e.target.value })}
            />
          </label>
          {d.signature && <em className="pa-signature">{d.signature}</em>}
          {edit.digest !== d.digest && (
            <small role="alert">
              Черновик изменился в другом окне. Скопируй нужные правки и открой
              актуальную версию.
            </small>
          )}
          <div className="pa-buttons">
            <button
              className="pa-primary"
              disabled={
                busy ||
                edit.digest !== d.digest ||
                !edit.body.trim() ||
                (!telegram && !edit.subject.trim())
              }
              onClick={() =>
                run(async () => {
                  await rpc.call("editDraft", { id: d.id, ...edit });
                  setEdit(null);
                }, "Правки сохранены")
              }
            >
              Сохранить правки
            </button>
            <button disabled={busy} onClick={() => setEdit(null)}>
              Отмена
            </button>
          </div>
        </div>
      ) : (
        <>
          {d.subject && <h4>{d.subject}</h4>}
          <p className="pa-pre">
            {telegram ? telegramDraftBody(d) : d.body}
            {telegram && d.signature && (
              <>
                <br />
                <em>{d.signature}</em>
              </>
            )}
          </p>
        </>
      )}
      {d.files.map((f) => (
        <button
          key={f.id}
          onClick={() =>
            act(async () => {
              const file = await rpc.call("attachment", { id: f.id });
              const bytes = Uint8Array.from(atob(file.base64), (c) =>
                c.charCodeAt(0),
              );
              await saveFile({
                fileName: file.name,
                blob: new Blob([bytes.buffer]),
              });
            })
          }
        >
          {f.name} · {Math.ceil(f.bytes / 1024)} КБ ↓
        </button>
      ))}
      {pending && !edit && (
        <div className="pa-buttons">
          {armed ? (
            <>
              <button
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await rpc.call("cancelDraftReview", {
                      id: d.id,
                      token: armed.token,
                    });
                    setApproval(null);
                  })
                }
              >
                Назад
              </button>
              <button
                className="pa-primary"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    setApproval(null);
                    await rpc.call("decide", {
                      id: d.id,
                      digest: armed.digest,
                      send: true,
                      token: armed.token,
                    });
                  }, "Отправлено")
                }
              >
                <Check size={16} /> Отправить
              </button>
            </>
          ) : (
            <>
              <button
                className="pa-primary"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const token = await rpc.call("beginDraftReview", {
                      id: d.id,
                      digest: d.digest,
                    });
                    setApproval({ digest: d.digest, token });
                  })
                }
              >
                Подтвердить
              </button>
              <button disabled={busy} onClick={startEdit}>
                <Pencil size={14} /> Изменить
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  run(
                    () =>
                      rpc.call("decide", {
                        id: d.id,
                        digest: d.digest,
                        send: false,
                      }),
                    "Черновик отклонён",
                  )
                }
              >
                Отклонить
              </button>
            </>
          )}
        </div>
      )}
    </article>
  );
}
export function Drafts({
  s,
  act,
  selected,
  inline = false,
}: {
  s: State;
  act: Act;
  selected?: string;
  inline?: boolean;
}) {
  return (
    <section className={inline ? "pa-inline-draft" : "pa-section"}>
      {!inline && (
        <header className="pa-line">
          <h2>Исходящие</h2>
        </header>
      )}
      {!s.drafts.length && (
        <p className="pa-empty">
          Здесь появятся подготовленные ответы для согласования.
        </p>
      )}
      {(inline ? s.drafts.filter((d) => d.id === selected) : s.drafts).map(
        (d) => (
          <DraftCard key={d.id} draft={d} focus={d.id === selected} act={act} />
        ),
      )}
    </section>
  );
}
