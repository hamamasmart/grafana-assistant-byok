# Changelog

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
