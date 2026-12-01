import { useEffect, useRef, useState } from "react";
import type { Asset } from "./model";
import { apiRoot } from "./connection-model";

function ShareActions({ asset, caption }: { asset: Asset; caption: string }) {
  const href = apiRoot + "/preview?id=" + encodeURIComponent(asset.id);
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [copyManually, setCopyManually] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function prepare() {
    const abort = new AbortController();
    controller.current = abort;
    setMessage("");
    setBusy(true);
    try {
      const response = await fetch(href, { signal: abort.signal });
      if (
        !response.ok ||
        response.headers.get("Content-Type")?.split(";")[0] !== asset.mime
      )
        throw Error(
          "Не удалось получить материал. Проверь вход в BB и повтори.",
        );
      const blob = await response.blob();
      if (blob.size !== asset.bytes)
        throw Error("Файл загрузился не полностью. Повтори загрузку.");
      const payload = new File([blob], asset.name, { type: asset.mime });
      if (!navigator.canShare({ files: [payload] }))
        throw Error(
          "Браузер не может передать этот файл в приложение. Скачай его по ссылке ниже.",
        );
      setFile(payload);
    } catch (error) {
      if (!abort.signal.aborted)
        setMessage(error instanceof Error ? error.message : "Ошибка загрузки");
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }

  async function share() {
    if (!file) return;
    setBusy(true);
    setMessage("");
    try {
      // A fresh tap preserves the user activation Android requires after downloading a video.
      await navigator.share({ files: [file] });
      setFile(undefined);
      setMessage("Проверь материал и время в выбранном приложении.");
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError"))
        setMessage("Меню передачи недоступно. Можно скачать файл.");
    } finally {
      setBusy(false);
    }
  }

  async function copyCaption() {
    try {
      await navigator.clipboard.writeText(caption);
      setMessage("Описание скопировано.");
    } catch {
      setCopyManually(true);
      setMessage("Выдели и скопируй описание.");
    }
  }

  const shareAvailable =
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function";
  return (
    <>
      <p>
        На Android выбери TikTok Studio или Instagram в меню «Поделиться». Время
        для TikTok указывается в Studio.
      </p>
      <div className="pub-tools">
        {shareAvailable && (
          <button disabled={busy} onClick={file ? share : prepare}>
            {busy
              ? file
                ? "Открывается меню…"
                : "Загрузка файла…"
              : file
                ? "Поделиться файлом"
                : "Подготовить файл для передачи"}
          </button>
        )}
        {caption && <button onClick={copyCaption}>Скопировать описание</button>}
        <a href={href} download={asset.name}>
          Скачать файл
        </a>
      </div>
      {copyManually && (
        <textarea
          aria-label="Описание для копирования"
          readOnly
          value={caption}
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
      {message && <small role="status">{message}</small>}
    </>
  );
}

export function MobileShare({
  asset,
  caption = "",
}: {
  asset?: Asset;
  caption?: string;
}) {
  const [open, setOpen] = useState(false);
  if (!asset) return null;
  return (
    <details
      className="pub-phone"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>Передать в приложение на телефоне</summary>
      {open && <ShareActions key={asset.id} asset={asset} caption={caption} />}
    </details>
  );
}
