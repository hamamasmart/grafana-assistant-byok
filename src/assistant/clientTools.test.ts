import { locationService } from '@grafana/runtime';
import { buildClientTools, dashboardToOpen, safeGrafanaPath } from './clientTools';

jest.mock('@grafana/runtime', () => ({
  locationService: { push: jest.fn(), getLocation: () => ({ pathname: '/d/abc', search: '?x=1' }) },
}));

const names = (tools: ReturnType<typeof buildClientTools>) => tools.map((t) => t.definition.function.name);
const signal = new AbortController().signal;

describe('client tools', () => {
  beforeEach(() => jest.clearAllMocks());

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

  it('exposes the Dashboard Mutation API as tools', async () => {
    const api = {
      getAvailableCommands: () => ['ADD_PANEL', 'LIST_PANELS'],
      getPayloadSchema: () => null,
      execute: jest.fn(async () => ({ success: true })),
    };
    const tools = buildClientTools({ mutationApi: api });
    expect(names(tools)).toEqual(expect.arrayContaining(['dashboard_commands', 'dashboard_execute']));
    const exec = tools.find((t) => t.definition.function.name === 'dashboard_execute')!;
    expect((await exec.run({ command: 'ADD_PANEL', payload: { title: 'x' } }, signal)).isError).toBe(false);
    expect(api.execute).toHaveBeenCalledWith({ type: 'ADD_PANEL', payload: { title: 'x' } });
    expect((await exec.run({ command: 'DROP_ALL' }, signal)).isError).toBe(true);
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
      getAvailableCommands: () => (mounted ? ['RENDER_PLAN', 'ADD_PANEL', 'UPDATE_DASHBOARD_SETTINGS'] : ['RENDER_PLAN']),
      getPayloadSchema: () => null,
      execute: jest.fn(async () => ({ success: true })),
    };
    const tools = buildClientTools({ mutationApi: api });
    const list = tools.find((t) => t.definition.function.name === 'dashboard_commands')!;
    expect((await list.run({}, signal)).text).toContain('No dashboard is open');
    const exec = tools.find((t) => t.definition.function.name === 'dashboard_execute')!;
    expect((await exec.run({ command: 'RENDER_PLAN', payload: {} }, signal)).isError).toBe(true);
    expect(api.execute).not.toHaveBeenCalled();

    const created = tools.find((t) => t.definition.function.name === 'new_dashboard')!;
    setTimeout(() => (mounted = true), 50);
    const result = await created.run({}, signal);
    expect(locationService.push).toHaveBeenCalledWith('/dashboard/new');
    expect(result.text).toContain('- ADD_PANEL');
    expect(result.text).toContain('- UPDATE_DASHBOARD_SETTINGS');
    expect(result.text).not.toContain('RENDER_PLAN');
  });
});
