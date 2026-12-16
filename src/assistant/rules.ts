// Rules: short instructions the assistant always follows. Organization rules
// are set by admins (plugin jsonData.orgRules, added by the backend); personal
// rules are per user (Grafana user storage). Each rule can be turned off
// without deleting it.

export interface Rule {
  id: string;
  text: string;
  enabled: boolean;
}

export function newRuleId(): string {
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Reads rules from storage. Earlier versions stored one text block, one rule
 * per line; that becomes one rule per non-empty line.
 */
export function parseRules(raw: unknown): Rule[] {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        return parseRules(JSON.parse(trimmed));
      } catch {
        // Not JSON: treat as text.
      }
    }
    return trimmed
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((text, i) => ({ id: `legacy-${i}`, text, enabled: true }));
  }
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter((r): r is Partial<Rule> => typeof r === 'object' && r !== null)
    .map((r, i) => ({
      id: typeof r.id === 'string' && r.id ? r.id : `rule-${i}`,
      text: typeof r.text === 'string' ? r.text : '',
      enabled: r.enabled !== false,
    }));
}

/** Drops empty rules and trims text (before saving). */
export function cleanRules(rules: Rule[]): Rule[] {
  return rules.map((r) => ({ ...r, text: r.text.trim() })).filter((r) => r.text);
}

/** Enabled rules as a Markdown list for the prompt, or '' if none. */
export function rulesForPrompt(rules: Rule[]): string {
  return rules
    .filter((r) => r.enabled && r.text.trim())
    .map((r) => `- ${r.text.trim().replace(/\n+/g, ' ')}`)
    .join('\n');
}

export function sameRules(a: Rule[], b: Rule[]): boolean {
  return JSON.stringify(cleanRules(a)) === JSON.stringify(cleanRules(b));
}
