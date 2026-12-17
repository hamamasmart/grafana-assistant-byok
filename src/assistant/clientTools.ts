// Tools that run in the browser, next to Grafana's MCP tools: navigation,
// live dashboard editing (Grafana's Dashboard Mutation API), dashboard
// previews, and functions other plugins expose to the Assistant.

import { config, getAppEvents, locationService } from '@grafana/runtime';
import { PLUGIN_BASE_URL, SIDEBAR_TITLE, PLUGIN_ID, grafanaPath } from '../constants';
import { z } from 'zod';
import { type ToolResult, truncate } from './agent';
import type { Capture } from './capture';
import type { SkillInfo } from './prompt';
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
  /** Skills plugins provide (load_skill). */
  skills?: SkillInfo[];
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

/**
 * Navigates and waits until Grafana is really on the new page. Leaving a page
 * with unsaved changes makes Grafana ask the user first; this waits up to a
 * minute for their answer and returns false if the page didn't change, so a
 * tool never edits the wrong thing.
 */
export async function navigate(path: string, signal: AbortSignal, timeoutMs = 60000): Promise<boolean> {
  const target = path.split('?')[0];
  const there = () => {
    const p = locationService.getLocation().pathname;
    return p === target || p.startsWith(`${target}/`);
  };
  goTo(path);
  const end = Date.now() + timeoutMs;
  while (!there() && Date.now() < end) {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, 200);
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });
  }
  return there();
}

export const BLOCKED =
  "Grafana didn't leave the current page: it is probably asking the user about unsaved changes there. Tell the user to save or discard them, then try again.";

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
        goTo(path);
        return ok(`Opened ${path}`);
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
    ...navigationTools(),
    ...grafanaThingTools(env),
    ...(env.functions ? functionTools(env.functions) : []),
    ...(env.skills?.length ? [skillTool(env.skills)] : []),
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

/** The new-alert-rule form URL with the rule filled in (Grafana's `defaults` parameter; nothing is saved). */
export function alertDraftUrl(args: Record<string, unknown>): string {
  const values = { type: 'grafana-alerting', ...ruleFormChanges(args) };
  return `/alerting/new/alerting?defaults=${encodeURIComponent(JSON.stringify(values))}`;
}

async function run(
  api: DashboardMutationAPI,
  type: string,
  payload: unknown = {}
): Promise<{ success?: boolean; data?: any; error?: string }> {
  const r = (await api.execute({ type, payload })) as { success?: boolean; data?: any; error?: string } | undefined;
  return r ?? {};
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
    if (pageCrashed()) {
      return null;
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

/**
 * Fills the form, then checks a moment later that the values stuck: some forms
 * load their saved values just after they appear and would overwrite them.
 */
async function fillAndKeep(
  find: () => RuleFormMethods | null,
  form: RuleFormMethods,
  changes: Record<string, unknown>,
  signal: AbortSignal
): Promise<boolean> {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  let current: RuleFormMethods | null = form;
  for (let attempt = 0; attempt < 4 && current; attempt++) {
    await fill(current, changes);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, 1000);
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });
    current = find() ?? current;
    const values = current.getValues();
    if (Object.entries(changes).every(([k, v]) => same(values[k], v))) {
      // Validate again with the final values: errors from a check that ran while
      // the form was resetting (e.g. "Required." under filled silence matchers) go away.
      await current.trigger?.();
      return true;
    }
  }
  return false;
}

/** Grafana's error page ("An unexpected error happened") replaced the page. */
export function pageCrashed(): boolean {
  return Array.from(document.querySelectorAll('h1, h2, h3')).some((h) =>
    /an unexpected error happened/i.test(h.textContent ?? '')
  );
}

const PAGE_CRASHED =
  'Grafana\'s page failed with an error for these values (it shows "An unexpected error happened"). Check the arguments, e.g. each query\'s relativeTimeRange {from, to} in seconds, and try again.';

const FORM_FAILED =
  "The form is open, but its fields couldn't be filled in automatically. Tell the user exactly which fields to change.";

const EXPRESSION_TYPES = new Set(['math', 'reduce', 'resample', 'classic_conditions', 'threshold', 'sql']);

function seconds(v: unknown, fallback: number): number {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return v;
  }
  if (typeof v === 'string') {
    if (/^\d+$/.test(v.trim())) {
      return Number(v);
    }
    const ms = durationMs(v.replace(/^now-?/, ''));
    if (ms !== undefined) {
      return ms / 1000;
    }
  }
  return fallback;
}

/**
 * Rule queries as Grafana's form expects them. Grafana's form crashes on a
 * relativeTimeRange without `to` (models often leave it out), so time ranges
 * get both numbers; expressions get the "__expr__" data source.
 */
