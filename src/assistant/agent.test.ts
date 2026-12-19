import { AgentDeps, ChatMessage, MAX_TOOL_ROUNDS, STOPPED_NOTE, Step, StoppedError, runAgent, truncate } from './agent';
import { AssistantTurn } from './stream';

const text = (content: string, reasoning = ''): AssistantTurn => ({ content, reasoning, toolCalls: [] });
const call = (id: string, name: string, args = '{}'): AssistantTurn => ({
  content: '',
  reasoning: '',
  toolCalls: [{ id, type: 'function', function: { name, arguments: args } }],
});

function deps(
  turns: AssistantTurn[],
  callTool: AgentDeps['callTool'] = async (name) => ({ text: `result of ${name}`, isError: false })
) {
  const seen: ChatMessage[][] = [];
  const d: AgentDeps = {
    complete: async (messages, onUpdate) => {
      seen.push(messages);
      const turn = turns.shift() ?? text('done');
      onUpdate(turn);
      return turn;
    },
    callTool,
  };
  return { d, seen };
}

const user: ChatMessage[] = [{ role: 'user', content: 'How many sensors?' }];

describe('runAgent', () => {
  it('runs tools and feeds the results back until the model answers', async () => {
    const callTool = jest.fn(async () => ({ text: '[{"count":10}]', isError: false }));
    const { d, seen } = deps(
      [call('c1', 'query_sql', '{"query":"select count(*) from sensors"}'), text('There are **10** sensors.')],
      callTool
    );
    let steps: Step[] = [];
    const { added } = await runAgent(user, d, (s) => (steps = s), new AbortController().signal);

    expect(callTool).toHaveBeenCalledWith(
      'query_sql',
      { query: 'select count(*) from sensors' },
      expect.any(AbortSignal)
    );
    expect(added).toEqual([
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'query_sql', arguments: '{"query":"select count(*) from sensors"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: '[{"count":10}]' },
      { role: 'assistant', content: 'There are **10** sensors.' },
    ]);
    expect(seen[1]).toEqual([...user, added[0], added[1]]);
    expect(steps).toEqual([
      {
        kind: 'tool',
        id: 'c1',
        name: 'query_sql',
        args: '{"query":"select count(*) from sensors"}',
        status: 'done',
        result: '[{"count":10}]',
      },
      { kind: 'text', text: 'There are **10** sensors.' },
    ]);
  });

  it('reports tool errors to the model and keeps going', async () => {
    const callTool = jest
      .fn()
      .mockResolvedValueOnce({
        text: "You don't have the Grafana permissions this tool needs: datasources:create.",
        isError: true,
      })
      .mockRejectedValueOnce(new Error('network down'));
    const { d } = deps(
      [call('c1', 'create_datasource'), call('c2', 'list_datasources'), text('I could not do that.')],
      callTool
    );
    let steps: Step[] = [];
    const { added } = await runAgent(user, d, (s) => (steps = s), new AbortController().signal);

    expect(added[1]).toEqual({
      role: 'tool',
      tool_call_id: 'c1',
      content: "ERROR: You don't have the Grafana permissions this tool needs: datasources:create.",
    });
    expect(added[3]).toEqual({ role: 'tool', tool_call_id: 'c2', content: 'ERROR: Tool call failed: network down' });
    expect(steps.filter((s) => s.kind === 'tool').map((s) => (s as { status: string }).status)).toEqual([
      'error',
      'error',
    ]);
  });

  it('at the round limit, answers once more without tools and can be continued', async () => {
    const turns = [
      ...Array.from({ length: MAX_TOOL_ROUNDS }, (_, i) => call(`c${i}`, 'search_dashboards', `{"query":"q${i}"}`)),
      { ...call('late', 'search_dashboards'), content: 'Done: panels A and B. Left: panel C.' },
    ];
    const callTool = jest.fn(async () => ({ text: '[]', isError: false }));
    const opts: Array<{ noTools?: boolean } | undefined> = [];
    const d: AgentDeps = {
      complete: async (_messages, onUpdate, _signal, o) => {
        opts.push(o);
        const turn = turns.shift()!;
        onUpdate(turn);
        return turn;
      },
      callTool,
    };
    const result = await runAgent(user, d, () => {}, new AbortController().signal);

    expect(callTool).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS);
    expect(opts[opts.length - 1]).toEqual({ noTools: true });
    expect(result.limitReached).toBe(true);
    expect(result.added[result.added.length - 1]).toEqual({
      role: 'assistant',
      content: 'Done: panels A and B. Left: panel C.',
    });
    // Every tool call in the history has its result (valid for the next request).
    const callIds = result.added.flatMap((m) => (m.role === 'assistant' ? (m.tool_calls ?? []).map((c) => c.id) : []));
    const resultIds = result.added.flatMap((m) => (m.role === 'tool' ? [m.tool_call_id] : []));
    expect(resultIds).toEqual(callIds);
  });

  it('tells the model to stop repeating the same call', async () => {
    const same = () => call(`c${Math.random()}`, 'query_sql', '{"query":"select 1"}');
    const { d, seen } = deps([same(), same(), same(), text('ok')]);
    await runAgent(user, d, () => {}, new AbortController().signal);
    const toolResults = seen[3].filter((m) => m.role === 'tool').map((m) => m.content as string);
    expect(toolResults[1]).not.toContain("Don't repeat it");
    expect(toolResults[2]).toContain("Don't repeat it");
  });

  it('rethrows when stopped during a tool call', async () => {
    const controller = new AbortController();
    const { d } = deps([call('c1', 'query_sql')], async () => {
      controller.abort();
      throw new Error('aborted');
    });
    const stopped = await runAgent(user, d, () => {}, controller.signal).catch((e) => e);
    expect(stopped).toBeInstanceOf(StoppedError);
    // The call that didn't run gets a result, so the history stays valid.
    expect(stopped.added.map((m: ChatMessage) => m.role)).toEqual(['assistant', 'tool', 'assistant']);
    expect(stopped.added[1]).toMatchObject({ role: 'tool', tool_call_id: 'c1' });
    expect(stopped.added[2].content).toBe(STOPPED_NOTE);
  });

  it('shows thinking before the answer, sums usage and reports tool results', async () => {
    const afterTool = jest.fn();
    const turns: AssistantTurn[] = [
      {
        ...call('c1', 'search_dashboards'),
        reasoning: 'Look it up.',
        usage: { promptTokens: 10, completionTokens: 2, cost: 0.001 },
      },
      { ...text('Found it.', 'Summarize.'), usage: { promptTokens: 20, completionTokens: 3, cost: 0.002 } },
    ];
    const { d } = deps(turns);
    d.afterTool = afterTool;
    let t = 0;
    let steps: Step[] = [];
    const { usage } = await runAgent(
      user,
      d,
      (s) => (steps = s),
      new AbortController().signal,
      () => (t += 1000)
    );
    expect(steps.map((s) => s.kind)).toEqual(['thinking', 'tool', 'thinking', 'text']);
    expect(steps[0]).toMatchObject({ kind: 'thinking', text: 'Look it up.' });
    expect(usage.promptTokens).toBe(30);
    expect(usage.cost).toBeCloseTo(0.003);
    expect(afterTool).toHaveBeenCalledWith('search_dashboards', {
      text: 'result of search_dashboards',
      isError: false,
    });
  });

  it('sends a tool image to the model in this run only, and keeps a note in history', async () => {
    const seen: ChatMessage[][] = [];
    const turns: AssistantTurn[] = [call('s1', 'look_at_dashboard'), text('The pH panel shows No data.')];
    let i = 0;
    const d: AgentDeps = {
      complete: async (messages) => {
        seen.push(messages);
        return turns[i++];
      },
      callTool: async () => ({
        text: 'Screenshot of x. The image follows.',
        historyText: 'A screenshot was shown.',
        image: 'data:image/jpeg;base64,AAA',
        isError: false,
      }),
    };
    let steps: Step[] = [];
    const { added } = await runAgent(user, d, (st) => (steps = st), new AbortController().signal);
    const second = seen[1];
    expect(second[second.length - 2]).toEqual({
      role: 'tool',
      tool_call_id: 's1',
      content: 'Screenshot of x. The image follows.',
    });
    expect(second[second.length - 1]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'Image from look_at_dashboard (call s1):' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAA' } },
      ],
    });
    expect(added.some((m) => m.role === 'user')).toBe(false);
    expect(added[1]).toEqual({ role: 'tool', tool_call_id: 's1', content: 'A screenshot was shown.' });
    expect(steps.find((st) => st.kind === 'tool')).toMatchObject({ image: 'data:image/jpeg;base64,AAA' });
  });

  it('truncates large tool results', () => {
    expect(truncate('abcdef', 3)).toBe('abc\n…[truncated 3 characters]');
    expect(truncate('abc', 3)).toBe('abc');
  });
});
