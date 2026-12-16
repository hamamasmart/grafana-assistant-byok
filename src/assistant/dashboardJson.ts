// Classic dashboard JSON (what Grafana's API, update_dashboard and most
// examples use, and what models know best) <-> the v2 spec the Dashboard
// Mutation API works with (GET_SPEC / APPLY_SPEC). Lets the assistant build or
// rework a dashboard in one call and leave it unsaved for the user.
//
// Covers what dashboards commonly use: panels (any type) with queries,
// field config, options, transformations, links; rows; time settings; links;
// tags; simple variables (query, custom, constant, textbox, datasource,
// interval). Unknown variable types are reported, not dropped silently.

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = Record<string, any>;

export interface ConvertResult {
  spec: Json;
  warnings: string[];
}

const DEFAULT_REFRESH_INTERVALS = ['5s', '10s', '30s', '1m', '5m', '15m', '30m', '1h', '2h', '1d'];
const CURSOR_SYNC = ['Off', 'Crosshair', 'Tooltip'];

const BUILT_IN_ANNOTATION = {
  kind: 'AnnotationQuery',
  spec: {
    query: { kind: 'DataQuery', group: 'grafana', version: 'v0', datasource: { name: '-- Grafana --' }, spec: {} },
    enable: true,
    hide: true,
    iconColor: 'rgba(0, 211, 255, 1)',
    name: 'Annotations & Alerts',
    builtIn: true,
    legacyOptions: { type: 'dashboard' },
  },
};

/** Looks up a data source type by UID (for queries that only name the UID). */
export type DatasourceTypeOf = (uid: string) => string | undefined;

function dsRef(ref: any): { uid?: string; type?: string } {
  if (!ref) {
    return {};
  }
  if (typeof ref === 'string') {
    return { uid: ref };
  }
  return { uid: ref.uid, type: ref.type };
}

function query(target: Json, panelDs: any, typeOf: DatasourceTypeOf): Json {
  const { refId, datasource, hide, ...rest } = target;
  const ds = dsRef(datasource ?? panelDs);
  const group = ds.type ?? (ds.uid ? typeOf(ds.uid) : undefined) ?? '';
  return {
    kind: 'PanelQuery',
    spec: {
      query: {
        kind: 'DataQuery',
        group,
        version: 'v0',
        ...(ds.uid ? { datasource: { name: ds.uid } } : {}),
        spec: rest,
      },
      refId: refId ?? 'A',
      hidden: Boolean(hide),
    },
  };
}

function panelElement(p: Json, typeOf: DatasourceTypeOf): Json {
  const queryOptions: Json = {};
  for (const [from, to] of [
    ['maxDataPoints', 'maxDataPoints'],
    ['interval', 'interval'],
    ['timeFrom', 'timeFrom'],
    ['timeShift', 'timeShift'],
    ['hideTimeOverride', 'hideTimeOverride'],
    ['cacheTimeout', 'cacheTimeout'],
    ['queryCachingTTL', 'queryCachingTTL'],
  ]) {
    if (p[from] !== undefined && p[from] !== null) {
      queryOptions[to] = p[from];
    }
  }
  const spec: Json = {
    id: Number(p.id),
    title: p.title ?? '',
    ...(p.description ? { description: p.description } : {}),
    links: Array.isArray(p.links) ? p.links : [],
    data: {
      kind: 'QueryGroup',
      spec: {
        queries: (Array.isArray(p.targets) ? p.targets : []).map((t: Json) => query(t, p.datasource, typeOf)),
        transformations: (Array.isArray(p.transformations) ? p.transformations : []).map((t: Json) => ({
          kind: t.id,
          spec: t,
        })),
        queryOptions,
      },
    },
    vizConfig: {
      kind: 'VizConfig',
      group: p.type ?? 'timeseries',
      version: p.pluginVersion ?? '',
      spec: {
        options: p.options ?? {},
        fieldConfig: { defaults: p.fieldConfig?.defaults ?? {}, overrides: p.fieldConfig?.overrides ?? [] },
      },
    },
  };
  if (p.transparent) {
    spec.transparent = true;
  }
  return { kind: 'Panel', spec };
}

