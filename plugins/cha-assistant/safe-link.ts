import { Resolver } from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import type { Readable } from "node:stream";
import { Parser } from "htmlparser2";

export type PublicLinkResult =
  | {
      kind: "html" | "text";
      sourceUrl: string;
      mediaType: string;
      text: string;
      truncated: boolean;
    }
  | {
      kind: "connector";
      sourceUrl: string;
      connector: "google-drive" | "telegram";
      reason: string;
    }
  | {
      kind: "document";
      sourceUrl: string;
      mediaType: string;
      name: string;
      bytes: Buffer;
    };

const timeoutMs = 10000;
const textBytes = 512 * 1024;
const documentBytes = 12 * 1024 * 1024;
const maxText = 24000;
const redirectCodes = new Set([301, 302, 303, 307, 308]);

const documentTypes = new Map([
  ["application/pdf", "pdf"],
  [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "docx",
  ],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
]);
const plainTypes = new Set([
  "text/plain",
  "text/csv",
  "text/tab-separated-values",
  "text/markdown",
]);
const blocked = new BlockList();
const globalUnicast = new BlockList();
globalUnicast.addSubnet("2000::", 3, "ipv6");

// IANA special-purpose networks, multicast, and cloud infrastructure service IPs.
for (const [base, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
  ["168.63.129.16", 32],
  ["161.26.0.0", 16],
  ["166.8.0.0", 14],
  ["199.36.153.4", 30],
  ["199.36.153.8", 30],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["2620:4f:8000::", 48],
  ["3fff::", 20],
] as const)
  blocked.addSubnet(base, bits, isIP(base) === 6 ? "ipv6" : "ipv4");

function localNetworks() {
  const ranges = new BlockList();
  for (const iface of Object.values(networkInterfaces()).flat()) {
    if (!iface) continue;
    const family = iface.family === "IPv6" ? "ipv6" : "ipv4";
    const prefix = iface.cidr?.split("/")[1];
    if (prefix)
      ranges.addSubnet(iface.address.split("%")[0], Number(prefix), family);
    else ranges.addAddress(iface.address.split("%")[0], family);
  }
  return ranges;
}

function publicAddress(address: string, local: BlockList) {
  const family = isIP(address);
  if (!family || address.includes("%")) return false;
  const type = family === 6 ? "ipv6" : "ipv4";
  return (
    (family !== 6 || globalUnicast.check(address, "ipv6")) &&
    !blocked.check(address, type) &&
    !local.check(address, type)
  );
}

function parseLink(raw: string, base?: URL) {
  if (!raw || raw.length > 8192 || /[\u0000-\u0020\u007f\\]/u.test(raw))
    throw Error("Некорректная ссылка");
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    throw Error("Некорректная ссылка");
  }
  if (url.username || url.password || url.port)
    throw Error("Ссылка содержит данные входа или нестандартный порт");
  if (
    url.protocol === "tg:" &&
    ["resolve", "privatepost", "user"].includes(url.hostname)
  )
    return url;
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw Error("Нужна веб-ссылка HTTP или HTTPS");
  if (base?.protocol === "https:" && url.protocol === "http:")
    throw Error("Переход с HTTPS на HTTP заблокирован");
  if (url.hostname.endsWith("."))
    url.hostname = url.hostname.replace(/\.$/, "");
  const host = hostName(url);
  if (
    !isIP(host) &&
    (!host.includes(".") ||
      host.length > 253 ||
      host
        .split(".")
        .some(
          (part) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part),
        ) ||
      /\.(?:localhost|localdomain|local|internal|intranet|private|lan|home|corp|test|example|invalid|onion|alt|arpa)$/i.test(
        host,
      ))
  ) {
    throw Error("Ссылка должна вести на публичный веб-адрес");
  }
  return url;
}

/** Canonical display URL for the owner approval. Performs no DNS or HTTP request. */
export function normalizeMaterialLink(raw: string): string {
  const url = parseLink(raw);
  const host = hostName(url);
  if (isIP(host) && !publicAddress(host, localNetworks()))
    throw Error("Ссылка должна вести на публичный веб-адрес");
  return url.href;
}

function hostName(url: URL) {
  return url.hostname.replace(/^\[|\]$/g, "");
}

