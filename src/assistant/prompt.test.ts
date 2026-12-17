import { systemPrompt } from './prompt';

const base = { userName: 'Ann', userRole: 'Editor', now: new Date(0), timezone: 'UTC', mode: 'assistant' };
const weather = {
  id: 'plugin:qa:weather',
  localId: 'weather',
  title: 'Weather report',
  description: 'Reports the weather code.',
  content: 'Call qa.weatherCode with "TLV".',
};

describe('systemPrompt skills', () => {
  it('lists plugin skills by id without their instructions', () => {
    const p = systemPrompt({ ...base, availableSkills: [weather] });
    expect(p).toContain('- plugin:qa:weather: Weather report. Reports the weather code.');
    expect(p).not.toContain('qa.weatherCode');
  });

  it('includes an attached skill in full and does not list it again', () => {
    const p = systemPrompt({ ...base, skill: weather, availableSkills: [weather] });
    expect(p).toContain('Call qa.weatherCode with "TLV".');
    expect(p).not.toContain('## Skills from plugins');
  });
});
