import { capturePage } from '../../assistant/capture';
import { Rule, parseRules, rulesForPrompt } from '../../assistant/rules';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePageComponents, usePageContext, useQuestions } from '@grafana/assistant';
import { useRestrictedGrafanaApis } from '@grafana/data';
import { mcp } from '@grafana/llm';
import { useMcpClient } from '../../assistant/mcpClient';
import { config, getBackendSrv, isAppPluginInstalled, locationService, usePluginUserStorage } from '@grafana/runtime';
import type { AgentDeps } from '../../assistant/agent';
import { AssistantConfig, ModelOption, fetchConfig, streamCompletion } from '../../assistant/backendClient';
import {
  COMPACT_AT,
  KEEP_RECENT,
  SUMMARIZER_PROMPT,
  compactionCut,
  modelHistory,
  transcript,
} from '../../assistant/compaction';
import {
  ContextPart,
  breakdown,
  calibrate,
  contextOptions,
  estimateTokens,
  fitMessages,
  messagesTokens,
  minimumContextSize,
  outputReserve,
} from '../../assistant/budget';
import {
  ClientTool,
  DashboardMutationAPI,
  buildClientTools,
  currentView,
  dashboardToOpen,
  goTo,
  onDashboardPath,
} from '../../assistant/clientTools';
import { PageContext, contextForPrompt, contextFromLocation } from '../../assistant/context';
import { systemPrompt } from '../../assistant/prompt';
import { McpContent, mcpResult } from '../../assistant/mcpResult';
import { NEEDS_APP, filterToolsByAvailability } from '../../assistant/toolFilter';
import { PLUGIN_BASE_URL } from '../../constants';
import { ChatContextItem, formatItem } from '../../sdk/contextItems';
import { findSkill, useAssistantExtensions } from '../../sdk/extensions';
import type { Conversation } from '../../assistant/storage';
import { ChatStore, OpenRequest, SendEnv, getChatStore, useChatState } from '../../state/chatStore';

/** What the context meter shows. */
export interface ContextInfo {
  parts: ContextPart[];
  /** Estimated tokens of the next request. */
  total: number;
  size: number;
  contextLength: number;
  options: number[];
  /** Kept free for the answer. */
  reserve: number;
  /** Smaller sizes can't hold the instructions and tools. */
  minSize: number;
  /** Prompt tokens the provider reported for the last request. */
  lastActual?: number;
  lastTrimmed: boolean;
  /** The older messages are summarized (auto-compaction). */
  compacted?: { upTo: number; tokensBefore: number };
  /** There are older messages that could be summarized. */
  canCompact: boolean;
}

export type Health = { state: 'loading' } | { state: 'ok' } | { state: 'error'; message: string };

let datasourcesPromise: Promise<Array<{ uid: string; type: string }>> | null = null;
function datasources(): Promise<Array<{ uid: string; type: string }>> {
  if (!datasourcesPromise) {
    datasourcesPromise = getBackendSrv()
      .get('/api/datasources', undefined, undefined, { showErrorAlert: false })
      .catch(() => []);
  }
  return datasourcesPromise;
}
async function datasourceTypes(): Promise<Set<string>> {
  return new Set((await datasources()).map((d) => d.type));
}

let appsPromise: Promise<Set<string>> | null = null;
/** The app plugins some Grafana tools need, of those that are installed. */
function installedApps(): Promise<Set<string>> {
  if (!appsPromise) {
    const ids = Array.from(new Set(NEEDS_APP.map((n) => n.app)));
    appsPromise = Promise.all(ids.map((id) => isAppPluginInstalled(id).catch(() => false))).then(
      (installed) => new Set(ids.filter((_, i) => installed[i]))
    );
  }
  return appsPromise;
}

let configPromise: Promise<AssistantConfig> | null = null;
function loadConfig(): Promise<AssistantConfig> {
  if (!configPromise) {
    configPromise = fetchConfig().catch((e) => {
      configPromise = null;
      throw e;
    });
  }
  return configPromise;
}