function sharedConnector(url: URL): PublicLinkResult | undefined {
  if (
    url.protocol === "tg:" ||
    /^(?:(?:[\w-]+\.)?t\.me|telegram\.(?:me|dog)|web\.telegram\.org)$/.test(
      url.hostname,
    )
  ) {
    return {
      kind: "connector",
      connector: "telegram",
      sourceUrl: url.href,
      reason: "Открой ресурс через общее подключение Telegram.",
    };
  }
  if (
    [
      "drive.google.com",
      "docs.google.com",
      "drive.usercontent.google.com",
      "sheets.google.com",
      "slides.google.com",
    ].includes(url.hostname)
  ) {
    return {
      kind: "connector",
      connector: "google-drive",
      sourceUrl: url.href,
      reason: "Открой документ через общее подключение Google Drive.",
    };
  }
}

type ResponseBody = Readable & {
  statusCode?: number;
  headers: http.IncomingHttpHeaders;
};
type LinkTransport = {
  resolve(host: string, signal: AbortSignal): Promise<string[]>;
  open(protocol: string, options: https.RequestOptions): Promise<ResponseBody>;
};

const transport: LinkTransport = {
  async resolve(host, signal) {
    signal.throwIfAborted();
    const resolver = new Resolver({ timeout: 1800, tries: 1 });
    const cancel = () => resolver.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    function noData(error: NodeJS.ErrnoException): string[] {
      if (error.code === "ENODATA") return [];
      throw error;
    }
    try {
      const records = await Promise.all([
        resolver.resolve4(host + ".").catch(noData),
        resolver.resolve6(host + ".").catch(noData),
      ]);
      return records.flat();
    } catch {
      throw Error("Не удалось проверить DNS публичного адреса");
    } finally {
      signal.removeEventListener("abort", cancel);
      resolver.cancel();
    }
  },
  open(protocol, options) {
    return new Promise((resolve, reject) => {
      const request = (protocol === "https:" ? https : http).request(
        options,
        resolve,
      );
      request.on("error", () =>
        reject(Error("Не удалось получить ответ по ссылке")),
      );
      request.end();
    });
  },
};

const skipTags = new Set([
  "head",
  "script",
  "style",
  "template",
  "noscript",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "canvas",
  "audio",
  "video",
]);
const lineTags = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "td",
  "th",
  "tr",
  "ul",
]);
function htmlText(source: string) {
  const text: string[] = [];
  const hidden: boolean[] = [];
  let tags = 0;
  new Parser(
    {
      onopentag(name, attrs) {
        if (++tags > 24000 || hidden.length > 256)
          throw Error("Слишком сложная структура страницы");
        const skip =
          hidden.at(-1) ||
          skipTags.has(name) ||
          Object.hasOwn(attrs, "hidden") ||
          attrs["aria-hidden"]?.trim().toLowerCase() === "true" ||
          /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(?:!\s*important\s*)?(?:;|$)/i.test(
            attrs.style || "",
          );
        hidden.push(skip);
        if (!skip && lineTags.has(name)) text.push("\n");
      },
      ontext(value) {
        if (!hidden.at(-1)) text.push(value);
      },
      onclosetag(name) {
        if (!hidden.pop() && lineTags.has(name)) text.push("\n");
      },
    },
    { decodeEntities: true },
  ).end(source);
  return text
    .join("")
    .replace(/[^\S\n]+/gu, " ")
    .replace(/ *\n[\n ]*/g, "\n")
    .trim();
}

function fileName(url: URL, disposition: string | undefined) {
  let name: string;
  try {
    const encoded = /(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;\s]+)/i.exec(
      disposition || "",
    )?.[1];
    const plain = /(?:^|;)\s*filename\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(
      disposition || "",
    );
    name = encoded
      ? decodeURIComponent(encoded)
      : plain?.[1] ||
        plain?.[2] ||
        decodeURIComponent(url.pathname.split("/").pop() || "");
    name = name.split(/[\\/]/).pop() || "";
  } catch {
    name = "";
  }
  return (
    name
      .replace(/[^\p{L}\p{N} ._()-]/gu, "_")
      .replace(/^[. ]+|[. ]+$/g, "")
      .slice(-160) || "document"
  );
}

function sniffDocument(bytes: Buffer, name: string) {
  const prefix = bytes.subarray(0, 12).toString("latin1");
  if (prefix.startsWith("%PDF-")) return "application/pdf";
  if (prefix.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (prefix.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (prefix.startsWith("PK\x03\x04")) {
    for (const [type, ext] of documentTypes) {
      if (
        type.startsWith("application/vnd.openxmlformats-") &&
        name.toLowerCase().endsWith("." + ext)
      )
        return type;
    }
  }
  return "";
}

async function readBody(response: ResponseBody, limit: number) {
  const declared = response.headers["content-length"];
  if (
    declared !== undefined &&
    (!/^\d+$/.test(declared) || Number(declared) > limit)
  )
    throw Error("Размер ответа превышает лимит чтения");
  if (
    response.headers["content-encoding"] &&
    response.headers["content-encoding"].toLowerCase() !== "identity"
  )
    throw Error("Сервер прислал сжатый ответ, запроси исходный файл");
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    const bytes: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) throw Error("Размер ответа превышает лимит чтения");
    parts.push(bytes);
  }
  return Buffer.concat(parts, size);
}

