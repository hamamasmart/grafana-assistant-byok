import {
  withoutImages,
  MAX_CONVERSATIONS,
  deleteConversation,
  loadConversations,
  newConversation,
  saveConversation,
  titleFrom,
} from './storage';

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

const withExchange = (title: string, updatedAt: number) => ({
  ...newConversation(),
  title,
  updatedAt,
  exchanges: [{ user: title, steps: [] }],
});

describe('storage', () => {
  it('saves newest first, per user, and skips empty conversations', () => {
    const s = new MemoryStorage() as unknown as Storage;
    const a = withExchange('a', 1);
    const b = withExchange('b', 2);
    saveConversation('alice', a, s);
    saveConversation('alice', b, s);
    saveConversation('alice', newConversation(), s);
    expect(loadConversations('alice', s).map((c) => c.title)).toEqual(['b', 'a']);
    expect(loadConversations('bob', s)).toEqual([]);

    saveConversation('alice', { ...a, updatedAt: 3 }, s);
    expect(loadConversations('alice', s).map((c) => c.title)).toEqual(['a', 'b']);
    expect(deleteConversation('alice', a.id, s).map((c) => c.title)).toEqual(['b']);
  });

  it(`keeps at most ${MAX_CONVERSATIONS} conversations`, () => {
    const s = new MemoryStorage() as unknown as Storage;
    for (let i = 0; i < MAX_CONVERSATIONS + 5; i++) {
      saveConversation('alice', withExchange(`c${i}`, i), s);
    }
    const list = loadConversations('alice', s);
    expect(list).toHaveLength(MAX_CONVERSATIONS);
    expect(list[0].title).toBe(`c${MAX_CONVERSATIONS + 4}`);
  });

  it('ignores corrupt data', () => {
    const s = new MemoryStorage() as unknown as Storage;
    s.setItem('grafana-assistant-app:conversations:alice', '{not json');
    expect(loadConversations('alice', s)).toEqual([]);
  });

  it('builds short single-line titles', () => {
    expect(titleFrom('  hello\n  world ')).toBe('hello world');
    expect(titleFrom('x'.repeat(100))).toHaveLength(58);
  });
});

describe('withoutImages', () => {
  it('drops screenshots from steps and image messages', () => {
    const c = {
      id: 'c',
      title: 't',
      createdAt: 1,
      updatedAt: 1,
      exchanges: [
        {
          id: 'e',
          user: 'look',
          steps: [
            {
              kind: 'tool' as const,
              id: 's',
              name: 'look_at_dashboard',
              args: '{}',
              status: 'done' as const,
              result: 'ok',
              image: 'data:x',
            },
          ],
        },
      ],
      messages: [
        { role: 'user' as const, content: 'look' },
        { role: 'user' as const, content: [{ type: 'image_url' as const, image_url: { url: 'data:x' } }] },
      ],
    };
    const out = withoutImages(c as never);
    expect(JSON.stringify(out)).not.toContain('data:x');
    expect(out.messages).toHaveLength(1);
    expect(out.exchanges[0].steps[0]).toMatchObject({ result: 'ok' });
  });
});

/** Throws like a full localStorage when a value is longer than `limit` characters. */
class SmallStorage extends MemoryStorage {
  constructor(private limit: number) {
    super();
  }
  setItem(k: string, v: string) {
    if (v.length > this.limit) {
      throw new DOMException('quota', 'QuotaExceededError');
    }
    super.setItem(k, v);
  }
}

describe('storage when full', () => {
  const big = (title: string, updatedAt: number) => ({
    ...withExchange(title, updatedAt),
    messages: [{ role: 'user' as const, content: 'x'.repeat(1000) }],
  });

  it('leaves out the oldest conversations, not all of them', () => {
    const s = new SmallStorage(3500) as unknown as Storage;
    for (let i = 1; i <= 5; i++) {
      saveConversation('alice', big(`c${i}`, i), s);
    }
    const titles = loadConversations('alice', s).map((c) => c.title);
    expect(titles[0]).toBe('c5');
    expect(titles.length).toBeGreaterThan(1);
    expect(titles).not.toContain('c1');
  });

  it('keeps the conversation being saved even if it is older', () => {
    const s = new SmallStorage(2500) as unknown as Storage;
    saveConversation('alice', big('new', 10), s);
    saveConversation('alice', big('newer', 11), s);
    saveConversation('alice', big('old', 1), s);
    expect(loadConversations('alice', s).map((c) => c.title)).toContain('old');
  });

  it("doesn't throw when even one conversation doesn't fit", () => {
    const s = new SmallStorage(10) as unknown as Storage;
    expect(saveConversation('alice', big('huge', 1), s).map((c) => c.title)).toEqual(['huge']);
  });
});
