// Context window accounting: estimates what fills the context (instructions,
// rules, tool definitions, conversation, tool results) and trims a
// conversation to fit the chosen context size.
//
// Estimates use ~4 characters per token, scaled by a calibration factor
// learned from the provider's reported prompt tokens (see calibrate()).

import type { ChatMessage } from './agent';

/** Rough token cost of one screenshot. */
export const IMAGE_TOKENS = 1000;
const CHARS_PER_TOKEN = 4;
const CONTEXT_MARKER = '\n\n[Context]\n';

let ratio = 1;

/**
 * Learns how far estimates are from the provider's count. `estimated` is a
 * (calibrated) estimate of what was sent, `actual` the prompt tokens reported.
 */
export function calibrate(estimated: number, actual: number) {
  if (estimated > 500 && actual > 0) {
    const target = ratio * (actual / estimated);
    ratio = Math.min(3, Math.max(0.5, ratio * 0.5 + target * 0.5));
  }
}

export function calibration(): number {
  return ratio;
}

export function resetCalibration() {
  ratio = 1;
}

function rawTokens(text: string): number {
  return text ? Math.ceil(text.length / CHARS_PER_TOKEN) : 0;
}

export function estimateTokens(value: unknown): number {
  const text = typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value);
  return Math.round(rawTokens(text) * ratio);
}

function partsOf(m: ChatMessage): { text: number; context: number; toolResult: number; images: number } {
  const out = { text: 0, context: 0, toolResult: 0, images: 0 };
  if (m.role === 'tool') {
    out.toolResult = estimateTokens(m.content);
  } else if (m.role === 'user' && Array.isArray(m.content)) {
    for (const p of m.content) {
      if (p.type === 'image_url') {
        out.images += IMAGE_TOKENS;
      } else {
        out.text += estimateTokens(p.text);
      }
    }
  } else if (m.role === 'user') {
    const content = m.content as string;
    const i = content.indexOf(CONTEXT_MARKER);
    out.text = estimateTokens(i === -1 ? content : content.slice(0, i));
    out.context = i === -1 ? 0 : estimateTokens(content.slice(i));
  } else if (m.role === 'assistant') {
    out.text = estimateTokens(m.content) + (m.tool_calls ? estimateTokens(m.tool_calls) : 0);
  } else {
    out.text = estimateTokens(m.content);
  }
  return out;
}

export function messageTokens(m: ChatMessage): number {
  const p = partsOf(m);
  return p.text + p.context + p.toolResult + p.images + 4;
}

export function messagesTokens(messages: ChatMessage[]): number {
  return messages.reduce((n, m) => n + messageTokens(m), 0);
}

export interface ContextPart {
  key: 'instructions' | 'orgRules' | 'userRules' | 'tools' | 'pageContext' | 'conversation' | 'toolResults' | 'images';
  label: string;
  tokens: number;
  detail?: string;
}

export interface BreakdownInput {
  /** System prompt without rules and page context. */
  instructions: string;
  orgRules: string;
  userRules: string;
  /** Context blocks that go with the next message (page, attachments). */
  pageContext: string[];
  tools: unknown[];
  messages: ChatMessage[];
  /** Text in the composer (not sent yet). */
  draft?: string;
}

export function breakdown(input: BreakdownInput): ContextPart[] {
  let conversation = estimateTokens(input.draft ?? '');
  let contextInMessages = 0;
  let toolResults = 0;
  let images = 0;
  let toolCalls = 0;
  for (const m of input.messages) {
    const p = partsOf(m);
    conversation += p.text + 4;
    contextInMessages += p.context;
    toolResults += p.toolResult;
    images += p.images;
    if (m.role === 'tool') {
      toolCalls++;
    }
  }
  const userMessages = input.messages.filter((m) => m.role === 'user' && typeof m.content === 'string').length;
  const parts: ContextPart[] = [
    {
      key: 'instructions',
      label: 'Instructions',
      tokens: estimateTokens(input.instructions),
      detail: 'How the assistant works, mode, skill',
    },
    { key: 'orgRules', label: 'Organization rules', tokens: estimateTokens(input.orgRules) },
    { key: 'userRules', label: 'Your rules', tokens: estimateTokens(input.userRules) },
    {
      key: 'tools',
      label: 'Tool definitions',
      tokens: estimateTokens(input.tools),
      detail: `${input.tools.length} tools`,
    },
    {
      key: 'pageContext',
      label: 'Page context',
      tokens: estimateTokens(input.pageContext.join('\n\n')) + contextInMessages,
      detail: 'Dashboard/panel and attached items, now and in earlier messages',
    },
    {
      key: 'conversation',
      label: 'Conversation',
      tokens: conversation,
      detail: `${userMessages} ${userMessages === 1 ? 'message' : 'messages'} from you, with answers`,
    },
    {
      key: 'toolResults',
      label: 'Tool results',
      tokens: toolResults,
      detail: `${toolCalls} tool calls (queries, dashboards…)`,
    },
    { key: 'images', label: 'Screenshots', tokens: images },
  ];
  return parts.filter((p) => p.tokens > 0 || p.key === 'conversation');
}

