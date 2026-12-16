import { classicToV2, v2ToClassic } from './dashboardJson';

const typeOf = (uid: string) => (uid === 'pg' ? 'grafana-postgresql-datasource' : undefined);

const classic = {
  title: 'Kit4',
  tags: ['kit4'],
  time: { from: 'now-7d', to: 'now' },
  graphTooltip: 1,
  panels: [
    { id: 1, type: 'row', title: 'Now', collapsed: false, gridPos: { x: 0, y: 0, w: 24, h: 1 } },
    {
      id: 2,
      type: 'stat',
      title: 'pH',
      gridPos: { x: 0, y: 1, w: 6, h: 5 },
      targets: [{ refId: 'A', datasource: { uid: 'pg' }, rawSql: 'select 1', format: 'table' }],
      fieldConfig: { defaults: { unit: 'none' }, overrides: [] },
      options: { reduceOptions: { calcs: ['lastNotNull'] } },
      transformations: [{ id: 'organize', options: {} }],
    },
    { id: 3, type: 'row', title: 'Trends', collapsed: false, gridPos: { x: 0, y: 6, w: 24, h: 1 } },
    {
      id: 4,
      type: 'timeseries',
      title: 'pH over time',
      gridPos: { x: 0, y: 7, w: 24, h: 8 },
      datasource: { type: 'grafana-postgresql-datasource', uid: 'pg' },
      targets: [{ refId: 'A', rawSql: 'select 2' }],
    },
  ],
};

describe('dashboard JSON conversion', () => {
  it('converts classic JSON to a v2 spec like Grafana does', () => {
    const { spec, warnings } = classicToV2(classic, typeOf);
    expect(warnings).toEqual([]);
    expect(spec.cursorSync).toBe('Crosshair');
    expect(spec.timeSettings).toMatchObject({ from: 'now-7d', to: 'now' });
    expect(spec.elements['panel-2'].spec.data.spec.queries[0]).toEqual({
      kind: 'PanelQuery',
      spec: {
        query: {
          kind: 'DataQuery',
          group: 'grafana-postgresql-datasource',
          version: 'v0',
          datasource: { name: 'pg' },
          spec: { rawSql: 'select 1', format: 'table' },
        },
        refId: 'A',
        hidden: false,
      },
    });
    expect(spec.elements['panel-2'].spec.data.spec.transformations).toEqual([
      { kind: 'organize', spec: { id: 'organize', options: {} } },
    ]);
    expect(spec.layout.kind).toBe('RowsLayout');
    expect(spec.layout.spec.rows.map((r: { spec: { title: string } }) => r.spec.title)).toEqual(['Now', 'Trends']);
    expect(spec.layout.spec.rows[1].spec.layout.spec.items[0].spec).toMatchObject({ x: 0, y: 0, width: 24, height: 8 });
  });

  it('round-trips through v2 back to classic', () => {
    const { spec } = classicToV2(classic, typeOf);
    const back = v2ToClassic(spec);
    expect(
      back.panels
        .filter((p: { type: string }) => p.type !== 'row')
        .map((p: { id: number; gridPos: unknown }) => [p.id, p.gridPos])
    ).toEqual([
      [2, { x: 0, y: 1, w: 6, h: 5 }],
      [4, { x: 0, y: 7, w: 24, h: 8 }],
    ]);
    expect(classicToV2(back, typeOf).spec.elements).toEqual(spec.elements);
  });

  it('gives panels without ids an id and reports unsupported variables', () => {
    const { spec, warnings } = classicToV2(
      {
        title: 'x',
        panels: [
          { type: 'text', title: 'a' },
          { type: 'text', title: 'b' },
        ],
        templating: { list: [{ name: 'v', type: 'adhoc' }] },
      },
      typeOf
    );
    expect(Object.keys(spec.elements)).toEqual(['panel-1', 'panel-2']);
    expect(warnings[0]).toContain('"v" of type "adhoc"');
  });

  it('round-trips variables through classic templating', () => {
    const vars = {
      title: 'v',
      panels: [],
      templating: {
        list: [
          {
            type: 'custom',
            name: 'probe',
            query: 'do1,do2',
            current: { text: 'do1', value: 'do1' },
            multi: true,
            includeAll: false,
          },
          {
            type: 'query',
            name: 'sensor',
            datasource: { uid: 'pg' },
            query: { rawSql: 'select external_id from sensors' },
            refresh: 1,
            sort: 1,
          },
        ],
      },
    };
    const { spec } = classicToV2(vars, typeOf);
    expect(spec.variables.map((v: { kind: string }) => v.kind)).toEqual(['CustomVariable', 'QueryVariable']);
    const back = v2ToClassic(spec);
    expect(back.templating.list[0]).toMatchObject({ type: 'custom', name: 'probe', query: 'do1,do2', multi: true });
    expect(back.templating.list[1]).toMatchObject({
      type: 'query',
      datasource: { type: 'grafana-postgresql-datasource', uid: 'pg' },
      sort: 1,
    });
    expect(classicToV2(back, typeOf).spec.variables).toEqual(spec.variables);
  });
});
