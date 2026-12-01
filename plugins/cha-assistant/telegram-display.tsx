import { Fragment } from "react";
import {
  Markdown,
  experimental_useRpcQuery as query,
} from "@get-bb/plugin-sdk/app";
import { contract } from "./contract";
import {
  type ChatName,
  chatKeys,
  chatLabel,
  chatMarkdown,
  chatParts,
  chatTarget,
  telegramChat,
  telegramUrl,
} from "./telegram-links";

function useNames(addresses: string[]) {
  const result = query({
    contract,
    method: "chatDirectory",
    input: { addresses: addresses.slice(0, 150) },
    enabled: !!addresses.length,
  });
  return result.data ?? {};
}
export function TelegramChat({
  id,
  name,
  username,
}: {
  id: string;
  name?: string;
  username?: string;
}) {
  const known = !!name && name !== "Чат Telegram" && !/^-?\d+$/.test(name);
  const names = useNames(known ? [] : [id]);
  const peer = names[id];
  const link = telegramChat(id, peer?.name || name, peer?.username || username);
  return link.url ? (
    <a href={link.url} target="_blank" rel="noreferrer">
      {link.name}
    </a>
  ) : (
    <>{link.name}</>
  );
}
export function TelegramSource({ url, label }: { url: string; label: string }) {
  const ref = telegramUrl(url);
  const names = useNames(ref ? [ref.address] : []);
  if (!/^(?:https?|tg):\/\//i.test(url)) return <>{label}</>;
  return (
    <a href={ref?.url ?? url} target="_blank" rel="noreferrer">
      {ref ? chatLabel({ ...ref, label }, names) : label || "Источник"} ↗
    </a>
  );
}
export function TelegramText({ text }: { text: string }) {
  const keys = chatKeys(text);
  return keys.length ? <NamedText text={text} addresses={keys} /> : <>{text}</>;
}
function NamedText({ text, addresses }: { text: string; addresses: string[] }) {
  const names = useNames(addresses);
  return (
    <>
      {chatParts(text).map((p, i) =>
        typeof p === "string" ? (
          <Fragment key={i}>{p}</Fragment>
        ) : !chatTarget(p, names) ? (
          <Fragment key={i}>{chatLabel(p, names)}</Fragment>
        ) : (
          <a
            key={i}
            href={chatTarget(p, names)}
            target="_blank"
            rel="noreferrer"
          >
            {chatLabel(p, names)}
          </a>
        ),
      )}
    </>
  );
}
export function TelegramMarkdown({ content }: { content: string }) {
  const keys = chatKeys(content);
  return keys.length ? (
    <NamedMarkdown content={content} addresses={keys} />
  ) : (
    <Markdown content={content} />
  );
}
function NamedMarkdown({
  content,
  addresses,
}: {
  content: string;
  addresses: string[];
}) {
  const names: Record<string, ChatName> = useNames(addresses);
  return <Markdown content={chatMarkdown(content, names)} />;
}
