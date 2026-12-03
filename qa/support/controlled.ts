import type {
  AgentAdapter, ExecutionResult, RunnerPort, WorkspacePort, WorkspacePaths, Invocation,
} from "../../backend/src/domain/ports.js";
import type { AgentEvent, Run } from "../../contracts/src/index.js";
import { fixtureNormalize } from "./events.js";

export class ControlledRunner implements RunnerPort {
  calls: Array<{ options: Parameters<RunnerPort["execute"]>[0]; release: (result: ExecutionResult) => void }> = [];
  active = 0;
  peak = 0;
  execute(options: Parameters<RunnerPort["execute"]>[0]): Promise<ExecutionResult> {
    this.active++; this.peak = Math.max(this.peak, this.active);
    let released = false;
    return new Promise((resolve) => {
      const release = (result: ExecutionResult) => {
        if (released) return;
        released = true; this.active--; resolve(result);
      };
      this.calls.push({ options, release });
      options.onEvent({ type: "thread.bound", payload: { threadId: `qa-thread-${this.calls.length}` } });
      const abort = () => release(result({ completed: false, cancelled: true, lastMessage: "取消前已有内容" }));
      if (options.signal.aborted) abort(); else options.signal.addEventListener("abort", abort, { once: true });
    });
  }
  finish(index: number, overrides: Partial<ExecutionResult> = {}): void {
    const call = this.calls[index];
    if (!call) throw new Error(`不存在第 ${index} 个受控任务`);
    const value = result(overrides);
    if (value.lastMessage) call.options.onEvent({ type: "message.completed", payload: { text: value.lastMessage } });
    if (value.completed) call.options.onEvent({ type: "turn.completed", payload: { usage: null } });
    if (value.fatal) call.options.onEvent({ type: "run.error", payload: { message: "受控失败" } });
    call.release(value);
  }
  releaseAll(): void { for (const call of this.calls) call.release(result({ cancelled: true, completed: false })); }
}
export function result(overrides: Partial<ExecutionResult> = {}): ExecutionResult {
  return { exitCode: 0, completed: true, fatal: false, lastMessage: "受控结果",
    usage: null, cancelled: false, timedOut: false, stderr: "", elapsedMs: 25, ...overrides };
}
export class ControlledWorkspace implements WorkspacePort {
  removed: string[] = [];
  collected: Array<{ run: Run; partial: boolean }> = [];
  failCollect = false;
  async ensureSession(id: string): Promise<WorkspacePaths> { return { workspace: `/qa/${id}/workspace`, stateDirectory: `/qa/${id}/cli` }; }
  async removeSession(id: string) { this.removed.push(id); }
  async pruneOrphanSessions(_ids: Set<string>) {}
  async upload() { return []; }
  async rollbackUploads() {}
  async scanWorkspace() { return []; }
  async collectArtifacts(run: Run, partial: boolean) {
    this.collected.push({ run, partial });
    if (this.failCollect) throw new Error("QA snapshot failure");
    return [];
  }
  async resolveFile() { return "/qa/nonexistent"; }
  async readContent() { return { content: "", truncated: false, mime: "text/plain", size: 0 }; }
}
export class ControlledAgent implements AgentAdapter {
  readonly provider = "codex" as const;
  readonly model = "qa-no-model";
  ready = true;
  configured() { return { ready: this.ready, missing: this.ready ? [] : ["AGENT_API_KEY"] }; }
  async checkRuntime() { return { ok: true, version: "qa-fixture", error: null }; }
  async prepareSessionConfig() {}
  buildInvocation(context: WorkspacePaths & { threadId: string | null; prompt: string }): Invocation {
    return { executable: "qa-fixture-only", args: context.threadId ? ["exec", "resume", context.threadId] : ["exec"],
      cwd: context.workspace, env: { CODEX_HOME: context.stateDirectory }, stdin: context.prompt };
  }
  normalizeEvent(raw: unknown): AgentEvent[] { return fixtureNormalize(raw); }
  redact(text: string) { return text; }
}
