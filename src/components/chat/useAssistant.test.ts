import { isReadOnlyTool } from './useAssistant';

jest.mock('@grafana/llm', () => ({ mcp: {} }));
jest.mock('../../assistant/mcpClient', () => ({ useMcpClient: () => ({ client: null, enabled: false }) }));
jest.mock('@grafana/assistant', () => ({}));

describe('isReadOnlyTool', () => {
  it('offers only tools that do not save anything', () => {
    expect(isReadOnlyTool({ name: 'search_dashboards', annotations: { readOnlyHint: true } })).toBe(true);
    expect(isReadOnlyTool({ name: 'update_dashboard', annotations: { readOnlyHint: false } })).toBe(false);
    expect(isReadOnlyTool({ name: 'alerting_rules_write', annotations: { readOnlyHint: false } })).toBe(false);
    expect(isReadOnlyTool({ name: 'alerting_silences_write', annotations: { readOnlyHint: false } })).toBe(false);
    expect(isReadOnlyTool({ name: 'query_sql', annotations: { readOnlyHint: false } })).toBe(true);
    expect(isReadOnlyTool({ name: 'generate_deeplink', annotations: { readOnlyHint: false } })).toBe(true);
    expect(isReadOnlyTool({ name: 'list_things' })).toBe(true);
    expect(isReadOnlyTool({ name: 'create_folder' })).toBe(false);
  });
});
