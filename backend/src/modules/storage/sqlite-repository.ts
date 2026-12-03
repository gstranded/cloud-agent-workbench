import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  AgentEvent,
  EventType,
  FileInfo,
  FileKind,
  JsonObject,
  Message,
  Run,
  RunEvent,
  RunStatus,
  Session,
  Usage,
} from "@cloud-agent/contracts";
import { WorkbenchError } from "../../domain/errors.js";
import type { Repository, RunFinish, RunInsert, SessionRecord } from "../../domain/ports.js";

interface SessionRow {
  id: string;
  title: string;
  provider: string;
  provider_thread_id: string | null;
  created_at: string;
  updated_at: string;
  turn_count: number;
}

interface RunRow {
  id: string;
  session_id: string;
  user_message_id: string;
  request_id: string;
  payload_hash: string;
  message: string;
  file_ids_json: string;
  status: string;
  retry_of: string | null;
  cancel_requested_at: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  queue_ms: number | null;
  exec_ms: number | null;
  collect_ms: number | null;
  exit_code: number | null;
  error_code: string | null;
  error_stage: string | null;
  error_message: string | null;
  usage_json: string | null;
}

interface MessageRow {
  id: string;
  session_id: string;
  run_id: string;
  role: string;
  content: string;
  delivery_status: string;
  created_at: string;
}

interface EventRow {
  run_id: string;
  seq: number;
  type: string;
  payload_json: string;
  created_at: string;
}

