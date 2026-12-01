import { extname } from "node:path";
import { crc32, deflate } from "node:zlib";
import { promisify } from "node:util";
import type { DB } from "./db";
import { readOffice } from "./attachment-office";
import { runAttachmentTool } from "./attachment-sandbox";

export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;
const textLimit = 24000;
const edge = 1152;
const pngMagic = Buffer.from("89504e470d0a1a0a", "hex");
const compress = promisify(deflate);
const failed = "Содержимое вложения не соответствует формату или повреждено.";
const tooLarge = "Вложение превышает лимит чтения 16 МиБ.";

export interface AttachmentReadOptions {
  page?: number;
  sheet?: string;
  find?: string;
}

export interface AttachmentInspection {
  kind: "text" | "csv" | "pdf" | "document" | "spreadsheet" | "image";
  text?: string;
  image?: { data: string; mimeType: "image/png" | "image/jpeg" };
  note?: string;
  sheets?: string[];
}

const fileKinds = new Map<string, AttachmentInspection["kind"]>([
  [".txt", "text"],
  [".csv", "csv"],
  [".tsv", "csv"],
  [".docx", "document"],
  [".xlsx", "spreadsheet"],
  [".pdf", "pdf"],
  [".jpg", "image"],
  [".jpeg", "image"],
  [".png", "image"],
]);

// Extensionless sources are eligible only for PDF signature inspection.
export function canInspectAttachmentName(name: string) {
  const ext = extname(name).toLowerCase();
  return !ext || fileKinds.has(ext);
}

function photoDimensions(data: Buffer, png: boolean) {
  if (
    png &&
    data.length >= 45 &&
    data.subarray(0, 8).equals(pngMagic) &&
    data.readUInt32BE(8) === 13 &&
    data.toString("ascii", 12, 16) === "IHDR" &&
    data.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex"))
  ) {
    return [data.readUInt32BE(16), data.readUInt32BE(20)];
  }
  if (
    !png &&
    data.length >= 12 &&
    data.readUInt16BE(0) === 0xffd8 &&
    data.readUInt16BE(data.length - 2) === 0xffd9
  ) {
    // Find a supported JPEG start-of-frame before the first scan.
    let at = 2;
    while (at + 4 < data.length && data[at++] === 0xff) {
      while (at < data.length && data[at] === 0xff) at++;
      if (at + 3 > data.length) break;
      const marker = data[at++],
        length = data.readUInt16BE(at);
      if (marker === 0xda || length < 2 || at + length > data.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8)
        return [data.readUInt16BE(at + 5), data.readUInt16BE(at + 3)];
      at += length;
    }
  }
  throw Error(failed);
}

