const normalize = value => value.replace(/\s+/gu, " ").trim();
const variable = /\{(\d+)\}/gu;
const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

function compileTemplate(source, target) {
  const parts = Array.from(source.matchAll(variable));
  const literalSize = source.replace(variable, "").trim().length;
  if (!parts.length || parts.length > 4 || literalSize < 4) return null;
  const slots = [];
  const regex = [];
  let start = 0;
  for (const part of parts) {
    const literal = source.slice(start, part.index);
    if (slots.length && !literal.trim() && literal !== " ") return null;
    regex.push(escapeRegex(literal), "(.{1,384}?)");
    slots.push(part[1]);
    start = part.index + part[0].length;
  }
  regex.push(escapeRegex(source.slice(start)));
  const targetSlots = new Set(Array.from(target.matchAll(variable), item => item[1]));
  if (slots.some(slot => !targetSlots.has(slot)) ||
      Array.from(targetSlots).some(slot => !slots.includes(slot))) return null;
  return {
    pattern: new RegExp("^" + regex.join("") + "$", "iu"), slots, target, literalSize,
    prefix: source.slice(0, parts[0].index).toLowerCase(),
    suffix: source.slice(start).toLowerCase()
  };
}

const durationUnits = { h: "ч", m: "мин", s: "с", ms: "мс" };
const counts = {
  file: ["файл", "файла", "файлов"], thread: ["диалог", "диалога", "диалогов"],
  project: ["проект", "проекта", "проектов"], plugin: ["плагин", "плагина", "плагинов"],
  result: ["результат", "результата", "результатов"], message: ["сообщение", "сообщения", "сообщений"],
  minute: ["минуту", "минуты", "минут"], hour: ["час", "часа", "часов"],
  day: ["день", "дня", "дней"], week: ["неделю", "недели", "недель"],
  month: ["месяц", "месяца", "месяцев"], year: ["год", "года", "лет"],
  second: ["секунду", "секунды", "секунд"]
};
const plural = new Intl.PluralRules("ru");
function countLabel(text) {
  const match = /^(\d+) (file|thread|project|plugin|result|message|minute|hour|day|week|month|year|second)s?( ago)?$/iu.exec(text);
  if (!match) return null;
  const [, number, rawUnit, ago] = match;
  const unit = rawUnit.toLowerCase();
  const form = plural.select(Number(number));
  const index = form === "one" ? 0 : form === "few" ? 1 : 2;
  let label = counts[unit][index];
  if (!ago && index === 0) label = { minute: "минута", week: "неделя", second: "секунда" }[unit] ?? label;
  return number + " " + label + (ago ? " назад" : "");
}
function duration(text) {
  return text.replace(/(\d+(?:[.,]\d+)?)\s*(ms|h|m|s)\b/giu,
    (_, count, unit) => count + " " + durationUnits[unit.toLowerCase()]);
}

export function makeTranslator(dictionary) {
  const exact = new Map();
  const indexed = new Map();
  const ambiguous = new Set();
  const folded = new Map();
  for (const [english, russian] of Object.entries(dictionary)) {
    const source = normalize(english);
    if (!source || !russian || typeof russian !== "string") continue;
    if (!/\{\d+\}/u.test(source)) {
      exact.set(source, russian);
      const key = source.toLowerCase();
      if (folded.has(key) && folded.get(key) !== russian) ambiguous.add(key);
      folded.set(key, russian);
      continue;
    }
    const template = compileTemplate(source, russian);
    if (!template) continue;
    const anchor = source.match(/^[\p{L}\p{N}_]+/u)?.[0].toLowerCase() || "";
    const list = indexed.get(anchor) || [];
    list.push(template);
    indexed.set(anchor, list);
  }
  for (const key of ambiguous) folded.delete(key);
  for (const list of indexed.values()) list.sort((a,b) => b.literalSize - a.literalSize);
  const cache = new Map();

  function lookup(text) {
    const key = text.toLowerCase();
    const direct = exact.get(text) ?? folded.get(key);
    if (direct) return direct;
    const count = countLabel(text);
    if (count) return count;
    const ellipsis = /(?:\.\.\.|…)$/u.exec(text);
    if (ellipsis) {
      const base = text.slice(0, -ellipsis[0].length);
      const match = exact.get(base) ?? exact.get(base + (ellipsis[0] === "…" ? "..." : "…"));
      if (match) return match.replace(/(?:\.\.\.|…)$/u, "") + "…";
    }
    const work = /^(Worked for|Working for|Thought for) ((?:\d+(?:[.,]\d+)?\s*(?:ms|h|m|s)\s*)+)$/iu.exec(text);
    if (work) {
      const label = { "worked for":"Время работы", "working for":"Работает", "thought for":"Время обдумывания" }[work[1].toLowerCase()];
      return label + " " + duration(work[2]);
    }
    const shortcut = /^(.*?)\s+(\([^()]*[⌘⌥⇧⌃][^()]*\)|\([^()]*(?:Ctrl|Cmd|Alt|Shift)\+[^()]+\))$/u.exec(text);
    if (shortcut) {
      const caption = exact.get(shortcut[1]) ?? folded.get(shortcut[1].toLowerCase());
      if (caption) return caption + " " + shortcut[2];
    }
    const anchor = key.match(/^[\p{L}\p{N}_]+/u)?.[0];
    const lists = anchor ? [indexed.get(anchor), indexed.get("")] : [indexed.get("")];
    for (const list of lists) {
      if (!list) continue;
      for (const template of list) {
        if (!key.startsWith(template.prefix) || !key.endsWith(template.suffix)) continue;
        const match = template.pattern.exec(text);
        if (!match) continue;
        const values = Object.create(null);
        let consistent = true;
        template.slots.forEach((slot,i) => {
          if (Object.hasOwn(values,slot) && values[slot] !== match[i+1]) consistent = false;
          values[slot] = match[i+1];
        });
        if (consistent) {
          // Only localize a parameter that the host generated from another UI label.
          // Other parameters may contain a project name, filesystem path or user text.
          const isUiLabel = /^(?:Sort: |Filter plugins by category: |New plugin options$)/iu.test(text) ||
            /(?: plugin details| options)$/iu.test(text);
          return template.target.replace(variable, (_,slot) =>
            isUiLabel ? (exact.get(values[slot]) ?? values[slot]) : values[slot]);
        }
      }
    }
    return null;
  }

  return function translate(raw) {
    if (typeof raw !== "string" || raw.length > 3500 || !/[A-Za-z]/u.test(raw)) return raw;
    const text = normalize(raw);
    let translated = cache.get(text);
    if (translated === undefined) {
      translated = lookup(text) ?? null;
      if (cache.size >= 2500) cache.clear();
      cache.set(text, translated);
    }
    if (translated === null || translated === text) return raw;
    return raw.match(/^\s*/u)[0] + translated + raw.match(/\s*$/u)[0];
  };
}
