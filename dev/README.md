# Development environment

A local Grafana with the plugin loaded, so you can work without deploying anywhere:

```sh
npm ci
OPENROUTER_API_KEY=sk-or-... dev/up.sh       # Grafana 13.4 on http://127.0.0.1:3000 (admin / admin-dev)
npm run dev                                  # frontend rebuilds on save; reload the browser
dev/backend.sh                               # after Go changes: rebuild the backend, restart Grafana
node dev/shot.mjs /d/<uid> /tmp/s.png --ask "Summarize this dashboard"   # scripted screenshot
```

**What `up.sh` does:**
- Runs a stock Grafana 13.4 in development mode, with the plugin's `dist/` mounted into it.
- Installs the [Grafana LLM app](https://github.com/hamamasmart/grafana-llm-app) from a release URL. That fork limits Grafana MCP tools to each user's own permissions.
- Configures both plugins with your key.

**Options (environment variables):**
- `ASSISTANT_MODEL`: the model; default `deepseek/deepseek-v4.1-flash-1214`.
- `GRAFANA_DEV_PASSWORD`: the admin password.
- `LLM_APP`: a different `GF_PLUGINS_PREINSTALL_SYNC` entry for the LLM app.

**Don't copy alerting from a real Grafana into this one** without first replacing its contact points. Otherwise the dev Grafana sends real notifications.

**Compatibility checks**
- `dev/compat-test.sh [version …]`: starts each Grafana version in Docker (default: the tested ones) with sample data, and calls every tool through the dev-only `window.__assistantTools` hook. It checks the results and that nothing was saved.
- `dev/check-dashboard-conversion.sh <url> <user:pass>`: compares the dashboard converter with Grafana's own conversion for every dashboard.
- See [`docs/compatibility.md`](../docs/compatibility.md).
