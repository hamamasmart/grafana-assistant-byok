// What other plugins contribute to the assistant, per the @grafana/assistant SDK:
//  - grafana-assistant-app/callback/v0-alpha: namespaces of functions we can call
//  - grafana-assistant-app/extension/v1: manifests with starters, skills, modes (prompt contributions), chits

import { useMemo } from 'react';
import { usePluginFunctions } from '@grafana/runtime';
import type { ModeContribution, SkillInfo } from '../assistant/prompt';
import type { FunctionNamespace } from '../assistant/clientTools';

export const CALLBACK_EXTENSION_POINT = 'grafana-assistant-app/callback/v0-alpha';
export const ASSISTANT_EXTENSION_POINT = 'grafana-assistant-app/extension/v1';

export interface Starter {
  label?: string;
  message: string;
  /** Routes where it is offered; omitted: only the contributing plugin's own pages. */
  contexts?: readonly string[];
  pluginId?: string;
}

/** A manifest as plugins write it (ids are local to the plugin). */
export interface Manifest {
  schemaVersion?: number;
  starters?: Starter[];
  skills?: SkillInfo[];
  promptContributions?: ModeContribution[];
}

export interface AssistantExtensions {
  functions: FunctionNamespace[];
  starters: Starter[];
  skills: SkillInfo[];
  modes: ModeContribution[];
}

function safeCall<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

const nonBlank = (s: unknown): s is string => typeof s === 'string' && s.trim() !== '';

/**
 * Applies the SDK's rules to manifests: mode ids become `${pluginId}:${modeId}`, skill ids
 * `plugin:${pluginId}:${id}`; at most 3 starters and 5 skills per plugin; invalid entries are dropped.
 */
export function readManifests(
  manifests: Array<{ pluginId: string; manifest: Manifest }>
): Omit<AssistantExtensions, 'functions'> {
  const starters: Starter[] = [];
  const skills: SkillInfo[] = [];
  const modes: ModeContribution[] = [];
  for (const { pluginId, manifest } of manifests) {
    starters.push(
      ...(manifest.starters ?? [])
        .filter((s) => nonBlank(s?.message) && s.message.length <= 500 && (s.label ?? '').length <= 80)
        .slice(0, 3)
        .map((s) => ({ ...s, pluginId }))
    );
    const ids = new Set<string>();
    skills.push(
      ...(manifest.skills ?? [])
        .filter((s) => nonBlank(s?.id) && nonBlank(s.title) && nonBlank(s.content) && !ids.has(s.id) && ids.add(s.id))
        .slice(0, 5)
        .map((s) => ({ ...s, id: `plugin:${pluginId}:${s.id}`, localId: s.id }))
    );
    modes.push(
      ...(manifest.promptContributions ?? [])
        .filter((m) => nonBlank(m?.modeId) && nonBlank(m.label))
        .map((m) => ({ ...m, modeId: `${pluginId}:${m.modeId}` }))
    );
  }
  return { starters, skills, modes };
}

/** A skill by the name a caller or user gives: its handle, its plugin-local id, or its title. */
export function findSkill(skills: SkillInfo[], name: string | undefined): SkillInfo | undefined {
  if (!name) {
    return undefined;
  }
  const n = name.replace(/^\//, '');
  return skills.find((s) => s.id === n || s.localId === n || s.title === n);
}

/** Whether a starter is offered on this route (SDK SuggestionContext patterns such as /d, /alerting/grafana/:uid/view). */
export function starterFits(starter: Starter, path: string): boolean {
  const contexts = starter.contexts ?? (starter.pluginId ? [`/a/${starter.pluginId}`] : ['/']);
  const parts = path.split('/').filter(Boolean);
  return contexts.some((c) => {
    const want = c.split('/').filter(Boolean);
    if (want.length === 0) {
      return parts.length === 0;
    }
    return want.length <= parts.length && want.every((w, i) => w.startsWith(':') || w === parts[i]);
  });
}

/** Reads callback functions and extension manifests from installed plugins. */
export function useAssistantExtensions(): AssistantExtensions {
  const callbacks = usePluginFunctions<() => FunctionNamespace[]>({ extensionPointId: CALLBACK_EXTENSION_POINT });
  const manifests = usePluginFunctions<() => Manifest>({ extensionPointId: ASSISTANT_EXTENSION_POINT });
  return useMemo(() => {
    const functions = callbacks.functions
      .flatMap((f) => safeCall(() => f.fn()) ?? [])
      .filter((n) => n?.namespace && n.functions);
    const list = manifests.functions
      .map((f) => ({ pluginId: f.pluginId, manifest: safeCall(() => f.fn()) }))
      .filter((m): m is { pluginId: string; manifest: Manifest } => Boolean(m.manifest));
    return { functions, ...readManifests(list) };
  }, [callbacks.functions, manifests.functions]);
}
