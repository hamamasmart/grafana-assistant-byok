import type { ChatMessage } from './agent';
import {
  breakdown,
  calibrate,
  contextOptions,
  estimateTokens,
  fitMessages,
  formatTokens,
  messagesTokens,
  parseTokens,
  resetCalibration,
} from './budget';

const big = (n: number) => 'x'.repeat(n * 4);

describe('context budget', () => {
  beforeEach(() => resetCalibration());

  it('estimates ~4 characters per token, calibrated by provider counts', () => {
    expect(estimateTokens('abcdefgh')).toBe(2);
    calibrate(1000, 1500);
    expect(estimateTokens(big(100))).toBe(125);
    calibrate(1250, 1500);
    expect(estimateTokens(big(100))).toBe(138); // converging on the true ratio, 1.5
  });

  it('breaks the context down by what fills it', () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: `${big(10)}\n\n[Context]\n${big(50)}` },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'a', type: 'function', function: { name: 'query_sql', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'a', content: big(300) },
      { role: 'assistant', content: big(20) },
    ];
    const parts = Object.fromEntries(
      breakdown({
        instructions: big(800),
        orgRules: big(40),
        userRules: '',
        pageContext: [big(30)],
        tools: [{ x: big(200) }],
        messages,
      }).map((p) => [p.key, p.tokens])
    );
    expect(parts.instructions).toBe(800);
    expect(parts.orgRules).toBe(40);
    expect(parts.userRules).toBeUndefined();
    expect(parts.toolResults).toBe(300);
    expect(parts.pageContext).toBeGreaterThanOrEqual(80);
    expect(parts.tools).toBeGreaterThan(200);
  });

  it('fits a conversation: shortens old tool results, then drops old exchanges, keeps the current turn', () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: 'first' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'a', type: 'function', function: { name: 'q', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'a', content: big(5000) },
      { role: 'assistant', content: 'answer one' },
      { role: 'user', content: 'second ' + big(2000) },
      { role: 'assistant', content: 'answer two' },
      { role: 'user', content: 'current' },
      { role: 'tool', tool_call_id: 'b', content: big(1000) },
    ];
    expect(fitMessages(messages, 100000).messages).toEqual(messages);

    const shortened = fitMessages(messages, 4000);
    expect(shortened.shortened).toBe(1);
    expect(shortened.dropped).toBe(0);
    expect((shortened.messages[2] as { content: string }).content).toContain('shortened to fit');

    const dropped = fitMessages(messages, 1500);
    expect(dropped.dropped).toBeGreaterThan(0);
    expect(dropped.messages[0]).toMatchObject({ role: 'user', content: expect.stringContaining('left out') });
    expect(dropped.messages.slice(-2)).toEqual(messages.slice(-2));
    expect(messagesTokens(dropped.messages)).toBeLessThanOrEqual(1500);
  });

  it('formats, parses and lists context sizes', () => {
    expect(formatTokens(128000)).toBe('128k');
    expect(formatTokens(1_000_000)).toBe('1M');
    expect(formatTokens(1500)).toBe('1.5k');
    expect(parseTokens('128k')).toBe(128000);
    expect(parseTokens('1M')).toBe(1_000_000);
    expect(parseTokens('163,840')).toBe(163840);
    expect(parseTokens('abc')).toBeNaN();
    expect(contextOptions(163840)).toEqual([8000, 16000, 32000, 64000, 128000, 163840]);
    expect(contextOptions(1_048_576)).toEqual([8000, 16000, 32000, 64000, 128000, 256000, 512000, 1_048_576]);
    expect(contextOptions(1_048_576, 100_000)).toEqual([
      8000, 16000, 32000, 64000, 100_000, 128000, 256000, 512000, 1_048_576,
    ]);
    expect(contextOptions(128000)).toEqual([8000, 16000, 32000, 64000, 128000]);
  });
});