const titleCache = new Map<string, Promise<{ title?: string; panels: Map<string, string> }>>();

/** Clears the per-tab caches (for tests, and after an admin changes settings). */
export function resetAssistantCaches() {
  configPromise = null;
  datasourcesPromise = null;
  appsPromise = null;
  titleCache.clear();
}

function dashboardInfo(uid: string) {
  if (!titleCache.has(uid)) {
    titleCache.set(
      uid,
      getBackendSrv()
        .get(`/api/dashboards/uid/${encodeURIComponent(uid)}`, undefined, undefined, { showErrorAlert: false })
        .then(
          (r: {
            dashboard?: { title?: string; panels?: Array<{ id?: number; title?: string; panels?: unknown[] }> };
          }) => {
            const panels = new Map<string, string>();
            const walk = (list?: Array<{ id?: number; title?: string; panels?: unknown[] }>) =>
              list?.forEach((p) => {
                if (p.id !== undefined && p.title) {
                  panels.set(String(p.id), p.title);
                }
                walk(p.panels as typeof list);
              });
            walk(r.dashboard?.panels);
            return { title: r.dashboard?.title, panels };
          }
        )
        .catch(() => ({ panels: new Map<string, string>() }))
    );
  }
  return titleCache.get(uid)!;
}

/** Adds dashboard/panel titles to a context derived from the URL. */
export async function enrichContext(ctx: PageContext | null): Promise<PageContext | null> {
  if (!ctx || (ctx.kind !== 'dashboard' && ctx.kind !== 'panel') || ctx.dashboardTitle) {
    return ctx;
  }
  const info = await dashboardInfo(ctx.dashboardUid);
  if (ctx.kind === 'panel') {
    return { ...ctx, dashboardTitle: info.title, panelTitle: ctx.panelTitle ?? info.panels.get(String(ctx.panelId)) };
  }
  return { ...ctx, dashboardTitle: info.title };
}

/** The user's Grafana timezone, or the browser's ("browser"/unset). */
function userTimezone(tz?: string): string {
  return tz && tz !== 'browser' && tz !== 'default' ? tz : Intl.DateTimeFormat().resolvedOptions().timeZone;
}

interface Prefs {
  model?: string;
  effort?: string;
  /** Context size chosen per model. */
  contextSizes?: Record<string, number>;
}

/** The context size to use: the user's choice or the model's default, within its window. */
export function effectiveContextSize(model: ModelOption | undefined, chosen: number | undefined): number {
  const length = model?.contextLength ?? 65536;
  return Math.min(chosen ?? model?.defaultContext ?? Math.min(length, 128000), length);
}

/**
 * The assistant never saves anything itself: Grafana tools that write (save
 * dashboards, alert rules, contact points, silences, folders, annotations,
 * data sources, snapshots) are not offered. Changes are made in Grafana's own
 * editors and forms, unsaved, and the user saves them.
 */
const WRITE_TOOLS_ALLOWED = new Set(['query_sql', 'generate_deeplink']);
export function isReadOnlyTool(t: { name: string; annotations?: { readOnlyHint?: boolean } }): boolean {
  if (WRITE_TOOLS_ALLOWED.has(t.name)) {
    return true;
  }
  const hint = t.annotations?.readOnlyHint;
  if (hint !== undefined) {
    return hint;
  }
  return /^(get|list|search|query|find|describe|check|analyze|validate|fetch|read)_|_read$/.test(t.name);
}

/**
 * Grafana's `get_panel_image` needs the image renderer, and its result is an
 * image: offer it only when Grafana can render and the model can see.
 */
export function canRenderPanels(vision: boolean): boolean {
  return vision && Boolean(config.rendererAvailable);
}

const RULES_KEY = 'rules';
const PREFS_KEY = 'preferences';

