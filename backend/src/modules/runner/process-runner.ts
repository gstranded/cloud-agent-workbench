import { spawn } from "node:child_process";
import type { AgentEvent, Usage } from "@cloud-agent/contracts";
import type { ExecutionResult, Invocation, RunnerPort } from "../../domain/ports.js";

export interface ProcessRunnerOptions {
  runTimeoutMs?: number;
  killGraceMs?: number;
  maxLineBytes?: number;
  maxStderrBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 480_000;
const DEFAULT_KILL_GRACE_MS = 3_000;
const DEFAULT_MAX_LINE_BYTES = 1024 * 1024;
const DEFAULT_MAX_STDERR_BYTES = 16 * 1024;

function killProcessGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Process already exited.
    }
  }
}

function parseUsageFromPayload(payload: Record<string, unknown>): Usage | null {
  const raw = payload.usage;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.inputTokens !== "number" || typeof obj.outputTokens !== "number") return null;
  return {
    inputTokens: obj.inputTokens,
    cachedInputTokens: typeof obj.cachedInputTokens === "number" ? obj.cachedInputTokens : 0,
    outputTokens: obj.outputTokens,
    reasoningOutputTokens: typeof obj.reasoningOutputTokens === "number" ? obj.reasoningOutputTokens : null,
  };
}

export class ProcessRunner implements RunnerPort {
  private readonly runTimeoutMs: number;
  private readonly killGraceMs: number;
  private readonly maxLineBytes: number;
  private readonly maxStderrBytes: number;

  constructor(options: ProcessRunnerOptions = {}) {
    this.runTimeoutMs = options.runTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    this.maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
    this.maxStderrBytes = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
  }

  async execute(options: {
    invocation: Invocation;
    normalize: (raw: unknown) => AgentEvent[];
    redact: (text: string) => string;
    onEvent: (event: AgentEvent) => void;
    signal: AbortSignal;
  }): Promise<ExecutionResult> {
    const startMs = Date.now();
    let completed = false;
    let fatal = false;
    let lastMessage = "";
    let usage: Usage | null = null;
    let cancelled = false;
    let timedOut = false;
    let stderrBuf = "";
    let stderrTruncated = false;

    const emit = (event: AgentEvent): void => {
      if (event.type === "turn.completed") {
        completed = true;
        usage = parseUsageFromPayload(event.payload);
      } else if (event.type === "run.error") {
        fatal = true;
      } else if (event.type === "message.completed" && typeof event.payload.text === "string") {
        lastMessage = event.payload.text;
      }
      options.onEvent(event);
    };

    const handleLine = (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        emit({
          type: "diagnostic.unknown",
          payload: {
            rawType: "non_json_stdout",
            excerpt: options.redact(trimmed.slice(0, 400)),
          },
        });
        return;
      }
      for (const normalized of options.normalize(parsed)) {
        emit(normalized);
      }
    };

    if (options.signal.aborted) {
      return {
        exitCode: null,
        completed: false,
        fatal: false,
        lastMessage: "",
        usage: null,
        cancelled: true,
        timedOut: false,
        stderr: "",
        elapsedMs: 0,
      };
    }

