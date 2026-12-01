import type { Connection } from "./server";

const brandColors: Record<string, number> = {
  codex: 165, "acp-google-antigravity": 265, pi: 30, "acp-cursor": 220, "acp-gemini": 308,
};

export function connectionColors(rows: Connection[]) {
  const used = new Set<number>();
  const colors = new Map<string, string>();
  for (const row of rows) {
    let hue = brandColors[row.providerId] ?? [...row.providerId].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 0);
    while (used.has(hue)) hue += 137.508;
    used.add(hue);
    colors.set(row.id, `hsl(${hue} 64% 55%)`);
  }
  return colors;
}

export function remaining(used: number) {
  return Math.max(0, Math.min(100, 100 - used));
}
export function severity(percent: number | null, threshold: number) {
  if (percent === null) return "unknown";
  if (percent < 5) return "critical";
  return percent <= threshold ? "warning" : "normal";
}
export function percentText(percent: number) {
  if (percent > 0 && percent < 1) return "<1%";
  return Math.floor(percent) + "%";
}
export function windowLabel(label: string) {
  return ({ "Five-hour limit": "5 часов", "Weekly limit": "Неделя", "Daily limit": "Сутки" })[label] ?? label;
}

const compact = new Intl.NumberFormat("ru-RU", { notation: "compact", maximumFractionDigits: 1 });
const dialogs = ["диалог", "диалога", "диалогов"];
export function dialogCount(value: number) {
  const form = new Intl.PluralRules("ru-RU").select(value);
  return value + " " + dialogs[form === "one" ? 0 : form === "few" ? 1 : 2];
}
export function fallback(row: Connection) {
  const h = row.history;
  if (h && h.tokens !== null) return { value: compact.format(h.tokens), label: "токенов учтено" };
  if (h?.context) return { value: (h.context.estimated ? "≈ " : "") + compact.format(h.context.used), label: "токенов в контексте" };
  const statuses: Record<string, string> = {
    not_installed: "Нужен CLI", unauthenticated: "Нужен вход", expired: "Войти снова", error: "Ошибка квоты",
  };
  const label = statuses[row.status] ?? (h ? (h.threads ? dialogCount(h.threads) : "Нет диалогов") : "История недоступна");
  return { value: "", label };
}
