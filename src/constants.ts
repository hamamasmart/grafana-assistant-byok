import { config } from '@grafana/runtime';
import pluginJson from './plugin.json';

export const PLUGIN_ID = pluginJson.id;
export const PLUGIN_BASE_URL = `/a/${pluginJson.id}`;

/**
 * Title of the sidebar component and link. It's an identifier: the @grafana/assistant SDK
 * (isAssistantAvailable / openAssistant) looks for exactly this title.
 */
export const SIDEBAR_TITLE = 'Grafana Assistant';

/** Name shown in our own UI. */
export const DISPLAY_NAME = 'Hamama Assistant';

/** localStorage key core reads to continue the conversation on screen (assistantSidebarState.ts). */
export const ACTIVE_CHAT_ID_KEY = 'grafana-assistant-active-chat-id';

/**
 * A Grafana API path with Grafana's sub-path (root_url like https://host/grafana/),
 * for raw fetch() calls; without it they miss when Grafana is served under a sub-path.
 */
export function grafanaPath(path: string): string {
  return `${(config?.appSubUrl ?? '').replace(/\/$/, '')}${path}`;
}
