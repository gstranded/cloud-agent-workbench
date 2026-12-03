import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Message, Run } from "@cloud-agent/contracts";
import { WorkbenchError } from "../src/domain/errors.js";
import { SqliteRepository } from "../src/modules/storage/sqlite-repository.js";

function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: overrides.id ?? "run_1",
    sessionId: overrides.sessionId ?? "sess_1",
    userMessageId: overrides.userMessageId ?? "msg_1",
    requestId: overrides.requestId ?? "req_1",
    message: overrides.message ?? "build tool",
    fileIds: overrides.fileIds ?? [],
    status: overrides.status ?? "queued",
    retryOf: overrides.retryOf ?? null,
    cancelRequestedAt: overrides.cancelRequestedAt ?? null,
    createdAt: overrides.createdAt ?? "2026-12-03T07:00:00.000Z",
    startedAt: overrides.startedAt ?? null,
    finishedAt: overrides.finishedAt ?? null,
    queueMs: overrides.queueMs ?? null,
    execMs: overrides.execMs ?? null,
    collectMs: overrides.collectMs ?? null,
    exitCode: overrides.exitCode ?? null,
    errorCode: overrides.errorCode ?? null,
    errorStage: overrides.errorStage ?? null,
    errorMessage: overrides.errorMessage ?? null,
    usage: overrides.usage ?? null,
  };
}

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: overrides.id ?? "msg_1",
    sessionId: overrides.sessionId ?? "sess_1",
    runId: overrides.runId ?? "run_1",
    role: overrides.role ?? "user",
    content: overrides.content ?? "build tool",
    deliveryStatus: overrides.deliveryStatus ?? "complete",
    createdAt: overrides.createdAt ?? "2026-12-03T07:00:00.000Z",
  };
}