interface FileRow {
  id: string;
  session_id: string;
  run_id: string | null;
  kind: string;
  relative_path: string;
  display_name: string;
  mime: string;
  size: number;
  sha256: string;
  completeness: string;
  created_at: string;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_thread_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  delivery_status TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at, id);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  user_message_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  message TEXT NOT NULL,
  file_ids_json TEXT NOT NULL,
  status TEXT NOT NULL,
  retry_of TEXT,
  cancel_requested_at TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  queue_ms INTEGER,
  exec_ms INTEGER,
  collect_ms INTEGER,
  exit_code INTEGER,
  error_code TEXT,
  error_stage TEXT,
  error_message TEXT,
  usage_json TEXT,
  UNIQUE(session_id, request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_session_active
  ON runs(session_id) WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS idx_runs_queue ON runs(status, created_at, id);
CREATE INDEX IF NOT EXISTS idx_runs_session ON runs(session_id, created_at, id);

CREATE TABLE IF NOT EXISTS run_events (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  run_id TEXT,
  kind TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  display_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  completeness TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_session ON files(session_id, kind, created_at);
`;

function mapRun(row: RunRow): Run {
  return {
    id: row.id,
    sessionId: row.session_id,
    userMessageId: row.user_message_id,
    requestId: row.request_id,
    message: row.message,
    fileIds: JSON.parse(row.file_ids_json) as string[],
    status: row.status as RunStatus,
    retryOf: row.retry_of,
    cancelRequestedAt: row.cancel_requested_at,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    queueMs: row.queue_ms,
    execMs: row.exec_ms,
    collectMs: row.collect_ms,
    exitCode: row.exit_code,
    errorCode: row.error_code,
    errorStage: row.error_stage,
    errorMessage: row.error_message,
    usage: row.usage_json ? (JSON.parse(row.usage_json) as Usage) : null,
  };
}

function mapMessage(row: MessageRow): Message {
  return {
    id: row.id,
    sessionId: row.session_id,
    runId: row.run_id,
    role: row.role as "user" | "assistant",
    content: row.content,
    deliveryStatus: row.delivery_status as "complete" | "partial",
    createdAt: row.created_at,
  };
}

function mapEvent(row: EventRow): RunEvent {
  return {
    runId: row.run_id,
    seq: row.seq,
    type: row.type as EventType,
    payload: JSON.parse(row.payload_json) as JsonObject,
    createdAt: row.created_at,
  };
}

function mapFile(row: FileRow): FileInfo {
  return {
    id: row.id,
    sessionId: row.session_id,
    runId: row.run_id,
    kind: row.kind as FileKind,
    relativePath: row.relative_path,
    displayName: row.display_name,
    mime: row.mime,
    size: row.size,
    sha256: row.sha256,
    completeness: row.completeness as "complete" | "partial",
    createdAt: row.created_at,
  };
}

export class SqliteRepository implements Repository {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA_SQL);
  }

  private inTransaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback failure when transaction is already closed.
      }
      throw error;
    }
  }

  private latestRunForSession(sessionId: string): Run | null {
    const row = this.db
      .prepare(
        `SELECT * FROM runs WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(sessionId) as RunRow | undefined;
    return row ? mapRun(row) : null;
  }

  private mapSession(row: SessionRow): Session {
    return {
      id: row.id,
      title: row.title,
      provider: row.provider as "codex",
      providerThreadId: row.provider_thread_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      latestRun: this.latestRunForSession(row.id),
      turnCount: row.turn_count,
    };
  }

  createSession(session: SessionRecord): void {
    this.db
      .prepare(
        `INSERT INTO sessions (id, title, provider, provider_thread_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        session.title,
        session.provider,
        session.providerThreadId,
        session.createdAt,
        session.updatedAt,
      );
  }

  getSession(id: string): Session | null {
    const row = this.db
      .prepare(
        `SELECT s.*,
          (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id AND m.role = 'user') AS turn_count
         FROM sessions s WHERE s.id = ?`,
      )
      .get(id) as SessionRow | undefined;
    return row ? this.mapSession(row) : null;
  }

  listSessions(): Session[] {
    const rows = this.db
      .prepare(
        `SELECT s.*,
          (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id AND m.role = 'user') AS turn_count
         FROM sessions s
         ORDER BY s.updated_at DESC, s.created_at DESC, s.rowid DESC`,
      )
      .all() as unknown as SessionRow[];
    return rows.map((row) => this.mapSession(row));
  }

  renameSession(id: string, title: string, now: string): void {
    this.db
      .prepare(`UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?`)
      .run(title, now, id);
  }

  deleteSession(id: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
  }

  bindThread(sessionId: string, threadId: string | null, now: string): void {
    this.db
      .prepare(`UPDATE sessions SET provider_thread_id = ?, updated_at = ? WHERE id = ?`)
      .run(threadId, now, sessionId);
  }

  findRequest(sessionId: string, requestId: string): { run: Run; payloadHash: string } | null {
    const row = this.db
      .prepare(`SELECT * FROM runs WHERE session_id = ? AND request_id = ?`)
      .get(sessionId, requestId) as RunRow | undefined;
    if (!row) return null;
    return { run: mapRun(row), payloadHash: row.payload_hash };
  }

  findActiveRun(sessionId: string): Run | null {
    const row = this.db
      .prepare(
        `SELECT * FROM runs WHERE session_id = ? AND status IN ('queued', 'running') LIMIT 1`,
      )
      .get(sessionId) as RunRow | undefined;
    return row ? mapRun(row) : null;
  }

  insertRun(input: RunInsert): void {
    this.inTransaction(() => {
      if (input.userMessage) {
        this.db
          .prepare(
            `INSERT INTO messages (id, session_id, run_id, role, content, delivery_status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            input.userMessage.id,
            input.userMessage.sessionId,
            input.userMessage.runId,
            input.userMessage.role,
            input.userMessage.content,
            input.userMessage.deliveryStatus,
            input.userMessage.createdAt,
          );
      }

      const r = input.run;
      try {
        this.db
          .prepare(
            `INSERT INTO runs (
               id, session_id, user_message_id, request_id, payload_hash,
               message, file_ids_json, status, retry_of, cancel_requested_at,
               created_at, started_at, finished_at, queue_ms, exec_ms, collect_ms,
               exit_code, error_code, error_stage, error_message, usage_json
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            r.id,
            r.sessionId,
            r.userMessageId,
            r.requestId,
            input.payloadHash,
            r.message,
            JSON.stringify(r.fileIds),
            r.status,
            r.retryOf,
            r.cancelRequestedAt,
            r.createdAt,
            r.startedAt,
            r.finishedAt,
            r.queueMs,
            r.execMs,
            r.collectMs,
            r.exitCode,
            r.errorCode,
            r.errorStage,
            r.errorMessage,
            r.usage ? JSON.stringify(r.usage) : null,
          );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("runs.session_id, runs.request_id")) {
          throw new WorkbenchError(
            "IDEMPOTENCY_CONFLICT",
            "重复的请求 ID 冲突。",
            409,
            "storage",
          );
        }
        if (message.includes("idx_runs_session_active") || message.includes("UNIQUE constraint failed: runs.session_id")) {
          throw new WorkbenchError(
            "SESSION_BUSY",
            "当前会话有正在排队或执行中的任务，请等待完成或先停止后再发送。",
            409,
            "storage",
          );
        }
        throw error;
      }

      this.db
        .prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`)
        .run(r.createdAt, r.sessionId);
    });
  }

  getRun(id: string): Run | null {
    const row = this.db
      .prepare(`SELECT * FROM runs WHERE id = ?`)
      .get(id) as RunRow | undefined;
    return row ? mapRun(row) : null;
  }

  listRuns(sessionId: string): Run[] {
    const rows = this.db
      .prepare(`SELECT * FROM runs WHERE session_id = ? ORDER BY created_at ASC, rowid ASC`)
      .all(sessionId) as unknown as RunRow[];
    return rows.map(mapRun);
  }

  listMessages(sessionId: string): Message[] {
    const rows = this.db
      .prepare(`SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC`)
      .all(sessionId) as unknown as MessageRow[];
    return rows.map(mapMessage);
  }

  claimNextRun(now: string): Run | null {
    return this.inTransaction(() => {
      const row = this.db
        .prepare(
          `SELECT * FROM runs WHERE status = 'queued' ORDER BY created_at ASC, id ASC LIMIT 1`,
        )
        .get() as RunRow | undefined;
      if (!row) return null;

      const createdMs = Date.parse(row.created_at);
      const nowMs = Date.parse(now);
      const queueMs = Number.isFinite(createdMs) && Number.isFinite(nowMs)
        ? Math.max(0, nowMs - createdMs)
        : 0;

      this.db
        .prepare(
          `UPDATE runs SET status = 'running', started_at = ?, queue_ms = ? WHERE id = ? AND status = 'queued'`,
        )
        .run(now, queueMs, row.id);
      this.db
        .prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`)
        .run(now, row.session_id);

      const updated = this.db
        .prepare(`SELECT * FROM runs WHERE id = ?`)
        .get(row.id) as unknown as RunRow;
      return mapRun(updated);
    });
  }

  requestCancel(id: string, now: string): Run | null {
    return this.inTransaction(() => {
      const row = this.db
        .prepare(`SELECT * FROM runs WHERE id = ?`)
        .get(id) as RunRow | undefined;
      if (!row) return null;

      if (row.status === "queued") {
        this.db
          .prepare(
            `UPDATE runs
             SET status = 'cancelled', cancel_requested_at = ?, finished_at = ?
             WHERE id = ?`,
          )
          .run(now, now, id);
        this.db
          .prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`)
          .run(now, row.session_id);
      } else if (row.status === "running" && !row.cancel_requested_at) {
        this.db
          .prepare(`UPDATE runs SET cancel_requested_at = ? WHERE id = ?`)
          .run(now, id);
      }

      const updated = this.db
        .prepare(`SELECT * FROM runs WHERE id = ?`)
        .get(id) as unknown as RunRow;
      return mapRun(updated);
    });
  }

  finishRun(id: string, finish: RunFinish): void {
    this.inTransaction(() => {
      const row = this.db
        .prepare(`SELECT session_id, cancel_requested_at FROM runs WHERE id = ?`)
        .get(id) as { session_id: string; cancel_requested_at: string | null } | undefined;
      if (!row) return;

      const finalStatus =
        row.cancel_requested_at !== null && finish.status === "succeeded"
          ? "cancelled"
          : finish.status;

      this.db
        .prepare(
          `UPDATE runs
           SET status = ?, finished_at = ?, exec_ms = ?, collect_ms = ?,
               exit_code = ?, error_code = ?, error_stage = ?, error_message = ?, usage_json = ?
           WHERE id = ?`,
        )
        .run(
          finalStatus,
          finish.finishedAt,
          finish.execMs,
          finish.collectMs,
          finish.exitCode,
          finish.errorCode,
          finish.errorStage,
          finish.errorMessage,
          finish.usage ? JSON.stringify(finish.usage) : null,
          id,
        );

      this.db
        .prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`)
        .run(finish.finishedAt, row.session_id);
    });
  }

  saveAssistantMessage(message: Message): void {
    this.inTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO messages (id, session_id, run_id, role, content, delivery_status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          message.id,
          message.sessionId,
          message.runId,
          message.role,
          message.content,
          message.deliveryStatus,
          message.createdAt,
        );
      this.db
        .prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`)
        .run(message.createdAt, message.sessionId);
    });
  }

  appendEvent(runId: string, event: AgentEvent, now: string): RunEvent {
    return this.inTransaction(() => {
      const seqRow = this.db
        .prepare(`SELECT COALESCE(MAX(seq), 0) AS max_seq FROM run_events WHERE run_id = ?`)
        .get(runId) as { max_seq: number };
      const nextSeq = seqRow.max_seq + 1;
      const payloadJson = JSON.stringify(event.payload);
      this.db
        .prepare(
          `INSERT INTO run_events (run_id, seq, type, payload_json, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(runId, nextSeq, event.type, payloadJson, now);
      return {
        runId,
        seq: nextSeq,
        type: event.type,
        payload: event.payload,
        createdAt: now,
      };
    });
  }

  listEvents(runId: string, after: number, limit = 50): RunEvent[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT * FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
      )
      .all(runId, after, safeLimit) as unknown as EventRow[];
    return rows.map(mapEvent);
  }

  saveFiles(files: FileInfo[]): void {
    if (files.length === 0) return;
    this.inTransaction(() => {
      const stmt = this.db.prepare(
        `INSERT OR REPLACE INTO files (
           id, session_id, run_id, kind, relative_path, display_name,
           mime, size, sha256, completeness, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const file of files) {
        stmt.run(
          file.id,
          file.sessionId,
          file.runId,
          file.kind,
          file.relativePath,
          file.displayName,
          file.mime,
          file.size,
          file.sha256,
          file.completeness,
          file.createdAt,
        );
      }
    });
  }

  listFiles(sessionId: string): FileInfo[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM files WHERE session_id = ? ORDER BY created_at DESC, relative_path ASC`,
      )
      .all(sessionId) as unknown as FileRow[];
    return rows.map(mapFile);
  }

  getFile(id: string): FileInfo | null {
    const row = this.db
      .prepare(`SELECT * FROM files WHERE id = ?`)
      .get(id) as FileRow | undefined;
    return row ? mapFile(row) : null;
  }

  replaceWorkspaceFiles(sessionId: string, files: FileInfo[]): void {
    this.inTransaction(() => {
      this.db
        .prepare(`DELETE FROM files WHERE session_id = ? AND kind = 'workspace'`)
        .run(sessionId);
      const stmt = this.db.prepare(
        `INSERT INTO files (
           id, session_id, run_id, kind, relative_path, display_name,
           mime, size, sha256, completeness, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const file of files) {
        stmt.run(
          file.id,
          file.sessionId,
          file.runId,
          "workspace",
          file.relativePath,
          file.displayName,
          file.mime,
          file.size,
          file.sha256,
          file.completeness,
          file.createdAt,
        );
      }
    });
  }

  recoverInterrupted(now: string): Run[] {
    return this.inTransaction(() => {
      const rows = this.db
        .prepare(`SELECT * FROM runs WHERE status = 'running' ORDER BY created_at ASC, id ASC`)
        .all() as unknown as RunRow[];
      if (rows.length === 0) return [];

      const updateRun = this.db.prepare(
        `UPDATE runs
         SET status = 'interrupted', finished_at = ?,
             error_code = 'SERVER_RESTARTED', error_stage = 'lifecycle',
             error_message = '服务重启导致运行中断，已保留历史消息与工作区文件。'
         WHERE id = ?`,
      );
      const updateSession = this.db.prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`);

      const recovered: Run[] = [];
      for (const row of rows) {
        updateRun.run(now, row.id);
        updateSession.run(now, row.session_id);
        const updated = this.db.prepare(`SELECT * FROM runs WHERE id = ?`).get(row.id) as unknown as RunRow;
        recovered.push(mapRun(updated));
      }
      return recovered;
    });
  }

  close(): void {
    this.db.close();
  }
}
