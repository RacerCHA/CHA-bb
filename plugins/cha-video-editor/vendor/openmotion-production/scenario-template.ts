function formatBriefValue(raw: string | string[] | undefined): string {
  if (Array.isArray(raw)) {
    return raw.map(item => String(item).trim()).filter(Boolean).join(', ');
  }
  return typeof raw === 'string' ? raw.trim() : '';
}

export function fillScenarioTemplate(template: string, brief: Record<string, string | string[]>): string {
  const EMPTY = '\u0000';
  // Clean optional template-only prefixes and empty-placeholder separators before
  // substituting user brief values so user prose (e.g. "Learn to code." or trailing punctuation) is never altered.
  let prepared = template.replace(/\bcode\s+\{([a-zA-Z0-9_]+)\}/gi, (match, key: string) =>
    formatBriefValue(brief[key]) ? match : EMPTY,
  );
  prepared = prepared.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) =>
    formatBriefValue(brief[key]) ? match : EMPTY,
  );
  let prev = '';
  while (prev !== prepared) {
    prev = prepared;
    prepared = prepared
      .replace(/,\s*\u0000(?=\s*(?:[,;.]|$))/g, '')
      .replace(/:\s*\u0000\s*,\s*/g, ': ')
      .replace(/:\s*\u0000(?=\s*$)/g, '')
      .replace(/\u0000\s*,\s*/g, '')
      .replace(/\s*\u0000\s*/g, ' ');
  }
  prepared = prepared.replace(/\s{2,}/g, ' ').trim();
  return prepared.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key: string) => formatBriefValue(brief[key])).trim();
}

