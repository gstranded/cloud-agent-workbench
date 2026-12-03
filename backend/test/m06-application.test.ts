import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { WorkbenchService } from "../src/application/workbench-service.js";
import { WorkbenchError } from "../src/domain/errors.js";
import type { AgentAdapter, ExecutionResult, RunnerPort } from "../src/domain/ports.js";
import { SqliteRepository } from "../src/modules/storage/sqlite-repository.js";
import { LocalWorkspace } from "../src/modules/workspace/local-workspace.js";

function createFakeAgent(ready = true): AgentAdapter {
  return {
    provider: "codex",
    model: ready ? "linext-5.3-luna" : null,
    configured: () => (ready ? { ready: true, missing: [] } : { ready: false, missing: ["AGENT_API_KEY"] }),
    checkRuntime: async () => ({ ok: true, version: "codex-cli 0.173.0", error: null }),
    prepareSessionConfig: async () => undefined,
    buildInvocation: ({ workspace, stateDirectory, threadId, prompt }) => ({
      executable: "fake-codex",
      args: threadId ? ["resume", threadId] : ["exec"],
      cwd: workspace,
      env: { CODEX_HOME: stateDirectory },
      stdin: prompt,
    }),
    normalizeEvent: () => [],
    redact: (v) => v,
  };
}

describe("M06 WorkbenchService", () => {
  it("supports maxConcurrentRuns=2 with FIFO queue for 3rd session, idempotency, retry reusing message, and resetThread", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "caw-m06-"));
    const repo = new SqliteRepository(path.join(tmpDir, "app.sqlite"));
    const ws = new LocalWorkspace(tmpDir);
    let seqId = 0;

    const resolvers: Array<{ cwd: string; resolve: (res: ExecutionResult) => void }> = [];
    const seenArgs: string[][] = [];
    const runner: RunnerPort = {
      execute: ({ invocation, onEvent }) => {
        seenArgs.push(invocation.args);
        onEvent({ type: "thread.bound", payload: { threadId: `thread_${seenArgs.length}` } });
        onEvent({ type: "message.completed", payload: { id: "m1", text: `Done #${seenArgs.length}` } });
        return new Promise((resolve) => {
          resolvers.push({ cwd: invocation.cwd, resolve });
        });
      },
    };

    const service = new WorkbenchService({
      repository: repo,
      workspace: ws,
      agent: createFakeAgent(true),
      runner,
      primitives: {
        id: () => `${++seqId}`,
        now: () => new Date(1_764_745_200_000 + seqId * 1000).toISOString(),
        hash: (v) => createHash("sha256").update(v).digest("hex"),
      },
      maxConcurrentRuns: 2,
    });

    try {
      await service.initialize();
      const s1 = await service.createSession();
      const s2 = await service.createSession();
      const s3 = await service.createSession();

      // Submit to 3 sessions: s1 & s2 start immediately, s3 stays queued
      const r1 = service.submitRun(s1.id, { requestId: "req1", message: "Task 1", fileIds: [] });
      const r2 = service.submitRun(s2.id, { requestId: "req2", message: "Task 2", fileIds: [] });
      const r3 = service.submitRun(s3.id, { requestId: "req3", message: "Task 3", fileIds: [] });

      // Idempotent re-submit returns same run
      const r1Dup = service.submitRun(s1.id, { requestId: "req1", message: "Task 1", fileIds: [] });
      assert.equal(r1Dup.deduplicated, true);
      assert.equal(r1Dup.run.id, r1.run.id);

      // Different payload with same requestId -> 409 IDEMPOTENCY_CONFLICT
      assert.throws(
        () => service.submitRun(s1.id, { requestId: "req1", message: "Different", fileIds: [] }),
        (err: unknown) => err instanceof WorkbenchError && err.code === "IDEMPOTENCY_CONFLICT",
      );

      // Same session busy -> 409 SESSION_BUSY
      assert.throws(
        () => service.submitRun(s1.id, { requestId: "req1_b", message: "Another", fileIds: [] }),
        (err: unknown) => err instanceof WorkbenchError && err.code === "SESSION_BUSY",
      );

      // Wait a tick for async executeRun setup
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(resolvers.length, 2);
      assert.equal(service.getRun(r3.run.id).status, "queued");

      // Cancel queued r3 directly
      const cancelled3 = service.cancelRun(r3.run.id);
      assert.equal(cancelled3.status, "cancelled");

      // Write an output artifact for s1 and fail r1 so we can test retry reusing userMessageId
      await writeFile(path.join(resolvers[0]!.cwd, "outputs/draft.md"), "# draft", "utf8");
      resolvers[0]!.resolve({
        exitCode: 1,
        completed: false,
        fatal: true,
        lastMessage: "partial text",
        usage: null,
        cancelled: false,
        timedOut: false,
        stderr: "network error",
        elapsedMs: 120,
      });
      resolvers[1]!.resolve({
        exitCode: 0,
        completed: true,
        fatal: false,
        lastMessage: "All done for s2",
        usage: { inputTokens: 50, cachedInputTokens: 10, outputTokens: 20, reasoningOutputTokens: null },
        cancelled: false,
        timedOut: false,
        stderr: "",
        elapsedMs: 140,
      });

      await new Promise((r) => setTimeout(r, 60));
      assert.equal(service.getRun(r1.run.id).status, "failed");
      assert.equal(service.getRun(r2.run.id).status, "succeeded");
      assert.equal(service.getSession(s1.id).providerThreadId, "thread_1");

      // Retry r1 with resetThread=true -> must reuse original userMessageId AND clear thread before invoking exec
      const retry = service.submitRun(s1.id, {
        requestId: "req1_retry",
        message: "Task 1",
        fileIds: [],
        retryOf: r1.run.id,
        resetThread: true,
      });
      assert.equal(retry.run.userMessageId, r1.run.userMessageId);
      assert.equal(retry.run.retryOf, r1.run.id);

      await new Promise((r) => setTimeout(r, 40));
      assert.deepEqual(seenArgs[2], ["exec"]);
      resolvers[2]!.resolve({
        exitCode: 0,
        completed: true,
        fatal: false,
        lastMessage: "Recovered!",
        usage: null,
        cancelled: false,
        timedOut: false,
        stderr: "",
        elapsedMs: 80,
      });
      await new Promise((r) => setTimeout(r, 50));

      const s1Msgs = service.getMessages(s1.id);
      assert.equal(s1Msgs.messages.filter((m) => m.role === "user").length, 1);
      assert.equal(s1Msgs.runs.length, 2);
      assert.equal(service.getRun(retry.run.id).status, "succeeded");
    } finally {
      await service.shutdown();
      repo.close();
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
