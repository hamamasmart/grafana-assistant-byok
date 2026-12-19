// Talks to our plugin backend: model config and streamed chat completions
// (OpenRouter via the backend, which holds the key, enforces the allowed
// models and adds the org rules).

import { getBackendSrv } from '@grafana/runtime';
import { lastValueFrom } from 'rxjs';
import { PLUGIN_ID, grafanaPath } from '../constants';
import { Rule, parseRules } from './rules';
import { AssistantTurn, SSEParser, applyChunk, emptyTurn } from './stream';

const BASE = `/api/plugins/${PLUGIN_ID}/resources`;

export interface ModelOption {
  id: string;
  label?: string;
  reasoning?: boolean;
  /** Accepts images (enables the screenshot tool). */
  vision?: boolean;
  /** Context window (tokens), from the admin or the provider. */
  contextLength?: number;
  /** Context size users start with. */
  defaultContext?: number;
}

export interface AssistantConfig {
  configured: boolean;
  models: ModelOption[];
  defaultModel: string;
  efforts: string[];
  defaultEffort: string;
  orgRules: Rule[];
  isAdmin: boolean;
}

export async function fetchConfig(): Promise<AssistantConfig> {
  const res = await lastValueFrom(
    getBackendSrv().fetch<AssistantConfig>({ url: `${BASE}/config`, showErrorAlert: false })
  );
  return { ...res.data, orgRules: parseRules(res.data.orgRules) };
}

export interface CompletionRequest {
  model?: string;
  effort?: string;
  messages: unknown[];
  tools?: unknown[];
  maxTokens?: number;
}

/**
 * Streams one completion. Calls `onUpdate` with the turn so far and resolves
 * with the final turn. Rejects with the provider's message on errors.
 */
export async function streamCompletion(
  req: CompletionRequest,
  onUpdate: (turn: AssistantTurn) => void,
  signal: AbortSignal
): Promise<AssistantTurn> {
  const started = performance.now();
  const res = await fetch(grafanaPath(`${BASE}/chat/completions`), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({
      model: req.model,
      effort: req.effort,
      messages: req.messages,
      tools: req.tools?.length ? req.tools : undefined,
      max_tokens: req.maxTokens,
    }),
    signal,
  });
  if (!res.ok || !res.body) {
    let message = `The assistant backend returned ${res.status}`;
    try {
      const body = await res.json();
      const detail = body?.detail?.error?.message ?? body?.detail?.message;
      const error = typeof body?.error === 'string' ? body.error.replace(/\.?$/, '.') : '';
      message = [error, detail && `Provider’s message: ${detail}`].filter(Boolean).join(' ') || message;
    } catch {
      // keep the status message
    }
    throw new Error(message);
  }
  let firstToken: number | undefined;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SSEParser();
  let turn = emptyTurn();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    for (const data of parser.push(decoder.decode(value, { stream: true }))) {
      if (data === '[DONE]') {
        continue;
      }
      let chunk: unknown;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      const err = (chunk as { error?: { message?: string } }).error;
      if (err) {
        throw new Error(err.message ?? 'The model returned an error');
      }
      const before = turn;
      turn = applyChunk(turn, chunk);
      if (
        firstToken === undefined &&
        (turn.content !== before.content || turn.reasoning !== before.reasoning || turn.toolCalls !== before.toolCalls)
      ) {
        firstToken = performance.now();
      }
      onUpdate(turn);
    }
  }
  if (turn.usage) {
    const end = performance.now();
    turn = {
      ...turn,
      usage: {
        ...turn.usage,
        generationMs: firstToken === undefined ? undefined : Math.round(end - firstToken),
        firstTokenMs: firstToken === undefined ? undefined : Math.round(firstToken - started),
        contextTokens: turn.usage.promptTokens,
      },
    };
  }
  return turn;
}