export function normalizeRuleQueries(data: unknown[]): Args[] {
  return data
    .filter((q): q is Args => Boolean(q) && typeof q === 'object')
    .map((q, i) => {
      const refId = typeof q.refId === 'string' && q.refId ? q.refId : String.fromCharCode(65 + i);
      const model = q.model && typeof q.model === 'object' ? { ...q.model, refId } : { refId };
      const isExpr = q.datasourceUid === '__expr__' || (!q.datasourceUid && EXPRESSION_TYPES.has(model.type));
      const out: Args = { ...q, refId, model, ...(isExpr ? { datasourceUid: '__expr__' } : {}) };
      const range = q.relativeTimeRange;
      if (range && typeof range === 'object') {
        out.relativeTimeRange = { from: seconds(range.from, isExpr ? 0 : 600), to: seconds(range.to, 0) };
      } else if (!isExpr) {
        out.relativeTimeRange = { from: 600, to: 0 };
      } else {
        delete out.relativeTimeRange;
      }
      return out;
    });
}

async function folderTitle(uid: string): Promise<string> {
  const r = await fetch(grafanaPath(`/api/folders/${encodeURIComponent(uid)}`), { credentials: 'same-origin' }).catch(
    () => null
  );
  const body = r?.ok ? await r.json().catch(() => null) : null;
  return typeof body?.title === 'string' ? body.title : '';
}

const formFailed = () => fail(pageCrashed() ? PAGE_CRASHED : FORM_FAILED);