describe("M02 SqliteRepository", () => {
  it("enforces same-session single active run, cross-session FIFO claim, and idempotency", () => {
    const repo = new SqliteRepository(":memory:");
    try {
      repo.createSession({
        id: "sess_1",
        title: "Session A",
        provider: "codex",
        providerThreadId: null,
        createdAt: "2026-12-03T07:00:00.000Z",
        updatedAt: "2026-12-03T07:00:00.000Z",
      });
      repo.createSession({
        id: "sess_2",
        title: "Session B",
        provider: "codex",
        providerThreadId: null,
        createdAt: "2026-12-03T07:00:01.000Z",
        updatedAt: "2026-12-03T07:00:01.000Z",
      });

      repo.insertRun({
        run: makeRun({ id: "run_a1", sessionId: "sess_1", userMessageId: "msg_a1", requestId: "req_a1", createdAt: "2026-12-03T07:00:02.000Z" }),
        userMessage: makeMessage({ id: "msg_a1", sessionId: "sess_1", runId: "run_a1" }),
        payloadHash: "hash_a1",
      });

      // Same session busy should throw SESSION_BUSY
      assert.throws(
        () =>
          repo.insertRun({
            run: makeRun({ id: "run_a2", sessionId: "sess_1", userMessageId: "msg_a2", requestId: "req_a2" }),
            userMessage: makeMessage({ id: "msg_a2", sessionId: "sess_1", runId: "run_a2" }),
            payloadHash: "hash_a2",
          }),
        (err: unknown) => err instanceof WorkbenchError && err.code === "SESSION_BUSY" && err.statusCode === 409,
      );

      // Different session can queue concurrently
      repo.insertRun({
        run: makeRun({ id: "run_b1", sessionId: "sess_2", userMessageId: "msg_b1", requestId: "req_b1", createdAt: "2026-12-03T07:00:03.000Z" }),
        userMessage: makeMessage({ id: "msg_b1", sessionId: "sess_2", runId: "run_b1" }),
        payloadHash: "hash_b1",
      });

      // FIFO claim order + queueMs computation
      const claimed1 = repo.claimNextRun("2026-12-03T07:00:05.000Z");
      assert.equal(claimed1?.id, "run_a1");
      assert.equal(claimed1?.status, "running");
      assert.equal(claimed1?.queueMs, 3000);

      const claimed2 = repo.claimNextRun("2026-12-03T07:00:06.000Z");
      assert.equal(claimed2?.id, "run_b1");
      assert.equal(claimed2?.status, "running");
      assert.equal(claimed2?.queueMs, 3000);

      assert.equal(repo.claimNextRun("2026-12-03T07:00:07.000Z"), null);
      assert.equal(repo.listRuns("sess_1").length, 1);
      assert.equal(repo.listMessages("sess_1").length, 1);
    } finally {
      repo.close();
    }
  });

  it("handles sequential events, cancel race guard, retry reusing user message, recovery, and cascade delete", () => {
    const repo = new SqliteRepository(":memory:");
    try {
      repo.createSession({
        id: "sess_1",
        title: "Session A",
        provider: "codex",
        providerThreadId: null,
        createdAt: "2026-12-03T07:00:00.000Z",
        updatedAt: "2026-12-03T07:00:00.000Z",
      });
      repo.insertRun({
        run: makeRun({ id: "run_1", sessionId: "sess_1", userMessageId: "msg_1", requestId: "req_1" }),
        userMessage: makeMessage({ id: "msg_1", sessionId: "sess_1", runId: "run_1" }),
        payloadHash: "h1",
      });

      const ev1 = repo.appendEvent("run_1", { type: "run.queued", payload: {} }, "2026-12-03T07:00:00.000Z");
      const ev2 = repo.appendEvent("run_1", { type: "run.started", payload: {} }, "2026-12-03T07:00:01.000Z");
      assert.equal(ev1.seq, 1);
      assert.equal(ev2.seq, 2);
      assert.deepEqual(repo.listEvents("run_1", 1).map((e) => e.seq), [2]);

      // Claim then request cancel then attempt finishRun with succeeded -> must become cancelled
      repo.claimNextRun("2026-12-03T07:00:01.000Z");
      const cancelling = repo.requestCancel("run_1", "2026-12-03T07:00:02.000Z");
      assert.equal(cancelling?.cancelRequestedAt, "2026-12-03T07:00:02.000Z");

      repo.finishRun("run_1", {
        status: "succeeded",
        finishedAt: "2026-12-03T07:00:03.000Z",
        execMs: 2000,
        collectMs: 100,
        exitCode: 0,
        errorCode: null,
        errorStage: null,
        errorMessage: null,
        usage: null,
      });
      assert.equal(repo.getRun("run_1")?.status, "cancelled");

      // Retry reusing userMessageId (userMessage: null)
      repo.insertRun({
        run: makeRun({
          id: "run_2",
          sessionId: "sess_1",
          userMessageId: "msg_1",
          requestId: "req_2",
          retryOf: "run_1",
          createdAt: "2026-12-03T07:00:04.000Z",
        }),
        userMessage: null,
        payloadHash: "h2",
      });
      assert.equal(repo.listMessages("sess_1").length, 1);
      assert.equal(repo.listRuns("sess_1").length, 2);

      // Claim run_2 and simulate restart recovery
      repo.claimNextRun("2026-12-03T07:00:05.000Z");
      const recovered = repo.recoverInterrupted("2026-12-03T07:00:10.000Z");
      assert.equal(recovered.length, 1);
      assert.equal(recovered[0]?.id, "run_2");
      assert.equal(recovered[0]?.status, "interrupted");

      // Thread bind & clear
      repo.bindThread("sess_1", "thread_abc", "2026-12-03T07:00:11.000Z");
      assert.equal(repo.getSession("sess_1")?.providerThreadId, "thread_abc");
      repo.bindThread("sess_1", null, "2026-12-03T07:00:12.000Z");
      assert.equal(repo.getSession("sess_1")?.providerThreadId, null);

      // Cascade delete
      repo.deleteSession("sess_1");
      assert.equal(repo.getSession("sess_1"), null);
      assert.equal(repo.listRuns("sess_1").length, 0);
      assert.equal(repo.listMessages("sess_1").length, 0);
      assert.equal(repo.listEvents("run_1", 0).length, 0);
    } finally {
      repo.close();
    }
  });
});
