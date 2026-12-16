import type { ToolResult } from './agent';

export type McpContent = { type?: string; text?: string; data?: string; mimeType?: string };

/** An MCP tool result as a tool result: text stays text, an image goes to the model as an image. */
export function mcpResult(content: McpContent[], isError: boolean): ToolResult {
  const image = content.find((c) => c.type === 'image' && typeof c.data === 'string');
  const text = content
    .filter((c) => c !== image)
    .map((c) => (c.type === 'text' && typeof c.text === 'string' ? c.text : JSON.stringify(c)))
    .join('\n');
  if (image) {
    return {
      text: text || 'The image follows.',
      image: `data:${image.mimeType ?? 'image/png'};base64,${image.data}`,
      historyText: `${text ? `${text}\n` : ''}An image was shown at the time (images aren't kept in the conversation history).`,
      isError,
    };
  }
  return { text: text || '(no output)', isError };
}
