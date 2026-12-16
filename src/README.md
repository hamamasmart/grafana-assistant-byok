# Grafana Assistant BYOK

An **unofficial**, open-source Grafana Assistant for self-hosted Grafana that uses **your own model provider**: any OpenAI-compatible API, such as OpenRouter, OpenAI or a local server.

> Not affiliated with or endorsed by Grafana Labs. It uses the Assistant's plugin ID, so the side chat, "Search with Grafana Assistant", the dashboard landing prompt and inline AI text generation all use it.

## What it does

- **Chat** in the side panel on every page, or full page. It shows the model's thinking, each tool step, and the tokens, speed and cost of every answer.
- **Works with your Grafana** through the Grafana LLM app's tools: searches dashboards, queries data sources, reads alerts. It acts with the signed-in user's permissions.
- **Builds and edits** dashboards, alert rules, contact points and silences in Grafana's own editors. **It never saves**: the user reviews the change and clicks Save.
- **Looks at the screen** (models that accept images): a screenshot of the open dashboard or panel, taken in the browser.
- **Rules**: organization rules for every conversation (e.g. what your data means), and personal rules for each user.

## Setup

1. Install and enable the **Grafana LLM app** with MCP tools turned on.
2. Open the **Configuration** tab of this plugin and set:
   - the provider URL (e.g. `https://openrouter.ai/api/v1`) and API key. The key is stored encrypted and never sent to browsers;
   - the models users can pick, which of them take reasoning effort and images, and the default model.
3. Open the assistant with the ✦ button at the top right of any page.

Everything users send, and the data the assistant reads with tools, goes to the model provider you configure.

## Links

- [Source and documentation](https://github.com/hamamasmart/grafana-assistant-byok)
- [What's implemented](https://github.com/hamamasmart/grafana-assistant-byok/blob/main/docs/contract.md)
- [Issues](https://github.com/hamamasmart/grafana-assistant-byok/issues)
