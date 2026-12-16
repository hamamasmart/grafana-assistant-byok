// Tools that run in the browser, next to Grafana's MCP tools: navigation,
// live dashboard editing (Grafana's Dashboard Mutation API), dashboard
// previews, and functions other plugins expose to the Assistant.

import { getAppEvents, locationService } from '@grafana/runtime';
import { PLUGIN_BASE_URL, SIDEBAR_TITLE, PLUGIN_ID } from '../constants';
import { z } from 'zod';
import type { ToolResult } from './agent';
import type { Capture } from './capture';
import { DatasourceTypeOf, classicToV2, v2ToClassic } from './dashboardJson';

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
  /** Data source type by UID (to convert dashboard JSON). */
  datasourceTypeOf?: DatasourceTypeOf;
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

/**
 * Navigates for the user. From the assistant's full page, the page itself goes
 * away, so the side chat opens on the new page to keep the conversation visible.
 */
export function goTo(path: string) {
  const fromChatPage = locationService.getLocation().pathname.startsWith(PLUGIN_BASE_URL);
  locationService.push(path);
  if (fromChatPage) {
    getAppEvents().publish({
      type: 'open-extension-sidebar',
      payload: { pluginId: PLUGIN_ID, componentTitle: SIDEBAR_TITLE, props: {} },
    });
  }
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

function navigationTools(api?: DashboardMutationAPI): ClientTool[] {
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
        goTo(path);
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
      run: async (args, signal) => {
        if (typeof args.uid !== 'string' || !args.uid) {
          return fail('uid is required');
        }
        goTo(`/d/${encodeURIComponent(args.uid)}`);
        if (!api) {
          return ok(`Opened dashboard ${args.uid}`);
        }
        await waitForDashboard(api, signal);
        return ok(`Opened dashboard ${args.uid}. Read it with get_open_dashboard before changing it.`);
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

/** Planning commands put the dashboard into a read-only "plan preview"; the assistant edits directly instead. */
const HIDDEN_COMMANDS = new Set(['RENDER_PLAN', 'END_PLANNING', 'GET_PLAN']);

/** The commands of the dashboard open right now (none when no dashboard is open). */
export function liveCommands(api: DashboardMutationAPI): string[] {
  try {
    return api.getAvailableCommands().filter((c) => !HIDDEN_COMMANDS.has(c));
  } catch {
    return [];
  }
}

/** Waits until a dashboard is open and editable (its commands are registered), up to `ms`. */
export async function waitForDashboard(api: DashboardMutationAPI, signal: AbortSignal, ms = 10000): Promise<string[]> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const cmds = liveCommands(api);
    if (cmds.includes('ADD_PANEL')) {
      return cmds;
    }
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, 200);
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });
  }
  return liveCommands(api);
}

function mutationTools(api: DashboardMutationAPI, typeOf: DatasourceTypeOf = () => undefined): ClientTool[] {
  return dashboardJsonTools(api, typeOf);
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
      goTo(`/dashboard/assistant-preview/${encodeURIComponent(btoa(key))}`);
      return ok('Opened the dashboard preview for the user.');
    },
  };
}

export function buildClientTools(env: ClientToolEnv): ClientTool[] {
  return [
    ...navigationTools(env.mutationApi),
    ...(env.mutationApi ? mutationTools(env.mutationApi, env.datasourceTypeOf) : []),
    alertDraftTool(),
    alertEditTool(),
    contactPointFormTool(),
    silenceFormTool(),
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

/** The new-alert-rule form URL with the rule filled in (Grafana's `defaults` parameter; nothing is saved). */
export function alertDraftUrl(args: Record<string, unknown>): string {
  const values = { type: 'grafana-alerting', ...ruleFormChanges(args) };
  return `/alerting/new/alerting?defaults=${encodeURIComponent(JSON.stringify(values))}`;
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
      goTo(alertDraftUrl(args));
      return ok(
        `Opened the new alert rule form filled in with "${args.title}". Nothing is saved: the user reviews the rule there and clicks Save. Tell them to check the query preview and the threshold.`
      );
    },
  };
}

