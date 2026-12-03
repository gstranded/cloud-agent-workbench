import { createHash } from "node:crypto";
import type { Run, Message, FileInfo } from "../../contracts/src/index.js";
import type { RunFinish, SessionRecord, Repository } from "../../backend/src/domain/ports.js";

export const T0 = "2026-12-03T07:00:00.000Z";
export const T1 = "2026-12-03T07:00:01.000Z";
export const T2 = "2026-12-03T07:00:02.000Z";
export const sha256 = (data: string | Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");
export function session(id = "s1", overrides: Partial<SessionRecord> = {}): SessionRecord {
  return { id, title: "测试会话", provider: "codex", providerThreadId: null,
    createdAt: T0, updatedAt: T0, ...overrides };
}
export function run(id = "r1", sessionId = "s1", overrides: Partial<Run> = {}): Run {
  return { id, sessionId, userMessageId: `m_${id}`, requestId: `q_${id}`,
    message: "创建文件并核对内容", fileIds: [], status: "queued", retryOf: null,
    cancelRequestedAt: null, createdAt: T0, startedAt: null, finishedAt: null,
    queueMs: null, execMs: null, collectMs: null, exitCode: null,
    errorCode: null, errorStage: null, errorMessage: null, usage: null, ...overrides };
}
export function message(r: Run): Message {
  return { id: r.userMessageId, sessionId: r.sessionId, runId: r.id, role: "user",
    content: r.message, deliveryStatus: "complete", createdAt: r.createdAt };
}
export function insert(repo: Repository, r = run()): Run {
  repo.insertRun({ run: r, userMessage: message(r), payloadHash: sha256(r.message) });
  return r;
}
export function finish(overrides: Partial<RunFinish> = {}): RunFinish {
  return { status: "succeeded", finishedAt: T2, execMs: 1000, collectMs: 50,
    exitCode: 0, errorCode: null, errorStage: null, errorMessage: null, usage: null, ...overrides };
}
export function file(id = "f1", overrides: Partial<FileInfo> = {}): FileInfo {
  return { id, sessionId: "s1", runId: null, kind: "input", relativePath: `workspace/inputs/${id}.txt`,
    displayName: `${id}.txt`, mime: "text/plain", size: 3, sha256: sha256("abc"),
    completeness: "complete", createdAt: T0, ...overrides };
}
