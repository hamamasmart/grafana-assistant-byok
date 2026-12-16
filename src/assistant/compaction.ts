// Auto-compaction: when a conversation gets close to the context size, the
// older part is summarized by the model and the model continues from the
// summary plus the recent messages. The full history stays in the chat.

import type { ChatMessage } from './agent';
import { messagesTokens } from './budget';

export interface Compaction {
  summary: string;
  /** conversation.messages[0..upTo) are covered by the summary. */
  upTo: number;
  at: number;
  /** Estimated tokens of the summarized messages. */
  tokensBefore: number;
}

/** The step shown while summarizing. */
export const COMPACT_STEP = 'compact_conversation';

/** When the next request would exceed this share of the usable context, compact. */
export const COMPACT_AT = 0.8;
/** Recent messages kept verbatim, as a share of the usable context. */
export const KEEP_RECENT = 0.3;

const SUMMARY_INTRO = '[Summary of the earlier part of this conversation, written to save context]';

/** What the model gets: the summary, then the messages after it. */
export function modelHistory(messages: ChatMessage[], compaction?: Compaction): ChatMessage[] {
  if (!compaction || compaction.upTo <= 0) {
    return messages;
  }
  return [{ role: 'user', content: `${SUMMARY_INTRO}\n${compaction.summary}` }, ...messages.slice(compaction.upTo)];
}

function isUserText(m: ChatMessage) {
  return m.role === 'user' && typeof m.content === 'string';
}

/**
 * Where to cut: the start of the oldest exchange that, with everything after
 * it, fits in `keepTokens`. Always keeps the last exchange; returns `from` when
 * there is nothing (new) to summarize.
 */
export function compactionCut(messages: ChatMessage[], from: number, keepTokens: number): number {
  const starts: number[] = [];
  for (let i = from; i < messages.length; i++) {
    if (isUserText(messages[i])) {
      starts.push(i);
    }
  }
  if (starts.length < 2) {
    return from;
  }
  // Candidates exclude the first start (nothing before it to summarize) and keep at least the last exchange.
  for (const s of starts.slice(1)) {
    if (messagesTokens(messages.slice(s)) <= keepTokens) {
      return s;
    }
  }
  return starts[starts.length - 1];
}

const MAX_TOOL_CHARS = 1500;

/** The messages as plain text for the summarizer (tool results shortened, images left out). */
export function transcript(messages: ChatMessage[]): string {
  return messages
    .map((m) => {
      if (m.role === 'user') {
        const text =
          typeof m.content === 'string'
            ? m.content
            : m.content.map((p) => (p.type === 'text' ? p.text : '[image]')).join(' ');
        return `USER: ${text}`;
      }
      if (m.role === 'assistant') {
        const calls = (m.tool_calls ?? [])
          .map((c) => `[tool call ${c.function.name} ${c.function.arguments}]`)
          .join('\n');
        return `ASSISTANT: ${[m.content, calls].filter(Boolean).join('\n')}`;
      }
      if (m.role === 'tool') {
        const c = m.content.length > MAX_TOOL_CHARS ? `${m.content.slice(0, MAX_TOOL_CHARS)}…[shortened]` : m.content;
        return `TOOL RESULT: ${c}`;
      }
      return '';
    })
    .filter(Boolean)
    .join('\n\n');
}

export const SUMMARIZER_PROMPT = `You compress a conversation between a Grafana user and an AI assistant so the assistant can continue it without the full history.
Write a concise summary in bullet points (English, but keep names and quotes as written). Keep everything needed to continue:
- what the user asked for and wants, their preferences and decisions;
- facts and numbers found, with units, time ranges and which sensor/series they belong to;
- names and UIDs of dashboards, panels, folders, data sources, alert rules; tables, columns, sensor IDs;
- queries that worked (include the SQL/PromQL), and ones that failed and why;
- what was created or changed, and whether it was saved or left unsaved for the user to review;
- open questions and next steps.
Leave out chit-chat and raw data rows. If an earlier summary is included, merge it in.`;
