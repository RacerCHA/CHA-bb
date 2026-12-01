import { Lexer, type Token } from "marked";

export type ChatName = { id: string; name: string; username?: string };
type Names = Record<string, ChatName>;
type Ref = { address: string; url: string; label?: string };
export type ChatPart = string | Ref;
const username = /^[a-z][a-z0-9_]{3,31}$/i;
const digits = /^-?[1-9]\d{0,19}$/;
const hosts = new Set(["t.me", "telegram.me"]);
const reserved = new Set([
  "share",
  "joinchat",
  "addstickers",
  "addemoji",
  "login",
  "proxy",
  "socks",
  "addlist",
  "invoice",
  "boost",
  "giftcode",
  "contact",
  "confirmphone",
  "iv",
  "oauth",
  "addtheme",
  "addlanguage",
  "setlanguage",
  "bg",
  "m",
  "nft",
  "s",
  "c",
]);
export function telegramChat(id: string, name?: string, handle?: string) {
  const user = (handle || (id.startsWith("@") ? id.slice(1) : "")).replace(
    /^@/,
    "",
  );
  const url = username.test(user)
    ? "https://t.me/" + user
    : digits.test(id)
      ? "https://web.telegram.org/a/#" + id
      : "";
  const readable = name?.trim();
  return {
    name:
      readable && !digits.test(readable)
        ? readable
        : username.test(user)
          ? "@" + user
          : "Чат Telegram",
    url,
  };
}
export function messageUrl(peer: ChatName, post: number) {
  if (peer.id.startsWith("-100") && /^\d+$/.test(peer.id.slice(4)) && post > 0)
    return "https://t.me/c/" + peer.id.slice(4) + "/" + post;
  return telegramChat(peer.id, peer.name, peer.username).url;
}
export function telegramUrl(raw: string): Ref | undefined {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return;
  }
  if (u.username || u.password || u.port) return;
  if (
    u.protocol === "https:" &&
    u.hostname === "web.telegram.org" &&
    /^\/(a|k)\/?$/.test(u.pathname) &&
    digits.test(u.hash.slice(1))
  )
    return { address: u.hash.slice(1), url: u.href };
  if (u.protocol === "tg:") {
    if (u.hostname === "user" && digits.test(u.searchParams.get("id") || "")) {
      const id = u.searchParams.get("id")!;
      return { address: id, url: telegramChat(id).url };
    }
    if (
      u.hostname === "privatepost" &&
      /^\d+$/.test(u.searchParams.get("channel") || "") &&
      /^\d+$/.test(u.searchParams.get("post") || "")
    )
      return {
        address: "-100" + u.searchParams.get("channel"),
        url:
          "https://t.me/c/" +
          u.searchParams.get("channel") +
          "/" +
          u.searchParams.get("post"),
      };
    if (
      u.hostname === "resolve" &&
      username.test(u.searchParams.get("domain") || "")
    ) {
      const handle = u.searchParams.get("domain")!,
        post = u.searchParams.get("post");
      return {
        address: "@" + handle.toLowerCase(),
        url:
          "https://t.me/" +
          handle +
          (post && /^\d+$/.test(post) ? "/" + post : ""),
      };
    }
    return;
  }
  if (!["http:", "https:"].includes(u.protocol) || !hosts.has(u.hostname))
    return;
  const path = u.pathname.split("/").filter(Boolean);
  if (
    path[0] === "c" &&
    /^\d{1,16}$/.test(path[1] || "") &&
    path.slice(2).every((s) => /^\d+$/.test(s))
  ) {
    const address = "-100" + path[1];
    return {
      address,
      url: path.length > 2 ? u.href : telegramChat(address).url,
    };
  }
  if (
    !username.test(path[0] || "") ||
    reserved.has(path[0].toLowerCase()) ||
    path.slice(1).some((s) => !/^\d+$/.test(s))
  )
    return;
  if (path.length === 1) {
    u.search = "";
    u.hash = "";
  }
  return { address: "@" + path[0].toLowerCase(), url: u.href };
}

