import type {
  AgentEvent, ContentResponse, CreateRunRequest, FileInfo, Message,
  Run, RunEvent, Session, Usage,
} from "@cloud-agent/contracts";

export interface SessionRecord {
  id: string;
  title: string;
  provider: "codex";
  providerThreadId: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface RunInsert {
  run: Run;
  userMessage: Message | null;
  payloadHash: string;
}
export interface RunFinish {
  status: "succeeded" | "failed" | "cancelled" | "interrupted";
  finishedAt: string;
  execMs: number;
  collectMs: number;
  exitCode: number | null;
  errorCode: string | null;
  errorStage: string | null;
  errorMessage: string | null;
  usage: Usage | null;
}
export interface Repository {
  createSession(session: SessionRecord): void;
  getSession(id: string): Session | null;
  listSessions(): Session[];
  renameSession(id: string, title: string, now: string): void;
  deleteSession(id: string): void;
  bindThread(sessionId: string, threadId: string | null, now: string): void;
  findRequest(sessionId: string, requestId: string): { run: Run; payloadHash: string } | null;
  findActiveRun(sessionId: string): Run | null;
  insertRun(input: RunInsert): void;
  getRun(id: string): Run | null;
  listRuns(sessionId: string): Run[];
  listMessages(sessionId: string): Message[];
  claimNextRun(now: string): Run | null;
  requestCancel(id: string, now: string): Run | null;
  finishRun(id: string, finish: RunFinish): void;
  saveAssistantMessage(message: Message): void;
  appendEvent(runId: string, event: AgentEvent, now: string): RunEvent;
  listEvents(runId: string, after: number, limit?: number): RunEvent[];
  saveFiles(files: FileInfo[]): void;
  listFiles(sessionId: string): FileInfo[];
  getFile(id: string): FileInfo | null;
  replaceWorkspaceFiles(sessionId: string, files: FileInfo[]): void;
  recoverInterrupted(now: string): Run[];
  close(): void;
}
export interface WorkspacePaths {
  workspace: string;
  stateDirectory: string;
}
export interface Upload {
  name: string;
  bytes: Uint8Array;
}
export interface WorkspacePort {
  ensureSession(sessionId: string): Promise<WorkspacePaths>;
  removeSession(sessionId: string): Promise<void>;
  pruneOrphanSessions(activeSessionIds: Set<string>): Promise<void>;
  upload(sessionId: string, uploads: Upload[], existingInputBytes: number): Promise<FileInfo[]>;
  rollbackUploads(files: FileInfo[]): Promise<void>;
  scanWorkspace(sessionId: string): Promise<FileInfo[]>;
  collectArtifacts(run: Run, partial: boolean): Promise<FileInfo[]>;
  resolveFile(file: FileInfo): Promise<string>;
  readContent(file: FileInfo): Promise<ContentResponse>;
}
export interface Invocation {
  executable: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin: string;
}
export interface AgentRuntime {
  ok: boolean;
  version: string | null;
  error: string | null;
}
export interface AgentAdapter {
  readonly provider: "codex";
  readonly model: string | null;
  configured(): { ready: boolean; missing: string[] };
  checkRuntime(): Promise<AgentRuntime>;
  prepareSessionConfig(stateDirectory: string): Promise<void>;
  buildInvocation(context: WorkspacePaths & { threadId: string | null; prompt: string }): Invocation;
  normalizeEvent(raw: unknown): AgentEvent[];
  redact(value: string): string;
}
export interface ExecutionResult {
  exitCode: number | null;
  completed: boolean;
  fatal: boolean;
  lastMessage: string;
  usage: Usage | null;
  cancelled: boolean;
  timedOut: boolean;
  stderr: string;
  elapsedMs: number;
}
export interface RunnerPort {
  execute(options: {
    invocation: Invocation;
    normalize: (raw: unknown) => AgentEvent[];
    redact: (text: string) => string;
    onEvent: (event: AgentEvent) => void;
    signal: AbortSignal;
  }): Promise<ExecutionResult>;
}
export interface RuntimePrimitives {
  id(): string;
  now(): string;
  hash(value: string): string;
}
export interface WorkbenchOptions {
  repository: Repository;
  workspace: WorkspacePort;
  agent: AgentAdapter;
  runner: RunnerPort;
  primitives: RuntimePrimitives;
  maxConcurrentRuns: number;
}
export type RunSubmission = CreateRunRequest;
