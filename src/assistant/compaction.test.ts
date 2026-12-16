import type { ChatMessage } from './agent';
import { compactionCut, modelHistory, transcript } from './compaction';

const big = (n: number) => 'x'.repeat(n * 4);
const convo: ChatMessage[] = [
  { role: 'user', content: 'one' },
  { role: 'assistant', content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'query_sql', arguments: '{"query":"select 1"}' } }] },
  { role: 'tool', tool_call_id: 'a', content: big(3000) },
  { role: 'assistant', content: 'answer one' },
  { role: 'user', content: 'two ' + big(1000) },
  { role: 'assistant', content: 'answer two' },
  { role: 'user', content: 'three' },
  { role: 'assistant', content: 'answer three' },
];

describe('compaction', () => {
  it('cuts at the oldest exchange that fits, keeping at least the last one', () => {
    expect(compactionCut(convo, 0, 100000)).toBe(4);
    expect(compactionCut(convo, 0, 2000)).toBe(4);
    expect(compactionCut(convo, 0, 100)).toBe(6);
    expect(compactionCut(convo, 6, 100)).toBe(6);
  });

  it('gives the model the summary and the messages after it', () => {
    const h = modelHistory(convo, { summary: '- asked one', upTo: 4, at: 1, tokensBefore: 3000 });
    expect(h[0]).toMatchObject({ role: 'user', content: expect.stringContaining('- asked one') });
    expect(h.slice(1)).toEqual(convo.slice(4));
    expect(modelHistory(convo)).toBe(convo);
  });

  it('turns messages into a transcript with shortened tool results', () => {
    const t = transcript(convo.slice(0, 4));
    expect(t).toContain('USER: one');
    expect(t).toContain('[tool call query_sql {"query":"select 1"}]');
    expect(t).toContain('…[shortened]');
    expect(t.length).toBeLessThan(2000);
  });
});
