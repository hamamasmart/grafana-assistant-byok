// Connection to the Grafana LLM app's MCP server, which provides the Grafana tools.
//
// Replaces @grafana/llm's MCPClientProvider for two reasons:
// - it builds the server URL from Grafana's configured root_url, so a Grafana
//   reached at another address (Tailscale, a reverse proxy, a LAN IP) connected
//   to an address the browser can't reach. The endpoint is same-origin (it uses
//   the session cookie), so the page's own origin is always right.
// - a failed connection threw during render and took the whole side panel down
//   ("Extension failed to load"); here it becomes a warning and the chat works
//   without the Grafana tools.

import React, { createContext, useContext, useEffect, useState } from 'react';
import { config } from '@grafana/runtime';
import { mcp } from '@grafana/llm';
import { LoadingPlaceholder } from '@grafana/ui';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import pluginJson from '../plugin.json';

export interface McpConnection {
  client: Client | null;
  enabled: boolean;
  error?: Error;
}

const LLM_APP = 'grafana-llm-app';

/** The MCP endpoint at the address this page was loaded from. */
export function mcpUrl(origin = window.location.origin, subUrl = config.appSubUrl ?? ''): URL {
  return new URL(`${origin}${subUrl.replace(/\/$/, '')}/api/plugins/${LLM_APP}/resources/mcp/grafana`);
}

// One connection per page, shared by the side panel and the full page; a failed
// attempt isn't kept, so reopening the panel tries again.
let connection: Promise<McpConnection> | null = null;

async function connect(): Promise<McpConnection> {
  if (!(await mcp.enabled())) {
    return { client: null, enabled: false };
  }
  const client = new Client({ name: pluginJson.id, version: pluginJson.info.version });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(mcpUrl(), {
        reconnectionOptions: {
          maxRetries: 5,
          initialReconnectionDelay: 1000,
          maxReconnectionDelay: 5000,
          reconnectionDelayGrowFactor: 1.5,
        },
      })
    );
    return { client, enabled: true };
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return {
      client: null,
      enabled: false,
      error: new Error(
        `Couldn't connect to the Grafana LLM app's MCP server (${reason}), so I can only answer from what you tell me. Reopening the assistant tries again.`
      ),
    };
  }
}

function getConnection(): Promise<McpConnection> {
  if (!connection) {
    connection = connect().then((c) => {
      if (c.error) {
        connection = null;
      }
      return c;
    });
  }
  return connection;
}

const McpContext = createContext<McpConnection>({ client: null, enabled: false });

export function McpProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<McpConnection | null>(null);
  useEffect(() => {
    let live = true;
    getConnection().then((c) => live && setState(c));
    return () => {
      live = false;
    };
  }, []);
  if (!state) {
    return <LoadingPlaceholder text="" />;
  }
  return <McpContext.Provider value={state}>{children}</McpContext.Provider>;
}

export function useMcpClient(): McpConnection {
  return useContext(McpContext);
}