const references =
  /(?:https?:\/\/|tg:\/\/)[^\s<>"`\[\]()]+|(?:telegram|tg):(-?\d{1,20}):(\d+)|((?:\bchat(?:[_ -]?id)?|(?:чат(?:а|е|у)?|диалог(?:а|е|у)?|канал(?:а|е|у)?)(?:\s+(?:Telegram|ТГ))?|Telegram)(?:\s+ID)?\s*[:#№=·]?\s*)`?(-?\d{1,20}|@[a-z][a-z0-9_]{3,31})`?|(?<![\p{L}\p{N}./:-])(-100\d{7,14})(?!\d)|(?:чат(?:а|е|у)?|диалог(?:а|е|у)?|канал(?:а|е|у)?)(?:\s+(?:Telegram|ТГ))?\s+[«"“]([^»"”\n]{1,100})[»"”]/giu;

export function chatParts(text: string): ChatPart[] {
  const parts: ChatPart[] = [];
  let end = 0;
  for (const m of text.matchAll(references)) {
    let ref: Ref | undefined,
      match = m[0],
      start = m.index;
    if (m[1])
      ref = {
        address: m[1],
        url: messageUrl({ id: m[1], name: "" }, Number(m[2])),
      };
    else if (m[4] || m[5]) {
      const address = (m[4] || m[5]).toLowerCase();
      ref = { address, url: telegramChat(address).url };
    } else if (m[6]) {
      match = m[6];
      start += m[0].indexOf(match);
      ref = { address: "title:" + match.toLowerCase(), label: match, url: "" };
    } else {
      match = match.replace(/[.,;:!?»]+$/u, "");
      ref = telegramUrl(match);
    }
    if (!ref) continue;
    if (start > end) parts.push(text.slice(end, start));
    parts.push(ref);
    end = start + match.length;
  }
  if (end < text.length) parts.push(text.slice(end));
  return parts;
}

export function chatTarget(ref: Ref, names: Names) {
  const peer = names[ref.address];
  return (
    ref.url || (peer ? telegramChat(peer.id, peer.name, peer.username).url : "")
  );
}
export function chatLabel(ref: Ref, names: Names) {
  if (ref.address.startsWith("title:"))
    return names[ref.address]?.name || ref.label || "Чат Telegram";
  const peer = names[ref.address];
  const name = telegramChat(ref.address, peer?.name, peer?.username).name;
  const label = ref.label?.trim();
  if (
    !label ||
    label === name ||
    label === ref.address ||
    label === ref.url ||
    telegramUrl(label) ||
    /^(?:источник|сообщение|чат|telegram|перейти|ссылка|открыть в telegram)$/iu.test(
      label,
    ) ||
    chatParts(label).some((x) => typeof x !== "string") ||
    digits.test(label)
  )
    return name;
  return name === "Чат Telegram" ? label : label + " · " + name;
}
function escapeLabel(s: string) {
  return s
    .replace(/[\r\n\t]+/gu, " ")
    .replace(/[\\`*_{}\[\]<>!|&]/gu, (c) => "&#" + c.codePointAt(0) + ";");
}
function markdownLink(ref: Ref, names: Names) {
  const label = escapeLabel(chatLabel(ref, names)),
    url = chatTarget(ref, names);
  if (!url) return label;
  return (
    "[" + label + "](" + url.replace(/\(/g, "%28").replace(/\)/g, "%29") + ")"
  );
}

// Transform only Markdown text and destinations we recognize. Preserve code, external links,
// source message anchors, nested formatting, indentation and original report storage.
export function chatMarkdown(text: string, names: Names): string {
  const renderParts = (s: string) =>
    chatParts(s)
      .map((p) => (typeof p === "string" ? p : markdownLink(p, names)))
      .join("");
  const render = (t: Token): string => {
    if (t.type === "link") {
      const ref = telegramUrl(t.href);
      return ref ? markdownLink({ ...ref, label: t.text }, names) : t.raw;
    }
    if (["code", "codespan", "html", "image", "def"].includes(t.type))
      return t.raw;
    if (t.type === "table") {
      return replaceChildren(
        t.raw,
        [...t.header, ...t.rows.flat()].flatMap((cell) => cell.tokens),
      );
    }
    const nested =
      t.type === "list" ? t.items : "tokens" in t ? t.tokens : undefined;
    return nested?.length ? replaceChildren(t.raw, nested) : renderParts(t.raw);
  };
  function replaceChildren(raw: string, children: Token[]) {
    let cursor = 0,
      result = "";
    for (const child of children) {
      const where = raw.indexOf(child.raw, cursor);
      if (where < 0) continue;
      const taggedId =
        child.type === "codespan" &&
        digits.test(child.text) &&
        /(?:чат|диалог|Telegram|chat)(?:а|е|у|[_ -]?id)?[\s:·#№=]*$/iu.test(
          raw.slice(0, where),
        );
      const rendered = taggedId
        ? markdownLink(
            { address: child.text, url: telegramChat(child.text).url },
            names,
          )
        : render(child);
      result += raw.slice(cursor, where) + rendered;
      cursor = where + child.raw.length;
    }
    return result + raw.slice(cursor);
  }
  return replaceChildren(text, Lexer.lex(text));
}
export function chatKeys(text: string) {
  return [
    ...new Set(
      chatParts(text).flatMap((p) =>
        typeof p === "string" ? [] : [p.address],
      ),
    ),
  ];
}
export function notificationLinks(text: string, names: Names) {
  let message = "";
  const entities: {
    type: "text_link";
    offset: number;
    length: number;
    url: string;
  }[] = [];
  for (const p of chatParts(text)) {
    if (typeof p === "string") message += p;
    else {
      const label = chatLabel(p, names);
      const url = chatTarget(p, names);
      if (url)
        entities.push({
          type: "text_link",
          offset: message.length,
          length: label.length,
          url,
        });
      message += label;
    }
  }
  return { message, entities };
}