function gridItem(p: Json, name: string, yOffset: number): Json {
  const g = p.gridPos ?? {};
  return {
    kind: 'GridLayoutItem',
    spec: {
      x: g.x ?? 0,
      y: Math.max(0, (g.y ?? 0) - yOffset),
      width: g.w ?? 12,
      height: g.h ?? 8,
      element: { kind: 'ElementReference', name },
    },
  };
}

function variable(v: Json, typeOf: DatasourceTypeOf, warnings: string[]): Json | null {
  const base = {
    name: v.name,
    ...(v.label ? { label: v.label } : {}),
    hide: v.hide === 2 ? 'hideVariable' : v.hide === 1 ? 'hideLabel' : 'dontHide',
    skipUrlSync: Boolean(v.skipUrlSync),
    ...(v.description ? { description: v.description } : {}),
  };
  const current = v.current ?? { text: '', value: '' };
  const options = Array.isArray(v.options) ? v.options : [];
  switch (v.type) {
    case 'custom':
      return {
        kind: 'CustomVariable',
        spec: {
          ...base,
          query: v.query ?? '',
          current,
          options,
          multi: Boolean(v.multi),
          includeAll: Boolean(v.includeAll),
          allowCustomValue: v.allowCustomValue ?? true,
          ...(v.allValue ? { allValue: v.allValue } : {}),
        },
      };
    case 'constant':
      return { kind: 'ConstantVariable', spec: { ...base, hide: 'hideVariable', query: v.query ?? '', current } };
    case 'textbox':
      return { kind: 'TextVariable', spec: { ...base, query: v.query ?? '', current } };
    case 'interval':
      return {
        kind: 'IntervalVariable',
        spec: {
          ...base,
          query: v.query ?? '1m,10m,1h,1d',
          current,
          options,
          auto: Boolean(v.auto),
          auto_min: v.auto_min ?? '10s',
          auto_count: v.auto_count ?? 30,
          refresh: 'onTimeRangeChanged',
        },
      };
    case 'datasource':
      return {
        kind: 'DatasourceVariable',
        spec: {
          ...base,
          pluginId: v.query ?? '',
          refresh: 'onDashboardLoad',
          regex: v.regex ?? '',
          current,
          options,
          multi: Boolean(v.multi),
          includeAll: Boolean(v.includeAll),
          allowCustomValue: v.allowCustomValue ?? true,
        },
      };
    case 'query': {
      const ds = dsRef(v.datasource);
      const group = ds.type ?? (ds.uid ? typeOf(ds.uid) : undefined) ?? '';
      const q = typeof v.query === 'string' ? { query: v.query } : (v.query ?? {});
      return {
        kind: 'QueryVariable',
        spec: {
          ...base,
          current,
          options,
          query: {
            kind: 'DataQuery',
            group,
            version: 'v0',
            ...(ds.uid ? { datasource: { name: ds.uid } } : {}),
            spec: q,
          },
          refresh: v.refresh === 2 ? 'onTimeRangeChanged' : 'onDashboardLoad',
          regex: v.regex ?? '',
          sort:
            [
              'disabled',
              'alphabeticalAsc',
              'alphabeticalDesc',
              'numericalAsc',
              'numericalDesc',
              'alphabeticalCaseInsensitiveAsc',
              'alphabeticalCaseInsensitiveDesc',
            ][v.sort ?? 0] ?? 'disabled',
          multi: Boolean(v.multi),
          includeAll: Boolean(v.includeAll),
          allowCustomValue: v.allowCustomValue ?? true,
          ...(v.allValue ? { allValue: v.allValue } : {}),
          ...(v.definition ? { definition: v.definition } : {}),
        },
      };
    }
    default:
      warnings.push(
        `Variable "${v.name}" of type "${v.type}" is not supported here and was left out; add it with dashboard_execute (ADD_VARIABLE).`
      );
      return null;
  }
}

