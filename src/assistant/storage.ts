// Conversations are kept in the browser's localStorage, per Grafana user.

import type { ChatMessage, Step } from './agent';
import type { Compaction } from './compaction';
import type { PageContext } from './context';
import type { Usage } from './stream';

export interface Exchange {
  user: string;
  steps: Step[];
  error?: string;
  /** Page context that was attached to this message. */
  context?: PageContext;
  /** Number of model messages before this exchange (used to retry it). */
  messagesBefore?: number;
  /** Labels of context items attached by Grafana/plugins. */
  attachments?: string[];
  /** Who opened the assistant with this message (SDK origin). */
  origin?: string;
  model?: string;
  mode?: string;
  usage?: Usage;
  /** The answer stopped at the tool call limit; the user can continue. */
  limitReached?: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  updatedAt: number;
  /** Messages sent to the model (without the system prompt). */
  messages: ChatMessage[];
  /** What the UI shows, one entry per user message. */
  exchanges: Exchange[];
  /** Summary of the older messages the model gets instead of them (auto-compaction). */
  compaction?: Compaction;
}

export const MAX_CONVERSATIONS = 30;

const key = (login: string) => `grafana-assistant-app:conversations:${login}`;
// History saved before the plugin used the official ID.
const legacyKey = (login: string) => `hamama-assistant-app:conversations:${login}`;

export function newConversation(): Conversation {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    title: '',
    updatedAt: Date.now(),
    messages: [],
    exchanges: [],
  };
}

export function titleFrom(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > 60 ? `${oneLine.slice(0, 57)}…` : oneLine;
}

export function loadConversations(login: string, storage: Storage = window.localStorage): Conversation[] {
  try {
    const legacy = storage.getItem(legacyKey(login));
    if (legacy !== null && storage.getItem(key(login)) === null) {
      storage.setItem(key(login), legacy);
      storage.removeItem(legacyKey(login));
    }
    const parsed = JSON.parse(storage.getItem(key(login)) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Saves the conversation (newest first, empty ones skipped) and returns the updated list. */
export function saveConversation(
  login: string,
  conversation: Conversation,
  storage: Storage = window.localStorage
): Conversation[] {
  conversation = withoutImages(conversation);
  const others = loadConversations(login, storage).filter((c) => c.id !== conversation.id);
  const list = conversation.exchanges.length ? [conversation, ...others] : others;
  const trimmed = list.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_CONVERSATIONS);
  // Storage full (the quota is shared with Grafana): leave out the oldest
  // conversations, one at a time, never the one being saved.
  const keep = conversation.exchanges.length
    ? [conversation, ...trimmed.filter((c) => c.id !== conversation.id)]
    : trimmed;
  for (let n = keep.length; n >= 1; n--) {
    const fits = keep.slice(0, n);
    try {
      storage.setItem(key(login), JSON.stringify(fits));
      return fits.sort((a, b) => b.updatedAt - a.updatedAt);
    } catch {
      // try with one fewer
    }
  }
  // Even this conversation alone doesn't fit: it lives on in memory until the page closes.
  return keep;
}

export function deleteConversation(login: string, id: string, storage: Storage = window.localStorage): Conversation[] {
  const list = loadConversations(login, storage).filter((c) => c.id !== id);
  storage.setItem(key(login), JSON.stringify(list));
  return list;
}

/** Screenshots are large; they're shown while answering but never stored. */
export function withoutImages(c: Conversation): Conversation {
  const hasImage =
    c.exchanges.some((e) => e.steps.some((s) => s.kind === 'tool' && s.image)) ||
    c.messages.some((m) => m.role === 'user' && Array.isArray(m.content));
  if (!hasImage) {
    return c;
  }
  return {
    ...c,
    exchanges: c.exchanges.map((e) => ({
      ...e,
      steps: e.steps.map((s) => {
        if (s.kind !== 'tool' || !s.image) {
          return s;
        }
        const { image, ...rest } = s;
        return rest;
      }),
    })),
    messages: c.messages.filter((m) => !(m.role === 'user' && Array.isArray(m.content))),
  };
}
