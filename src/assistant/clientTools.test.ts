import { locationService } from '@grafana/runtime';
import {
  alertDraftUrl,
  applyPatch,
  buildClientTools,
  dashboardToOpen,
  durationMs,
  exploreUrl,
  mergeIntegrations,
  neutralThresholds,
  normalizeRuleQueries,
  provisionedRefusal,
  onDashboardPath,
  silenceChanges,
  ruleFormChanges,
  safeGrafanaPath,
} from './clientTools';
import { classicToV2 } from './dashboardJson';

// A router that moves to the pushed path (tools wait until the page changed).
const router = { path: '/d/abc' };
jest.mock('@grafana/runtime', () => ({
  locationService: {
    push: jest.fn((p: string) => {
      router.path = p.split('?')[0];
    }),
    getLocation: () => ({ pathname: router.path, search: '?x=1' }),
  },
  getAppEvents: () => ({ publish: jest.fn() }),
}));

const names = (tools: ReturnType<typeof buildClientTools>) => tools.map((t) => t.definition.function.name);
const signal = new AbortController().signal;

describe('client tools', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    router.path = '/d/abc';
  });

  it('only navigates to in-app paths', async () => {
    expect(safeGrafanaPath('/d/abc')).toBe('/d/abc');
    expect(safeGrafanaPath('https://evil.example')).toBeNull();
    expect(safeGrafanaPath('//evil.example')).toBeNull();
    const nav = buildClientTools({}).find((t) => t.definition.function.name === 'navigate_to')!;
    expect((await nav.run({ path: 'https://evil.example' }, signal)).isError).toBe(true);
    expect((await nav.run({ path: '/explore' }, signal)).isError).toBe(false);
    expect(locationService.push).toHaveBeenCalledWith('/explore');
  });

  it('opens a dashboard that update_dashboard created, unless it is already open', () => {
    expect(dashboardToOpen('update_dashboard', '{"uid":"new1","url":"/d/new1/kit4"}', '/d/abc')).toBe('/d/new1/kit4');
    expect(dashboardToOpen('update_dashboard', '{"uid":"abc"}', '/d/abc/x')).toBeNull();
    expect(dashboardToOpen('update_dashboard', 'saved: "uid": "z9"', '/')).toBe('/d/z9');
    expect(dashboardToOpen('search_dashboards', '{"uid":"x"}', '/')).toBeNull();
  });

  it('edits the open dashboard with edit_dashboard (JSON Patch), unsaved, and reads it with get_current', async () => {
    const openSpec = classicToV2({
      title: 'Kit4',
      time: { from: 'now-7d', to: 'now' },
      panels: [
        {
          id: 4,
          type: 'stat',
          title: 'pH',
          gridPos: { x: 0, y: 0, w: 6, h: 4 },
          fieldConfig: { defaults: { unit: 'none' }, overrides: [] },
        },
      ],
    }).spec;
    const api = {
      getAvailableCommands: () => ['RENDER_PLAN', 'ADD_PANEL', 'GET_SPEC', 'APPLY_SPEC'],
      getPayloadSchema: () => null,
      execute: jest.fn(async (m: { type: string }) =>
        m.type === 'GET_SPEC' ? { success: true, data: { spec: openSpec } } : { success: true }
      ),
    };
    const tools = buildClientTools({ mutationApi: api });
    expect(names(tools)).toEqual(
      expect.arrayContaining(['get_current', 'open_dashboard', 'create_dashboard', 'edit_dashboard'])
    );
    expect(names(tools)).not.toContain('dashboard_execute');
    expect(names(tools)).not.toContain('dashboard_commands');

    const read = tools.find((t) => t.definition.function.name === 'get_current')!;
    const current = JSON.parse((await read.run({}, signal)).text);
    expect(current).toMatchObject({ kind: 'dashboard', uid: 'abc' });
    expect(current.dashboard.panels[0]).toMatchObject({ id: 4, title: 'pH' });

    const apply = tools.find((t) => t.definition.function.name === 'edit_dashboard')!;
    const result = await apply.run(
      { operations: [{ op: 'replace', path: '/panels/id=4/fieldConfig/defaults/unit', value: 'percent' }] },
      signal
    );
    expect(result.isError).toBe(false);
    const applied = api.execute.mock.calls
      .map((c) => c[0] as { type: string; payload: { spec: Record<string, any> } })
      .find((m) => m.type === 'APPLY_SPEC')!;
    expect(applied.payload.spec.elements['panel-4'].spec.vizConfig.spec.fieldConfig.defaults.unit).toBe('percent');
    expect(applied.payload.spec.title).toBe('Kit4');
    expect(locationService.push).not.toHaveBeenCalledWith('/dashboard/new');
    expect(
      (await apply.run({ operations: [{ op: 'replace', path: '/panels/id=99/title', value: 'x' }] }, signal)).isError
    ).toBe(true);
  });

  it('applies JSON Patch with id selectors', () => {
    const doc = {
      panels: [
        { id: 1, title: 'a' },
        { id: 2, title: 'b' },
      ],
    };
    expect(applyPatch(doc, [{ op: 'replace', path: '/panels/id=2/title', value: 'B' }]).panels[1].title).toBe('B');
    expect(applyPatch(doc, [{ op: 'add', path: '/panels/-', value: { id: 3 } }]).panels).toHaveLength(3);
    expect(applyPatch(doc, [{ op: 'remove', path: '/panels/id=1' }]).panels.map((p: { id: number }) => p.id)).toEqual([
      2,
    ]);
    expect(doc.panels).toHaveLength(2);
  });

  it('calls functions other plugins expose', async () => {
    const fn = jest.fn(async (a: unknown) => ({ got: a }));
    const tool = buildClientTools({ functions: [{ namespace: 'slo', functions: { list: fn } }] }).find(
      (t) => t.definition.function.name === 'call_plugin_function'
    )!;
    expect(tool.definition.function.description).toContain('slo.list');
    expect((await tool.run({ namespace: 'slo', function: 'list', args: [1] }, signal)).text).toContain('"got": 1');
    expect((await tool.run({ namespace: 'slo', function: 'nope' }, signal)).isError).toBe(true);
  });

  it('saves previews to user storage and opens the core preview route', async () => {
    const storage = { setItem: jest.fn(async () => {}) };
    const preview = buildClientTools({ userStorage: storage }).find(
      (t) => t.definition.function.name === 'preview_dashboard'
    )!;
    await preview.run({ dashboard: { title: 'Draft' } }, signal);
    const [key, value] = (storage.setItem as jest.Mock).mock.calls[0];
    expect(JSON.parse(value)).toEqual({ title: 'Draft' });
    expect(locationService.push).toHaveBeenCalledWith(`/dashboard/assistant-preview/${encodeURIComponent(btoa(key))}`);
  });

  it('offers look_at_dashboard only with a capture function, and returns the image', async () => {
    expect(names(buildClientTools({}))).not.toContain('look_at_dashboard');
    const capture = jest.fn(async () => ({
      dataUrl: 'data:image/jpeg;base64,AAA',
      width: 800,
      height: 400,
      description: 'panel "pH"',
    }));
    const tool = buildClientTools({ capture }).find((t) => t.definition.function.name === 'look_at_dashboard')!;
    const result = await tool.run({ panel: 'pH' }, signal);
    expect(capture).toHaveBeenCalledWith({ panel: 'pH' }, signal);
    expect(result).toMatchObject({ isError: false, image: 'data:image/jpeg;base64,AAA' });
    expect(result.text).toContain('panel "pH"');
    capture.mockRejectedValueOnce(new Error('No panel matches "x"'));
    expect(await tool.run({ panel: 'x' }, signal)).toMatchObject({ isError: true });
  });

  it('lists the live commands (without planning ones), refuses plan previews, and waits for new dashboards', async () => {
    let mounted = false;
    const api = {
      getAvailableCommands: () =>
        mounted ? ['RENDER_PLAN', 'ADD_PANEL', 'UPDATE_DASHBOARD_SETTINGS'] : ['RENDER_PLAN'],
      getPayloadSchema: () => null,
      execute: jest.fn(async (m: { type: string }) =>
        m.type === 'GET_SPEC' ? { success: true, data: { spec: { elements: {} } } } : { success: true }
      ),
    };
    const tools = buildClientTools({ mutationApi: api });
    const read = tools.find((t) => t.definition.function.name === 'get_current')!;
    expect(JSON.parse((await read.run({}, signal)).text).kind).toBe('page');

    const apply = tools.find((t) => t.definition.function.name === 'create_dashboard')!;
    setTimeout(() => (mounted = true), 50);
    api.getAvailableCommands = () =>
      mounted ? ['RENDER_PLAN', 'ADD_PANEL', 'APPLY_SPEC', 'GET_SPEC'] : ['RENDER_PLAN'];
    const result = await apply.run(
      {
        dashboard: {
          title: 'Kit4',
          time: { from: 'now-7d', to: 'now' },
          panels: [
            {
              id: 1,
              type: 'timeseries',
              title: 'pH',
              gridPos: { x: 0, y: 0, w: 12, h: 8 },
              datasource: { uid: 'pg' },
              targets: [{ refId: 'A', rawSql: 'select 1' }],
            },
          ],
        },
      },
      signal
    );
    expect(locationService.push).toHaveBeenCalledWith('/dashboard/new');
    expect(result.isError).toBe(false);
    expect(result.text).toContain('Applied "Kit4" (1 panels, time now-7d to now)');
    const applied = (api.execute as jest.Mock).mock.calls.find((c) => c[0].type === 'APPLY_SPEC')[0].payload.spec;
    expect(applied.elements['panel-1'].spec.data.spec.queries[0].spec.query).toMatchObject({
      datasource: { name: 'pg' },
      spec: { rawSql: 'select 1' },
    });
    expect(applied.layout.spec.items[0].spec).toMatchObject({ x: 0, y: 0, width: 12, height: 8 });
  });

  it('maps alert rule changes to form values, merging labels and annotations', () => {
    const current = {
      labels: [
        { key: 'team', value: 'hamama' },
        { key: 'old', value: 'x' },
      ],
      annotations: [{ key: 'summary', value: 's' }],
    };
    const changes = ruleFormChanges(
      {
        title: 'pH low',
        pending_period: '10m',
        labels: { severity: 'warning', old: null },
        annotations: { description: 'd' },
        contact_point: 'Telegram',
      },
      current
    );
    expect(changes).toMatchObject({
      name: 'pH low',
      evaluateFor: '10m',
      labels: [
        { key: 'team', value: 'hamama' },
        { key: 'severity', value: 'warning' },
      ],
      annotations: [
        { key: 'summary', value: 's' },
        { key: 'description', value: 'd' },
      ],
      manualRouting: true,
    });
    expect(Object.keys(ruleFormChanges({ uid: 'x' }))).toEqual([]);
    const url = decodeURIComponent(
      alertDraftUrl({ title: 'n', data: [{ refId: 'A' }], condition: 'A', labels: { a: '1' } })
    );
    expect(url).toContain('"name":"n"');
    expect(url).toContain('"labels":[{"key":"a","value":"1"}]');
  });

  it('parses silence durations', () => {
    expect(durationMs('2h')).toBe(7200000);
    expect(durationMs('1h30m')).toBe(5400000);
    expect(durationMs('1d')).toBe(86400000);
    expect(durationMs('soon')).toBeUndefined();
  });

  it('merges contact point integrations and builds silence and Explore values', () => {
    const items = [{ type: 'webhook', settings: { url: 'u' }, secureSettings: {}, disableResolveMessage: false }];
    expect(mergeIntegrations(items, [{ index: 0, disable_resolve_message: true }])[0]).toMatchObject({
      type: 'webhook',
      settings: { url: 'u' },
      disableResolveMessage: true,
    });
    expect(mergeIntegrations(items, [{ type: 'email', settings: { addresses: 'a@b.c' } }])).toHaveLength(2);
    expect(mergeIntegrations(items, [{ index: 0, remove: true }])).toEqual([]);
    expect(items[0].disableResolveMessage).toBe(false);

    const sil = silenceChanges({ matchers: [{ name: 'alertname', value: 'x' }], comment: 'c', duration: '2h' });
    expect(sil.matchers).toEqual([{ name: 'alertname', value: 'x', operator: '=' }]);
    expect(new Date(sil.endsAt).getTime() - new Date(sil.startsAt).getTime()).toBe(7200000);

    const url = decodeURIComponent(
      exploreUrl(
        { datasource_uid: 'pg', queries: [{ rawSql: 'select 1' }], from: 'now-24h' },
        () => 'grafana-postgresql-datasource'
      )
    );
    expect(url).toContain(
      '"queries":[{"refId":"A","datasource":{"uid":"pg","type":"grafana-postgresql-datasource"},"rawSql":"select 1"}]'
    );
    expect(url).toContain('"range":{"from":"now-24h","to":"now"}');
  });

  it('gives new stat and gauge panels a neutral threshold, keeping set ones and existing panels', () => {
    const dash: any = {
      panels: [
        { id: 1, type: 'stat' },
        { id: 2, type: 'gauge', fieldConfig: { defaults: { thresholds: { steps: [{ color: 'red', value: null }] } } } },
        { id: 3, type: 'timeseries' },
        { id: 4, type: 'row', panels: [{ id: 5, type: 'bargauge' }] },
        { id: 6, type: 'stat' },
      ],
    };
    neutralThresholds(dash, new Set([6]));
    const neutral = { mode: 'absolute', steps: [{ color: 'green', value: null }] };
    expect(dash.panels[0].fieldConfig.defaults.thresholds).toEqual(neutral);
    expect(dash.panels[1].fieldConfig.defaults.thresholds.steps[0].color).toBe('red');
    expect(dash.panels[2].fieldConfig).toBeUndefined();
    expect(dash.panels[3].panels[0].fieldConfig.defaults.thresholds).toEqual(neutral);
    expect(dash.panels[4].fieldConfig).toBeUndefined();
  });

  it('completes alert rule queries so the Grafana form accepts them', () => {
    const q = normalizeRuleQueries([
      { refId: 'A', datasourceUid: 'prom', relativeTimeRange: { from: 600 }, model: { expr: 'up' } },
      { refId: 'B', model: { type: 'reduce', expression: 'A' } },
      { datasourceUid: 'prom', relativeTimeRange: { from: '1h', to: '0' }, model: {} },
      { refId: 'D', datasourceUid: 'prom', model: { expr: 'up' } },
    ]);
    expect(q[0].relativeTimeRange).toEqual({ from: 600, to: 0 });
    expect(q[0].model.refId).toBe('A');
    expect(q[1].datasourceUid).toBe('__expr__');
    expect(q[1].relativeTimeRange).toBeUndefined();
    expect(q[2].refId).toBe('C');
    expect(q[2].relativeTimeRange).toEqual({ from: 3600, to: 0 });
    expect(q[3].relativeTimeRange).toEqual({ from: 600, to: 0 });
  });
});