/** Classic dashboard JSON -> v2 spec for APPLY_SPEC. */
export function classicToV2(dash: Json, typeOf: DatasourceTypeOf = () => undefined): ConvertResult {
  const warnings: string[] = [];
  const elements: Json = {};
  const panels: Json[] = Array.isArray(dash.panels) ? dash.panels : [];
  let nextId = Math.max(0, ...panels.map((p) => Number(p.id) || 0)) + 1;
  const flat: Array<{ row: Json | null; panel: Json }> = [];
  let currentRow: Json | null = null;
  const rowsInOrder: Json[] = [];
  const sorted = [...panels].sort(
    (a, b) => (a.gridPos?.y ?? 0) - (b.gridPos?.y ?? 0) || (a.gridPos?.x ?? 0) - (b.gridPos?.x ?? 0)
  );
  for (const p of sorted) {
    if (p.type === 'row') {
      currentRow = p;
      rowsInOrder.push(p);
      // Collapsed rows keep their panels inside.
      for (const child of Array.isArray(p.panels) ? p.panels : []) {
        flat.push({ row: p, panel: child });
      }
      continue;
    }
    if (p.libraryPanel) {
      warnings.push(`Panel "${p.title}" is a library panel; it was converted as a normal panel.`);
    }
    flat.push({ row: currentRow, panel: p });
  }
  const itemsFor = new Map<Json | null, Json[]>();
  for (const { row, panel } of flat) {
    if (panel.id === undefined || panel.id === null || elements[`panel-${panel.id}`]) {
      panel.id = nextId++;
    }
    const name = `panel-${panel.id}`;
    elements[name] = panelElement(panel, typeOf);
    const yOffset = row && !(Array.isArray(row.panels) && row.panels.includes(panel)) ? (row.gridPos?.y ?? 0) + 1 : 0;
    const childYOffset =
      row && Array.isArray(row.panels) && row.panels.includes(panel)
        ? Math.min(...row.panels.map((c: Json) => c.gridPos?.y ?? 0))
        : yOffset;
    const list = itemsFor.get(row) ?? [];
    list.push(gridItem(panel, name, childYOffset));
    itemsFor.set(row, list);
  }
  let layout: Json;
  if (rowsInOrder.length === 0) {
    layout = { kind: 'GridLayout', spec: { items: itemsFor.get(null) ?? [] } };
  } else {
    const rows: Json[] = [];
    const before = itemsFor.get(null);
    if (before?.length) {
      rows.push({
        kind: 'RowsLayoutRow',
        spec: { title: '', collapse: false, hideHeader: true, layout: { kind: 'GridLayout', spec: { items: before } } },
      });
    }
    for (const r of rowsInOrder) {
      rows.push({
        kind: 'RowsLayoutRow',
        spec: {
          title: r.title ?? '',
          collapse: Boolean(r.collapsed),
          layout: { kind: 'GridLayout', spec: { items: itemsFor.get(r) ?? [] } },
        },
      });
    }
    layout = { kind: 'RowsLayout', spec: { rows } };
  }
  const time = dash.time ?? {};
  const spec: Json = {
    title: dash.title ?? 'New dashboard',
    description: dash.description ?? '',
    tags: Array.isArray(dash.tags) ? dash.tags : [],
    editable: dash.editable ?? true,
    cursorSync: CURSOR_SYNC[dash.graphTooltip ?? 0] ?? 'Off',
    liveNow: Boolean(dash.liveNow),
    preload: Boolean(dash.preload),
    links: (Array.isArray(dash.links) ? dash.links : []).map((l: Json) => ({
      title: l.title ?? '',
      type: l.type ?? 'link',
      icon: l.icon ?? 'external link',
      tooltip: l.tooltip ?? '',
      url: l.url ?? '',
      tags: l.tags ?? [],
      asDropdown: Boolean(l.asDropdown),
      targetBlank: Boolean(l.targetBlank),
      includeVars: Boolean(l.includeVars),
      keepTime: Boolean(l.keepTime),
    })),
    timeSettings: {
      timezone: dash.timezone || 'browser',
      from: time.from ?? 'now-6h',
      to: time.to ?? 'now',
      autoRefresh: dash.refresh || '',
      autoRefreshIntervals: dash.timepicker?.refresh_intervals ?? DEFAULT_REFRESH_INTERVALS,
      hideTimepicker: Boolean(dash.timepicker?.hidden),
      fiscalYearStartMonth: dash.fiscalYearStartMonth ?? 0,
    },
    annotations: [BUILT_IN_ANNOTATION],
    variables: (dash.templating?.list ?? []).map((v: Json) => variable(v, typeOf, warnings)).filter(Boolean),
    elements,
    layout,
  };
  return { spec, warnings };
}

