# Changelog

## 1.4.1

Fixes and polish from hands-on QA (Grafana 13.4, Prometheus and TestData, a DeepSeek model through OpenRouter).

- **Configuration page:**
  - A **Test connection** button checks the provider URL, the key and each model, and shows the provider's own error message.
  - Model ID fields suggest the provider's models. Picking one fills the label, image support, reasoning and context size.
  - An ID the provider doesn't list gets a warning.
- **Alert rule drafts no longer crash Grafana's form.** Queries are normalized: ref IDs, expression data source, and numeric time ranges, so `"1h"` becomes 3600. If the form still fails to open, the tool reports it instead of claiming success.
- **Provisioned alert rules and contact points:** Grafana refuses changes to them from its editor. The assistant no longer opens a form the user can't save. It explains why, shows the change to make at the source, and offers an editable copy (Duplicate, or a new contact point).
- **Clear provider errors:** an unreachable provider says why (refused, unknown host, timeout) and where to check it. A rejected key, missing credit or rate limiting is said in plain words, followed by the provider's own message.
- **Save settings** on the configuration page also saves organization rules that were edited but not saved with their own button.
- **Stopping an answer keeps it.** The partial answer and the tools that ran stay in the conversation, so a follow-up knows what happened.
- **Conversations survive a reload.** The conversation on screen continues if it was used in the last 6 hours.
- **Chat layout:**
  - Finished work shows as one compact line ("5 steps · thought for 3s") that expands.
  - Wide tables wrap instead of scrolling sideways, and a long query in a sentence or a table cell wraps instead of running off the panel. Short code like IDs stays on one line.
  - The composer's pickers fit a narrow side panel, with the full value in a tooltip.
  - The full-page chat is titled instead of "Home". On a phone it no longer squeezes the chat beside the conversation list: the list opens from a Conversations button.
- **Better results:**
  - New stat and gauge panels get neutral thresholds instead of Grafana's default "red above 80".
  - The prompt asks for units and fitting thresholds.
  - Notes between tool calls are in the user's language.
  - SQL panels: one series per group comes from a `metric` column instead of a hard-coded column per group, and the time macro is one that doesn't end in a syntax error.
  - The SQL tools are offered only when Grafana has a SQL data source.
  - Asking for data that isn't there (logs without a logs data source) gets a direct answer, not a long hunt through metrics.
  - Viewers get one refused edit and an explanation, not repeated attempts.
- **Panel images:** `get_panel_image` is offered only when the image renderer is installed and the model accepts images. MCP image results reach the model as images.
- **Full browser storage no longer wipes the history.** Saving a conversation used to keep only that one and drop all the others. Now only the oldest are left out, as few as needed.
- **Lighter on every Grafana page:** the plugin's entry file, which Grafana loads on every page, is 21 KB instead of 323 KB. The MCP client now loads with the chat.
- **Filled forms don't show false errors.** A silence drafted by the assistant showed "Required." under its filled-in matchers. The form is now validated again once the values are final.
- **"Who am I" and snapshots answer for the user.** The Grafana LLM app's `user_info` and `list_snapshots` act as its service account: one described the service account, the other always listed no snapshots. Both now run as the signed-in user.
- **Plugin skills are found when they're needed.** Skills from other plugins used to apply only when a conversation was opened with one attached. The prompt now lists them briefly, and the model loads one with `load_skill` when a request matches.
- **Works when Grafana is reached at another address** (Tailscale, a reverse proxy, a LAN IP). The MCP connection used Grafana's configured root URL, so the side panel failed to load ("Extension failed to load"). It now connects through the page's own address. If the connection fails anyway, the chat still opens with a warning instead of crashing.
- **Floating chat window, as in Grafana Cloud.** With Grafana's `grafana.extensionSidebarFloating` toggle on (see the README), the chat opens as a floating window that can be docked. On a phone's narrow window:
  - The composer's pickers become icons instead of overlapping.
  - The title stays on one line.
- **No false "a dashboard is open".** Grafana's dashboard edit API exists on every page, so the prompt told the model a dashboard was open even on the home page. That note now appears only on dashboard pages.
- **A prompt on Grafana's home page**, like Grafana Cloud's: ask a question there and it continues in the side chat. It fills Grafana 13's `grafana/homepage/assistant/v1` slot, which Grafana offers only to the `grafana-assistant-app` plugin ID.
- **On phones**, where Grafana hides the top bar's Assistant button, search (the command palette) now has an **Open Grafana Assistant** action. Before, the only way in was "Search with Grafana Assistant", which appears only when a search finds nothing.
- **Small fixes:**
  - "Saved" confirmation for rules.
  - The settings link opens the Configuration tab.
  - Tool activity labels for Prometheus, Loki, Tempo and more.
  - Tokens/s only when measurable.
  - The default context size (128k) is one of the sizes users can pick.
  - Deprecated Grafana APIs (`Select`, `config.apps`) replaced.

## 1.4.0

