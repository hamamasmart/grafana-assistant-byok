import { filterToolsByAvailability } from './toolFilter';

const t = (name: string) => ({ function: { name } });

describe('filterToolsByAvailability', () => {
  const tools = [
    'query_prometheus',
    'list_loki_label_names',
    'query_sql',
    'search_dashboards',
    'list_oncall_users',
    'query_tempo_metrics',
  ].map(t);

  it('drops tools for data sources and apps that are not installed', () => {
    const kept = filterToolsByAvailability(tools, new Set(['grafana-postgresql-datasource']), new Set()).map(
      (x) => x.function.name
    );
    expect(kept).toEqual(['query_sql', 'search_dashboards']);
  });

  it('keeps them when the data source or app exists', () => {
    const kept = filterToolsByAvailability(
      tools,
      new Set(['prometheus', 'loki', 'tempo', 'mysql']),
      new Set(['grafana-irm-app'])
    ).map((x) => x.function.name);
    expect(kept).toHaveLength(6);
  });

  it('offers the SQL tools only with a SQL data source', () => {
    const sql = ['list_sql_databases', 'list_sql_tables', 'describe_sql_table', 'query_sql', 'search_dashboards'].map(
      t
    );
    expect(filterToolsByAvailability(sql, new Set(['prometheus']), new Set()).map((x) => x.function.name)).toEqual([
      'search_dashboards',
    ]);
    for (const type of ['postgres', 'grafana-postgresql-datasource', 'mysql', 'mssql']) {
      expect(filterToolsByAvailability(sql, new Set([type]), new Set())).toHaveLength(5);
    }
  });
});