// ---------------------------------------------------------------------------

function targetOf(q: Json): Json {
  const s = q.spec ?? {};
  const dq = s.query ?? {};
  return {
    refId: s.refId ?? 'A',
    ...(s.hidden ? { hide: true } : {}),
    ...(dq.datasource?.name || dq.group
      ? {
          datasource: {
            ...(dq.group ? { type: dq.group } : {}),
            ...(dq.datasource?.name ? { uid: dq.datasource.name } : {}),
          },
        }
      : {}),
    ...(dq.spec ?? {}),
  };
}

function classicPanel(name: string, el: Json, gridPos: Json): Json {
  const s = el?.spec ?? {};
  const data = s.data?.spec ?? {};
  const qo = data.queryOptions ?? {};
  const targets = (data.queries ?? []).map(targetOf);
  return {
    id: s.id ?? Number(String(name).replace(/^panel-/, '')),
    type: s.vizConfig?.group ?? 'timeseries',
    ...(s.vizConfig?.version ? { pluginVersion: s.vizConfig.version } : {}),
    title: s.title ?? '',
    ...(s.description ? { description: s.description } : {}),
    gridPos,
    ...(targets[0]?.datasource ? { datasource: targets[0].datasource } : {}),
    targets,
    ...(data.transformations?.length
      ? { transformations: data.transformations.map((t: Json) => t.spec ?? { id: t.kind }) }
      : {}),
    fieldConfig: s.vizConfig?.spec?.fieldConfig ?? { defaults: {}, overrides: [] },
    options: s.vizConfig?.spec?.options ?? {},
    ...(s.links?.length ? { links: s.links } : {}),
    ...(s.transparent ? { transparent: true } : {}),
    ...qo,
  };
}

function gridItems(layout: Json): Json[] {
  return layout?.kind === 'GridLayout' ? (layout.spec?.items ?? []) : [];
}

