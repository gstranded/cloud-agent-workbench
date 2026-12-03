import type {
  AgentAdapter, Repository, RunnerPort, WorkspacePort, WorkbenchOptions,
} from "../../backend/src/domain/ports.js";
import type {
  CreateRunRequest, Run, Session, AgentEvent, MessagesResponse,
} from "../../contracts/src/index.js";

/** 仅供测试装配：实际业务构造器变化只需要修改 qa/implementation.ts。 */
export interface QaApplication {
  createSession(title: string): Promise<Session>;
  submit(sessionId: string, request: CreateRunRequest): Promise<Run>;
  cancel(runId: string): Promise<Run>;
  deleteSession(sessionId: string): Promise<void>;
  getRun(id: string): Promise<Run | null>;
  getMessages(sessionId: string): Promise<MessagesResponse>;
  start(): Promise<void>;
  close(): Promise<void>;
}
export interface QaImplementation {
  createRepository?: (dbPath: string) => Repository;
  createWorkspace?: (dataDir: string) => WorkspacePort;
  createAgent?: (options: {
    baseUrl: string; model: string; apiKey: string | undefined; executable: string;
  }) => AgentAdapter;
  createRunner?: (options: {
    timeoutMs: number; idleTimeoutMs: number; killGraceMs: number;
  }) => RunnerPort;
  createApplication?: (options: WorkbenchOptions) => QaApplication;
}
export type Capability = keyof QaImplementation;
export type Normalize = (raw: unknown) => AgentEvent[];