/** Form field values for the friendly change arguments (shared with draft_alert_rule). */
export function ruleFormChanges(args: Record<string, unknown>, current?: Record<string, any>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const set = (k: string, v: unknown) => {
    if (v !== undefined && v !== null && v !== '') {
      out[k] = v;
    }
  };
  set('name', args.title);
  set('queries', Array.isArray(args.data) && args.data.length ? normalizeRuleQueries(args.data) : undefined);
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

/** Grafana-managed contact points (receivers) by title: resource name (the edit URL's id) and provenance. */
async function receiverByTitle(title: string): Promise<{ id: string; provenance?: string } | undefined> {
  try {
    const res = await fetch(
      grafanaPath('/apis/notifications.alerting.grafana.app/v1beta1/namespaces/default/receivers'),
      {
        credentials: 'same-origin',
      }
    );
    const body = (await res.json()) as {
      items?: Array<{ metadata?: { name?: string; annotations?: Record<string, string> }; spec?: { title?: string } }>;
    };
    const r = body.items?.find((i) => i.spec?.title === title);
    return r?.metadata?.name
      ? { id: r.metadata.name, provenance: r.metadata.annotations?.['grafana.com/provenance'] }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Why an edit can't be saved in Grafana's editor when the thing is provisioned
 * (Grafana answers "request affects resources created via provisioning API"), or
 * undefined when it isn't. provenance: '' / 'none' = made in the UI.
 */
export function provisionedRefusal(
  what: string,
  provenance: string | undefined,
  alternative: string
): string | undefined {
  if (!provenance || provenance === 'none') {
    return undefined;
  }
  const source =
    provenance === 'file'
      ? 'a provisioning file'
      : provenance === 'api'
        ? 'the provisioning API (e.g. Terraform or a script)'
        : `"${provenance}"`;
  return (
    `${what} is provisioned (by ${source}), so Grafana refuses changes saved from its editor; the form was not opened. ` +
    `Tell the user, show the exact change to make where it is provisioned, and mention that ${alternative}`
  );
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

// ---------------------------------------------------------------------------
// Symmetric tools: get_current, and open_/create_/edit_<thing> for dashboards,
// alert rules, contact points and silences (+ open_explore,
// open_notification_policies). Nothing is ever saved: create_ and edit_ put
// the change in Grafana's own editor, unsaved, and the user clicks Save.
//
// How each one works (and what to re-check when Grafana is upgraded) is in
// docs/compatibility.md.

type Args = Record<string, any>;

function tool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
  runFn: ClientTool['run']
): ClientTool {
  return {
    definition: {
      type: 'function',
      function: {
        name,
        description,
        parameters: { type: 'object', properties, ...(required.length ? { required } : {}) },
      },
    },
    run: runFn,
  };
}

const UNSAVED = 'Nothing is saved: the user reviews it and clicks Save.';

// --- dashboards (Dashboard Mutation API: GET_SPEC / APPLY_SPEC) -------------

/** Whether a dashboard (or a new one) is the page open now. */
export function onDashboardPath(uid?: string): boolean {
  const p = locationService.getLocation().pathname;
  return uid ? p.startsWith(`/d/${uid}`) : /^\/d\/|^\/dashboard\/new/.test(p);
}

const THRESHOLD_PANELS = new Set(['stat', 'gauge', 'bargauge']);

/**
 * Grafana colors a new stat or gauge panel without thresholds red above 80,
 * whatever the unit, so a healthy value looks like an alarm. New panels the
 * model added without thresholds get one neutral step instead.
 */
export function neutralThresholds(dash: Args, existingIds: Set<number>) {
  const visit = (panels: unknown) => {
    if (!Array.isArray(panels)) {
      return;
    }
    for (const p of panels as Args[]) {
      if (!p || typeof p !== 'object') {
        continue;
      }
      visit(p.panels);
      if (!THRESHOLD_PANELS.has(p.type) || existingIds.has(Number(p.id))) {
        continue;
      }
      const defaults = ((p.fieldConfig ??= {}).defaults ??= {});
      if (!defaults.thresholds) {
        defaults.thresholds = { mode: 'absolute', steps: [{ color: 'green', value: null }] };
      }
    }
  };
  visit(dash.panels);
}

async function applyDashboard(
  api: DashboardMutationAPI,
  typeOf: DatasourceTypeOf,
  dash: Args,
  isNew: boolean
): Promise<ToolResult> {
  dash = JSON.parse(JSON.stringify(dash));
  let cur: Args | undefined;
  if (!isNew) {
    try {
      cur = (await run(api, 'GET_SPEC')).data?.spec;
    } catch {
      // keep the converted defaults
    }
  }
  const existing = new Set(Object.values(cur?.elements ?? {}).map((e: any) => Number(e?.spec?.id)));
  neutralThresholds(dash, existing);
  const { spec, warnings } = classicToV2(dash, typeOf);
  // Keep what the classic JSON doesn't carry back (variables, annotations).
  if (cur && !dash.templating) {
    spec.variables = cur.variables ?? [];
  }
  if (cur?.annotations?.length) {
    spec.annotations = cur.annotations;
  }
  let applied: { success?: boolean; error?: string };
  try {
    applied = await run(api, 'APPLY_SPEC', { spec, validate: true });
  } catch (e) {
    return fail(`APPLY_SPEC failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!applied.success) {
    const error = applied.error ?? 'unknown error';
    return fail(
      /permission|not allowed|forbidden|snapshot/i.test(error)
        ? `The dashboard was not applied: ${error}. The user can't change this dashboard; don't retry.`
        : `The dashboard was not applied: ${error}. Fix the JSON and try again.`
    );
  }
  const lines = [
    `Applied "${spec.title}" (${Object.keys(spec.elements).length} panels, time ${spec.timeSettings.from} to ${spec.timeSettings.to}). ${UNSAVED}`,
    ...warnings.map((w) => `Warning: ${w}`),
  ];
  if (liveCommands(api).includes('GET_PANEL_ERRORS')) {
    await new Promise((r) => setTimeout(r, 2500));
    try {
      const errs = await run(api, 'GET_PANEL_ERRORS');
      const text = JSON.stringify(errs.data ?? {});
      if (errs.success && text && !/^(\{\}|\[\]|\{"errors":\[\]\}|\{"panels":\[\]\})$/.test(text)) {
        lines.push(`Panel errors (fix them with edit_dashboard): ${text.slice(0, 3000)}`);
      } else {
        lines.push('No panel errors reported.');
      }
    } catch {
      // ignore
    }
  }
  return ok(lines.join('\n'));
}

/** Waits until the dashboard the mutation API edits passes `test` (the old one can linger briefly after navigating). */
async function waitForScene(
  api: DashboardMutationAPI,
  signal: AbortSignal,
  test: (spec: Args) => boolean,
  ms = 15000
): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const spec = (await run(api, 'GET_SPEC')).data?.spec;
      if (spec && test(spec)) {
        return true;
      }
    } catch {
      // not ready yet
    }
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, 250);
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });
  }
  return false;
}

function dashboardTools(api: DashboardMutationAPI, typeOf: DatasourceTypeOf): ClientTool[] {
  const open = async (uid: string, signal: AbortSignal): Promise<string[] | null> => {
    if (onDashboardPath(uid)) {
      return waitForDashboard(api, signal);
    }
    if (!(await navigate(`/d/${encodeURIComponent(uid)}`, signal))) {
      return null;
    }
    const cmds = await waitForDashboard(api, signal);
    const saved = await fetch(grafanaPath(`/api/dashboards/uid/${encodeURIComponent(uid)}`), {
      credentials: 'same-origin',
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (saved?.dashboard?.title) {
      await waitForScene(api, signal, (spec) => spec.title === saved.dashboard.title);
    }
    return cmds;
  };
  return [
    tool(
      'open_dashboard',
      'Open a dashboard for the user, without changing it.',
      { uid: { type: 'string' } },
      ['uid'],
      async (args, signal) => {
        if (typeof args.uid !== 'string' || !args.uid) {
          return fail('uid is required');
        }
        await open(args.uid, signal);
        return ok(`Opened dashboard ${args.uid}. get_current returns it (with any unsaved changes).`);
      }
    ),
    tool(
      'create_dashboard',
      'Create a dashboard, unsaved: opens a new dashboard and builds it from classic Grafana dashboard JSON in one go (title, description, tags, time {from, to}, refresh, panels [{id, type, title, gridPos {x, y, w, h} (24 columns), datasource {type, uid}, targets [...], fieldConfig {defaults {unit, ...}, overrides}, options, transformations}], rows as panels of type "row"). Pick a time range that shows the data. ' +
        UNSAVED +
        ' Reports panel errors.',
      { dashboard: { type: 'object', description: 'Classic dashboard JSON.' }, folder_uid: { type: 'string' } },
      ['dashboard'],
      async (args, signal) => {
        if (!args.dashboard || typeof args.dashboard !== 'object') {
          return fail('dashboard (classic dashboard JSON) is required.');
        }
        const folder =
          typeof args.folder_uid === 'string' && args.folder_uid
            ? `?folderUid=${encodeURIComponent(args.folder_uid)}`
            : '';
        if (!(await navigate(`/dashboard/new${folder}`, signal))) {
          return fail(BLOCKED);
        }
        const cmds = await waitForDashboard(api, signal);
        // The new dashboard is empty; make sure it (not the previous one) is the one being edited.
        const ready = await waitForScene(api, signal, (spec) => Object.keys(spec.elements ?? {}).length === 0);
        if (!cmds.includes('APPLY_SPEC') || !ready) {
          return fail('The new dashboard did not open for editing.');
        }
        return applyDashboard(api, typeOf, args.dashboard, true);
      }
    ),
    tool(
      'edit_dashboard',
      'Change a dashboard, unsaved (opens it if uid is given and it is not open). Either `operations`: JSON Patch on its classic JSON (as get_current returns it), e.g. {op: "replace", path: "/panels/id=4/fieldConfig/defaults/unit", value: "percent"} ("id=N" selects the panel with that id, "-" appends) - best for small changes; or `dashboard`: the whole changed classic JSON. ' +
        UNSAVED +
        ' Reports panel errors.',
      {
        uid: { type: 'string', description: 'Dashboard UID (default: the open dashboard).' },
        operations: {
          type: 'array',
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
        dashboard: { type: 'object', description: 'Whole classic dashboard JSON (instead of operations).' },
      },
      [],
      async (args, signal) => {
        if (typeof args.uid === 'string' && args.uid && (await open(args.uid, signal)) === null) {
          return fail(BLOCKED);
        }
        if (!liveCommands(api).includes('APPLY_SPEC') || !onDashboardPath()) {
          return fail('No dashboard is open. Pass uid, or open it with open_dashboard.');
        }
        let dash = args.dashboard as Args | undefined;
        if (!dash && Array.isArray(args.operations)) {
          const cur = await run(api, 'GET_SPEC');
          if (!cur.success || !cur.data?.spec) {
            return fail(cur.error ?? 'Could not read the open dashboard.');
          }
          try {
            dash = applyPatch(v2ToClassic(cur.data.spec), args.operations as PatchOp[]);
          } catch (e) {
            return fail(
              `${e instanceof Error ? e.message : String(e)}. Read the dashboard with get_current to check the paths.`
            );
          }
        }
        if (!dash || typeof dash !== 'object') {
          return fail('Pass operations (JSON Patch) or dashboard (whole classic JSON).');
        }
        return applyDashboard(api, typeOf, dash, false);
      }
    ),
  ];
}

// --- alert rules (new: ?defaults= URL prefill; edit: form state) ------------

const isRuleForm = (v: Args) => 'queries' in v && 'name' in v && 'condition' in v;

const RULE_ARGS = {
  title: { type: 'string', description: 'Rule name.' },
  data: {
    type: 'array',
    items: { type: 'object' },
    description: 'All queries and expressions, Grafana-managed rule data format (see alerting_rules_read).',
  },
  condition: { type: 'string', description: 'refId of the condition, e.g. "C".' },
  folder_uid: { type: 'string' },
  folder_title: { type: 'string' },
  group: { type: 'string', description: 'Evaluation group.' },
  evaluate_every: { type: 'string', description: 'e.g. "1m".' },
  pending_period: { type: 'string', description: 'e.g. "5m".' },
  labels: { type: 'object', description: 'Label key/values (edit: merged, null removes).' },
  annotations: {
    type: 'object',
    description: 'e.g. {summary, description, runbook_url} (edit: merged, null removes).',
  },
  no_data_state: { type: 'string', enum: ['NoData', 'Alerting', 'OK', 'KeepLast'] },
  exec_err_state: { type: 'string', enum: ['Error', 'Alerting', 'OK', 'KeepLast'] },
  contact_point: { type: 'string', description: 'Contact point to notify.' },
  paused: { type: 'boolean' },
};

function alertRuleTools(): ClientTool[] {
  return [
    tool(
      'open_alert_rule',
      'Open an alert rule (its view page) for the user, without changing it.',
      { uid: { type: 'string' } },
      ['uid'],
      async (args, signal) => {
        if (typeof args.uid !== 'string' || !args.uid) {
          return fail('uid is required');
        }
        if (!(await navigate(`/alerting/grafana/${encodeURIComponent(args.uid)}/view`, signal))) {
          return fail(BLOCKED);
        }
        return ok(`Opened alert rule ${args.uid}.`);
      }
    ),
    tool(
      'create_alert_rule',
      'Create a Grafana-managed alert rule, unsaved: opens the new alert rule form filled in. `data` is usually the data query (refId A, datasourceUid, relativeTimeRange {from: seconds, to: 0}, model), a reduce expression (B, datasourceUid "__expr__", model {type: "reduce", expression: "A", reducer: "last"}) and a threshold (C, model {type: "threshold", expression: "B", conditions: [{evaluator: {type: "gt", params: [value]}}]}), condition "C". ' +
        UNSAVED,
      RULE_ARGS,
      ['title', 'data', 'condition'],
      async (args, signal) => {
        if (!Array.isArray(args.data) || args.data.length === 0 || typeof args.title !== 'string') {
          return fail('title, data (non-empty array) and condition are required.');
        }
        if (typeof args.folder_uid === 'string' && args.folder_uid && !args.folder_title) {
          // The form shows the folder by the title it is given.
          args = { ...args, folder_title: await folderTitle(args.folder_uid) };
        }
        if (!(await navigate(alertDraftUrl(args), signal))) {
          return fail(BLOCKED);
        }
        const form = await waitForForm(
          (v) => isRuleForm(v) && locationService.getLocation().pathname.startsWith('/alerting/new'),
          signal
        );
        if (!form) {
          return formFailed();
        }
        // The URL prefill is official; if a Grafana version ignores it, fill the form instead.
        if (form.getValues('name') !== args.title) {
          await fillAndKeep(() => findForm(isRuleForm), form, ruleFormChanges(args, form.getValues()), signal);
        }
        return ok(
          `Opened the new alert rule form filled in with "${args.title}". ${UNSAVED} Tell them to check the query preview and threshold.`
        );
      }
    ),
    tool(
      'edit_alert_rule',
      'Change an existing Grafana-managed alert rule, unsaved: opens its edit form with your changes filled in. Pass only what changes; labels/annotations merge (null removes a key); `data` replaces all queries/expressions (read the rule first with alerting_rules_read or get_current). ' +
        UNSAVED,
      { uid: { type: 'string', description: 'Alert rule UID.' }, ...RULE_ARGS },
      ['uid'],
      async (args, signal) => {
        if (typeof args.uid !== 'string' || !args.uid) {
          return fail('uid is required.');
        }
        const saved = await fetch(grafanaPath(`/api/v1/provisioning/alert-rules/${encodeURIComponent(args.uid)}`), {
          credentials: 'same-origin',
        })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);
        const refused = provisionedRefusal(
          `Alert rule "${saved?.title ?? args.uid}"`,
          saved?.provenance,
          "the rule page's More → Duplicate makes an editable copy (then the provisioned one should be removed at its source)."
        );
        if (refused) {
          return fail(refused);
        }
        if (!(await navigate(`/alerting/${encodeURIComponent(args.uid)}/edit`, signal))) {
          return fail(BLOCKED);
        }
        // The edit form doesn't carry the rule uid (13.4 leaves it empty): recognise it by
        // the page and the rule's saved title, so the previous page's form is never filled.
        const isThisRule = (v: Args) =>
          isRuleForm(v) &&
          locationService.getLocation().pathname.includes(`/${args.uid}/edit`) &&
          (!saved?.title || v.name === saved.title || v.uid === args.uid);
        const form = await waitForForm(isThisRule, signal);
        if (!form) {
          return formFailed();
        }
        const changes = ruleFormChanges(args, form.getValues());
        if (!(await fillAndKeep(() => findForm(isRuleForm), form, changes, signal))) {
          return formFailed();
        }
        return ok(
          `Opened the edit form of alert rule ${args.uid} with ${Object.keys(changes).join(', ') || 'no'} changes. ${UNSAVED}`
        );
      }
    ),
  ];
}

// --- contact points (form state; edit URL needs the receiver resource name) --

const isContactPointForm = (v: Args) => 'items' in v && 'name' in v && Array.isArray(v.items);

/** Merges integration changes into the form's items: with index -> update, without -> append, remove: true -> delete. */
export function mergeIntegrations(items: Args[], changes: Args[]): Args[] {
  const out: Args[] = items.map((i) => ({
    ...i,
    settings: { ...(i.settings ?? {}) },
    secureSettings: { ...(i.secureSettings ?? {}) },
  }));
  const removed = new Set<number>();
  changes.forEach((c, n) => {
    const patch = {
      ...(c.type ? { type: c.type } : {}),
      ...(c.disable_resolve_message !== undefined ? { disableResolveMessage: Boolean(c.disable_resolve_message) } : {}),
    };
    if (typeof c.index === 'number' && out[c.index]) {
      if (c.remove) {
        removed.add(c.index);
        return;
      }
      Object.assign(out[c.index], patch);
      Object.assign(out[c.index].settings, c.settings ?? {});
      Object.assign(out[c.index].secureSettings, c.secure_settings ?? {});
    } else if (!c.remove) {
      out.push({
        __id: `assistant-${Date.now()}-${n}`,
        type: c.type ?? 'email',
        settings: c.settings ?? {},
        secureSettings: c.secure_settings ?? {},
        secureFields: {},
        disableResolveMessage: Boolean(c.disable_resolve_message),
      });
    }
  });
  return out.filter((_, i) => !removed.has(i));
}

const INTEGRATIONS_ARG = {
  type: 'array',
  description:
    'Integrations: [{index (edit: which existing one, 0-based; omit to add), type ("email"|"telegram"|"webhook"|"slack"|...), settings {...} (merged), secure_settings {...secrets, e.g. bottoken} , disable_resolve_message, remove: true}]',
  items: { type: 'object' },
};

function contactPointTools(): ClientTool[] {
  const editPath = (id: string) =>
    `/alerting/notifications/receivers/${encodeURIComponent(id)}/edit?alertmanager=grafana`;
  const openPath = async (name: string) => {
    const r = await receiverByTitle(name);
    return r ? editPath(r.id) : null;
  };
  return [
    tool(
      'open_contact_point',
      'Open a contact point (its edit page) for the user, without changing it.',
      { name: { type: 'string' } },
      ['name'],
      async (args, signal) => {
        const path = await openPath(String(args.name ?? ''));
        if (!path) {
          return fail(`No contact point named "${args.name}". Check the names with alerting_manage_routing.`);
        }
        if (!(await navigate(path, signal))) {
          return fail(BLOCKED);
        }
        return ok(`Opened contact point "${args.name}".`);
      }
    ),
    tool(
      'create_contact_point',
      'Create a contact point, unsaved: opens the new contact point form filled in. ' +
        UNSAVED +
        ' (They can use Test first.)',
      { name: { type: 'string' }, integrations: INTEGRATIONS_ARG },
      ['name', 'integrations'],
      async (args, signal) => {
        if (!(await navigate('/alerting/notifications/receivers/new?alertmanager=grafana', signal))) {
          return fail(BLOCKED);
        }
        const form = await waitForForm((v) => isContactPointForm(v) && !v.name, signal);
        if (!form) {
          return formFailed();
        }
        // The new form starts with one empty email integration: replace it.
        await fillAndKeep(
          () => findForm(isContactPointForm),
          form,
          {
            name: String(args.name ?? ''),
            items: mergeIntegrations([], Array.isArray(args.integrations) ? args.integrations : []),
          },
          signal
        );
        return ok(`Opened the new contact point form filled in with "${args.name}". ${UNSAVED}`);
      }
    ),
    tool(
      'edit_contact_point',
      'Change a contact point, unsaved: opens its edit form with your changes filled in. Integration changes merge into the existing ones by index (read them first with get_current or alerting_manage_routing). ' +
        UNSAVED,
      {
        name: { type: 'string', description: 'Current name.' },
        new_name: { type: 'string' },
        integrations: INTEGRATIONS_ARG,
      },
      ['name'],
      async (args, signal) => {
        const receiver = await receiverByTitle(String(args.name ?? ''));
        if (!receiver) {
          return fail(`No contact point named "${args.name}". Check the names with alerting_manage_routing.`);
        }
        const refused = provisionedRefusal(
          `Contact point "${args.name}"`,
          receiver.provenance,
          'a new contact point made in the UI (create_contact_point) can be edited freely.'
        );
        if (refused) {
          return fail(refused);
        }
        if (!(await navigate(editPath(receiver.id), signal))) {
          return fail(BLOCKED);
        }
        const form = await waitForForm((v) => isContactPointForm(v) && v.name === args.name, signal);
        if (!form) {
          return formFailed();
        }
        const changes: Args = {};
        if (typeof args.new_name === 'string' && args.new_name) {
          changes.name = args.new_name;
        }
        if (Array.isArray(args.integrations)) {
          changes.items = mergeIntegrations(form.getValues('items') ?? [], args.integrations);
        }
        await fillAndKeep(() => findForm(isContactPointForm), form, changes, signal);
        return ok(
          `Opened contact point "${args.name}" with ${Object.keys(changes).join(', ') || 'no'} changes filled in. ${UNSAVED}`
        );
      }
    ),
  ];
}

// --- silences (form state) ------------------------------------------------

const isSilenceForm = (v: Args) => 'matchers' in v && 'comment' in v;

const SILENCE_ARGS = {
  matchers: {
    type: 'array',
    items: { type: 'object' },
    description:
      '[{name, value, operator: "="|"!="|"=~"|"!~"}], e.g. {name: "alertname", value: "pH too low"} (replaces the matchers).',
  },
  comment: { type: 'string' },
  duration: { type: 'string', description: 'e.g. "2h", "1d" (starts now).' },
  starts_at: { type: 'string', description: 'RFC3339 (instead of duration).' },
  ends_at: { type: 'string', description: 'RFC3339 (instead of duration).' },
};

export function silenceChanges(args: Args): Args {
  const changes: Args = {};
  if (Array.isArray(args.matchers)) {
    changes.matchers = args.matchers.map((m: Args) => ({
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
  return changes;
}

function silenceTools(): ClientTool[] {
  const fillSilence = async (path: string, id: string, args: Args, signal: AbortSignal, what: string) => {
    if (!(await navigate(path, signal))) {
      return fail(BLOCKED);
    }
    const form = await waitForForm((v) => isSilenceForm(v) && (v.id ?? '') === id, signal);
    if (!form) {
      return formFailed();
    }
    const changes = silenceChanges(args);
    await fillAndKeep(() => findForm(isSilenceForm), form, changes, signal);
    return ok(
      `Opened ${what} with ${Object.keys(changes).join(', ') || 'no'} changes filled in. ${UNSAVED} (The form previews which alerts it affects.)`
    );
  };
  return [
    tool(
      'open_silence',
      'Open a silence for the user, without changing it.',
      { id: { type: 'string' } },
      ['id'],
      async (args, signal) => {
        if (
          !(await navigate(
            `/alerting/silence/${encodeURIComponent(String(args.id ?? ''))}/view?alertmanager=grafana`,
            signal
          ))
        ) {
          return fail(BLOCKED);
        }
        return ok(`Opened silence ${args.id}.`);
      }
    ),
    tool(
      'create_silence',
      'Create an alert silence, unsaved: opens the new silence form filled in. ' + UNSAVED,
      SILENCE_ARGS,
      ['matchers'],
      (args, signal) =>
        fillSilence('/alerting/silence/new?alertmanager=grafana', '', args, signal, 'the new silence form')
    ),
    tool(
      'edit_silence',
      'Change a silence, unsaved: opens its edit form with your changes filled in (ids from alerting_silences_read). ' +
        UNSAVED,
      { id: { type: 'string' }, ...SILENCE_ARGS },
      ['id'],
      (args, signal) =>
        fillSilence(
          `/alerting/silence/${encodeURIComponent(String(args.id ?? ''))}/edit?alertmanager=grafana`,
          String(args.id ?? ''),
          args,
          signal,
          `silence ${args.id}`
        )
    ),
  ];
}

// --- explore and notification policies (open only) --------------------------

export function exploreUrl(args: Args, typeOf: DatasourceTypeOf): string {
  const uid = String(args.datasource_uid ?? '');
  const type = typeOf(uid);
  const queries = (Array.isArray(args.queries) && args.queries.length ? args.queries : [{}]).map(
    (q: Args, i: number) => ({
      refId: q.refId ?? String.fromCharCode(65 + i),
      datasource: { uid, ...(type ? { type } : {}) },
      ...q,
    })
  );
  const panes = {
    a: { datasource: uid, queries, range: { from: String(args.from ?? 'now-1h'), to: String(args.to ?? 'now') } },
  };
  return `/explore?schemaVersion=1&panes=${encodeURIComponent(JSON.stringify(panes))}&orgId=1`;
}

function otherTools(typeOf: DatasourceTypeOf): ClientTool[] {
  return [
    tool(
      'open_explore',
      'Open Explore for the user with a query (and time range) filled in, e.g. to show raw data behind a panel. Nothing to save.',
      {
        datasource_uid: { type: 'string' },
        queries: {
          type: 'array',
          items: { type: 'object' },
          description: 'Queries in the data source format, e.g. [{rawSql, format: "table"}].',
        },
        from: { type: 'string', description: 'e.g. "now-24h".' },
        to: { type: 'string' },
      },
      ['datasource_uid'],
      async (args, signal) => {
        if (!(await navigate(exploreUrl(args, typeOf), signal))) {
          return fail(BLOCKED);
        }
        return ok('Opened Explore with the query.');
      }
    ),
    tool(
      'open_notification_policies',
      'Open the notification policies page (who gets which alerts). Editing them is left to the user.',
      {},
      [],
      async (_args, signal) => {
        if (!(await navigate('/alerting/routes', signal))) {
          return fail(BLOCKED);
        }
        return ok('Opened notification policies.');
      }
    ),
  ];
}

// --- get_current -------------------------------------------------------------

/** What is open right now, including unsaved changes (also used for "attach what's on screen"). */
export async function currentView(api: DashboardMutationAPI | undefined): Promise<Args> {
  const loc = locationService.getLocation();
  const path = loc.pathname;
  const page = { path, query: loc.search, title: document.title };
  if (api && /^\/d\/|^\/dashboard\/new/.test(path) && liveCommands(api).includes('GET_SPEC')) {
    const r = await run(api, 'GET_SPEC');
    if (r.success && r.data?.spec) {
      return {
        kind: 'dashboard',
        uid: path.split('/')[2] === 'new' ? undefined : path.split('/')[2],
        page,
        dashboard: v2ToClassic(r.data.spec),
      };
    }
  }
  let m = path.match(/^\/alerting\/grafana\/([^/]+)\/view/);
  if (m) {
    const rule = await fetch(grafanaPath(`/api/v1/provisioning/alert-rules/${m[1]}`), { credentials: 'same-origin' })
      .then((x) => (x.ok ? x.json() : null))
      .catch(() => null);
    return { kind: 'alert_rule', mode: 'view', uid: m[1], page, rule };
  }
  m = path.match(/^\/alerting\/silence\/([^/]+)\/view/);
  if (m) {
    const silence = await fetch(grafanaPath(`/api/alertmanager/grafana/api/v2/silence/${m[1]}`), {
      credentials: 'same-origin',
    })
      .then((x) => (x.ok ? x.json() : null))
      .catch(() => null);
    return { kind: 'silence', mode: 'view', id: m[1], page, silence };
  }
  const rule = findForm(isRuleForm);
  if (rule) {
    const { queries, ...rest } = rule.getValues();
    return {
      kind: 'alert_rule',
      mode: /\/new/.test(path) ? 'new (unsaved form)' : 'edit (unsaved form)',
      page,
      form: { ...rest, data: queries },
    };
  }
  const cp = findForm(isContactPointForm);
  if (cp) {
    const v = cp.getValues();
    return {
      kind: 'contact_point',
      mode: /\/new/.test(path) ? 'new (unsaved form)' : 'edit (unsaved form)',
      page,
      form: {
        name: v.name,
        integrations: (v.items ?? []).map((i: Args, index: number) => ({
          index,
          type: i.type,
          settings: i.settings,
          secrets_set: Object.keys(i.secureFields ?? {}).filter((k) => i.secureFields[k]),
          disable_resolve_message: i.disableResolveMessage,
        })),
      },
    };
  }
  const sil = findForm(isSilenceForm);
  if (sil) {
    const { matchers, comment, startsAt, endsAt, duration } = sil.getValues();
    return {
      kind: 'silence',
      mode: /\/new/.test(path) ? 'new (unsaved form)' : 'edit (unsaved form)',
      page,
      form: { matchers, comment, startsAt, endsAt, duration },
    };
  }
  if (path.startsWith('/explore')) {
    try {
      return { kind: 'explore', page, panes: JSON.parse(new URLSearchParams(loc.search).get('panes') ?? '{}') };
    } catch {
      // fall through
    }
  }
  return { kind: 'page', page };
}

function getCurrentTool(api: DashboardMutationAPI | undefined): ClientTool {
  return tool(
    'get_current',
    'What the user has open right now, including unsaved changes: the dashboard (classic JSON), the alert rule / contact point / silence being edited (form values), a rule or silence being viewed, the Explore query, or else the page path and title. Read it before editing what is open.',
    {},
    [],
    async () => {
      try {
        return ok(truncate(JSON.stringify(await currentView(api))));
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e));
      }
    }
  );
}

/** Loads a plugin skill's instructions (the prompt lists only titles, to stay short). */
function skillTool(skills: SkillInfo[]): ClientTool {
  return tool(
    'load_skill',
    "Load a plugin skill's instructions by id (the ids are listed in the system prompt), then follow them.",
    { id: { type: 'string' } },
    ['id'],
    async (args) => {
      const s = skills.find((k) => k.id === args.id || k.localId === args.id || k.title === args.id);
      return s ? ok(`## Skill: ${s.title}\n${s.description}\n\n${s.content}`) : fail(`No skill "${args.id}".`);
    }
  );
}

// --- the user's own view -----------------------------------------------------
// The Grafana LLM app's tools act as its service account (limited to the
// user's permissions): its user_info describes the service account, and its
// list_snapshots lists only snapshots that account made (none). These answer
// as the signed-in user instead.

function identityTools(): ClientTool[] {
  return [
    tool(
      'user_info',
      'Who the signed-in user is: login, name, email, organization and role, Grafana server admin or not.',
      {},
      [],
      async () => {
        const u = config.bootData.user;
        return ok(
          JSON.stringify({
            login: u.login,
            name: u.name,
            email: u.email,
            orgName: u.orgName,
            orgRole: u.orgRole,
            isGrafanaAdmin: u.isGrafanaAdmin,
            timezone: u.timezone,
          })
        );
      }
    ),
    tool(
      'list_snapshots',
      'List dashboard snapshots the user can see (name, key, creation and expiry). Read one with get_snapshot and its key.',
      { query: { type: 'string', description: 'Filter by name.' }, limit: { type: 'number' } },
      [],
      async (args) => {
        const params = new URLSearchParams({ limit: String(Number(args.limit) || 50) });
        if (typeof args.query === 'string' && args.query) {
          params.set('query', args.query);
        }
        const res = await fetch(grafanaPath(`/api/dashboard/snapshots?${params}`), { credentials: 'same-origin' });
        if (!res.ok) {
          return fail(`Grafana answered ${res.status} listing snapshots.`);
        }
        const list = (await res.json()) as Array<Record<string, unknown>>;
        return ok(
          JSON.stringify(
            list.map(({ name, key, created, expires, external, externalUrl }) => ({
              name,
              key,
              created,
              expires,
              ...(external ? { externalUrl } : {}),
            }))
          )
        );
      }
    ),
  ];
}

function grafanaThingTools(env: ClientToolEnv): ClientTool[] {
  const typeOf = env.datasourceTypeOf ?? (() => undefined);
  return [
    getCurrentTool(env.mutationApi),
    ...(env.mutationApi ? dashboardTools(env.mutationApi, typeOf) : []),
    ...alertRuleTools(),
    ...contactPointTools(),
    ...silenceTools(),
    ...otherTools(typeOf),
    ...identityTools(),
  ];
}
