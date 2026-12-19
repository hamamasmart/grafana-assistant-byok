import { systemPrompt, type PromptContext } from '../assistant/prompt';
import { findSkill, readManifests, starterFits } from './extensions';

const skill = (id: string) => ({ id, title: `T ${id}`, description: 'd', content: 'c' });

describe('readManifests', () => {
  it('namespaces mode and skill ids by plugin and applies the SDK limits', () => {
    const out = readManifests([
      {
        pluginId: 'acme-app',
        manifest: {
          schemaVersion: 1,
          starters: [{ message: 'a' }, { message: 'b' }, { message: 'c' }, { message: 'd' }, { message: '' }],
          skills: [skill('s1'), skill('s1'), skill('s2'), skill('s3'), skill('s4'), skill('s5'), skill('s6')],
          promptContributions: [{ modeId: 'slo', label: 'SLOs', description: 'x', whenToUse: 'y' }],
        },
      },
    ]);
    expect(out.starters.map((s) => s.message)).toEqual(['a', 'b', 'c']);
    expect(out.starters[0].pluginId).toBe('acme-app');
    expect(out.skills.map((s) => s.id)).toEqual([
      'plugin:acme-app:s1',
      'plugin:acme-app:s2',
      'plugin:acme-app:s3',
      'plugin:acme-app:s4',
      'plugin:acme-app:s5',
    ]);
    expect(out.modes[0].modeId).toBe('acme-app:slo');
  });
});

describe('findSkill', () => {
  const { skills } = readManifests([{ pluginId: 'acme-app', manifest: { skills: [skill('triage')] } }]);
  it('finds a skill by handle, local id (with or without /) or title', () => {
    expect(findSkill(skills, 'plugin:acme-app:triage')?.localId).toBe('triage');
    expect(findSkill(skills, '/triage')?.localId).toBe('triage');
    expect(findSkill(skills, 'T triage')?.localId).toBe('triage');
    expect(findSkill(skills, 'other')).toBeUndefined();
  });
});

describe('starterFits', () => {
  it('offers starters without contexts only on the plugin’s own pages', () => {
    expect(starterFits({ message: 'm', pluginId: 'acme-app' }, '/a/acme-app/home')).toBe(true);
    expect(starterFits({ message: 'm', pluginId: 'acme-app' }, '/d/abc')).toBe(false);
  });
  it('matches route contexts, including :params and sub-paths', () => {
    const s = { message: 'm', contexts: ['/d', '/alerting/grafana/:uid/view', '/'] };
    expect(starterFits(s, '/d/abc/slug')).toBe(true);
    expect(starterFits(s, '/alerting/grafana/x1/view')).toBe(true);
    expect(starterFits(s, '/')).toBe(true);
    expect(starterFits(s, '/explore')).toBe(false);
    expect(starterFits({ message: 'm', contexts: [] }, '/')).toBe(false);
  });
});

describe('plugin modes in the system prompt', () => {
  const base: PromptContext = {
    userName: 'Alice',
    userRole: 'Editor',
    now: new Date('2026-01-01T00:00:00Z'),
    timezone: 'UTC',
    mode: 'acme-app:slo',
  } as PromptContext;
  const mode = (compose: 'prepend' | 'append' | 'replace') => ({
    modeId: 'acme-app:slo',
    label: 'SLOs',
    description: 'SLO work.',
    whenToUse: 'SLOs',
    compose,
    prompt: 'PLUGIN BODY',
  });
  it('appends, prepends or replaces the base guidance, always keeping the identity', () => {
    const appended = systemPrompt({ ...base, contributedModes: [mode('append')] });
    expect(appended.indexOf('## Language')).toBeLessThan(appended.indexOf('PLUGIN BODY'));
    const prepended = systemPrompt({ ...base, contributedModes: [mode('prepend')] });
    expect(prepended.indexOf('PLUGIN BODY')).toBeLessThan(prepended.indexOf('## Language'));
    const replaced = systemPrompt({ ...base, contributedModes: [mode('replace')] });
    expect(replaced).toContain('You are the Grafana Assistant');
    expect(replaced).toContain('Current mode: acme-app:slo. SLO work.');
    expect(replaced).toContain('PLUGIN BODY');
    expect(replaced).not.toContain('## Language');
  });
});