- **Symmetric tools:**
  - `get_current` returns what is open, including unsaved changes.
  - Dashboards, alert rules, contact points and silences each have `open_`, `create_` and `edit_` tools. There are also `open_explore` and `open_notification_policies`.
  - `create_`/`edit_` put the change in Grafana's own editor, unsaved, and the user saves.
- **The assistant never saves anything.** The Grafana LLM app's tools that write are not offered. The old Dashboard Mutation command tools (`dashboard_commands`, `dashboard_execute`) are replaced by `create_dashboard`/`edit_dashboard`: classic dashboard JSON, or JSON Patch for small changes.
- **Edits that keep what you didn't change:**
  - `edit_alert_rule` merges labels and annotations.
  - `edit_contact_point` merges integration changes by index.
  - `edit_silence` changes only the given fields.
- **"Attach what's on screen" button** in the composer: adds a snapshot of what's open to each message.
- **Navigation waits** until Grafana is really on the new page (it may be asking about unsaved changes), so a tool never edits the wrong thing.
- **Compatibility:** tested on Grafana 13.2, 13.3 and 13.4 with `dev/compat-test.sh`. See `docs/compatibility.md` for how each tool works and what to check when Grafana is upgraded.

## 1.3.1

- **Dashboard editing found the right commands:**
  - The list of live-editing commands is now read when needed, not when the message is sent. From a page without a dashboard it used to show only `RENDER_PLAN`, and the model ended up guessing command names.
  - `dashboard_commands` without arguments lists every available command with what it does. `new_dashboard` and `open_dashboard` wait for the dashboard and report its commands.
  - Planning-preview commands (`RENDER_PLAN`, `END_PLANNING`, `GET_PLAN`) are hidden.
  - Guidance points to `UPDATE_DASHBOARD_SETTINGS` (title, time range) and `GET_SPEC`/`APPLY_SPEC`.
  - Building a 5-panel dashboard went from 60 tool calls to 17.
- **Tool call limit:** raised from 25 to 50.
  - At the limit, the assistant answers once more without tools: what's done and what's left. A **Continue** button picks it up.
  - The conversation history stays valid (previously it could end with tool calls that had no results).
  - Repeating the exact same call three times in one answer adds a note to change approach.
- **The conversation stays visible:** when a tool navigates away from the full-page chat, the side chat opens on the new page.
- **Prompt tips:** for testing SQL with Grafana macros (`$__interval`, `$__timeGroupAlias`), and to set a time range that shows the data.

## 1.3.0

- **The user saves, as when editing by hand:** the assistant no longer saves dashboards.
  - It edits the open dashboard live, opening another dashboard first when needed. The user saves with Grafana's Save button.
  - New dashboards are built live on an unsaved new dashboard (`new_dashboard`).
  - The Grafana tool that saves dashboards (`update_dashboard`) isn't offered to the model, and save commands of the Dashboard Mutation API are refused.
- **Alert rule drafts:** `draft_alert_rule` opens Grafana's new alert rule form filled in (query, condition, folder, labels, contact point). The user reviews it and saves. Rules are saved directly only when the user explicitly asks.
- **Auto-compaction:** when a conversation passes 80% of the usable context, the older messages are summarized by the model (goals, decisions, numbers, IDs, working queries, what was changed), and the model continues from the summary plus the recent messages.
  - The chat keeps the full history, with a divider showing where the summary starts.
  - The context meter has a "Compact now" button.

## 1.2.0

- **Context size:** pick how large a context to use, per model. The choice is remembered.
  - When a conversation outgrows it, older tool results are shortened first, then the oldest messages are left out.
  - Sizes too small for the instructions and tool definitions are disabled.
- **Context meter** next to the send button. It shows how full the context is, and what fills it: instructions, organization rules, your rules, tool definitions, page context, conversation, tool results, screenshots.
  - The figures are estimates, corrected using the token counts the provider reports.
- **Per-model context settings for admins:** a context window (empty means read from the provider's model list) and a default context size.
- **Speed:** each answer shows tokens per second next to tokens and cost. Hovering shows input and output tokens (with reasoning), generation time, time to first token, the context used, and any trimming.

## 1.1.0

- **Multiple rules:** personal and organization rules are now lists. You can add, edit, delete, or turn off each rule. The earlier single block of text becomes one rule per line.
- **Looking at the screen:** a new tool, `look_at_dashboard`, screenshots the open dashboard, one panel, or the current page in the user's browser, so the model can see how things actually look. No image renderer is needed.
  - It's offered only for models marked **Images** in the configuration.
  - Screenshots go to the model for that answer only and aren't saved in the conversation history.
- **Fixes:**
  - A stray "0" appeared above user messages that had no context.
  - Prompts now use the user's Grafana timezone (or the browser's) instead of a fixed one.

## 1.0.0

First public release: a Grafana Assistant replacement under the official plugin ID that uses your own model provider (BYOK). It includes:
- the side chat and full-page chat
- Grafana tools from the Grafana LLM app
- live dashboard edits
- inline generation
- exposed components
- model and reasoning-effort controls
- personal rules and organization rules
