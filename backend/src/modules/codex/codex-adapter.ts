import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { AgentEvent, JsonObject, JsonValue, Usage } from "@cloud-agent/contracts";
import type { AgentAdapter, AgentRuntime, Invocation, WorkspacePaths } from "../../domain/ports.js";

const execFileAsync = promisify(execFile);
const MAX_TOOL_OUTPUT_BYTES = 32 * 1024;

export interface CodexAdapterConfig {
  executable?: string;
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  streamIdleTimeoutMs?: number;
}

function cleanConfigText(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("`") && trimmed.endsWith("`") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function summarizeCommand(command: string): string {
  const trimmed = command.trim();
  const bashMatch = trimmed.match(/^\/bin\/(?:ba)?sh\s+-lc\s+([\s\S]+)$/);
  let inner = bashMatch?.[1]?.trim() ?? trimmed;
  if (
    (inner.startsWith('"') && inner.endsWith('"')) ||
    (inner.startsWith("'") && inner.endsWith("'"))
  ) {
    inner = inner.slice(1, -1);
  }
  return inner.length > 140 ? `${inner.slice(0, 140)}…` : inner;
}

function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) {
    return { text, truncated: false };
  }
  return {
    text: `${buf.subarray(0, maxBytes).toString("utf8")}\n...[输出已截断，上限 ${Math.round(maxBytes / 1024)} KiB]`,
    truncated: true,
  };
}

function sanitizeJsonValue(value: unknown, redact: (s: string) => string): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    return redact(value);
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeJsonValue(item, redact));
  }
  if (isRecord(value)) {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value).slice(0, 30)) {
      if (v !== undefined) {
        out[k] = sanitizeJsonValue(v, redact);
      }
    }
    return out;
  }
  return redact(String(value));
}

export class CodexAdapter implements AgentAdapter {
  readonly provider = "codex" as const;
  private readonly executable: string;
  private readonly apiBaseUrl: string;
  private readonly apiKey: string;
  readonly model: string | null;
  private readonly streamIdleTimeoutMs: number;

  constructor(config: CodexAdapterConfig) {
    this.executable = cleanConfigText(config.executable ?? "codex") || "codex";
    this.apiBaseUrl = cleanConfigText(config.apiBaseUrl);
    this.apiKey = cleanConfigText(config.apiKey);
    const cleanedModel = cleanConfigText(config.model);
    this.model = cleanedModel || null;
    this.streamIdleTimeoutMs = config.streamIdleTimeoutMs ?? 90_000;
  }

  configured(): { ready: boolean; missing: string[] } {
    const missing: string[] = [];
    if (!this.apiBaseUrl) {
      missing.push("AGENT_API_BASE_URL");
    } else {
      try {
        const parsed = new URL(this.apiBaseUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          missing.push("AGENT_API_BASE_URL (must be http/https)");
        }
      } catch {
        missing.push("AGENT_API_BASE_URL (invalid URL)");
      }
    }
    if (!this.apiKey) missing.push("AGENT_API_KEY");
    if (!this.model) missing.push("AGENT_MODEL");
    return { ready: missing.length === 0, missing };
  }

  async checkRuntime(): Promise<AgentRuntime> {
    try {
      const { stdout, stderr } = await execFileAsync(this.executable, ["--version"], {
        timeout: 5000,
        env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" },
      });
      const combined = `${stdout}\n${stderr}`;
      const match = combined.match(/codex[^\r\n]*\d+\.\d+\.\d+[^\r\n]*/i) ?? combined.match(/\d+\.\d+\.\d+[^\s]*/);
      return {
        ok: true,
        version: match ? match[0].trim() : stdout.trim() || "unknown",
        error: null,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        version: null,
        error: this.redact(msg),
      };
    }
  }

  async prepareSessionConfig(stateDirectory: string): Promise<void> {
    await mkdir(stateDirectory, { recursive: true });
    const model = this.model ?? "unconfigured";
    const baseUrl = this.apiBaseUrl || "https://unconfigured.invalid";

    const lines = [
      `model = ${tomlString(model)}`,
      `model_provider = "exam"`,
      `approval_policy = "never"`,
      `sandbox_mode = "danger-full-access"`,
      `web_search = "disabled"`,
      ``,
      `[agents]`,
      `enabled = false`,
      ``,
      `[model_providers.exam]`,
      `name = "Exam Proxy"`,
      `base_url = ${tomlString(baseUrl)}`,
      `env_key = "AGENT_API_KEY"`,
      `wire_api = "responses"`,
      `requires_openai_auth = false`,
      `supports_websockets = false`,
      `request_max_retries = 1`,
      `stream_max_retries = 1`,
      `stream_idle_timeout_ms = ${Math.max(10_000, Math.floor(this.streamIdleTimeoutMs))}`,
      ``,
      `[shell_environment_policy]`,
      `inherit = "core"`,
      `ignore_default_excludes = false`,
      `exclude = ["AGENT_API_KEY", "OPENAI_API_KEY"]`,
      ``,
    ];

    await writeFile(path.join(stateDirectory, "config.toml"), lines.join("\n"), "utf8");
  }

  buildInvocation(context: WorkspacePaths & { threadId: string | null; prompt: string }): Invocation {
    const args = context.threadId
      ? [
          "exec",
          "resume",
          "--json",
          "--skip-git-repo-check",
          "--dangerously-bypass-approvals-and-sandbox",
          "--strict-config",
          context.threadId,
          "-",
        ]
      : [
          "exec",
          "--json",
          "--color",
          "never",
          "--skip-git-repo-check",
          "--dangerously-bypass-approvals-and-sandbox",
          "--strict-config",
          "-",
        ];

    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      HOME: context.stateDirectory,
      CODEX_HOME: context.stateDirectory,
      AGENT_API_KEY: this.apiKey,
      LANG: "C.UTF-8",
      TERM: "dumb",
    };