interface ContextInfoInput {
  config: AssistantConfig | null;
  model?: string;
  contextSize?: number;
  mode: string;
  skill?: string;
  context: PageContext | null;
  attached: ChatContextItem[];
  current: Conversation;
  input: string;
  user: typeof config.bootData.user;
  extensions: ReturnType<typeof useAssistantExtensions>;
  canEdit: boolean;
  pageItems: ChatContextItem[];
  userRules: Rule[];
  toolDefs: unknown[];
}

/** Estimates what the next request's context holds (for the context meter). */
function computeContextInfo(x: ContextInfoInput): ContextInfo | null {
  if (!x.config) {
    return null;
  }
  const modelInfo = x.config.models.find((m) => m.id === x.model);
  const size = effectiveContextSize(modelInfo, x.contextSize);
  const contextLength = modelInfo?.contextLength ?? size;
  const instructions = systemPrompt({
    userName: x.user.name || x.user.login,
    userRole: x.user.orgRole,
    now: new Date(),
    timezone: userTimezone(x.user.timezone),
    mode: x.mode,
    contributedModes: x.extensions.modes,
    skill: findSkill(x.extensions.skills, x.skill),
    availableSkills: x.extensions.skills,
    canEditOpenDashboard: x.canEdit,
    canSee: Boolean(modelInfo?.vision),
  });
  const pageContext = [
    ...(x.context ? [contextForPrompt(x.context)] : []),
    ...x.attached.map(formatItem),
    ...x.pageItems.map(formatItem),
  ];
  const parts = breakdown({
    instructions,
    orgRules: rulesForPrompt(x.config.orgRules),
    userRules: rulesForPrompt(x.userRules),
    pageContext,
    tools: x.toolDefs,
    messages: modelHistory(x.current.messages, x.current.compaction),
    draft: x.input,
  });
  const last = [...x.current.exchanges].reverse().find((e) => e.usage?.contextTokens);
  return {
    parts,
    total: parts.reduce((n, p) => n + p.tokens, 0),
    size,
    contextLength,
    options: contextOptions(contextLength, size),
    reserve: outputReserve(size),
    minSize: minimumContextSize(parts),
    lastActual: last?.usage?.contextTokens,
    lastTrimmed: last?.usage ? (last.usage.dropped ?? 0) + (last.usage.shortened ?? 0) > 0 : false,
    compacted: x.current.compaction
      ? { upTo: x.current.compaction.upTo, tokensBefore: x.current.compaction.tokensBefore }
      : undefined,
    canCompact:
      compactionCut(x.current.messages, x.current.compaction?.upTo ?? 0, 0) > (x.current.compaction?.upTo ?? 0),
  };
}