function textResult(
  bytes: Buffer,
  header: string,
  mediaType: string,
  url: URL,
): PublicLinkResult {
  const charset =
    /(?:^|;)\s*charset\s*=\s*["']?([^;"'\s]+)/i.exec(header)?.[1] || "utf-8";
  let source: string;
  try {
    source = new TextDecoder(charset).decode(bytes);
  } catch {
    throw Error("Неизвестная кодировка текста");
  }
  if (source.includes("\0"))
    throw Error("Вместо текста по ссылке пришли двоичные данные");
  const kind =
    mediaType === "text/html" || mediaType === "application/xhtml+xml"
      ? "html"
      : "text";
  const text = (kind === "html" ? htmlText(source) : source.trim()).replace(
    /[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,
    "",
  );
  return {
    kind,
    mediaType,
    sourceUrl: url.href,
    text: text.slice(0, maxText),
    truncated: text.length > maxText,
  };
}

export function createPublicLinkReader(io: LinkTransport) {
  return async (
    raw: string,
    options: { sameOriginRedirectsOnly?: boolean } = {},
  ): Promise<PublicLinkResult> => {
    const signal = AbortSignal.timeout(timeoutMs);
    let url = parseLink(raw);
    const local = localNetworks();
    for (let hop = 0; hop <= 3; hop++) {
      const shared = sharedConnector(url);
      if (shared) return shared;
      url.hash = "";
      const host = hostName(url);
      const addresses = isIP(host) ? [host] : await io.resolve(host, signal);
      signal.throwIfAborted();
      if (
        !addresses.length ||
        addresses.length > 64 ||
        !addresses.every((ip) => publicAddress(ip, local))
      )
        throw Error("У ссылки нет проверенного публичного адреса");
      // Dial the vetted IP directly. Host and TLS SNI retain the source hostname.
      const response = await io.open(url.protocol, {
        hostname: addresses[0],
        port: url.protocol === "https:" ? 443 : 80,
        servername: isIP(host) ? "" : host,
        rejectUnauthorized: true,
        method: "GET",
        path: url.pathname + url.search,
        headers: {
          Host: url.host,
          Accept: "*/*",
          "Accept-Encoding": "identity",
        },
        agent: false,
        maxHeaderSize: 16384,
        signal,
      });
      try {
        const status = response.statusCode || 0;
        if (redirectCodes.has(status)) {
          if (!response.headers.location || hop === 3)
            throw Error("Недопустимая цепочка переходов");
          const next = parseLink(response.headers.location, url);
          if (options.sameOriginRedirectsOnly && next.origin !== url.origin)
            throw Error(
              "Ссылка перенаправляет на другой источник вне разрешения владельца",
            );
          url = next;
          continue;
        }
        if (status !== 200) throw Error("Источник вернул HTTP " + status);
        const header = response.headers["content-type"] || "";
        const mediaType = header.split(";")[0].trim().toLowerCase();
        if (
          mediaType === "text/html" ||
          mediaType === "application/xhtml+xml" ||
          plainTypes.has(mediaType)
        ) {
          return textResult(
            await readBody(response, textBytes),
            header,
            mediaType,
            url,
          );
        }
        const genericType =
          !mediaType || mediaType === "application/octet-stream";
        if (!genericType && !documentTypes.has(mediaType))
          throw Error("Неподдерживаемый тип документа по ссылке");
        const bytes = await readBody(response, documentBytes);
        const name = fileName(url, response.headers["content-disposition"]);
        const documentType = genericType
          ? sniffDocument(bytes, name)
          : mediaType;
        const extension = documentTypes.get(documentType);
        if (!extension) throw Error("Неподдерживаемый тип документа по ссылке");
        return {
          kind: "document",
          sourceUrl: url.href,
          mediaType: documentType,
          name: name.toLowerCase().endsWith("." + extension)
            ? name
            : name + "." + extension,
          bytes,
        };
      } finally {
        response.destroy();
      }
    }
    throw Error("Слишком много переходов");
  };
}

// Called only for a link selected from the message; never crawls the page or loads its assets.
export const inspectPublicLink = createPublicLinkReader(transport);