describe('provisionedRefusal', () => {
  it('lets things made in the UI be edited', () => {
    expect(provisionedRefusal('Alert rule "A"', undefined, 'x')).toBeUndefined();
    expect(provisionedRefusal('Alert rule "A"', '', 'x')).toBeUndefined();
    expect(provisionedRefusal('Alert rule "A"', 'none', 'x')).toBeUndefined();
  });

  it('refuses provisioned things, naming the source and the alternative', () => {
    const api = provisionedRefusal('Alert rule "A"', 'api', 'Duplicate makes a copy.');
    expect(api).toContain('Alert rule "A" is provisioned (by the provisioning API');
    expect(api).toContain('Duplicate makes a copy.');
    expect(provisionedRefusal('Contact point "B"', 'file', 'x')).toContain('by a provisioning file');
  });
});

describe('load_skill', () => {
  const skills = [
    {
      id: 'plugin:qa:weather',
      localId: 'weather',
      title: 'Weather report',
      description: 'd',
      content: 'Call it with "TLV".',
    },
  ];
  const load = () => buildClientTools({ skills }).find((t) => t.definition.function.name === 'load_skill')!;

  it('is offered only when plugins provide skills', () => {
    expect(buildClientTools({}).some((t) => t.definition.function.name === 'load_skill')).toBe(false);
  });

  it('returns the instructions by id or local id', async () => {
    const signal = new AbortController().signal;
    expect((await load().run({ id: 'plugin:qa:weather' }, signal)).text).toContain('Call it with "TLV".');
    expect((await load().run({ id: 'weather' }, signal)).isError).toBe(false);
    expect((await load().run({ id: 'nope' }, signal)).isError).toBe(true);
  });
});

describe('onDashboardPath', () => {
  it('is true only on a dashboard page', () => {
    for (const [path, open] of [
      ['/', false],
      ['/alerting/list', false],
      ['/d/abc/my-dash', true],
      ['/dashboard/new', true],
    ] as const) {
      locationService.push(path);
      expect(onDashboardPath()).toBe(open);
    }
    locationService.push('/d/abc/x');
    expect(onDashboardPath('abc')).toBe(true);
    expect(onDashboardPath('other')).toBe(false);
  });
});
