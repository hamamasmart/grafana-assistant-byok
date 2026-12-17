jest.mock('@grafana/llm', () => ({ mcp: {} }));
jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({}));
jest.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({}));

import { mcpUrl } from './mcpClient';

describe('mcpUrl', () => {
  it("uses the page's own address, not Grafana's configured root URL", () => {
    expect(mcpUrl('https://grafana.tail1234.ts.net', '').href).toBe(
      'https://grafana.tail1234.ts.net/api/plugins/grafana-llm-app/resources/mcp/grafana'
    );
  });

  it('keeps a sub path', () => {
    expect(mcpUrl('https://example.com', '/grafana/').href).toBe(
      'https://example.com/grafana/api/plugins/grafana-llm-app/resources/mcp/grafana'
    );
  });
});
