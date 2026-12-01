import { Api } from "teleproto";
import type { MessageRecord } from "./contract";

type Link = MessageRecord["links"][number];

function entityAddress(label: string) {
  const host = /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+(?=(?::\d+)?(?:[/?#]|$))/u;
  if (host.test(label) && URL.canParse("https://" + label))
    return "https://" + label;
  return label;
}

function trimPunctuation(token: string) {
  // Keep balanced parentheses in paths and brackets around IPv6 hosts.
  const openings: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const surplus: Record<string, number> = { ")": 0, "]": 0, "}": 0 };
  for (const c of token) {
    if (c in openings) surplus[openings[c]]--;
    if (c in surplus) surplus[c]++;
  }
  let end = token.length;
  while (end) {
    const last = token[end - 1];
    if (last in surplus && surplus[last] > 0) surplus[last]--;
    else if (!".,;:!?…".includes(last)) break;
    end--;
  }
  return token.slice(0, end);
}

export function messageLinks(
  text: string,
  entities: Api.TypeMessageEntity[],
  previewUrl?: string,
): Link[] {
  const entries: Array<{ start: number; link: Link }> = [];
  const reserved: Array<{ start: number; end: number }> = [];
  const targets = new Set<string>();
  function add(start: number, link: Link) {
    entries.push({ start, link });
    targets.add(URL.canParse(link.url) ? new URL(link.url).href : link.url);
  }
  for (const entity of entities) {
    if (
      !(
        entity instanceof Api.MessageEntityUrl ||
        entity instanceof Api.MessageEntityTextUrl ||
        entity instanceof Api.MessageEntityCode ||
        entity instanceof Api.MessageEntityPre
      )
    )
      continue;
    // Telegram entity offsets use UTF-16 code units, as do slice and match.index.
    const end = entity.offset + entity.length;
    if (entity.offset < 0 || entity.length < 1 || end > text.length) continue;
    reserved.push({ start: entity.offset, end });
    const label = text.slice(entity.offset, end);
    if (entity instanceof Api.MessageEntityTextUrl) {
      add(entity.offset, { kind: "text_url", url: entity.url, text: label });
    } else if (entity instanceof Api.MessageEntityUrl) {
      add(entity.offset, {
        kind: "url",
        url: entityAddress(label),
        text: label,
      });
    }
  }

  // The message reader limits text to 4,500 UTF-16 units. Also bound inferred addresses and link count.
  const explicit =
    /(?<![\p{L}\p{N}_+.-])https?:\/\/[^\s\p{Cc}\p{Cf}<>"'«»“”‘’`]+/giu;
  const bareHost =
    /(?<![\p{L}\p{N}_+./@-])(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+[^\s\p{Cc}\p{Cf}<>"'«»“”‘’`]*/giu;
  const preview =
    previewUrl && /^https?:\/\//iu.test(previewUrl) && URL.canParse(previewUrl)
      ? new URL(previewUrl)
      : undefined;
  for (const pattern of preview ? [explicit, bareHost] : [explicit]) {
    for (const match of text.matchAll(pattern)) {
      if (entries.length >= 100) break;
      const label = trimPunctuation(match[0]);
      const end = match.index + label.length;
      if (
        label.length > 2048 ||
        reserved.some((r) => r.start < end && match.index < r.end)
      )
        continue;
      const address =
        pattern === bareHost ? preview!.protocol + "//" + label : label;
      if (!URL.canParse(address)) continue;
      const href = new URL(address).href;
      if (pattern === bareHost && href !== preview?.href) continue;
      if (!targets.has(href))
        add(match.index, { kind: "url", url: address, text: label });
    }
  }
  return entries.sort((a, b) => a.start - b.start).map((entry) => entry.link);
}