/** v2 spec (GET_SPEC) -> classic dashboard JSON, for the model to read and edit. */
export function v2ToClassic(spec: Json): Json {
  const elements = spec.elements ?? {};
  const panels: Json[] = [];
  const placed = new Set<string>();
  const addGrid = (items: Json[], yBase: number) => {
    let maxY = yBase;
    for (const it of items) {
      const s = it.spec ?? {};
      const name = s.element?.name;
      if (!name || !elements[name]) {
        continue;
      }
      placed.add(name);
      const gridPos = { x: s.x ?? 0, y: yBase + (s.y ?? 0), w: s.width ?? 12, h: s.height ?? 8 };
      panels.push(classicPanel(name, elements[name], gridPos));
      maxY = Math.max(maxY, gridPos.y + gridPos.h);
    }
    return maxY;
  };
  const layout = spec.layout ?? {};
  let y = 0;
  let rowId = 10000;
  if (layout.kind === 'RowsLayout') {
    for (const r of layout.spec?.rows ?? []) {
      const rs = r.spec ?? {};
      if (!rs.hideHeader) {
        panels.push({
          id: rowId++,
          type: 'row',
          title: rs.title ?? '',
          collapsed: Boolean(rs.collapse),
          gridPos: { x: 0, y, w: 24, h: 1 },
          panels: [],
        });
        y += 1;
      }
      y = addGrid(gridItems(rs.layout), y);
    }
  } else if (layout.kind === 'GridLayout') {
    y = addGrid(gridItems(layout), 0);
  }
  // Other layouts (auto grid, tabs): lay panels out 3 per row.
  let i = 0;
  for (const name of Object.keys(elements)) {
    if (!placed.has(name)) {
      panels.push(classicPanel(name, elements[name], { x: (i % 3) * 8, y: y + Math.floor(i / 3) * 8, w: 8, h: 8 }));
      i++;
    }
  }
  const ts = spec.timeSettings ?? {};
  return {
    title: spec.title ?? '',
    description: spec.description ?? '',
    tags: spec.tags ?? [],
    editable: spec.editable ?? true,
    graphTooltip: Math.max(0, CURSOR_SYNC.indexOf(spec.cursorSync ?? 'Off')),
    time: { from: ts.from ?? 'now-6h', to: ts.to ?? 'now' },
    timezone: ts.timezone ?? 'browser',
    refresh: ts.autoRefresh ?? '',
    links: spec.links ?? [],
    panels,
    ...(layout.kind && layout.kind !== 'GridLayout' && layout.kind !== 'RowsLayout'
      ? { _layoutNote: `This dashboard uses a ${layout.kind}; applying it back converts it to a grid layout.` }
      : {}),
    ...((spec.variables ?? []).length ? { templating: { list: (spec.variables ?? []).map(classicVariable) } } : {}),
  };
}

const HIDE = { dontHide: 0, hideLabel: 1, hideVariable: 2 } as Record<string, number>;
const SORT = [
  'disabled',
  'alphabeticalAsc',
  'alphabeticalDesc',
  'numericalAsc',
  'numericalDesc',
  'alphabeticalCaseInsensitiveAsc',
  'alphabeticalCaseInsensitiveDesc',
];
const TYPES: Record<string, string> = {
  QueryVariable: 'query',
  CustomVariable: 'custom',
  ConstantVariable: 'constant',
  TextVariable: 'textbox',
  DatasourceVariable: 'datasource',
  IntervalVariable: 'interval',
};

/** A v2 variable as classic templating JSON (the inverse of variable()). */
function classicVariable(v: Json): Json {
  const s = v.spec ?? {};
  const out: Json = {
    type: TYPES[v.kind] ?? v.kind,
    name: s.name,
    ...(s.label ? { label: s.label } : {}),
    hide: HIDE[s.hide] ?? 0,
    ...(s.description ? { description: s.description } : {}),
    ...(s.current ? { current: s.current } : {}),
    ...(s.options ? { options: s.options } : {}),
    ...(s.multi !== undefined ? { multi: s.multi } : {}),
    ...(s.includeAll !== undefined ? { includeAll: s.includeAll } : {}),
    ...(s.allValue ? { allValue: s.allValue } : {}),
  };
  if (v.kind === 'QueryVariable') {
    const q = s.query ?? {};
    out.datasource = {
      ...(q.group ? { type: q.group } : {}),
      ...(q.datasource?.name ? { uid: q.datasource.name } : {}),
    };
    out.query = q.spec ?? {};
    out.refresh = s.refresh === 'onTimeRangeChanged' ? 2 : 1;
    out.regex = s.regex ?? '';
    out.sort = Math.max(0, SORT.indexOf(s.sort ?? 'disabled'));
    if (s.definition) {
      out.definition = s.definition;
    }
  } else if (v.kind === 'DatasourceVariable') {
    out.query = s.pluginId ?? '';
    out.regex = s.regex ?? '';
  } else {
    out.query = s.query ?? '';
    if (v.kind === 'IntervalVariable') {
      Object.assign(out, { auto: s.auto, auto_min: s.auto_min, auto_count: s.auto_count });
    }
  }
  return out;
}
