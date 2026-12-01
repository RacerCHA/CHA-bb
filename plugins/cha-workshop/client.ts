import type { Asset } from "./types";
export const api = "/api/v1/plugins/cha-workshop/http";
export const photo = "/api/v1/plugins/cha-photo-canvas/http";
export const imageFile = (f: Asset) => /\.(png|jpe?g|webp)$/i.test(f.name);
export const err = (e: unknown) => (e instanceof Error ? e.message : String(e));
export async function json(url: string, options?: RequestInit) {
  const res = await fetch(url, options);
  let data;
  try {
    data = await res.json();
  } catch {
    throw Error("Сервис недоступен (" + res.status + ")");
  }
  if (!res.ok)
    throw Error(data.error?.message || data.error || "Ошибка " + res.status);
  return data;
}
export const post = (url: string, data: unknown) =>
  json(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
export const asset = (
  p: string,
  r: string | null,
  f: Asset,
  download = false,
) =>
  f.libraryId
    ? api +
      "/library/file?" +
      new URLSearchParams({ key: f.libraryId, download: download ? "1" : "0" })
    : api +
      "/asset?" +
      new URLSearchParams({
        p,
        r: f.sourceRevision ?? r ?? "",
        name: f.name,
        draft: f.draft ? "1" : "0",
        download: download ? "1" : "0",
      });
export const size = (bytes: number) =>
  bytes < 1048576
    ? Math.max(1, Math.round(bytes / 1024)) + " КБ"
    : (bytes / 1048576).toLocaleString("ru", { maximumFractionDigits: 1 }) +
      " МБ";
export async function uploadFile(url: string, file: Blob, limit: number) {
  if (!file.size || file.size > limit * 1024 * 1024)
    throw Error("Файл должен быть размером до " + limit + " МБ");
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error("Не удалось прочитать файл"));
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
  return post(url, { data });
}
export function upload(
  p: string,
  r: string | null,
  role: string,
  file: Blob,
  name: string,
  units = "mm",
) {
  return uploadFile(
    api +
      "/upload?" +
      new URLSearchParams({ p, r: r || "", name, role, units }),
    file,
    250,
  );
}