function pngChunk(name: string, data: Buffer) {
  const chunk = Buffer.allocUnsafe(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(name, 4, 4, "ascii");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

// Rebuild a metadata-free PNG in the trusted process from bounded RGB pixels.
// No compressed bytes from the native decoder are ever forwarded to the model.
async function preview(
  pixels: Buffer,
): Promise<NonNullable<AttachmentInspection["image"]>> {
  const match = /^P6\s+(\d{1,4})\s+(\d{1,4})\s+255\n/.exec(
    pixels.toString("latin1", 0, 40),
  );
  if (!match) throw Error(failed);
  const width = Number(match[1]),
    height = Number(match[2]);
  const start = match[0].length,
    stride = width * 3;
  if (
    Math.min(width, height) < 1 ||
    Math.max(width, height) > edge ||
    start + stride * height !== pixels.length
  )
    throw Error(failed);
  const rows = Buffer.alloc((stride + 1) * height);
  for (let row = 0; row < height; row++)
    pixels.copy(
      rows,
      row * (stride + 1) + 1,
      start + row * stride,
      start + (row + 1) * stride,
    );
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const image = Buffer.concat([
    pngMagic,
    pngChunk("IHDR", header),
    pngChunk("IDAT", await compress(rows, { level: 4 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  return { data: image.toString("base64"), mimeType: "image/png" };
}

const pixelOptions = { maxOutputBytes: edge * edge * 3 + 64, timeoutMs: 10000 };

export async function inspectAttachmentBytes(
  name: string,
  data: Buffer,
  { page, sheet, find }: AttachmentReadOptions = {},
): Promise<AttachmentInspection> {
  if (!data.length) throw Error("Пустое вложение.");
  if (data.length > MAX_ATTACHMENT_BYTES) throw Error(tooLarge);
  const ext = extname(name).toLowerCase();
  const kind = fileKinds.get(ext);
  const isPdf =
    kind === "pdf" || (!ext && data.toString("latin1", 0, 5) === "%PDF-");
  if (page !== undefined) {
    if (!isPdf) throw Error("Номер страницы доступен только для PDF.");
    if (!Number.isInteger(page) || page < 1 || page > 100)
      throw Error("Укажи номер страницы от 1 до 100.");
  }
  if (sheet !== undefined || find !== undefined) {
    if (kind !== "spreadsheet")
      throw Error("Выбор листа и поиск по строкам доступны только для XLSX.");
    for (const value of [sheet, find]) {
      if (
        value !== undefined &&
        (typeof value !== "string" || !value.trim() || value.length > 120)
      )
        throw Error(
          "Имя листа и строка поиска должны содержать от 1 до 120 символов.",
        );
    }
  }
  if (kind === "text" || kind === "csv") {
    const encoding =
      data[0] === 0xff && data[1] === 0xfe
        ? "utf-16le"
        : data[0] === 0xfe && data[1] === 0xff
          ? "utf-16be"
          : "utf-8";
    let text: string;
    try {
      text = new TextDecoder(encoding, { fatal: true }).decode(data);
    } catch {
      throw Error(failed);
    }
    if (
      /[\x00-\x08\x0b\x0e-\x1f\x7f-\x9f]/.test(text) ||
      text.startsWith("%PDF-")
    )
      throw Error(failed);
    return {
      kind,
      text: text.slice(0, textLimit),
      ...(text.length > textLimit
        ? { note: "Показаны первые 24 000 символов." }
        : {}),
    };
  }
  if (kind === "document" || kind === "spreadsheet") {
    if (data.length < 22 || data.readUInt32BE(0) !== 0x504b0304)
      throw Error(failed);
    return readOffice(data, kind, { sheet, find });
  }
  if (isPdf) {
    if (
      !/^%PDF-[12]\.\d/.test(data.toString("latin1", 0, 8)) ||
      !/%%EOF\s*$/.test(
        data.toString("latin1", Math.max(0, data.length - 1024)),
      )
    )
      throw Error(failed);
    if (page === undefined) {
      const output = await runAttachmentTool(
        "pdftotext",
        ["-f", "1", "-l", "12", "-enc", "UTF-8", "-layout", "-", "-"],
        data,
        { maxOutputBytes: 512000, timeoutMs: 9000 },
      );
      const text = output.toString("utf8").trim();
      if (text)
        return {
          kind: "pdf",
          text: text.slice(0, textLimit),
          note: "Текст из первых 12 страниц, до 24 000 символов.",
        };
    }
    const selected = String(page ?? 1);
    const pixels = await runAttachmentTool(
      "pdftoppm",
      [
        "-f",
        selected,
        "-l",
        selected,
        "-singlefile",
        "-scale-to",
        String(edge),
        "-",
      ],
      data,
      pixelOptions,
    );
    return {
      kind: "pdf",
      image: await preview(pixels),
      note:
        page === undefined
          ? "В первых 12 страницах нет текстового слоя. Показана первая страница."
          : `Показана страница ${page}.`,
    };
  }
  if (kind === "image") {
    const png = ext === ".png";
    const [w, h] = photoDimensions(data, png);
    if (Math.min(w, h) < 1 || Math.max(w, h) > 16000 || w * h > 32_000_000)
      throw Error("Разрешение изображения превышает лимит чтения.");
    const pixels = await runAttachmentTool(
      "ffmpeg",
      [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-xerror",
        "-max_alloc",
        "134217728",
        "-max_pixels",
        "32000000",
        "-max_probe_packets",
        "1",
        "-threads",
        "1",
        "-protocol_whitelist",
        "pipe",
        "-f",
        "image2pipe",
        "-c:v",
        png ? "png" : "mjpeg",
        "-i",
        "pipe:0",
        "-frames:v",
        "1",
        "-vf",
        `scale=w='min(${edge},iw)':h='min(${edge},ih)':force_original_aspect_ratio=decrease`,
        "-filter_threads",
        "1",
        "-threads",
        "1",
        "-pix_fmt",
        "rgb24",
        "-c:v",
        "ppm",
        "-f",
        "image2pipe",
        "pipe:1",
      ],
      data,
      pixelOptions,
    );
    return { kind: "image", image: await preview(pixels) };
  }
  throw Error("Формат вложения не поддерживается для безопасного чтения.");
}

export async function readAttachment(
  db: DB,
  id: string,
  options: AttachmentReadOptions = {},
) {
  // Test the actual BLOB length inside SQLite before loading it into the plugin process.
  const file = db
    .prepare(
      "SELECT name, CASE WHEN length(data)<=? THEN data END AS data FROM files WHERE id=?",
    )
    .get(MAX_ATTACHMENT_BYTES, id) as
    { name: string; data: Buffer | null } | undefined;
  if (!file) throw Error("Файл не найден");
  if (!file.data) throw Error(tooLarge);
  return {
    name: file.name,
    ...(await inspectAttachmentBytes(file.name, file.data, options)),
  };
}