async function run(
  api: DashboardMutationAPI,
  type: string,
  payload: unknown = {}
): Promise<{ success?: boolean; data?: any; error?: string }> {
  const r = (await api.execute({ type, payload })) as { success?: boolean; data?: any; error?: string } | undefined;
  return r ?? {};
}

/** Build or replace a dashboard in one call from classic JSON, unsaved; read the open one as classic JSON. */
function dashboardJsonTools(api: DashboardMutationAPI, typeOf: DatasourceTypeOf): ClientTool[] {
  return [
    {
      definition: {
        type: 'function',
        function: {
          name: 'apply_dashboard',
          description:
            'Create or change a dashboard in ONE call. Either `dashboard`: classic Grafana dashboard JSON (the format of Grafana\'s dashboard API): title, description, tags, time {from, to}, refresh, panels [{id, type, title, gridPos {x, y, w, h} (24 columns), datasource {type, uid}, targets [...], fieldConfig {defaults {unit, ...}, overrides}, options, transformations}], rows as panels of type "row". With new: true it opens a new dashboard first; otherwise it replaces the dashboard open on screen (read it first with get_open_dashboard and keep what you weren\'t asked to change). Or, for small changes to the open dashboard, `operations`: a list of JSON Patch operations on its classic JSON (as returned by get_open_dashboard), e.g. {op: "replace", path: "/panels/id=4/fieldConfig/defaults/unit", value: "percent"}; "id=N" selects the panel with that id, "-" appends. The result is live and UNSAVED: the user reviews it and saves with Grafana\'s Save button. Returns panel errors, if any.',
          parameters: {
            type: 'object',
            properties: {
              dashboard: { type: 'object', description: 'Classic dashboard JSON (no uid/version needed).' },
              operations: {
                type: 'array',
                description: 'JSON Patch operations on the open dashboard (instead of dashboard).',
                items: {
                  type: 'object',
                  properties: {
                    op: { type: 'string', enum: ['add', 'replace', 'remove'] },
                    path: { type: 'string' },
                    value: {},
                  },
                  required: ['op', 'path'],
                },
              },
              new: { type: 'boolean', description: 'Open a new dashboard and build it there.' },
            },
          },
        },
      },
      run: async (args, signal) => {
        let dash = args.dashboard as Record<string, any> | undefined;
        if (Array.isArray(args.operations) && !dash) {
          if (!liveCommands(api).includes('GET_SPEC')) {
            return fail('No dashboard is open to patch. Open it with open_dashboard first.');
          }
          const current = await run(api, 'GET_SPEC');
          if (!current.success || !current.data?.spec) {
            return fail(current.error ?? 'Could not read the open dashboard.');
          }
          try {
            dash = applyPatch(v2ToClassic(current.data.spec), args.operations as PatchOp[]);
          } catch (e) {
            return fail(
              `${e instanceof Error ? e.message : String(e)}. Read the dashboard with get_open_dashboard to check the paths.`
            );
          }
        }
        if (!dash || typeof dash !== 'object' || Array.isArray(dash)) {
          return fail('Pass dashboard (classic dashboard JSON) or operations (JSON Patch on the open dashboard).');
        }
        let cmds = liveCommands(api);
        const isNew = Boolean(args.new) || (!Array.isArray(args.operations) && !cmds.includes('APPLY_SPEC'));
        if (isNew) {
          goTo('/dashboard/new');
          cmds = await waitForDashboard(api, signal);
        }
        if (!cmds.includes('APPLY_SPEC')) {
          return fail(
            'No editable dashboard is open (APPLY_SPEC unavailable). Open the dashboard first with open_dashboard, or pass new: true.'
          );
        }
        const { spec, warnings } = classicToV2(JSON.parse(JSON.stringify(dash)), typeOf);
        if (!isNew) {
          // Keep what the classic JSON doesn't carry back (variables, annotations).
          try {
            const current = await run(api, 'GET_SPEC');
            const cur = current.data?.spec;
            if (cur && !dash.templating) {
              spec.variables = cur.variables ?? [];
            }
            if (cur?.annotations?.length) {
              spec.annotations = cur.annotations;
            }
          } catch {
            // keep the converted defaults
          }
        }
        let applied: { success?: boolean; error?: string };
        try {
          applied = await run(api, 'APPLY_SPEC', { spec, validate: true });
        } catch (e) {
          return fail(`APPLY_SPEC failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        if (!applied.success) {
          return fail(
            `The dashboard was not applied: ${applied.error ?? 'unknown error'}. Fix the JSON and call apply_dashboard again.`
          );
        }
        const panels = Object.keys(spec.elements).length;
        const lines = [
          `Applied "${spec.title}" (${panels} panels, time ${spec.timeSettings.from} to ${spec.timeSettings.to}). It is UNSAVED: tell the user to review it and click Save.`,
          ...warnings.map((w) => `Warning: ${w}`),
        ];
        if (liveCommands(api).includes('GET_PANEL_ERRORS')) {
          await new Promise((r) => setTimeout(r, 2500));
          try {
            const errs = await run(api, 'GET_PANEL_ERRORS');
            const text = JSON.stringify(errs.data ?? {});
            if (errs.success && text && !/^(\{\}|\[\]|\{"errors":\[\]\}|\{"panels":\[\]\})$/.test(text)) {
              lines.push(`Panel errors (fix them and apply again): ${text.slice(0, 3000)}`);
            } else {
              lines.push('No panel errors reported.');
            }
          } catch {
            // ignore
          }
        }
        return ok(lines.join('\n'));
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'get_open_dashboard',
          description:
            'The dashboard open on screen, including unsaved changes, as classic dashboard JSON. Read it before changing a dashboard with apply_dashboard.',
          parameters: { type: 'object', properties: {} },
        },
      },
      run: async () => {
        if (!liveCommands(api).includes('GET_SPEC')) {
          return fail('No dashboard is open. Open one with open_dashboard first.');
        }
        try {
          const r = await run(api, 'GET_SPEC');
          if (!r.success || !r.data?.spec) {
            return fail(r.error ?? 'Could not read the dashboard.');
          }
          return ok(JSON.stringify(v2ToClassic(r.data.spec)));
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    },
  ];
}

export interface PatchOp {
  op: 'add' | 'replace' | 'remove';
  path: string;
  value?: unknown;
}

/** JSON Patch (add/replace/remove) with "id=N" path segments selecting array items by id. */
export function applyPatch<T>(doc: T, ops: PatchOp[]): T {
  const out = JSON.parse(JSON.stringify(doc));
  for (const op of ops) {
    const parts = String(op.path ?? '')
      .split('/')
      .slice(1)
      .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
    if (parts.length === 0) {
      throw new Error(`Invalid path "${op.path}"`);
    }
    let parent: any = out;
    const resolve = (container: any, key: string) => {
      if (Array.isArray(container)) {
        const m = key.match(/^id=(.+)$/);
        if (m) {
          const idx = container.findIndex((x) => x && String(x.id) === m[1]);
          if (idx === -1) {
            throw new Error(`No item with id ${m[1]} at "${op.path}"`);
          }
          return idx;
        }
        if (key === '-') {
          return container.length;
        }
        const idx = Number(key);
        if (!Number.isInteger(idx)) {
          throw new Error(`"${key}" is not an array index in "${op.path}"`);
        }
        return idx;
      }
      return key;
    };
    for (const key of parts.slice(0, -1)) {
      const k = resolve(parent, key);
      if (parent[k] === undefined || parent[k] === null) {
        if (op.op === 'remove') {
          throw new Error(`Path not found: "${op.path}"`);
        }
        parent[k] = {};
      }
      parent = parent[k];
    }
    const last = resolve(parent, parts[parts.length - 1]);
    if (op.op === 'remove') {
      if (Array.isArray(parent)) {
        parent.splice(Number(last), 1);
      } else {
        delete parent[last];
      }
    } else if (op.op === 'add' && Array.isArray(parent)) {
      parent.splice(Number(last), 0, op.value);
    } else if (op.op === 'add' || op.op === 'replace') {
      parent[last] = op.value;
    } else {
      throw new Error(`Unsupported op "${(op as PatchOp).op}"`);
    }
  }
  return out;
}

export const ALERT_EDIT_TOOL = 'edit_alert_rule';

/** react-hook-form methods of the alert rule form on the page (found through its React fiber). */
interface RuleFormMethods {
  getValues: (name?: string) => any;
  setValue: (name: string, value: unknown, opts?: Record<string, boolean>) => void;
  trigger?: (name?: string) => Promise<boolean>;
}

/** The react-hook-form methods of a form on the page whose values match `is`. */
function findForm(is: (values: Record<string, any>) => boolean): RuleFormMethods | null {
  for (const form of Array.from(document.querySelectorAll('form'))) {
    const key = Object.keys(form).find((k) => k.startsWith('__reactFiber$'));
    let fiber = key ? (form as any)[key] : null;
    for (let depth = 0; fiber && depth < 200; depth++, fiber = fiber.return) {
      for (const v of [fiber.memoizedProps?.value, fiber.memoizedProps]) {
        if (v && typeof v.setValue === 'function' && typeof v.getValues === 'function' && v.control) {
          const values = v.getValues();
          if (values && typeof values === 'object' && is(values)) {
            return v as RuleFormMethods;
          }
        }
      }
    }
  }
  return null;
}

/** Waits (up to 15 s) for a form to be on the page. */
async function waitForForm(
  is: (values: Record<string, any>) => boolean,
  signal: AbortSignal
): Promise<RuleFormMethods | null> {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const form = findForm(is);
    if (form) {
      return form;
    }
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, 250);
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });
  }
  return null;
}

/** Sets form fields as if the user typed them (marked dirty, validated). */
async function fill(form: RuleFormMethods, changes: Record<string, unknown>) {
  for (const [field, value] of Object.entries(changes)) {
    form.setValue(field, value, { shouldDirty: true, shouldTouch: true, shouldValidate: true });
  }
  await form.trigger?.();
}

const FORM_FAILED =
  "The form is open, but its fields couldn't be filled in automatically. Tell the user exactly which fields to change.";

/** Form field values for the friendly change arguments (shared with draft_alert_rule). */
export function ruleFormChanges(args: Record<string, unknown>, current?: Record<string, any>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const set = (k: string, v: unknown) => {
    if (v !== undefined && v !== null && v !== '') {
      out[k] = v;
    }
  };
  set('name', args.title);
  set('queries', Array.isArray(args.data) && args.data.length ? args.data : undefined);
  set('condition', args.condition);
  if (typeof args.folder_uid === 'string' && args.folder_uid) {
    out.folder = { uid: args.folder_uid, title: String(args.folder_title ?? '') };
  }
  set('group', args.group);
  set('evaluateEvery', args.evaluate_every);
  set('evaluateFor', args.pending_period);
  set('noDataState', args.no_data_state);
  set('execErrState', args.exec_err_state);
  if (typeof args.paused === 'boolean') {
    out.isPaused = args.paused;
  }
  // Labels/annotations: merge into the current ones; null removes a key.
  for (const [arg, field] of [
    ['labels', 'labels'],
    ['annotations', 'annotations'],
  ] as const) {
    const changes = args[arg];
    if (changes && typeof changes === 'object' && !Array.isArray(changes)) {
      const merged = new Map<string, string>(
        (Array.isArray(current?.[field]) ? current![field] : [])
          .filter((p: { key?: string }) => p?.key)
          .map((p: { key: string; value: string }) => [p.key, p.value])
      );
      for (const [k, v] of Object.entries(changes as Record<string, unknown>)) {
        if (v === null) {
          merged.delete(k);
        } else {
          merged.set(k, String(v));
        }
      }
      out[field] = Array.from(merged, ([key, value]) => ({ key, value }));
    }
  }
  if (typeof args.contact_point === 'string' && args.contact_point) {
    out.manualRouting = true;
    out.contactPoints = {
      grafana: {
        selectedContactPoint: args.contact_point,
        overrideGrouping: false,
        groupBy: [],
        overrideTimings: false,
        groupWaitValue: '',
        groupIntervalValue: '',
        repeatIntervalValue: '',
        muteTimeIntervals: [],
      },
    };
  }
  return out;
}

function alertEditTool(): ClientTool {
  return {
    definition: {
      type: 'function',
      function: {
        name: ALERT_EDIT_TOOL,
        description:
          "Change an existing Grafana-managed alert rule WITHOUT saving: opens the rule's edit form with your changes filled in; the user reviews them and clicks Save. Pass only what changes. Labels and annotations are merged into the existing ones (null removes a key); `data` replaces all queries/expressions (same format as alerting_rules_read returns), e.g. to change a threshold send the full data with the new threshold. Read the rule first with alerting_rules_read.",
        parameters: {
          type: 'object',
          properties: {
            uid: { type: 'string', description: 'Alert rule UID.' },
            title: { type: 'string' },
            data: {
              type: 'array',
              items: { type: 'object' },
              description: 'All queries and expressions (replaces them).',
            },
            condition: { type: 'string' },
            folder_uid: { type: 'string' },
            folder_title: { type: 'string' },
            group: { type: 'string' },
            evaluate_every: { type: 'string' },
            pending_period: { type: 'string' },
            labels: { type: 'object', description: 'Label changes, merged (null removes).' },
            annotations: {
              type: 'object',
              description: 'Annotation changes, e.g. {summary, description}, merged (null removes).',
            },
            no_data_state: { type: 'string', enum: ['NoData', 'Alerting', 'OK', 'KeepLast'] },
            exec_err_state: { type: 'string', enum: ['Error', 'Alerting', 'OK', 'KeepLast'] },
            contact_point: { type: 'string' },
            paused: { type: 'boolean' },
          },
          required: ['uid'],
        },
      },
    },
    run: async (args, signal) => {
      if (typeof args.uid !== 'string' || !args.uid) {
        return fail('uid is required.');
      }
      goTo(`/alerting/${encodeURIComponent(args.uid)}/edit`);
      const form = await waitForForm((v) => 'queries' in v && 'name' in v, signal);
      if (!form) {
        return fail(FORM_FAILED);
      }
      const changes = ruleFormChanges(args, form.getValues());
      const fields = Object.keys(changes);
      if (fields.length === 0) {
        return ok('The edit form is open; no changes were given.');
      }
      await fill(form, changes);
      return ok(
        `Opened the edit form of alert rule ${args.uid} with these fields changed: ${fields.join(', ')}. Nothing is saved: the user reviews the changes and clicks Save.`
      );
    },
  };
}

/** Grafana-managed contact points (receivers): title -> resource name (the edit URL's id). */
async function receiverIdByTitle(title: string): Promise<string | undefined> {
  try {
    const res = await fetch('/apis/notifications.alerting.grafana.app/v1beta1/namespaces/default/receivers', {
      credentials: 'same-origin',
    });
    const body = (await res.json()) as { items?: Array<{ metadata?: { name?: string }; spec?: { title?: string } }> };
    return body.items?.find((r) => r.spec?.title === title)?.metadata?.name;
  } catch {
    return undefined;
  }
}

function contactPointFormTool(): ClientTool {
  return {
    definition: {
      type: 'function',
      function: {
        name: 'contact_point_form',
        description:
          'Create or change a contact point WITHOUT saving: opens Grafana\'s contact point form filled in; the user reviews and clicks Save. Pass existing_name to edit that contact point (omit it for a new one). integrations replaces the list of integrations: [{type: "email"|"telegram"|"webhook"|"slack"|…, settings: {...}, secure_settings: {...secrets such as bottoken, url for slack}, disable_resolve_message}]. Read contact points first with alerting_manage_routing.',
        parameters: {
          type: 'object',
          properties: {
            existing_name: { type: 'string', description: 'Name of the contact point to edit; omit to create one.' },
            name: { type: 'string', description: 'Name (new name when editing).' },
            integrations: { type: 'array', items: { type: 'object' } },
          },
        },
      },
    },
    run: async (args, signal) => {
      let path = '/alerting/notifications/receivers/new?alertmanager=grafana';
      if (typeof args.existing_name === 'string' && args.existing_name) {
        const id = await receiverIdByTitle(args.existing_name);
        if (!id) {
          return fail(`No contact point named "${args.existing_name}". Check the names with alerting_manage_routing.`);
        }
        path = `/alerting/notifications/receivers/${encodeURIComponent(id)}/edit?alertmanager=grafana`;
      }
      goTo(path);
      const form = await waitForForm((v) => 'items' in v && 'name' in v, signal);
      if (!form) {
        return fail(FORM_FAILED);
      }
      const changes: Record<string, unknown> = {};
      if (typeof args.name === 'string' && args.name) {
        changes.name = args.name;
      }
      if (Array.isArray(args.integrations)) {
        changes.items = (args.integrations as Array<Record<string, any>>).map((it, i) => ({
          __id: `assistant-${Date.now()}-${i}`,
          type: it.type ?? 'email',
          settings: it.settings ?? {},
          secureSettings: it.secure_settings ?? it.secureSettings ?? {},
          secureFields: {},
          disableResolveMessage: Boolean(it.disable_resolve_message ?? it.disableResolveMessage),
        }));
      }
      await fill(form, changes);
      return ok(
        `Opened the ${args.existing_name ? `contact point "${args.existing_name}"` : 'new contact point form'} with ${Object.keys(changes).join(', ') || 'no'} changes filled in. Nothing is saved: the user reviews it (they can use Test) and clicks Save.`
      );
    },
  };
}

function silenceFormTool(): ClientTool {
  return {
    definition: {
      type: 'function',
      function: {
        name: 'silence_form',
        description:
          'Create or change an alert silence WITHOUT saving: opens Grafana\'s silence form filled in; the user reviews and clicks Save. Pass silence_id to edit an existing silence (from alerting_silences_read). matchers replaces the matchers: [{name, value, operator: "="|"!="|"=~"|"!~"}], e.g. {name: "alertname", value: "pH too low"}. duration like "2h" or "1d" starts now.',
        parameters: {
          type: 'object',
          properties: {
            silence_id: { type: 'string' },
            matchers: { type: 'array', items: { type: 'object' } },
            comment: { type: 'string' },
            duration: { type: 'string', description: 'e.g. "2h", "1d"; starts now.' },
            starts_at: { type: 'string', description: 'RFC3339 (instead of duration).' },
            ends_at: { type: 'string', description: 'RFC3339 (instead of duration).' },
          },
        },
      },
    },
    run: async (args, signal) => {
      const id = typeof args.silence_id === 'string' && args.silence_id ? args.silence_id : '';
      goTo(
        id
          ? `/alerting/silence/${encodeURIComponent(id)}/edit?alertmanager=grafana`
          : '/alerting/silence/new?alertmanager=grafana'
      );
      const form = await waitForForm((v) => 'matchers' in v && 'comment' in v, signal);
      if (!form) {
        return fail(FORM_FAILED);
      }
      const changes: Record<string, unknown> = {};
      if (Array.isArray(args.matchers)) {
        changes.matchers = (args.matchers as Array<Record<string, any>>).map((m) => ({
          name: String(m.name ?? ''),
          value: String(m.value ?? ''),
          operator: m.operator ?? (m.isRegex ? '=~' : '='),
        }));
      }
      if (typeof args.comment === 'string') {
        changes.comment = args.comment;
      }
      const ms = typeof args.duration === 'string' ? durationMs(args.duration) : undefined;
      if (ms) {
        const start = new Date();
        changes.startsAt = start.toISOString();
        changes.endsAt = new Date(start.getTime() + ms).toISOString();
        changes.duration = args.duration;
      } else {
        if (typeof args.starts_at === 'string') {
          changes.startsAt = args.starts_at;
        }
        if (typeof args.ends_at === 'string') {
          changes.endsAt = args.ends_at;
        }
      }
      await fill(form, changes);
      return ok(
        `Opened the ${id ? `silence ${id}` : 'new silence form'} with ${Object.keys(changes).join(', ') || 'no'} changes filled in. Nothing is saved: the user checks the affected alerts preview and clicks Save.`
      );
    },
  };
}

/** "90m", "2h", "1d", "1w", "1h30m" -> milliseconds. */
export function durationMs(text: string): number | undefined {
  const units: Record<string, number> = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 };
  let total = 0;
  const re = /(\d+(?:\.\d+)?)\s*([smhdw])/g;
  let m: RegExpExecArray | null;
  let matched = '';
  while ((m = re.exec(text.trim()))) {
    total += parseFloat(m[1]) * units[m[2]];
    matched += m[0];
  }
  return total > 0 && matched.replace(/\s/g, '') === text.trim().replace(/\s/g, '') ? total : undefined;
}
