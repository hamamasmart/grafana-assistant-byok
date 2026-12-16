import { AgentDeps, ChatMessage, STOPPED_NOTE } from '../assistant/agent';
import { ChatStore, RESUME_WITHIN_MS } from './chatStore';

class MemoryStorage {
  private data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  key(i: number) {
    return [...this.data.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

/** Deps whose model answers each message with "answer N" and records what it was sent. */
function fakeEnv() {
  const seen: ChatMessage[][] = [];
  let n = 0;
  const deps: AgentDeps = {
    complete: async (messages, onUpdate) => {
      seen.push(messages);
      const turn = { content: `answer ${++n}`, reasoning: '', toolCalls: [] };
      onUpdate(turn);
      return turn;
    },
    callTool: async () => ({ text: '', isError: false }),
  };
  return { env: { makeDeps: async () => deps }, seen };
}

const panel = {
  kind: 'panel' as const,
  dashboardUid: 'u1',
  dashboardTitle: 'Avocado',
  panelId: 3,
  panelTitle: 'Current Lux',
};

describe('ChatStore', () => {
  let store: ChatStore;
  beforeEach(() => {
    store = new ChatStore('alice', new MemoryStorage() as unknown as Storage);
  });

  it('sends a message, keeps the reply and saves the conversation', async () => {
    const { env } = fakeEnv();
    await store.send('How many sensors?', env);
    const { current, conversations, live } = store.getState();
    expect(live).toBeNull();
    expect(current.title).toBe('How many sensors?');
    expect(current.exchanges).toHaveLength(1);
    expect(current.exchanges[0].steps).toEqual([{ kind: 'text', text: 'answer 1' }]);
    expect(current.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(conversations.map((c) => c.id)).toEqual([current.id]);
  });

  it('continues the conversation that was on screen after a reload, if recent', async () => {
    const storage = new MemoryStorage() as unknown as Storage;
    const first = new ChatStore('alice', storage);
    await first.send('hello', fakeEnv().env);
    const id = first.getState().current.id;
    expect(new ChatStore('alice', storage).getState().current.id).toBe(id);

    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + RESUME_WITHIN_MS + 1000);
    expect(new ChatStore('alice', storage).getState().current.id).not.toBe(id);
    jest.restoreAllMocks();
  });

  it('adds the page context to the model message, not to what the user sees', async () => {
    const { env, seen } = fakeEnv();
    store.setPageContext(panel, { pin: true });
    await store.send('Explain this panel', env);
    const sent = seen[0][seen[0].length - 1];
    expect(sent.content).toContain('Explain this panel');
    expect(sent.content).toContain('uid u1');
    expect(store.getState().current.exchanges[0]).toMatchObject({ user: 'Explain this panel', context: panel });
  });

  it('retries by replacing the last exchange', async () => {
    const { env, seen } = fakeEnv();
    await store.send('first', env);
    await store.send('second', env);
    await store.send('second', env, { retry: true });
    const { current } = store.getState();
    expect(current.exchanges.map((e) => e.user)).toEqual(['first', 'second']);
    expect(current.exchanges[1].steps).toEqual([{ kind: 'text', text: 'answer 3' }]);
    // The retried request didn't include the replaced reply.
    expect(seen[2].map((m) => m.content)).toEqual(['first', 'answer 1', 'second']);
  });

  it('stops a reply and keeps what was asked, for the next message', async () => {
    const env = {
      makeDeps: async (): Promise<AgentDeps> => ({
        complete: (_m, _u, signal) =>
          new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
        callTool: async () => ({ text: '', isError: false }),
      }),
    };
    const done = store.send('slow question', env);
    await new Promise((r) => setTimeout(r, 0));
    expect(store.busy).toBe(true);
    store.stop();
    await done;
    const { current } = store.getState();
    expect(current.exchanges[0].error).toBe('Stopped.');
    expect(current.messages).toEqual([
      { role: 'user', content: 'slow question' },
      { role: 'assistant', content: STOPPED_NOTE },
    ]);
  });

  it('keeps a pinned panel context while the user stays on its dashboard', () => {
    store.setPageContext(panel, { pin: true });
    store.setPageContext({ kind: 'dashboard', dashboardUid: 'u1', dashboardTitle: 'Avocado' });
    expect(store.getState().context).toEqual(panel);
    store.setPageContext({ kind: 'dashboard', dashboardUid: 'other' });
    expect(store.getState().context).toEqual({ kind: 'dashboard', dashboardUid: 'other' });
  });

  it('drops the context when the user dismisses it', () => {
    store.setPageContext({ kind: 'dashboard', dashboardUid: 'u1' });
    store.dismissContext();
    expect(store.getState().context).toBeNull();
    store.setPageContext({ kind: 'dashboard', dashboardUid: 'u2' });
    expect(store.getState().context).toEqual({ kind: 'dashboard', dashboardUid: 'u2' });
  });

  it('handles open requests: auto-send, fill only, skills, and each request once', async () => {
    const { env, seen } = fakeEnv();
    store.open({ requestId: 'r1', prompt: 'Explain this alert', origin: 'grafana/alerting' }, env);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toHaveLength(1);
    expect(store.getState().current.exchanges[0]).toMatchObject({
      user: 'Explain this alert',
      origin: 'grafana/alerting',
    });

    store.open({ requestId: 'r1', prompt: 'Explain this alert' }, env);
    expect(seen).toHaveLength(1);

    store.open({ requestId: 'r2', prompt: 'Draft only', autoSend: false }, env);
    expect(store.getState().input).toBe('Draft only');
    expect(seen).toHaveLength(1);

    store.open({ requestId: 'r3', prompt: 'With a skill', skill: '/triage' }, env);
    expect(store.getState().skill).toBe('triage');
    expect(store.getState().input).toBe('With a skill');
    expect(seen).toHaveLength(1);
  });

  it('continues an existing conversation with chatId and keeps context with appendContext', async () => {
    const { env } = fakeEnv();
    await store.send('first', env);
    const id = store.getState().current.id;
    store.newChat();
    const item = {
      node: { id: 'ds-1', name: 'Hamama Sensors', navigable: false, data: { type: 'datasource', data: { uid: 'x' } } },
      occurrences: [],
    };
    store.open({ requestId: 'r4', chatId: id, context: [item], autoSend: false, prompt: 'more' }, env);
    expect(store.getState().current.id).toBe(id);
    expect(store.getState().attached.map((i) => i.node.id)).toEqual(['ds-1']);
  });

  it('writes the active chat id for core', async () => {
    const storage = new MemoryStorage() as unknown as Storage;
    const s = new ChatStore('bob', storage);
    const { env } = fakeEnv();
    await s.send('hi', env);
    expect(storage.getItem('grafana-assistant-active-chat-id')).toBe(s.getState().current.id);
    s.newChat();
    expect(storage.getItem('grafana-assistant-active-chat-id')).toBeNull();
  });

  it('compacts older messages before sending: the model gets the summary, the history keeps everything', async () => {
    const { env, seen } = fakeEnv();
    await store.send('first', env);
    await store.send('second', env);
    const compact = jest.fn(async (c: { messages: ChatMessage[] }) => ({
      summary: '- asked first',
      upTo: 2,
      at: 1,
      tokensBefore: 10,
    }));
    await store.send('third', { ...env, compact } as never);
    expect(compact).toHaveBeenCalledTimes(1);
    const sent = seen[2];
    expect(sent[0]).toMatchObject({ role: 'user', content: expect.stringContaining('- asked first') });
    expect(sent.map((m) => m.content)).toEqual([
      expect.stringContaining('- asked first'),
      'second',
      'answer 2',
      'third',
    ]);
    const current = store.getState().current;
    expect(current.messages).toHaveLength(6);
    expect(current.compaction?.upTo).toBe(2);
    expect(current.exchanges[2].steps[0]).toMatchObject({ kind: 'tool', name: 'compact_conversation', status: 'done' });
  });

  it('compacts on request ("Compact now")', async () => {
    const { env } = fakeEnv();
    await store.send('first', env);
    await store.send('second', env);
    const compact = jest.fn(async () => ({ summary: 's', upTo: 2, at: 1, tokensBefore: 10 }));
    expect(await store.compactNow({ ...env, compact } as never)).toBe(true);
    expect(compact).toHaveBeenCalledWith(expect.anything(), { force: true }, expect.anything());
    expect(store.getState().current.compaction?.summary).toBe('s');
    expect(store.getState().live).toBeNull();
  });

  it('starts a new chat and selects or deletes saved ones', async () => {
    const { env } = fakeEnv();
    await store.send('one', env);
    const first = store.getState().current.id;
    store.newChat();
    expect(store.getState().current.exchanges).toEqual([]);
    store.select(first);
    expect(store.getState().current.id).toBe(first);
    store.remove(first);
    expect(store.getState().conversations).toEqual([]);
    expect(store.getState().current.id).not.toBe(first);
  });
});
