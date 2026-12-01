import { api } from "./urls";
export async function request<T>(
  endpoint: string,
  options?: RequestInit,
): Promise<T> {
  const res = await fetch(api + endpoint, options);
  const value = await res.json().catch(() => null);
  if (!res.ok)
    throw Error(
      value?.error?.message ||
        value?.error ||
        "Сервис редактора вернул ошибку " + res.status,
    );
  return value as T;
}
export function post<T = unknown>(endpoint: string, data: unknown): Promise<T> {
  return request<T>(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
}
export async function uploadFile(
  project: string,
  file: File,
  progress: (n: number) => void,
  onComplete?:(id:string)=>Promise<unknown>,
) {
  const { id, chunkSize } = await post<{ id: string; chunkSize: number }>(
    "/upload?project=" + project,
    { name: file.name, bytes: file.size },
  );
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    const part = file.slice(offset, offset + chunkSize);
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(Error("Не удалось прочитать " + file.name));
      reader.readAsDataURL(part);
    });
    const send = () =>
      post("/chunk?" + new URLSearchParams({ id, offset: String(offset) }), {
        data,
      });
    try {
      await send();
    } catch {
      await send();
    }
    progress(Math.min(1, (offset + part.size) / file.size));
  }
  if(onComplete)await onComplete(id);else await post("/finish", { id });
  return id;
}
