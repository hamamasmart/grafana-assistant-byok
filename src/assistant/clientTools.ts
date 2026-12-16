// Tools that run in the browser, next to Grafana's MCP tools: navigation,
// live dashboard editing (Grafana's Dashboard Mutation API), dashboard
// previews, and functions other plugins expose to the Assistant.

import { locationService } from '@grafana/runtime';
import { z } from 'zod';
import type { ToolResult } from './agent';
import type { Capture } from './capture';

export interface ToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ClientTool {
  definition: ToolDefinition;
  run: (args: Record<string, unknown>, signal: AbortSignal) => Promise<ToolResult>;
}

/** Grafana's Dashboard Mutation API (restricted API, granted to grafana-assistant-app). */
export interface DashboardMutationAPI {
  execute(mutation: { type: string; payload: unknown }): Promise<unknown>;
  getPayloadSchema(commandId: string): unknown;
  getAvailableCommands(): string[];
}

/** Functions other plugins expose on grafana-assistant-app/callback/v0-alpha. */
export interface FunctionNamespace {
  namespace: string;
  functions: Record<string, (...args: unknown[]) => unknown>;
}

/** Minimal user storage (usePluginUserStorage). */
export interface KeyValueStorage {
  setItem(key: string, value: string): Promise<void>;
}

export interface ClientToolEnv {
  mutationApi?: DashboardMutationAPI;
  functions?: FunctionNamespace[];
  userStorage?: KeyValueStorage;
  /** Tools passed in by callers (e.g. inline assistant `tools`, created with createTool). */
  extraTools?: ClientTool[];
  /** Takes a screenshot; only set when the selected model accepts images. */
  capture?: (opts: { panel?: string }, signal: AbortSignal) => Promise<Capture>;
}

export const LOOK_TOOL = 'look_at_dashboard';

