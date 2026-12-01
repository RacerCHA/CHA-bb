import type { BbPluginApi } from "@get-bb/plugin-sdk";

import { callToken } from "./marked-handoff";
export const handoffRules =
  "Личные поручения по переписке, документам, календарю, обещаниям, семье и финансам передавай через assistant_delegate по смыслу, даже без упоминания. Выбранное владельцем @Ассистент (или прямое обращение @ассистент, @assistant) явно направляет поручение ассистенту. Упоминания в цитатах, файлах и обсуждение разработки плагина сами по себе не поручения. Передай конкретный вопрос, нужный контекст и точные ссылки на источники или файлы. Для продолжения уже переданного дела используй его jobId; для вопроса о результате используй operation=status. Верни previewDirective инструмента отдельной строкой без изменений. Карточка обновится в этом разговоре.";
export function registerAssistantMention(bb: BbPluginApi) {
  const item = {
    id: "personal",
    title: "Ассистент",
    subtitle: "Личные поручения · Telegram, документы, календарь",
    icon: "CalendarCheck",
  };
  bb.ui.registerMentionProvider({
    id: "assistant",
    label: "Личный ассистент",
    search({ query }) {
      const q = query.trim().toLocaleLowerCase("ru").replace(/^@/, "");
      return !q ||
        ["ассистент", "личный ассистент", "assistant", "секретарь"].some((s) =>
          s.startsWith(q),
        )
        ? [item]
        : [];
    },
    resolve(id) {
      if (id !== item.id && !callToken.test(id))
        throw Error("Неизвестное упоминание ассистента");
      return {
        context:
          "Пользователь выбрал личного ассистента BB для текущего сообщения. В его проекте выполни поручение прямо здесь. В другом проекте используй assistant_delegate и покажи полученную карточку в этом разговоре. Упоминание само по себе не разрешает отправить сообщение внешнему получателю." +
          (callToken.test(id)
            ? " Для этого нажатия вызови assistant_delegate с key=" +
              id +
              " и содержательным контекстом поручения. Если в сообщении только метка без задачи и вложений, спроси, что поручить."
            : ""),
      };
    },
  });
}
