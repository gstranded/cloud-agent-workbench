import type { AgentEvent } from "../../contracts/src/index.js";

/** Runner 测试的注入端口。Codex 归一化测试另外检查真实 AgentAdapter。 */
export function fixtureNormalize(raw: unknown): AgentEvent[] {
  if (!raw || typeof raw !== "object") return [];
  const e = raw as Record<string, any>;
  if (e.type === "thread.started") return [{ type: "thread.bound", payload: { threadId: e.thread_id } }];
  if (e.type === "turn.completed") return [{ type: "turn.completed", payload: {
    usage: { inputTokens: e.usage.input_tokens, cachedInputTokens: e.usage.cached_input_tokens,
      outputTokens: e.usage.output_tokens, reasoningOutputTokens: null },
  } }];
  if (e.type === "turn.failed") return [{ type: "run.error", payload: { message: e.error.message } }];
  if (e.item?.type === "error") return [{ type: "diagnostic.warning", payload: { message: e.item.message } }];
  if (e.item?.type === "agent_message") return [{ type: "message.completed", payload: { text: e.item.text } }];
  return [];
}
