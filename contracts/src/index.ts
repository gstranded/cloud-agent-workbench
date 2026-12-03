export const API_VERSION = 1 as const;
export const RUN_STATUSES = [
  "queued", "running", "succeeded", "failed", "cancelled", "interrupted",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const isActiveRun = (status: RunStatus): boolean =>
  status === "queued" || status === "running";
export const isTerminalRun = (status: RunStatus): boolean => !isActiveRun(status);

export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
export interface JsonObject { [key: string]: JsonValue }
export interface Usage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number | null;
}
export interface Run {
  id: string;
  sessionId: string;
  userMessageId: string;
  requestId: string;
  message: string;
  fileIds: string[];
  status: RunStatus;
  retryOf: string | null;
  cancelRequestedAt: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  queueMs: number | null;
  execMs: number | null;
  collectMs: number | null;
  exitCode: number | null;
  errorCode: string | null;
  errorStage: string | null;
  errorMessage: string | null;
  usage: Usage | null;
}
export interface Session {
  id: string;
  title: string;
  provider: "codex";
  providerThreadId: string | null;
  createdAt: string;
  updatedAt: string;
  latestRun: Run | null;
  turnCount: number;
}
export interface Message {
  id: string;
  sessionId: string;
  runId: string;
  role: "user" | "assistant";
  content: string;
  deliveryStatus: "complete" | "partial";
  createdAt: string;
}
export type EventType =
  | "run.queued" | "run.started" | "run.finished" | "run.cancel_requested"
  | "thread.bound" | "message.completed" | "tool.started" | "tool.completed"
  | "workspace.changed" | "turn.completed" | "run.error"
  | "diagnostic.warning" | "diagnostic.unknown" | "artifacts.collected";
export interface AgentEvent {
  type: EventType;
  payload: JsonObject;
}
export interface RunEvent extends AgentEvent {
  runId: string;
  seq: number;
  createdAt: string;
}
export type FileKind =
  | "input" | "workspace" | "artifact_output" | "artifact_code" | "artifact_zip";
export interface FileInfo {
  id: string;
  sessionId: string;
  runId: string | null;
  kind: FileKind;
  relativePath: string;
  displayName: string;
  mime: string;
  size: number;
  sha256: string;
  completeness: "complete" | "partial";
  createdAt: string;
}
export interface CreateRunRequest {
  requestId: string;
  message: string;
  fileIds: string[];
  retryOf?: string;
  resetThread?: boolean;
}
export interface MessagesResponse { messages: Message[]; runs: Run[] }
export interface ContentResponse {
  content: string;
  truncated: boolean;
  mime: string;
  size: number;
}
export interface ApiError {
  error: { code: string; message: string; stage?: string };
}
export interface Health {
  apiVersion: typeof API_VERSION;
  status: "ok" | "degraded";
  configured: boolean;
  missingConfig: string[];
  model: string | null;
  agent: { provider: "codex"; ok: boolean; version: string | null; error: string | null };
  activeRuns: number;
  maxConcurrentRuns: number;
}
