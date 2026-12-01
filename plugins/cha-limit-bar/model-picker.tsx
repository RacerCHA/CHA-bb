import { createPortal } from "react-dom";

// The provider buttons, search, handoff and keyboard navigation belong to the BB composer.
// Scope the theme to its model chooser, including the mobile drawer.
const picker = '[role="dialog"][data-bb-plugin="bb--composer"]:has(button.border-b-2[title])';
const strip = 'div:has(> button.border-b-2[title])';
const theme = `
${picker} {
  --picker-fill: color-mix(in srgb, var(--primary) 10%, var(--background));
  --picker-edge: color-mix(in srgb, var(--primary) 42%, var(--border));
  font-family: var(--font-sans, system-ui);
  color: var(--foreground);
  background: var(--background);
}
${picker}[data-side] {
  width: min(416px, calc(100vw - 16px));
  min-width: 0;
  max-width: min(416px, var(--radix-popover-content-available-width));
  border-radius: 12px;
}
${picker} ${strip} {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  padding: 8px;
  align-items: stretch;
  background: color-mix(in srgb, var(--foreground) 3%, var(--background));
}
${picker} ${strip} > button {
  display: flex;
  justify-content: flex-start;
  gap: 6px;
  padding: 0 8px;
  width: auto;
  min-width: 0;
  height: 32px;
  font-size: 12px;
  font-weight: 500;
  border: 1px solid transparent;
  border-radius: 6px;
  color: var(--muted-foreground);
}
${picker} ${strip} > button::after {
  content: attr(title);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
${picker} ${strip} > button[title^="Google Antigravity"]::after { content: 'Antigravity'; }
${picker} ${strip} > button[title^="Pi"]::after { content: 'Pi · все'; }
${picker} ${strip} > button[title^="Codex"]::after { content: 'Codex'; }
${picker} ${strip} > button[title^="OpenRouter"]::after { content: 'OpenRouter'; }
${picker} ${strip} > button[title^="DeepSeek"]::after { content: 'DeepSeek'; }
${picker} ${strip} > button[title^="GigaChat"]::after { content: 'GigaChat'; }
${picker} ${strip} > button:hover { background: var(--accent); color: var(--foreground); }
${picker} ${strip} > button.border-foreground {
  color: var(--foreground);
  border-color: var(--picker-edge);
  background: var(--picker-fill);
}
${picker} ${strip} > button:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: -2px;
}
${picker} div:has(> div > input[role="combobox"]) { padding: 6px 8px; }
${picker} input[role="combobox"] {
  border-radius: 6px;
  background: color-mix(in srgb, var(--foreground) 4%, var(--background));
  height: 32px;
}
${picker} .overflow-y-auto:has(button) { padding-inline: 6px; scrollbar-width: thin; }
${picker} button:has(> span.truncate[title]) { min-height: 30px; border-radius: 6px; }
${picker} button:has(> span.truncate[title]):has(.opacity-100) {
  color: var(--foreground);
  background: var(--picker-fill);
}

${picker}:has(button.border-foreground:is([title^="OpenRouter"], [title^="DeepSeek"], [title^="GigaChat"]))
  button > span.truncate:is([title$=" · openrouter"], [title$=" · deepseek"], [title$=" · gigachat"]) > span:last-child { display: none; }
@media (pointer: coarse) {
  ${picker} ${strip} > button, ${picker} button:has(> span.truncate[title]) { min-height: 40px; }
}
@media (max-width: 350px) {
  ${picker} ${strip} { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
`;

// Register separately so hiding the balance bar does not hide the picker theme.
export function ModelPickerTheme() {
  return createPortal(<style>{theme}</style>, document.head);
}
