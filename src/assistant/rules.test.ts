import { cleanRules, parseRules, rulesForPrompt, sameRules } from './rules';

describe('rules', () => {
  it('turns the old text format into one rule per line', () => {
    expect(parseRules('Use Celsius.\n\n  Answer briefly. \n')).toEqual([
      { id: 'legacy-0', text: 'Use Celsius.', enabled: true },
      { id: 'legacy-1', text: 'Answer briefly.', enabled: true },
    ]);
  });

  it('reads arrays and JSON strings, defaulting enabled to true', () => {
    const rules = [{ id: 'a', text: 'One', enabled: false }, { text: 'Two' }];
    expect(parseRules(rules)).toEqual([
      { id: 'a', text: 'One', enabled: false },
      { id: 'rule-1', text: 'Two', enabled: true },
    ]);
    expect(parseRules(JSON.stringify(rules))[0].enabled).toBe(false);
    expect(parseRules(undefined)).toEqual([]);
    expect(parseRules({})).toEqual([]);
  });

  it('puts only enabled, non-empty rules in the prompt', () => {
    const rules = parseRules([
      { id: 'a', text: 'Use Celsius.' },
      { id: 'b', text: 'Off rule', enabled: false },
      { id: 'c', text: '  ' },
    ]);
    expect(rulesForPrompt(rules)).toBe('- Use Celsius.');
    expect(cleanRules(rules).map((r) => r.id)).toEqual(['a', 'b']);
    expect(sameRules(rules, cleanRules(rules))).toBe(true);
  });
});
