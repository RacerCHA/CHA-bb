import { useRef, useState } from "react";
import { makeMotionDocument, type MotionDocument } from "./motion-document";
import { attribute, elements, localPath } from "./motion-source";
export function MotionImport({
  width,
  height,
  fps,
  save,
  disabled,
}: {
  width: number;
  height: number;
  fps: number;
  save: (d: MotionDocument) => Promise<void>;
  disabled: boolean;
}) {
  const input = useRef<HTMLInputElement>(null),
    [error, setError] = useState("");
  async function importFolder(files: FileList | null) {
    if (!files?.length) return;
    setError("");
    const text: Record<string, string> = Object.create(null),
      embedded: Record<string, string> = Object.create(null);
    try {
      const list = Array.from(files).filter(
        (f) => !f.webkitRelativePath.split("/").some((p) => p.startsWith(".")),
      );
      if (list.length > 180 || list.reduce((n, f) => n + f.size, 0) > 11e6)
        throw Error(
          "Папка превышает 180 файлов или 11 МБ. Крупные видео привязываются через медиатеку.",
        );
      for (const f of list) {
        const path = localPath(
          f.webkitRelativePath.split("/").slice(1).join("/") || f.name,
        );
        if (/\.(html?|css|m?js|json|svg|txt|cube)$/i.test(path))
          text[path] = await f.text();
        else if (
          /\.(woff2?|[ot]tf|png|jpe?g|gif|webp|wav|mp3|webm|mp4)$/i.test(path)
        )
          embedded[path] = await new Promise<string>((ok, no) => {
            const r = new FileReader();
            r.onerror = () => no(Error("Ошибка чтения " + path));
            r.onload = () => ok(String(r.result).split(",")[1]);
            r.readAsDataURL(f);
          });
      }
      const entry = Object.hasOwn(text, "index.html")
        ? "index.html"
        : Object.keys(text).find((p) => /\.html?$/i.test(p));
      if (!entry) throw Error("В папке требуется HTML со сценой");
      const root = elements(text[entry]).find((el) =>
          el.attrs.some((a) => a.name === "data-composition-id"),
        ),
        val = (name: string, fallback: number) =>
          root ? Number(attribute(root, name)) || fallback : fallback;
      await save(
        makeMotionDocument({
          entry,
          files: text,
          embedded,
          width: val("data-width", width),
          height: val("data-height", height),
          durationFrames: Math.max(
            1,
            Math.round(val("data-duration", 2) * fps),
          ),
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (input.current) input.current.value = "";
    }
  }
  return (
    <>
      <input
        hidden
        type="file"
        multiple
        ref={(node) => {
          input.current = node;
          node?.setAttribute("webkitdirectory", "");
        }}
        onChange={(e) => void importFolder(e.target.files)}
      />
      <button disabled={disabled} onClick={() => input.current?.click()}>
        Импорт папки HTML/CSS/JS
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