function lookTool(capture: NonNullable<ClientToolEnv['capture']>): ClientTool {
  return {
    definition: {
      type: 'function',
      function: {
        name: LOOK_TOOL,
        description:
          'Take a screenshot of what the user sees and look at it: the open dashboard (all panels), one panel (by title or id), or the current page if it is not a dashboard. Use it to check how panels you created or changed actually look (empty panels, "No data", wrong units, unreadable legends, overlapping panels), to answer questions about what is on screen, and to spot visual anomalies in charts. It shows the page in the user\'s browser with the current time range, so open the dashboard first if needed. Prefer one panel when you only need one.',
        parameters: {
          type: 'object',
          properties: {
            panel: { type: 'string', description: 'Panel title or id; omit for the whole dashboard or page.' },
          },
        },
      },
    },
    run: async (args, signal) => {
      try {
        const shot = await capture(
          { panel: typeof args.panel === 'string' && args.panel ? args.panel : undefined },
          signal
        );
        return {
          text: `Screenshot of ${shot.description}, ${shot.width}×${shot.height} px. The image follows.`,
          historyText: `A screenshot of ${shot.description} was shown at the time (images aren't kept in the conversation history).`,
          image: shot.dataUrl,
          isError: false,
        };
      } catch (e) {
        if (signal.aborted) {
          throw e;
        }
        return fail(`Could not take a screenshot: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}

const ok = (text: string): ToolResult => ({ text, isError: false });
const fail = (text: string): ToolResult => ({ text, isError: true });

function stringify(v: unknown): string {
  if (typeof v === 'string') {
    return v;
  }
  try {
    return JSON.stringify(v, null, 2) ?? String(v);
  } catch {
    return String(v);
  }
}

/** Only in-app Grafana paths: "/d/abc", "/explore?...". */
export function safeGrafanaPath(path: unknown): string | null {
  if (typeof path !== 'string') {
    return null;
  }
  const p = path.trim();
  if (!p.startsWith('/') || p.startsWith('//')) {
    return null;
  }
  return p;
}

/** JSON Schema for a Grafana mutation command payload (zod schema from core). */
export function payloadJsonSchema(schema: unknown): unknown {
  if (!schema) {
    return null;
  }
  try {
    return z.toJSONSchema(schema as z.ZodType, { unrepresentable: 'any' });
  } catch {
    return { type: 'object', description: 'Payload schema unavailable; see the command name.' };
  }
}

function navigationTools(): ClientTool[] {
  return [
    {
      definition: {
        type: 'function',
        function: {
          name: 'navigate_to',
          description:
            'Open a page in Grafana for the user (the assistant stays open). Use a Grafana path such as "/d/<uid>", "/explore?...", "/alerting/list", "/dashboards". Use it after creating something so the user sees it.',
          parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        },
      },
      run: async (args) => {
        const path = safeGrafanaPath(args.path);
        if (!path) {
          return fail('path must be a Grafana path starting with "/"');
        }
        locationService.push(path);
        return ok(`Opened ${path}`);
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'open_dashboard',
          description: 'Open a dashboard by UID for the user (the assistant stays open).',
          parameters: { type: 'object', properties: { uid: { type: 'string' } }, required: ['uid'] },
        },
      },
      run: async (args) => {
        if (typeof args.uid !== 'string' || !args.uid) {
          return fail('uid is required');
        }
        locationService.push(`/d/${encodeURIComponent(args.uid)}`);
        return ok(`Opened dashboard ${args.uid}`);
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'get_current_page',
          description: 'The Grafana page the user is looking at right now (path, query, title).',
          parameters: { type: 'object', properties: {} },
        },
      },
      run: async () => {
        const loc = locationService.getLocation();
        return ok(stringify({ path: loc.pathname, query: loc.search, title: document.title }));
      },
    },
  ];
}

function mutationTools(api: DashboardMutationAPI): ClientTool[] {
  const commands = () => {
    try {
      return api.getAvailableCommands();
    } catch {
      return [];
    }
  };
  const available = commands();
  if (available.length === 0) {
    return [];
  }
  return [
    {
      definition: {
        type: 'function',
        function: {
          name: 'dashboard_commands',
          description:
            'Live-edit the dashboard that is open on screen (Grafana Dashboard Mutation API). Returns the payload JSON Schema of the given commands. Call it before dashboard_execute for any command you have not used yet. Available commands: ' +
            available.join(', '),
          parameters: {
            type: 'object',
            properties: { commands: { type: 'array', items: { type: 'string' } } },
            required: ['commands'],
          },
        },
      },
      run: async (args) => {
        const names = Array.isArray(args.commands) ? args.commands.map(String) : [];
        const out: Record<string, unknown> = {};
        for (const n of names) {
          out[n] = commands().includes(n) ? payloadJsonSchema(api.getPayloadSchema(n)) : 'not available here';
        }
        return ok(stringify(out));
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'dashboard_execute',
          description:
            'Run one Dashboard Mutation API command on the open dashboard, e.g. GET_DASHBOARD_INFO, LIST_PANELS, GET_SPEC, ADD_PANEL, UPDATE_PANEL, REMOVE_PANEL, ADD_VARIABLE, UNDO. Changes show up immediately and the user decides whether to save. Use START_BATCH/END_BATCH around several edits.',
          parameters: {
            type: 'object',
            properties: { command: { type: 'string' }, payload: { type: 'object' } },
            required: ['command'],
          },
        },
      },
      run: async (args) => {
        const command = String(args.command ?? '');
        if (!commands().includes(command)) {
          return fail(`Unknown or unavailable command "${command}". Available: ${commands().join(', ')}`);
        }
        // Edits stay unsaved: the user saves with Grafana's Save button.
        if (/SAVE|PUBLISH|DELETE_DASHBOARD/i.test(command)) {
          return fail(
            'The assistant does not save dashboards. Leave the changes unsaved and tell the user to save with the Save button.'
          );
        }
        try {
          const result = await api.execute({ type: command, payload: args.payload ?? {} });
          return ok(stringify(result ?? 'done'));
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    },
  ];
}

function functionTools(namespaces: FunctionNamespace[]): ClientTool[] {
  const list = namespaces.flatMap((n) => Object.keys(n.functions ?? {}).map((f) => `${n.namespace}.${f}`));
  if (list.length === 0) {
    return [];
  }
  return [
    {
      definition: {
        type: 'function',
        function: {
          name: 'call_plugin_function',
          description: 'Call a function another Grafana plugin exposes to the assistant. Available: ' + list.join(', '),
          parameters: {
            type: 'object',
            properties: {
              namespace: { type: 'string' },
              function: { type: 'string' },
              args: { type: 'array', items: {}, description: 'Positional arguments' },
            },
            required: ['namespace', 'function'],
          },
        },
      },
      run: async (args) => {
        const ns = namespaces.find((n) => n.namespace === args.namespace);
        const fn = ns?.functions?.[String(args.function)];
        if (!fn) {
          return fail(`No function ${String(args.namespace)}.${String(args.function)}`);
        }
        try {
          const result = await fn(...(Array.isArray(args.args) ? args.args : []));
          return ok(stringify(result ?? 'done'));
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    },
  ];
}

function previewTool(storage: KeyValueStorage): ClientTool {
  return {
    definition: {
      type: 'function',
      function: {
        name: 'preview_dashboard',
        description:
          'Show the user a draft dashboard without saving it (Grafana opens it as an assistant preview; the user can save it from there). Pass the full dashboard JSON model.',
        parameters: {
          type: 'object',
          properties: { dashboard: { type: 'object', description: 'Dashboard JSON (title, panels, ...)' } },
          required: ['dashboard'],
        },
      },
    },
    run: async (args) => {
      if (!args.dashboard || typeof args.dashboard !== 'object') {
        return fail('dashboard (JSON object) is required');
      }
      const key = `preview-${Date.now()}`;
      await storage.setItem(key, JSON.stringify(args.dashboard));
      // Core reads it back with loadAssistantPreviewDashboard(base64(key)).
      locationService.push(`/dashboard/assistant-preview/${encodeURIComponent(btoa(key))}`);
      return ok('Opened the dashboard preview for the user.');
    },
  };
}

export function buildClientTools(env: ClientToolEnv): ClientTool[] {
  return [
    ...navigationTools(),
    ...(env.mutationApi ? [...mutationTools(env.mutationApi), newDashboardTool()] : []),
    alertDraftTool(),
    ...(env.functions ? functionTools(env.functions) : []),
    // Previews only when live editing isn't available (the preview page has no Save button).
    ...(env.userStorage && !env.mutationApi ? [previewTool(env.userStorage)] : []),
    ...(env.capture ? [lookTool(env.capture)] : []),
    ...(env.extraTools ?? []),
  ];
}

/**
 * After a tool created or saved a dashboard, the dashboard to open for the
 * user (Grafana's update_dashboard returns its uid/url), unless it's already open.
 */
export function dashboardToOpen(toolName: string, resultText: string, currentPath: string): string | null {
  if (toolName !== 'update_dashboard') {
    return null;
  }
  let parsed: { uid?: unknown; url?: unknown } | null = null;
  try {
    parsed = JSON.parse(resultText);
  } catch {
    const m = resultText.match(/"uid"\s*:\s*"([^"]+)"/);
    parsed = m ? { uid: m[1] } : null;
  }
  const url = typeof parsed?.url === 'string' ? safeGrafanaPath(parsed.url) : null;
  const uid = typeof parsed?.uid === 'string' ? parsed.uid : null;
  const target = url ?? (uid ? `/d/${encodeURIComponent(uid)}` : null);
  if (!target) {
    return null;
  }
  const targetUid = uid ?? target.match(/^\/d\/([^/?]+)/)?.[1];
  if (targetUid && currentPath.startsWith(`/d/${targetUid}`)) {
    return null;
  }
  return target;
}

export const ALERT_DRAFT_TOOL = 'draft_alert_rule';

function pairs(v: unknown): Array<{ key: string; value: string }> {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? Object.entries(v as Record<string, unknown>)
        .filter(([, value]) => value !== undefined && value !== null && value !== '')
        .map(([key, value]) => ({ key, value: String(value) }))
    : [];
}

/** The new-alert-rule form URL with the rule filled in (Grafana's `defaults` parameter; nothing is saved). */
export function alertDraftUrl(args: Record<string, unknown>): string {
  const contactPoint = typeof args.contact_point === 'string' && args.contact_point ? args.contact_point : undefined;
  const values: Record<string, unknown> = {
    name: args.title,
    type: 'grafana-alerting',
    queries: args.data,
    condition: args.condition,
    folder:
      typeof args.folder_uid === 'string' && args.folder_uid
        ? { uid: args.folder_uid, title: String(args.folder_title ?? '') }
        : undefined,
    group: args.group,
    evaluateEvery: args.evaluate_every,
    evaluateFor: args.pending_period,
    labels: pairs(args.labels),
    annotations: pairs(args.annotations),
    noDataState: args.no_data_state,
    execErrState: args.exec_err_state,
    manualRouting: Boolean(contactPoint),
    contactPoints: contactPoint
      ? {
          grafana: {
            selectedContactPoint: contactPoint,
            overrideGrouping: false,
            groupBy: [],
            overrideTimings: false,
            groupWaitValue: '',
            groupIntervalValue: '',
            repeatIntervalValue: '',
            muteTimeIntervals: [],
          },
        }
      : undefined,
  };
  const clean = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined && v !== ''));
  return `/alerting/new/alerting?defaults=${encodeURIComponent(JSON.stringify(clean))}`;
}

function alertDraftTool(): ClientTool {
  return {
    definition: {
      type: 'function',
      function: {
        name: ALERT_DRAFT_TOOL,
        description:
          'Open Grafana\'s new alert rule form filled in with a rule, WITHOUT saving it. The user reviews it and clicks Save. Use this for new alert rules unless the user explicitly asked you to save the rule. `data` is the Grafana-managed alert query list, in the same format as an existing rule\'s data (read one with alerting_rules_read): usually the data query (refId A, datasourceUid, relativeTimeRange {from: seconds, to: 0}, model), a reduce expression (B, datasourceUid "__expr__", model {type: "reduce", expression: "A", reducer: "last"}) and a threshold expression (C, model {type: "threshold", expression: "B", conditions: [{evaluator: {type: "gt", params: [value]}}]}), with condition "C".',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Rule name.' },
            data: {
              type: 'array',
              items: { type: 'object' },
              description: 'Alert queries and expressions (Grafana-managed rule data).',
            },
            condition: { type: 'string', description: 'refId of the condition, e.g. "C".' },
            folder_uid: { type: 'string' },
            folder_title: { type: 'string' },
            group: { type: 'string', description: 'Evaluation group name.' },
            evaluate_every: { type: 'string', description: 'Group evaluation interval, e.g. "1m".' },
            pending_period: {
              type: 'string',
              description: 'How long the condition must hold before firing, e.g. "5m".',
            },
            labels: { type: 'object', description: 'Label key/values.' },
            annotations: { type: 'object', description: 'e.g. {summary, description, runbook_url}.' },
            no_data_state: { type: 'string', enum: ['NoData', 'Alerting', 'OK', 'KeepLast'] },
            exec_err_state: { type: 'string', enum: ['Error', 'Alerting', 'OK', 'KeepLast'] },
            contact_point: { type: 'string', description: 'Contact point name to notify (simplified routing).' },
          },
          required: ['title', 'data', 'condition'],
        },
      },
    },
    run: async (args) => {
      if (!Array.isArray(args.data) || args.data.length === 0 || typeof args.title !== 'string') {
        return fail('title, data (non-empty array) and condition are required.');
      }
      locationService.push(alertDraftUrl(args));
      return ok(
        `Opened the new alert rule form filled in with "${args.title}". Nothing is saved: the user reviews the rule there and clicks Save. Tell them to check the query preview and the threshold.`
      );
    },
  };
}

export const NEW_DASHBOARD_TOOL = 'new_dashboard';

/** Opens a new, unsaved dashboard to build live (the user saves it, as with any new dashboard). */
function newDashboardTool(): ClientTool {
  return {
    definition: {
      type: 'function',
      function: {
        name: NEW_DASHBOARD_TOOL,
        description:
          "Open a new, empty, unsaved dashboard in front of the user (like Dashboards > New). Then build it live with dashboard_execute (e.g. set the title, add panels). Nothing is saved: the user saves it with Grafana's Save button when they're happy.",
        parameters: {
          type: 'object',
          properties: {
            folder_uid: { type: 'string', description: 'Folder to propose when the user saves (optional).' },
          },
        },
      },
    },
    run: async (args, signal) => {
      const folder =
        typeof args.folder_uid === 'string' && args.folder_uid
          ? `?folderUid=${encodeURIComponent(args.folder_uid)}`
          : '';
      locationService.push(`/dashboard/new${folder}`);
      // Give the new dashboard a moment to load before it's edited.
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, 1500);
        signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
      return ok(
        'A new unsaved dashboard is open. Build it with dashboard_execute (list the commands with dashboard_commands first). Do not save it; tell the user to save it with the Save button.'
      );
    },
  };
}
