import React from 'react';
import { Route, Routes } from 'react-router-dom';
import { AppRootProps } from '@grafana/data';
import { mcp } from '@grafana/llm';
import pluginJson from '../../plugin.json';

const ChatPage = React.lazy(() => import('../../pages/ChatPage'));

// The MCP client connects (over Grafana Live) to the Grafana LLM app's MCP
// server, which provides the Grafana tools. It lives here, not in module.tsx:
// the MCP SDK is most of the bundle, and module.tsx loads on every Grafana page.
function App(_props: AppRootProps) {
  return (
    <mcp.MCPClientProvider appName={pluginJson.id} appVersion={pluginJson.info.version}>
      <Routes>
        <Route path="*" element={<ChatPage />} />
      </Routes>
    </mcp.MCPClientProvider>
  );
}

export default App;