/** Room kept free for the answer (and reasoning). */
export function outputReserve(contextSize: number): number {
  return Math.round(Math.max(2000, Math.min(16000, contextSize * 0.15)));
}

export interface FitResult {
  messages: ChatMessage[];
  /** Tool results shortened. */
  shortened: number;
  /** Earlier messages left out. */
  dropped: number;
}

const SHORT_KEEP = 400;
const TRIM_NOTE = '\n…[shortened to fit the context window]';
const DROP_NOTE: ChatMessage = {
  role: 'user',
  content: '(Earlier parts of this conversation were left out to fit the context window.)',
};

function isUserText(m: ChatMessage) {
  return m.role === 'user' && typeof m.content === 'string';
}

/**
 * Fits the conversation into `budget` tokens. The current turn (from the last
 * user message on) is kept; first older tool results are shortened (oldest
 * first), then the oldest exchanges are left out, then tool results of the
 * current turn except the latest are shortened.
 */
export function fitMessages(messages: ChatMessage[], budget: number): FitResult {
  let out = [...messages];
  let total = messagesTokens(out);
  let shortened = 0;
  let dropped = 0;
  if (total <= budget) {
    return { messages: out, shortened, dropped };
  }
  const lastUser = () => {
    for (let i = out.length - 1; i >= 0; i--) {
      if (isUserText(out[i]) && out[i] !== DROP_NOTE) {
        return i;
      }
    }
    return 0;
  };
  const shorten = (i: number) => {
    const m = out[i];
    if (m.role === 'tool' && m.content.length > SHORT_KEEP + TRIM_NOTE.length + 100) {
      const before = messageTokens(m);
      out[i] = { ...m, content: m.content.slice(0, SHORT_KEEP) + TRIM_NOTE };
      total -= before - messageTokens(out[i]);
      shortened++;
    }
  };
  // 1. Older tool results.
  for (let i = 0; i < lastUser() && total > budget; i++) {
    shorten(i);
  }
  // 2. Oldest exchanges (keep tool calls and their results together).
  while (total > budget) {
    const start = out[0] === DROP_NOTE ? 1 : 0;
    const tail = lastUser();
    let next = -1;
    for (let i = start + 1; i < tail; i++) {
      if (isUserText(out[i])) {
        next = i;
        break;
      }
    }
    if (next === -1) {
      next = tail;
    }
    if (next <= start) {
      break;
    }
    const removed = out.slice(start, next);
    dropped += removed.length;
    total -= messagesTokens(removed);
    out = [DROP_NOTE, ...out.slice(next)];
    if (start === 0) {
      total += messageTokens(DROP_NOTE);
    }
    if (next === tail) {
      break;
    }
  }
  // 3. The current turn's tool results, except the latest.
  const lastTool = out.map((m) => m.role).lastIndexOf('tool');
  for (let i = lastUser(); i < out.length && total > budget; i++) {
    if (i !== lastTool) {
      shorten(i);
    }
  }
  return { messages: out, shortened, dropped };
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) {
    return `${+(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  }
  if (n >= 1000) {
    return `${+(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  }
  return String(n);
}

/** Parses "128k", "1M", "200000" (for admin inputs); NaN if invalid. */
export function parseTokens(text: string): number {
  const m = text
    .trim()
    .toLowerCase()
    .replace(/[_,\s]/g, '')
    .match(/^(\d+(?:\.\d+)?)([km])?$/);
  if (!m) {
    return NaN;
  }
  const n = parseFloat(m[1]) * (m[2] === 'm' ? 1_000_000 : m[2] === 'k' ? 1000 : 1);
  return Math.round(n);
}

const SIZES = [8000, 16000, 32000, 64000, 128000, 256000, 512000, 1_000_000, 2_000_000];

/** Context sizes a user can pick for a model with this window. */
export function contextOptions(contextLength: number, current?: number): number[] {
  const opts = SIZES.filter((s) => s < contextLength * 0.9);
  // The size in use is always one of the choices (e.g. a default an admin set).
  const extra = current && current < contextLength && !opts.includes(current) ? [current] : [];
  return [...opts, ...extra, contextLength].sort((a, b) => a - b);
}

/** Parts every request carries, whatever the conversation. */
export const FIXED_PARTS: Array<ContextPart['key']> = ['instructions', 'orgRules', 'userRules', 'tools', 'pageContext'];

/** The smallest useful context size: the fixed parts, room for the answer, and a little conversation. */
export function minimumContextSize(parts: ContextPart[]): number {
  const fixed = parts.filter((p) => FIXED_PARTS.includes(p.key)).reduce((n, p) => n + p.tokens, 0);
  return fixed + 2000 + 4000;
}
