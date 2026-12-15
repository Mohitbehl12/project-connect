import "server-only";

/**
 * Minimal client for the Claude API (Anthropic Messages API), used for the AI compatibility report.
 * Off until ANTHROPIC_API_KEY is set; callers must always have a non-AI fallback.
 * Answers are requested through a forced tool call, so they come back as JSON matching `schema`.
 */
export const llmEnabled = () => !!process.env.ANTHROPIC_API_KEY?.trim();
export const llmModel = () => process.env.ANTHROPIC_MODEL?.trim() || "claude-haiku-5-5";

export class LlmError extends Error {}

export async function llmJson<T>(opts: {
  system: string;
  user: string;
  tool: { name: string; description: string; schema: Record<string, unknown> };
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<T> {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) throw new LlmError("AI is not configured");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 30_000);
  try {
    const res = await fetch(process.env.ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: ctrl.signal,
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: llmModel(),
        max_tokens: opts.maxTokens ?? 1500,
        system: opts.system,
        messages: [{ role: "user", content: opts.user }],
        tools: [{ name: opts.tool.name, description: opts.tool.description, input_schema: opts.tool.schema }],
        tool_choice: { type: "tool", name: opts.tool.name },
      }),
    });
    if (!res.ok) throw new LlmError(`AI service answered ${res.status}`);
    const data = (await res.json()) as { content?: { type: string; name?: string; input?: unknown }[] };
    const call = data.content?.find((c) => c.type === "tool_use" && c.name === opts.tool.name);
    if (!call?.input) throw new LlmError("AI service gave no structured answer");
    return call.input as T;
  } catch (e) {
    if (e instanceof LlmError) throw e;
    throw new LlmError((e as Error).name === "AbortError" ? "AI service timed out" : "AI service unreachable");
  } finally {
    clearTimeout(timer);
  }
}
