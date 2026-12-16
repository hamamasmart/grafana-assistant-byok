import type { Step } from '../../assistant/agent';
import { group } from './Messages';

const tool = (id: string): Step => ({ kind: 'tool', id, name: 'query_prometheus', args: '{}', status: 'done' });
const thought = (text: string): Step => ({ kind: 'thinking', text, durationMs: 1000 });

describe('group', () => {
  it('puts thinking and tool calls between texts in one activity block', () => {
    const blocks = group(
      [thought('plan'), tool('a'), thought('next'), tool('b'), thought('answer it'), { kind: 'text', text: 'Done.' }],
      false
    );
    expect(blocks.map((b) => b.kind)).toEqual(['activity', 'thinking', 'text']);
    const activity = blocks[0] as Extract<(typeof blocks)[number], { kind: 'activity' }>;
    expect(activity.items.map((i) => (i.kind === 'tool' ? i.id : i.text))).toEqual(['plan', 'a', 'next', 'b']);
  });

  it('keeps thinking before a plain answer on its own line, and marks live thinking', () => {
    expect(group([thought('hm'), { kind: 'text', text: 'Hi' }], false).map((b) => b.kind)).toEqual([
      'thinking',
      'text',
    ]);
    const live = group([tool('a'), thought('still')], true);
    expect(live[0]).toMatchObject({ kind: 'activity', items: [{ id: 'a' }, { kind: 'thinking', live: true }] });
  });
});