    return await new Promise<ExecutionResult>((resolve) => {
      let settled = false;
      let child;
      try {
        child = spawn(options.invocation.executable, options.invocation.args, {
          cwd: options.invocation.cwd,
          env: options.invocation.env,
          shell: false,
          detached: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (error) {
        const msg = options.redact(error instanceof Error ? error.message : String(error));
        emit({
          type: "run.error",
          payload: { message: msg, stage: "spawn", code: "CLI_SPAWN_ERROR", fatal: true },
        });
        resolve({
          exitCode: null,
          completed: false,
          fatal: true,
          lastMessage: "",
          usage: null,
          cancelled: false,
          timedOut: false,
          stderr: msg,
          elapsedMs: Date.now() - startMs,
        });
        return;
      }

      let killEscalationTimer: NodeJS.Timeout | null = null;
      let timeoutTimer: NodeJS.Timeout | null = null;
      let terminating = false;

      const terminateChild = (): void => {
        if (terminating) return;
        terminating = true;
        killProcessGroup(child.pid, "SIGTERM");
        killEscalationTimer = setTimeout(() => {
          killProcessGroup(child.pid, "SIGKILL");
        }, this.killGraceMs);
        killEscalationTimer.unref();
      };

      const onAbort = (): void => {
        cancelled = true;
        terminateChild();
      };

      options.signal.addEventListener("abort", onAbort, { once: true });

      timeoutTimer = setTimeout(() => {
        timedOut = true;
        emit({
          type: "run.error",
          payload: {
            message: `任务执行超过 ${Math.round(this.runTimeoutMs / 1000)} 秒上限，已终止进程组。`,
            stage: "timeout",
            code: "RUN_TIMEOUT",
            fatal: true,
          },
        });
        terminateChild();
      }, this.runTimeoutMs);
      timeoutTimer.unref();

      const cleanupTimers = (): void => {
        options.signal.removeEventListener("abort", onAbort);
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        if (killEscalationTimer) {
          clearTimeout(killEscalationTimer);
          killEscalationTimer = null;
        }
      };

      // Incremental chunked JSONL parsing with per-line byte limit
      let lineChunks: Buffer[] = [];
      let lineBytes = 0;
      let droppingOversizedLine = false;

      const flushLine = (): void => {
        if (droppingOversizedLine) {
          droppingOversizedLine = false;
          lineChunks = [];
          lineBytes = 0;
          return;
        }
        if (lineBytes === 0) return;
        const full = Buffer.concat(lineChunks, lineBytes).toString("utf8");
        lineChunks = [];
        lineBytes = 0;
        handleLine(full);
      };

      child.stdout.on("data", (chunk: Buffer) => {
        let offset = 0;
        while (offset < chunk.length) {
          const nlIdx = chunk.indexOf(0x0a, offset);
          const sliceEnd = nlIdx === -1 ? chunk.length : nlIdx;
          const part = chunk.subarray(offset, sliceEnd);

          if (!droppingOversizedLine) {
            if (lineBytes + part.length > this.maxLineBytes) {
              droppingOversizedLine = true;
              lineChunks = [];
              lineBytes = 0;
              emit({
                type: "diagnostic.warning",
                payload: {
                  message: `单行 stdout 事件超过 ${Math.round(this.maxLineBytes / 1024)} KiB 上限，已截断丢弃。`,
                },
              });
            } else if (part.length > 0) {
              lineChunks.push(part);
              lineBytes += part.length;
            }
          }

          if (nlIdx !== -1) {
            flushLine();
            offset = nlIdx + 1;
          } else {
            offset = chunk.length;
          }
        }
      });

      child.stdout.on("end", () => {
        flushLine();
      });

      child.stderr.on("data", (chunk: Buffer) => {
        if (stderrTruncated) return;
        const text = options.redact(chunk.toString("utf8"));
        if (Buffer.byteLength(stderrBuf + text, "utf8") > this.maxStderrBytes) {
          const remaining = Math.max(0, this.maxStderrBytes - Buffer.byteLength(stderrBuf, "utf8"));
          stderrBuf += Buffer.from(text, "utf8").subarray(0, remaining).toString("utf8");
          stderrBuf += "\n...[stderr 已截断]";
          stderrTruncated = true;
        } else {
          stderrBuf += text;
        }
      });

      child.stdin.on("error", () => {
        // Ignore EPIPE if child closes early
      });
      child.stdin.end(options.invocation.stdin, "utf8");

      child.on("error", (error) => {
        if (settled) return;
        settled = true;
        cleanupTimers();
        const msg = options.redact(error.message);
        emit({
          type: "run.error",
          payload: { message: msg, stage: "spawn", code: "CLI_SPAWN_ERROR", fatal: true },
        });
        resolve({
          exitCode: null,
          completed: false,
          fatal: true,
          lastMessage,
          usage,
          cancelled,
          timedOut,
          stderr: stderrBuf || msg,
          elapsedMs: Date.now() - startMs,
        });
      });

      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        cleanupTimers();
        flushLine();
        resolve({
          exitCode: code,
          completed,
          fatal,
          lastMessage,
          usage,
          cancelled,
          timedOut,
          stderr: stderrBuf,
          elapsedMs: Date.now() - startMs,
        });
      });
    });
  }
}