    for (const proxyKey of ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"]) {
      const val = process.env[proxyKey];
      if (val) env[proxyKey] = val;
    }

    return {
      executable: this.executable,
      args,
      cwd: context.workspace,
      env,
      stdin: context.prompt,
    };
  }

  redact(value: string): string {
    let out = value;
    if (this.apiKey && this.apiKey.length >= 6) {
      out = out.split(this.apiKey).join("[REDACTED_KEY]");
    }
    out = out.replace(/exam_[A-Za-z0-9_-]{8,}/g, "[REDACTED_KEY]");
    out = out.replace(/sk-[A-Za-z0-9_-]{10,}/g, "[REDACTED_KEY]");
    out = out.replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, "$1[REDACTED_TOKEN]");
    return out;
  }

  normalizeEvent(raw: unknown): AgentEvent[] {
    if (!isRecord(raw)) {
      return [{ type: "diagnostic.unknown", payload: { rawType: typeof raw } }];
    }

    const type = asString(raw.type);
    if (!type) {
      return [{ type: "diagnostic.unknown", payload: { rawType: "missing_type" } }];
    }

    if (type === "thread.started") {
      const threadId = asString(raw.thread_id);
      if (threadId) {
        return [{ type: "thread.bound", payload: { threadId } }];
      }
      return [{ type: "diagnostic.unknown", payload: { rawType: type } }];
    }

    if (type === "turn.started") {
      return [{ type: "run.started", payload: {} }];
    }

    if (type === "turn.completed") {
      let usage: Usage | null = null;
      if (isRecord(raw.usage)) {
        const inputTokens = asNumber(raw.usage.input_tokens);
        const cachedInputTokens = asNumber(raw.usage.cached_input_tokens) ?? 0;
        const outputTokens = asNumber(raw.usage.output_tokens);
        const reasoningOutputTokens = asNumber(raw.usage.reasoning_output_tokens);
        if (inputTokens !== null && outputTokens !== null) {
          usage = {
            inputTokens,
            cachedInputTokens,
            outputTokens,
            reasoningOutputTokens,
          };
        }
      }
      return [
        {
          type: "turn.completed",
          payload: {
            usage: usage
              ? {
                  inputTokens: usage.inputTokens,
                  cachedInputTokens: usage.cachedInputTokens,
                  outputTokens: usage.outputTokens,
                  reasoningOutputTokens: usage.reasoningOutputTokens,
                }
              : null,
          },
        },
      ];
    }

    if (type === "turn.failed" || type === "error") {
      const errObj = isRecord(raw.error) ? raw.error : null;
      const msg =
        asString(errObj?.message) ??
        asString(raw.message) ??
        "Codex CLI 返回未知错误。";
      const redactedMsg = this.redact(msg);
      const isThreadCorrupted = /session.*not found|thread.*not found|corrupt|rollout|cannot resume/i.test(
        redactedMsg,
      );
      return [
        {
          type: "run.error",
          payload: {
            message: redactedMsg,
            stage: isThreadCorrupted ? "thread_resume" : "model_api",
            code: isThreadCorrupted ? "THREAD_CORRUPTED" : "UPSTREAM_API_ERROR",
            fatal: true,
          },
        },
      ];
    }

    if (type === "item.started" || type === "item.updated" || type === "item.completed") {
      const item = isRecord(raw.item) ? raw.item : null;
      const itemType = asString(item?.type);
      const itemId = asString(item?.id) ?? "item";
      if (!item || !itemType) {
        return [{ type: "diagnostic.unknown", payload: { rawType: type } }];
      }

      // Non-fatal startup/runtime notices such as missing custom model metadata
      if (itemType === "error") {
        const msg = asString(item.message) ?? "Non-fatal CLI notice";
        return [
          {
            type: "diagnostic.warning",
            payload: { id: itemId, message: this.redact(msg) },
          },
        ];
      }

      // Never store or expose raw internal reasoning traces per ADR-001
      if (itemType === "reasoning") {
        return [];
      }

      if (itemType === "agent_message") {
        if (type !== "item.completed") return [];
        const text = asString(item.text) ?? "";
        if (!text.trim()) return [];
        return [
          {
            type: "message.completed",
            payload: { id: itemId, text: this.redact(text) },
          },
        ];
      }

      if (itemType === "command_execution") {
        const command = this.redact(asString(item.command) ?? "");
        const summary = summarizeCommand(command);
        if (type === "item.started") {
          return [
            {
              type: "tool.started",
              payload: {
                id: itemId,
                tool: "command_execution",
                command,
                summary,
              },
            },
          ];
        }
        if (type === "item.completed") {
          const rawOutput = this.redact(asString(item.aggregated_output) ?? "");
          const { text: output, truncated } = truncateUtf8(rawOutput, MAX_TOOL_OUTPUT_BYTES);
          const exitCode = asNumber(item.exit_code);
          return [
            {
              type: "tool.completed",
              payload: {
                id: itemId,
                tool: "command_execution",
                command,
                summary,
                exitCode,
                output,
                truncated,
                status: asString(item.status) ?? (exitCode === 0 ? "completed" : "failed"),
              },
            },
          ];
        }
        return [];
      }

      if (itemType === "file_change") {
        if (type !== "item.completed") return [];
        return [
          {
            type: "workspace.changed",
            payload: {
              id: itemId,
              changes: sanitizeJsonValue(item.changes ?? [], (s) => this.redact(s)),
            },
          },
        ];
      }

      return [
        {
          type: "diagnostic.unknown",
          payload: { rawType: type, itemType },
        },
      ];
    }

    return [{ type: "diagnostic.unknown", payload: { rawType: type } }];
  }
}
