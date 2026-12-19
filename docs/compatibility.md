# Grafana compatibility

**Supported:** Grafana **13.2 and later**. This is `grafanaDependency: ">=13.2.0"` in `src/plugin.json`.

**Tested** with `dev/compat-test.sh`: 13.2.8, 13.3.3 and 13.4.0, all 25 checks passing, and 13.4.0 served under a sub-path (`SUBPATH=1`) (2026-12-17).

## Why 13.2 is the minimum

| Grafana | Side chat for `grafana-assistant-app` | Dashboard Mutation API (live, unsaved edits) | `APPLY_SPEC` (whole dashboard in one go) |
|---|---|---|---|
| 12.0 | no | no | no |
| 12.3 | yes | no | no |
| 13.1 | yes | yes | no |
| **13.2+** | yes | yes | yes |

Before 13.2, a plugin has no way to change a dashboard without saving it. The assistant never saves, so it needs 13.2.

## How the tools work, and how stable each part is

The assistant never saves anything. Every `create_`/`edit_` tool puts the change in Grafana's own editor, unsaved, and the user clicks Save. The Grafana LLM app's tools that write (save dashboards, alert rules, contact points, silences, folders, annotations, data sources, snapshots) are not offered to the model. They are filtered out by their `readOnlyHint`. Two exceptions: `query_sql` (for reading data) and `generate_deeplink`.

| Tool | Mechanism | Stability |
|---|---|---|
| `get_current` | URL; dashboard `GET_SPEC`; form values (see below); alerting APIs for view pages | mixed (follows the parts below) |
| `open_dashboard`, `create_dashboard`, `edit_dashboard` | Dashboard Mutation API (`GET_SPEC`, `APPLY_SPEC`, `GET_PANEL_ERRORS`), a restricted API Grafana grants this plugin ID. Our converter turns classic dashboard JSON into the v2 spec (`src/assistant/dashboardJson.ts`). | **official** API; the converter is checked against Grafana's own conversion |
| `create_alert_rule` | New alert rule form's `?defaults=` URL parameter. If a version ignores it, the tool fills the form instead. | **official** URL parameter |
| `edit_alert_rule` | Fills the rule's edit form: the `react-hook-form` methods of `AlertRuleForm`, found through the form's React fiber. The edit page ignores `?defaults=` in 13.x, and its form has an empty `uid`, so the form is recognised by the URL and the saved title. | ⚠️ **Grafana internals** |
| `create_contact_point`, `edit_contact_point` | Fills the contact point form (`name`, `items[]`: `type`, `settings`, `secureSettings`, `secureFields`, `disableResolveMessage`). The edit URL takes the receiver's resource name from `/apis/notifications.alerting.grafana.app/v1beta1/namespaces/default/receivers`. | ⚠️ **Grafana internals** |
| `create_silence`, `edit_silence` | Fills the silence form (`matchers[]`, `comment`, `startsAt`, `endsAt`, `duration`, `id`). | ⚠️ **Grafana internals** |
| `open_alert_rule`, `open_silence`, `open_contact_point`, `open_explore`, `open_notification_policies` | URLs: `/alerting/grafana/<uid>/view`, `/alerting/silence/<id>/view`, the receiver edit URL, `/explore?panes=…`, `/alerting/routes` | stable URLs |
| `look_at_dashboard` | Screenshot of the page in the browser (`html-to-image`); finds panels by `data-viz-panel-key` / `data-testid="data-testid Panel header …"` | ⚠️ DOM details |
| Side chat, entry points | Extension sidebar (`grafana/extension-sidebar/v0-alpha`, component title "Grafana Assistant"), `@grafana/assistant` contract (see `docs/contract.md`) | official contract |

**Shared safety behaviour** (in `src/assistant/clientTools.ts`):
- `navigate()` waits until Grafana is really on the new page. Leaving unsaved changes makes Grafana ask the user first, and if the page doesn't change the tool stops with a message instead of editing the wrong thing.
- `waitForForm()` waits for the form that belongs to the target page.
- `fillAndKeep()` checks a moment later that the filled values stuck, because some forms load saved values just after they appear. If a form can't be found or filled, the tool says so and the assistant tells the user which fields to change. Nothing is saved by mistake.

## Upgrading Grafana or adding a new version: checklist

1. **Run the tool checks** against the new version:
   ```sh
   dev/compat-test.sh 13.5.0     # or several versions; no model or API key needed
   SUBPATH=1 dev/compat-test.sh  # also with Grafana served under /grafana/ (reverse proxies)
   ```
   - What it does: starts `grafana/grafana:<version>` with the plugin's development build and the LLM app, adds sample data (TestData data source, dashboard, alert rule, contact point, silence), then calls every tool through the dev-only `window.__assistantTools` hook.
   - What it checks: what opened, the form values, and that nothing was saved.
2. **Run the dashboard converter check** against a Grafana with real dashboards on the new version:
   ```sh
   dev/check-dashboard-conversion.sh http://127.0.0.1:3000 admin:<password>
   ```
   Every dashboard must convert exactly like Grafana's own conversion, in both directions.
3. **If a check fails,** look here first:
   - **Dashboard tools:** did the Dashboard Mutation API change? Look at `public/app/features/dashboard-scene/mutation-api/` (command names and `getAvailableCommands`) and `restrictedGrafanaApis/dashboardMutation/dashboardMutationApi.ts`. Did the v2 schema change? Run the converter check, then update `dashboardJson.ts`.
   - **`create_alert_rule`:** `?defaults=` handling (`rule-editor/formDefaults.ts`, `formValuesFromQueryParams`) and the `RuleFormValues` fields (`types/rule-form.ts`).
   - **`edit_alert_rule`, contact points, silences** (the internals ones):
     - Is the form still a `react-hook-form` `FormProvider`?
     - Did field names change? The form-recognition predicates (`isRuleForm`, `isContactPointForm`, `isSilenceForm`) and `ruleFormChanges` / `mergeIntegrations` / `silenceChanges` use them.
     - Did edit URLs change? Check `public/app/features/alerting/routes.tsx`.
     - If Grafana adds an official way to pre-fill edit forms, switch to it.
   - **Side chat or entry points missing:** check the extension sidebar allow-list (`ExtensionSidebarProvider.tsx`), the restricted APIs granted in `conf/defaults.ini`, and the `@grafana/assistant` SDK version (see `docs/contract.md`).
   - **New writing tools in the LLM app:** they are dropped automatically if they set `readOnlyHint: false`. Check that new tools have the hint (`isReadOnlyTool` in `useAssistant.ts`).
4. **Update this page** (tested versions and date). Raise `grafanaDependency` if older versions no longer pass, and bump the `@grafana/*` packages if needed.
