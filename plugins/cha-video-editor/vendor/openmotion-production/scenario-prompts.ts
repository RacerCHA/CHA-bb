import { scenarioPromptLocales } from './scenario-prompt-locales.ts';
import { fillScenarioTemplate } from './scenario-template.ts';
type ScenarioDefinition = { briefFields: { id:string; label:string; options?:{id:string; label:string}[] }[] };
type ScenarioStepDefinition = {id:string;promptTemplate?:string};

type Brief = Record<string, string | string[]>;


function promptLocale(locale: string): string {
  const requested = locale.toLowerCase().replaceAll('_', '-');
  const language = requested.split('-')[0];
  const supported = Object.keys(scenarioPromptLocales);
  return supported.find(key => key.toLowerCase() === requested)
    ?? supported.find(key => key.toLowerCase().split('-')[0] === language)
    ?? 'en';
}

export function scenarioStepPrompt(
  scenario: ScenarioDefinition,
  step: ScenarioStepDefinition,
  brief: Brief,
  locale: string,
): string {
  if (!step.promptTemplate) return '';
  const language = promptLocale(locale);
  const { actions, terms } = scenarioPromptLocales[language];
  const instruction = actions[step.id];
  if (!instruction) return fillScenarioTemplate(step.promptTemplate, brief);

  const list = new Intl.ListFormat(language, { style: 'short', type: 'unit' });
  const separator = language === 'zh-CN' || language === 'ja' ? '：' : language === 'fr' ? '\u00a0: ' : ': ';
  const fieldIds = [...new Set(Array.from(step.promptTemplate.matchAll(/\{(\w+)\}/g), match => match[1]))];
  const lines = [instruction];
  for (const id of fieldIds) {
    const field = scenario.briefFields.find(item => item.id === id);
    const raw = brief[id];
    const values = (Array.isArray(raw) ? raw : [raw ?? '']).map(value => value.trim()).filter(Boolean);
    if (!field || !values.length) continue;
    const localized = values.map(value => {
      const option = field.options?.find(item => item.id === value);
      return option ? terms[option.label] ?? option.label : value;
    });
    lines.push(`${terms[field.label] ?? field.label}${separator}${list.format(localized)}`);
  }
  return lines.join('\n');
}