/** Everything a chat view needs: shared state, config, rules, and send/stop actions. */
export function useAssistant(opts: { trackPage: boolean }) {
  const user = config.bootData.user;
  const store: ChatStore = getChatStore(user.login);
  const state = useChatState(store);
  const { client, enabled: mcpEnabled, error: mcpError } = useMcpClient();
  const restricted = useRestrictedGrafanaApis() as { dashboardMutationAPI?: DashboardMutationAPI };
  const userStorage = usePluginUserStorage();
  const pageItems = usePageContext({ allowQuestions: false, allowComponents: true });
  const questions = useQuestions();
  const components = usePageComponents();
  const extensions = useAssistantExtensions();
  const [assistantConfig, setAssistantConfig] = useState<AssistantConfig | null>(null);
  const [health, setHealth] = useState<Health>({ state: 'loading' });
  const [userRules, setUserRules] = useState<Rule[]>([]);
  const prefsLoaded = useRef(false);
  const prefsRef = useRef<Prefs>({ contextSizes: {} });

  useEffect(() => {
    let cancelled = false;
    loadConfig()
      .then((c) => {
        if (cancelled) {
          return;
        }
        setAssistantConfig(c);
        setHealth(
          c.configured
            ? { state: 'ok' }
            : {
                state: 'error',
                message: 'No model provider key is configured. An admin can set it on the plugin’s configuration page.',
              }
        );
        if (!store.getState().model) {
          store.setModel(c.defaultModel);
        }
        if (!store.getState().effort) {
          store.setEffort(c.defaultEffort);
        }
      })
      .catch(
        (e) =>
          !cancelled && setHealth({ state: 'error', message: e?.message ?? 'Could not reach the assistant backend.' })
      );
    return () => {
      cancelled = true;
    };
  }, [store]);

  // Per-user rules and model/effort preferences (Grafana user storage).
  useEffect(() => {
    let cancelled = false;
    userStorage.getItem(RULES_KEY).then((r) => !cancelled && setUserRules(parseRules(r ?? '')));
    userStorage.getItem(PREFS_KEY).then((p) => {
      if (cancelled || !p) {
        return;
      }
      try {
        const prefs = JSON.parse(p) as Prefs;
        prefsRef.current = { ...prefs, contextSizes: prefs.contextSizes ?? {} };
        if (prefs.model) {
          store.setModel(prefs.model);
        }
        if (prefs.effort) {
          store.setEffort(prefs.effort);
        }
        const model = store.getState().model;
        store.setContextSize(model ? prefs.contextSizes?.[model] : undefined);
      } catch {
        // ignore
      } finally {
        prefsLoaded.current = true;
      }
    });
    return () => {
      cancelled = true;
    };
  }, [userStorage, store]);

  const saveUserRules = useCallback(
    async (rules: Rule[]) => {
      await userStorage.setItem(RULES_KEY, JSON.stringify(rules));
      setUserRules(rules);
    },
    [userStorage]
  );

  const savePrefs = useCallback(
    (patch: Partial<Prefs>) => {
      prefsRef.current = { ...prefsRef.current, ...patch };
      void userStorage.setItem(PREFS_KEY, JSON.stringify(prefsRef.current));
    },
    [userStorage]
  );
  const setModel = useCallback(
    (model: string) => {
      store.setModel(model);
      store.setContextSize(prefsRef.current.contextSizes?.[model]);
      savePrefs({ model });
    },
    [store, savePrefs]
  );
  const setEffort = useCallback(
    (effort: string) => {
      store.setEffort(effort);
      savePrefs({ effort });
    },
    [store, savePrefs]
  );
  const setContextSize = useCallback(
    (size: number) => {
      store.setContextSize(size);
      const model = store.getState().model;
      if (model) {
        savePrefs({ contextSizes: { ...(prefsRef.current.contextSizes ?? {}), [model]: size } });
      }
    },
    [store, savePrefs]
  );

  // Follow the page the user is on (side chat only).
  useEffect(() => {
    if (!opts.trackPage) {
      return;
    }
    let seq = 0;
    const update = (pathname: string, search: string) => {
      if (pathname.startsWith(PLUGIN_BASE_URL)) {
        return;
      }
      const mine = ++seq;
      enrichContext(contextFromLocation(pathname, search)).then((ctx) => {
        if (mine === seq) {
          store.setPageContext(ctx);
        }
      });
    };
    const loc = locationService.getLocation();
    update(loc.pathname, loc.search);
    const sub = locationService.getLocationObservable().subscribe((l) => update(l.pathname, l.search));
    return () => sub.unsubscribe();
  }, [opts.trackPage, store]);

  const mutationApi = restricted.dashboardMutationAPI;

  /** The tools offered to the model (browser tools + Grafana MCP tools). */
  const buildTools = useCallback(
    async (model: string | undefined) => {
      const modelInfo = assistantConfig?.models.find((m) => m.id === model);
      const dsList = await datasources();
      const clientTools: ClientTool[] = buildClientTools({
        datasourceTypeOf: (uid) => dsList.find((d) => d.uid === uid)?.type,
        mutationApi,
        functions: extensions.functions,
        skills: extensions.skills,
        userStorage,
        capture: modelInfo?.vision ? capturePage : undefined,
      });
      const rawMcpTools = client ? (await client.listTools()).tools : [];
      const allMcpTools = mcp.convertToolsToOpenAI(
        rawMcpTools.filter(
          (t) => isReadOnlyTool(t) && (t.name !== 'get_panel_image' || canRenderPanels(Boolean(modelInfo?.vision)))
        )
      );
      const mcpTools = filterToolsByAvailability(allMcpTools, await datasourceTypes(), await installedApps());
      const clientNames = new Set(clientTools.map((t) => t.definition.function.name));
      const tools = [
        ...clientTools.map((t) => t.definition),
        ...mcpTools.filter((t) => !clientNames.has(t.function.name)),
      ];
      return { clientTools, clientNames, tools, modelInfo };
    },
    [assistantConfig, mutationApi, extensions, userStorage, client]
  );

  // Development builds only: lets scripts call the browser tools directly
  // (dev/compat-test.mjs runs every tool against each Grafana version).
  useEffect(() => {
    if (process.env.NODE_ENV !== 'development') {
      return;
    }
    let cancelled = false;
    buildTools(state.model)
      .then(({ clientTools }) => {
        if (cancelled) {
          return;
        }
        (window as unknown as Record<string, unknown>).__assistantTools = {
          names: clientTools.map((t) => t.definition.function.name),
          run: (name: string, args: Record<string, unknown> = {}) => {
            const t = clientTools.find((x) => x.definition.function.name === name);
            return t
              ? t.run(args, new AbortController().signal)
              : Promise.resolve({ text: `no tool ${name}`, isError: true });
          },
        };
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [buildTools, state.model]);

  // Tool definitions for the context meter (refreshed when the model changes).
  const [toolDefs, setToolDefs] = useState<unknown[]>([]);
  useEffect(() => {
    let cancelled = false;
    buildTools(state.model)
      .then((t) => !cancelled && setToolDefs(t.tools))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [buildTools, state.model]);

  const env: SendEnv = useMemo(
    () => ({
      snapshot: async () => {
        const text = JSON.stringify(await currentView(mutationApi));
        return text.length > 30000 ? `${text.slice(0, 30000)}…[truncated]` : text;
      },
      compact: async (conversation, { force, next }, signal) => {
        const model = store.getState().model;
        const modelInfo = assistantConfig?.models.find((m) => m.id === model);
        const size = effectiveContextSize(modelInfo, store.getState().contextSize);
        const budget = size - outputReserve(size);
        const fixed =
          estimateTokens(toolDefs) +
          estimateTokens(rulesForPrompt(assistantConfig?.orgRules ?? [])) +
          estimateTokens(rulesForPrompt(userRules)) +
          1500;
        const history = modelHistory(conversation.messages, conversation.compaction);
        const total = fixed + messagesTokens(history) + (next ? messagesTokens([next]) : 0);
        if (!force && total <= COMPACT_AT * budget) {
          return null;
        }
        const from = conversation.compaction?.upTo ?? 0;
        const cut = compactionCut(conversation.messages, from, Math.max(2000, KEEP_RECENT * budget - fixed));
        if (cut <= from) {
          return null;
        }
        const input = [
          conversation.compaction ? `Earlier summary:\n${conversation.compaction.summary}` : '',
          transcript(conversation.messages.slice(from, cut)),
        ]
          .filter(Boolean)
          .join('\n\n---\n\n');
        const turn = await streamCompletion(
          {
            model,
            effort: 'none',
            messages: [
              { role: 'system', content: SUMMARIZER_PROMPT },
              { role: 'user', content: input },
            ],
          },
          () => {},
          signal
        );
        const summary = turn.content.trim();
        if (!summary) {
          return null;
        }
        return {
          summary,
          upTo: cut,
          at: Date.now(),
          tokensBefore: messagesTokens(conversation.messages.slice(0, cut)),
        };
      },
      makeDeps: async ({ model, effort, contextSize, mode, skill, context }): Promise<AgentDeps> => {
        const { clientTools, clientNames, tools, modelInfo } = await buildTools(model);
        const size = effectiveContextSize(modelInfo, contextSize);
        const orgRulesText = rulesForPrompt(assistantConfig?.orgRules ?? []);
        const skillInfo = findSkill(extensions.skills, skill);
        const prompt = systemPrompt({
          userName: user.name || user.login,
          userRole: user.orgRole,
          now: new Date(),
          timezone: userTimezone(user.timezone),
          mode,
          userRules,
          contributedModes: extensions.modes,
          skill: skillInfo,
          availableSkills: extensions.skills,
          context: [...pageItems.map(formatItem), ...context],
          // The mutation API exists on every page; a dashboard is open only on a dashboard page.
          canEditOpenDashboard: Boolean(mutationApi && clientNames.has('edit_dashboard') && onDashboardPath()),
          canSee: clientNames.has('look_at_dashboard'),
        });
        // Fixed part of every request; the conversation gets what's left.
        const fixed =
          estimateTokens(prompt) + estimateTokens(tools) + estimateTokens(orgRulesText) + outputReserve(size);
        return {
          complete: async (messages, onUpdate, signal, opts) => {
            const fit = fitMessages(messages, Math.max(1000, size - fixed));
            const estimated = fixed - outputReserve(size) + messagesTokens(fit.messages);
            const turn = await streamCompletion(
              {
                model,
                effort,
                messages: [{ role: 'system', content: prompt }, ...fit.messages],
                tools: opts?.noTools ? undefined : tools,
              },
              onUpdate,
              signal
            );
            if (!turn.usage) {
              return turn;
            }
            calibrate(estimated, turn.usage.promptTokens);
            return {
              ...turn,
              usage: {
                ...turn.usage,
                contextSize: size,
                dropped: fit.dropped || undefined,
                shortened: fit.shortened || undefined,
              },
            };
          },
          callTool: async (name, args, signal) => {
            const local = clientTools.find((t) => t.definition.function.name === name);
            if (local) {
              return local.run(args, signal);
            }
            if (!client) {
              return { text: 'Grafana tools are unavailable', isError: true };
            }
            const result = (await client.callTool({ name, arguments: args }, undefined, { signal })) as {
              content?: McpContent[];
              isError?: boolean;
            };
            return mcpResult(result.content ?? [], Boolean(result.isError));
          },
          afterTool: (name, result) => {
            if (result.isError) {
              return;
            }
            const target = dashboardToOpen(name, result.text, locationService.getLocation().pathname);
            if (target) {
              goTo(target);
            }
          },
        };
      },
    }),
    [client, mutationApi, extensions, user, userRules, pageItems, assistantConfig, buildTools, store, toolDefs]
  );

  const send = useCallback(
    (text: string, retry = false) => {
      void store.send(text, env, { retry });
    },
    [store, env]
  );

  const open = useCallback((req: OpenRequest) => store.open(req, env), [store, env]);
  const compactNow = useCallback(() => store.compactNow(env), [store, env]);

  const { model, contextSize, mode, skill, context, attached, current, input } = state;
  const contextInfo = useMemo(
    () =>
      computeContextInfo({
        config: assistantConfig,
        model,
        contextSize,
        mode,
        skill,
        context,
        attached,
        current,
        input,
        user,
        extensions,
        canEdit: Boolean(mutationApi) && onDashboardPath(),
        pageItems,
        userRules,
        toolDefs,
      }),
    [
      assistantConfig,
      model,
      contextSize,
      mode,
      skill,
      context,
      attached,
      current,
      input,
      user,
      extensions,
      mutationApi,
      pageItems,
      userRules,
      toolDefs,
    ]
  );

  const ready = health.state === 'ok';
  return {
    store,
    state,
    health,
    ready,
    mcpEnabled,
    mcpError,
    send,
    open,
    userName: user.name || user.login,
    config: assistantConfig,
    userRules,
    saveUserRules,
    setModel,
    setEffort,
    setContextSize,
    contextInfo,
    compactNow,
    extensions,
    questions,
    components,
    pageItems,
    canEditDashboard: Boolean(mutationApi),
  };
}
