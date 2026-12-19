# Grafana Assistant BYOK

An **unofficial**, open-source replacement for the Grafana Assistant app plugin, for self-hosted Grafana, that uses **your own model provider**: any OpenAI-compatible API, such as OpenRouter, OpenAI, or a local server.

> **Not affiliated with or endorsed by Grafana Labs.** It's built only from public sources: Grafana's open-source (AGPL) code and the Apache-2.0 [`@grafana/assistant`](https://www.npmjs.com/package/@grafana/assistant) SDK. It contains no code, prompts or assets from Grafana Labs' proprietary Assistant.

It uses the official plugin ID, `grafana-assistant-app`. So everything in Grafana and in other plugins that talks to "the Assistant" uses this plugin:
- the docked side chat on every page
- "Search with Grafana Assistant" in the search box
- the dashboard landing prompt
- inline AI text generation
- `openAssistant()` from other plugins
- live dashboard edits through the Dashboard Mutation API

What's implemented, and what only exists in Grafana Cloud, is listed in [`docs/contract.md`](docs/contract.md).

## Features

**Chat**
- Side chat and full page.
- Shows the model's thinking, each tool step, and per answer the tokens, speed (tokens per second) and cost.
- Conversation history.

**Grafana tools** (via the [Grafana LLM app](https://grafana.com/grafana/plugins/grafana-llm-app/)'s MCP server)
- Search dashboards, query data sources, read alerts, create and edit dashboards.
- Tools for data sources you don't have are left out.

**Tools:** `get_current`, and `open_`/`create_`/`edit_` for dashboards, alert rules, contact points and silences. How they work, and what to check when Grafana is upgraded, is in [`docs/compatibility.md`](docs/compatibility.md).

**Saving is left to the user**, as when editing by hand:
- The assistant edits dashboards live and builds new ones on an unsaved new dashboard; the user saves with Grafana's Save button.
- New alert rules open filled in, in Grafana's alert rule form.

**Long conversations** are summarized automatically when they approach the context size, and the chat keeps the full history.

**In-browser tools**
- Look at the screen: a screenshot of the open dashboard, one panel, or the page, taken in the browser. This needs a model that accepts images, marked **Images** in the configuration. Screenshots are never stored.
- Navigate Grafana.
- Open dashboards it builds.
- Edit the open dashboard live without saving.
- Preview dashboards before saving.
- Call functions that other plugins expose to the Assistant.

**Choices for users**
- Pick a model, a mode (assistant, dashboarding, investigation), and reasoning effort (off, low, medium, high).
- Pick a context size. A context meter shows what fills the context (instructions, rules, tools, conversation, tool results); long conversations are trimmed to fit.
- Keep a list of personal rules, each of which can be turned off.

**Admin controls**
- Provider URL and key. The key is stored encrypted and never sent to browsers.
- The models users can pick: which of them accept reasoning effort and images, their context window (read from the provider if empty), and the default context size.
- Default model and reasoning effort.
- A list of organization rules added to every conversation, e.g. what your data means.

**Language**
- Replies in the language of the user's message.

## Install (Grafana 13.2+)

```sh
GF_PLUGINS_PREINSTALL_SYNC=grafana-assistant-app@<version>@https://github.com/hamamasmart/grafana-assistant-byok/releases/download/v<version>/grafana-assistant-app-<version>.zip,grafana-llm-app@<version>@<zip URL>
GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=grafana-assistant-app,grafana-llm-app
# The LLM app's MCP tools run as a managed service account; the second toggle lets the chat
# open as a floating window (as in Grafana Cloud, and on phones) instead of a docked panel:
GF_AUTH_MANAGED_SERVICE_ACCOUNTS_ENABLED=true
GF_FEATURE_TOGGLES_ENABLE=externalServiceAccounts,grafana.extensionSidebarFloating
# Recommended: don't let the plugin catalog "update" this plugin to Grafana Labs' proprietary one,
# which has the same ID:
GF_PLUGINS_PLUGIN_ADMIN_ENABLED=false
GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES=false
```

**Setup**
1. Enable the **Grafana LLM app** with MCP tools on.
2. Enable this plugin.
3. Under **Administration → Plugins → Grafana Assistant → Configuration**, set the provider URL, API key, and models.

**Which LLM app to use**
- Without on-behalf-of auth, which only exists in Grafana Cloud, the official LLM app runs every MCP tool as its service account. Any signed-in user then gets that account's permissions.
- [hamamasmart/grafana-llm-app](https://github.com/hamamasmart/grafana-llm-app/releases) publishes builds that limit tools to each user's own permissions. Turn that on with `jsonData.mcp.enforceUserPermissions: true` in the LLM app's settings.
- Upstream PR: [grafana/grafana-llm-app#1103](https://github.com/grafana/grafana-llm-app/pull/1103).

## Data and security

Prompts, and any data the assistant reads with tools, are sent to the model provider you configure. Tools act with the permissions described above; give data sources read-only credentials where you can.

## Develop

See [`dev/README.md`](dev/README.md): a local Grafana with the plugin mounted, a watch build, and scripted screenshots.

**Checks**
- `npm run typecheck`
- `npm run lint`
- `npm run test:ci`
- `go test ./pkg/...`

**Code layout**
- `pkg/` (Go): proxies chat completions to the provider with the server-side key, enforces allowed models and efforts, and adds organization rules. It also answers the Assistant SDK's endpoints.
- `src/assistant/`: the agent loop, streaming, the system prompt, and the tools.
- `src/sdk/`: the Assistant contract (context items, extension manifests, inline generation, exposed components).
- `src/components/`: the UI.

**Grafana compatibility checks** (before a release, and whenever Grafana is upgraded):
- `dev/compat-test.sh [version …]` runs every tool against each supported Grafana version in Docker.
- `dev/check-dashboard-conversion.sh <url> <user:pass>` checks the dashboard converter against Grafana's own conversion.
- See [`docs/compatibility.md`](docs/compatibility.md) for what to fix when a check fails.

**Release**
1. Run the compatibility checks, then bump `version` in `package.json`.
2. Push a tag `v<version>`.
3. The workflow builds the frontend and backends for every platform, and publishes the zip and its checksum.

## License

Apache-2.0
