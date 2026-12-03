import type {
  AgentEvent,
  ContentResponse,
  CreateRunRequest,
  FileInfo,
  Health,
  JsonObject,
  Message,
  MessagesResponse,
  Run,
  RunEvent,
  Session,
} from "@cloud-agent/contracts";
import { API_VERSION, isTerminalRun } from "@cloud-agent/contracts";
import { WorkbenchError } from "../domain/errors.js";
import type {
  AgentRuntime,
  Repository,
  RunFinish,
  Upload,
  WorkbenchOptions,
} from "../domain/ports.js";

function deriveTitle(message: string): string {
  const singleLine = message.replace(/\s+/g, " ").trim();
  if (!singleLine) return "新会话";
  return singleLine.length > 36 ? `${singleLine.slice(0, 36)}…` : singleLine;
}

function buildControlledPrompt(
  message: string,
  attachedPaths: string[],
  isFirstTurn: boolean,
  resetThread: boolean,
): string {
  const sections: string[] = [];
  if (isFirstTurn) {
    sections.push(
      "[工作区约定] 请仅在当前工作目录内操作：用户上传材料位于 inputs/（只读）；代码项目与离线小工具请保存到 code/（附 code/README.md）；分析报告与导出 CSV 请保存到 outputs/。完成后说明成果文件路径与验证结果。",
    );
  }
  if (resetThread) {
    sections.push(
      "[上下文提示] 此会话已开启全新 CLI 上下文，但原有工作区文件（inputs/、code/、outputs/）均已完整保留，请先检查现有文件再继续推进任务。",
    );
  }
  if (attachedPaths.length > 0) {
    sections.push(`[本轮附加材料] ${attachedPaths.join(", ")}`);
  }
  sections.push(message.trim());
  return sections.join("\n\n");
}

export class WorkbenchService {
  private readonly repo: Repository;
  private readonly workspace: WorkbenchOptions["workspace"];
  private readonly agent: WorkbenchOptions["agent"];
  private readonly runner: WorkbenchOptions["runner"];
  private readonly primitives: WorkbenchOptions["primitives"];
  private readonly maxConcurrentRuns: number;

  private readonly activeControllers = new Map<string, AbortController>();
  private readonly activePromises = new Map<string, Promise<void>>();
  private readonly runListeners = new Map<string, Set<() => void>>();
  private shuttingDown = false;

  private cachedRuntime: { checkedAt: number; value: AgentRuntime } | null = null;

  constructor(options: WorkbenchOptions) {
    this.repo = options.repository;
    this.workspace = options.workspace;
    this.agent = options.agent;
    this.runner = options.runner;
    this.primitives = options.primitives;
    this.maxConcurrentRuns = Math.max(1, Math.min(4, Math.floor(options.maxConcurrentRuns || 2)));
  }

  async initialize(): Promise<void> {
    const now = this.primitives.now();
    const recovered = this.repo.recoverInterrupted(now);
    for (const run of recovered) {
      this.appendAndNotify(run.id, {
        type: "run.finished",
        payload: { status: "interrupted", reason: "server_restarted" },
      });
      try {
        const partials = await this.workspace.collectArtifacts(run, true);
        if (partials.length > 0) {
          this.repo.saveFiles(partials);
        }
      } catch {
        // Best-effort partial collection on restart recovery
      }
    }

    const activeSessionIds = new Set(this.repo.listSessions().map((s) => s.id));
    await this.workspace.pruneOrphanSessions(activeSessionIds).catch(() => undefined);

    this.pumpQueue();
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const controller of this.activeControllers.values()) {
      controller.abort();
    }
    const pending = Array.from(this.activePromises.values());
    if (pending.length > 0) {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise((resolve) => setTimeout(resolve, 4500)),
      ]);
    }
    this.repo.recoverInterrupted(this.primitives.now());
  }

  subscribeRun(runId: string, listener: () => void): () => void {
    let set = this.runListeners.get(runId);
    if (!set) {
      set = new Set();
      this.runListeners.set(runId, set);
    }
    set.add(listener);
    return () => {
      const current = this.runListeners.get(runId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.runListeners.delete(runId);
      }
    };
  }

  private notifyRun(runId: string): void {
    const set = this.runListeners.get(runId);
    if (!set) return;
    for (const fn of set) {
      try {
        fn();
      } catch {
        // Ignore subscriber callback errors
      }
    }
  }

  private appendAndNotify(runId: string, event: AgentEvent): RunEvent {
    const stored = this.repo.appendEvent(runId, event, this.primitives.now());
    this.notifyRun(runId);
    return stored;
  }

  async getHealth(): Promise<Health> {
    const cfg = this.agent.configured();
    const nowMs = Date.now();
    let runtime: AgentRuntime;
    if (this.cachedRuntime && nowMs - this.cachedRuntime.checkedAt < 30_000) {
      runtime = this.cachedRuntime.value;
    } else {
      runtime = await this.agent.checkRuntime();
      this.cachedRuntime = { checkedAt: nowMs, value: runtime };
    }
    return {
      apiVersion: API_VERSION,
      status: cfg.ready && runtime.ok ? "ok" : "degraded",
      configured: cfg.ready,
      missingConfig: cfg.missing,
      model: this.agent.model,
      agent: {
        provider: this.agent.provider,
        ok: runtime.ok,
        version: runtime.version,
        error: runtime.error,
      },
      activeRuns: this.activeControllers.size,
      maxConcurrentRuns: this.maxConcurrentRuns,
    };
  }

  async createSession(rawTitle?: string): Promise<Session> {
    const now = this.primitives.now();
    const id = `sess_${this.primitives.id()}`;
    const title = rawTitle?.trim() ? rawTitle.trim().slice(0, 120) : "新会话";
    await this.workspace.ensureSession(id);
    this.repo.createSession({
      id,
      title,
      provider: this.agent.provider,
      providerThreadId: null,
      createdAt: now,
      updatedAt: now,
    });
    return this.getSession(id);
  }

  listSessions(): Session[] {
    return this.repo.listSessions();
  }

  getSession(sessionId: string): Session {
    const session = this.repo.getSession(sessionId);
    if (!session) {
      throw new WorkbenchError("SESSION_NOT_FOUND", "会话不存在。", 404, "application");
    }
    return session;
  }

  renameSession(sessionId: string, rawTitle: string): Session {
    this.getSession(sessionId);
    const title = rawTitle.trim();
    if (!title) {
      throw new WorkbenchError("INVALID_TITLE", "会话标题不能为空。", 400, "application");
    }
    this.repo.renameSession(sessionId, title.slice(0, 120), this.primitives.now());
    return this.getSession(sessionId);
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.getSession(sessionId);
    if (this.repo.findActiveRun(sessionId)) {
      throw new WorkbenchError(
        "SESSION_BUSY",
        "会话正在排队或执行中，请先停止任务后再删除。",
        409,
        "application",
      );
    }
    this.repo.deleteSession(sessionId);
    await this.workspace.removeSession(sessionId).catch(() => undefined);
  }

  getMessages(sessionId: string): MessagesResponse {
    this.getSession(sessionId);
    return {
      messages: this.repo.listMessages(sessionId),
      runs: this.repo.listRuns(sessionId),
    };
  }

  async uploadFiles(sessionId: string, uploads: Upload[]): Promise<FileInfo[]> {
    this.getSession(sessionId);
    if (this.repo.findActiveRun(sessionId)) {
      throw new WorkbenchError(
        "SESSION_BUSY",
        "会话正在排队或执行中，暂不允许新增上传，请等待完成或先停止任务。",
        409,
        "application",
      );
    }
    const existingInputs = this.repo
      .listFiles(sessionId)
      .filter((f) => f.kind === "input");
    const existingBytes = existingInputs.reduce((sum, f) => sum + f.size, 0);

    const saved = await this.workspace.upload(sessionId, uploads, existingBytes);
    try {
      this.repo.saveFiles(saved);
    } catch (error) {
      await this.workspace.rollbackUploads(saved);
      throw error;
    }

    try {
      const scanned = await this.workspace.scanWorkspace(sessionId);
      this.repo.replaceWorkspaceFiles(sessionId, scanned);
    } catch {
      // Non-fatal workspace rescan failure
    }
    return saved;
  }

  async listFiles(sessionId: string): Promise<FileInfo[]> {
    this.getSession(sessionId);
    try {
      const scanned = await this.workspace.scanWorkspace(sessionId);
      this.repo.replaceWorkspaceFiles(sessionId, scanned);
    } catch {
      // Return last known metadata if scan fails transiently
    }
    return this.repo.listFiles(sessionId);
  }

  getFileOrThrow(fileId: string): FileInfo {
    const file = this.repo.getFile(fileId);
    if (!file) {
      throw new WorkbenchError("FILE_NOT_FOUND", "文件不存在。", 404, "application");
    }
    return file;
  }

  async readFileContent(fileId: string): Promise<ContentResponse> {
    const file = this.getFileOrThrow(fileId);
    return await this.workspace.readContent(file);
  }

  async resolveFileForDownload(fileId: string): Promise<{ file: FileInfo; absPath: string }> {
    const file = this.getFileOrThrow(fileId);
    const absPath = await this.workspace.resolveFile(file);
    return { file, absPath };
  }

  async resolveFileForPreview(fileId: string): Promise<{ file: FileInfo; absPath: string }> {
    const file = this.getFileOrThrow(fileId);
    const isHtml =
      file.mime.startsWith("text/html") ||
      file.relativePath.toLowerCase().endsWith(".html") ||
      file.relativePath.toLowerCase().endsWith(".htm");
    if (!isHtml || file.kind === "input") {
      throw new WorkbenchError(
        "PREVIEW_UNSUPPORTED",
        "仅支持在线沙箱预览生成的单文件 HTML 成果。",
        415,
        "application",
      );
    }
    const absPath = await this.workspace.resolveFile(file);
    return { file, absPath };
  }

  submitRun(sessionId: string, req: CreateRunRequest): { run: Run; deduplicated: boolean } {
    const cfg = this.agent.configured();
    if (!cfg.ready) {
      throw new WorkbenchError(
        "CONFIG_MISSING",
        `服务端尚未配置必需的模型参数：${cfg.missing.join(", ")}`,
        503,
        "config",
      );
    }

    const session = this.getSession(sessionId);
    const requestId = typeof req.requestId === "string" ? req.requestId.trim() : "";
    const messageText = typeof req.message === "string" ? req.message.trim() : "";
    if (!requestId) {
      throw new WorkbenchError("INVALID_REQUEST", "缺少 requestId。", 400, "application");
    }
    if (!messageText) {
      throw new WorkbenchError("INVALID_REQUEST", "请输入任务说明后再发送。", 400, "application");
    }

    if (req.fileIds !== undefined) {
      if (!Array.isArray(req.fileIds) || req.fileIds.some((id) => typeof id !== "string" || !id.trim())) {
        throw new WorkbenchError("INVALID_REQUEST", "fileIds 必须是非空字符串数组。", 400, "application");
      }
    }
    if (req.resetThread !== undefined && typeof req.resetThread !== "boolean") {
      throw new WorkbenchError("INVALID_REQUEST", "resetThread 必须是布尔值。", 400, "application");
    }
    if (req.retryOf !== undefined && req.retryOf !== null && (typeof req.retryOf !== "string" || !req.retryOf.trim())) {
      throw new WorkbenchError("INVALID_REQUEST", "retryOf 必须是非空字符串。", 400, "application");
    }

    const fileIds = req.fileIds ?? [];
    for (const fid of fileIds) {
      const f = this.repo.getFile(fid);
      if (!f || f.sessionId !== sessionId) {
        throw new WorkbenchError("INVALID_FILE_REF", `附件 ${fid} 不属于当前会话。`, 400, "application");
      }
    }

    const retryOf = req.retryOf?.trim() || null;
    const resetThread = Boolean(req.resetThread);
    const payloadHash = this.primitives.hash(
      JSON.stringify({ message: messageText, fileIds, retryOf, resetThread }),
    );

    const existing = this.repo.findRequest(sessionId, requestId);
    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        throw new WorkbenchError(
          "IDEMPOTENCY_CONFLICT",
          "相同的 requestId 携带了不同的请求内容。",
          409,
          "application",
        );
      }
      return { run: existing.run, deduplicated: true };
    }

    if (this.repo.findActiveRun(sessionId)) {
      throw new WorkbenchError(
        "SESSION_BUSY",
        "当前会话已有排队或执行中的任务，请等待完成后再发送。",
        409,
        "application",
      );
    }

    const now = this.primitives.now();
    const runId = `run_${this.primitives.id()}`;
    let userMessage: Message | null = null;
    let userMessageId: string;

    if (retryOf) {
      const prevRun = this.repo.getRun(retryOf);
      if (!prevRun || prevRun.sessionId !== sessionId) {
        throw new WorkbenchError("INVALID_RETRY_TARGET", "指定的重试轮次不存在。", 400, "application");
      }
      userMessageId = prevRun.userMessageId;
    } else {
      userMessageId = `msg_${this.primitives.id()}`;
      userMessage = {
        id: userMessageId,
        sessionId,
        runId,
        role: "user",
        content: messageText,
        deliveryStatus: "complete",
        createdAt: now,
      };
    }

    if (resetThread) {
      this.repo.bindThread(sessionId, null, now);
    }

    const run: Run = {
      id: runId,
      sessionId,
      userMessageId,
      requestId,
      message: messageText,
      fileIds,
      status: "queued",
      retryOf,
      cancelRequestedAt: null,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      queueMs: null,
      execMs: null,
      collectMs: null,
      exitCode: null,
      errorCode: null,
      errorStage: null,
      errorMessage: null,
      usage: null,
    };

    this.repo.insertRun({ run, userMessage, payloadHash });

    if (session.title === "新会话" && session.turnCount === 0) {
      this.repo.renameSession(sessionId, deriveTitle(messageText), now);
    }

    this.appendAndNotify(runId, {
      type: "run.queued",
      payload: {
        retryOf,
        resetThread,
        activeRuns: this.activeControllers.size,
        maxConcurrentRuns: this.maxConcurrentRuns,
      },
    });

    this.pumpQueue();
    return { run: this.repo.getRun(runId) ?? run, deduplicated: false };
  }

  getRun(runId: string): Run {
    const run = this.repo.getRun(runId);
    if (!run) {
      throw new WorkbenchError("RUN_NOT_FOUND", "运行记录不存在。", 404, "application");
    }
    return run;
  }

  getEvents(runId: string, after: number, limit = 50): RunEvent[] {
    this.getRun(runId);
    return this.repo.listEvents(runId, after, limit);
  }

  cancelRun(runId: string): Run {
    const updated = this.repo.requestCancel(runId, this.primitives.now());
    if (!updated) {
      throw new WorkbenchError("RUN_NOT_FOUND", "运行记录不存在。", 404, "application");
    }
    if (updated.status === "cancelled" && !this.activeControllers.has(runId)) {
      this.appendAndNotify(runId, {
        type: "run.finished",
        payload: { status: "cancelled", reason: "cancelled_in_queue" },
      });
    } else if (updated.status === "running") {
      this.appendAndNotify(runId, {
        type: "run.cancel_requested",
        payload: { cancelRequestedAt: updated.cancelRequestedAt },
      });
      this.activeControllers.get(runId)?.abort();
    }
    return updated;
  }

  private pumpQueue(): void {
    if (this.shuttingDown) return;
    while (this.activeControllers.size < this.maxConcurrentRuns) {
      const next = this.repo.claimNextRun(this.primitives.now());
      if (!next) break;
      const controller = new AbortController();
      this.activeControllers.set(next.id, controller);
      const promise = this.executeRun(next, controller).finally(() => {
        this.activeControllers.delete(next.id);
        this.activePromises.delete(next.id);
        this.pumpQueue();
      });
      this.activePromises.set(next.id, promise);
    }
  }

  private async executeRun(run: Run, controller: AbortController): Promise<void> {
    const session = this.repo.getSession(run.sessionId);
    if (!session) return;

    this.appendAndNotify(run.id, {
      type: "run.started",
      payload: {
        queueMs: run.queueMs,
        resumingThread: Boolean(session.providerThreadId),
      },
    });

    let fatalErrorCode: string | null = null;
    let fatalErrorStage: string | null = null;
    let fatalErrorMessage: string | null = null;
    let boundThreadId: string | null = session.providerThreadId;

    try {
      const paths = await this.workspace.ensureSession(run.sessionId);
      await this.agent.prepareSessionConfig(paths.stateDirectory);

      const attachedPaths = run.fileIds
        .map((fid) => this.repo.getFile(fid)?.relativePath)
        .filter((p): p is string => Boolean(p));

      const isFirstTurn = !session.providerThreadId;
      const resetThreadFlag = Boolean(
        this.repo
          .listEvents(run.id, 0, 5)
          .find((e) => e.type === "run.queued")?.payload.resetThread,
      );

      const prompt = buildControlledPrompt(
        run.message,
        attachedPaths,
        isFirstTurn,
        resetThreadFlag,
      );

      const invocation = this.agent.buildInvocation({
        workspace: paths.workspace,
        stateDirectory: paths.stateDirectory,
        threadId: session.providerThreadId,
        prompt,
      });

      const execResult = await this.runner.execute({
        invocation,
        normalize: (raw) => this.agent.normalizeEvent(raw),
        redact: (text) => this.agent.redact(text),
        onEvent: (event) => {
          if (event.type === "thread.bound" && typeof event.payload.threadId === "string") {
            boundThreadId = event.payload.threadId;
            this.repo.bindThread(run.sessionId, boundThreadId, this.primitives.now());
          }
          if (event.type === "run.error") {
            if (typeof event.payload.code === "string") fatalErrorCode = event.payload.code;
            if (typeof event.payload.stage === "string") fatalErrorStage = event.payload.stage;
            if (typeof event.payload.message === "string") fatalErrorMessage = event.payload.message;
          }
          this.appendAndNotify(run.id, event);
        },
        signal: controller.signal,
      });

      const refreshed = this.repo.getRun(run.id);
      const cancelRequested = Boolean(refreshed?.cancelRequestedAt) || execResult.cancelled;

      let finalStatus: RunFinish["status"];
      let errorCode: string | null = null;
      let errorStage: string | null = null;
      let errorMessage: string | null = null;

      if (this.shuttingDown && !execResult.completed) {
        finalStatus = "interrupted";
        errorCode = "SERVER_SHUTDOWN";
        errorStage = "lifecycle";
        errorMessage = "服务端正在关闭，任务已中断，历史与工作区文件已保留。";
      } else if (cancelRequested) {
        finalStatus = "cancelled";
        errorCode = null;
        errorStage = null;
        errorMessage = null;
      } else if (
        execResult.exitCode === 0 &&
        execResult.completed &&
        !execResult.fatal &&
        !execResult.timedOut
      ) {
        finalStatus = "succeeded";
      } else {
        finalStatus = "failed";
        if (execResult.timedOut) {
          errorCode = "RUN_TIMEOUT";
          errorStage = "timeout";
          errorMessage = fatalErrorMessage ?? "任务执行超时并已终止。";
        } else if (fatalErrorCode) {
          errorCode = fatalErrorCode;
          errorStage = fatalErrorStage ?? "model_api";
          errorMessage = fatalErrorMessage ?? "Agent 执行返回错误。";
        } else if (execResult.exitCode === 0 && !execResult.completed) {
          errorCode = "CLI_PROTOCOL_ERROR";
          errorStage = "protocol";
          errorMessage = "CLI 进程已退出但未收到正常完成事件（turn.completed）。";
        } else {
          const stderrTrim = execResult.stderr.trim();
          const threadCorrupt =
            Boolean(session.providerThreadId) &&
            /session.*not found|thread.*not found|corrupt|rollout|cannot resume/i.test(stderrTrim);
          errorCode = threadCorrupt ? "THREAD_CORRUPTED" : "RUN_FAILED";
          errorStage = threadCorrupt ? "thread_resume" : "cli_exec";
          errorMessage =
            stderrTrim.slice(0, 600) ||
            `CLI 执行失败（退出码 ${execResult.exitCode ?? "unknown"}）。`;
        }
      }

      const collectStart = Date.now();
      let collectedFiles: FileInfo[] = [];
      try {
        collectedFiles = await this.workspace.collectArtifacts(run, finalStatus !== "succeeded");
        if (collectedFiles.length > 0) {
          this.repo.saveFiles(collectedFiles);
        }
        const scanned = await this.workspace.scanWorkspace(run.sessionId);
        this.repo.replaceWorkspaceFiles(run.sessionId, scanned);
      } catch (collectError) {
        const msg = this.agent.redact(
          collectError instanceof Error ? collectError.message : String(collectError),
        );
        this.appendAndNotify(run.id, {
          type: "diagnostic.warning",
          payload: { message: `成果收集阶段出现警告：${msg}` },
        });
      }
      const collectMs = Date.now() - collectStart;

      if (collectedFiles.length > 0) {
        this.appendAndNotify(run.id, {
          type: "artifacts.collected",
          payload: {
            count: collectedFiles.length,
            partial: finalStatus !== "succeeded",
            files: collectedFiles.map((f) => ({
              id: f.id,
              kind: f.kind,
              displayName: f.displayName,
              relativePath: f.relativePath,
            })) as unknown as JsonObject[],
          },
        });
      }

      if (execResult.lastMessage.trim()) {
        this.repo.saveAssistantMessage({
          id: `msg_${this.primitives.id()}`,
          sessionId: run.sessionId,
          runId: run.id,
          role: "assistant",
          content: execResult.lastMessage,
          deliveryStatus: finalStatus === "succeeded" ? "complete" : "partial",
          createdAt: this.primitives.now(),
        });
      }

      const finishedAt = this.primitives.now();
      this.repo.finishRun(run.id, {
        status: finalStatus,
        finishedAt,
        execMs: execResult.elapsedMs,
        collectMs,
        exitCode: execResult.exitCode,
        errorCode,
        errorStage,
        errorMessage,
        usage: execResult.usage,
      });

      this.appendAndNotify(run.id, {
        type: "run.finished",
        payload: {
          status: finalStatus,
          exitCode: execResult.exitCode,
          errorCode,
          errorStage,
          errorMessage,
          execMs: execResult.elapsedMs,
          collectMs,
          hasThread: Boolean(boundThreadId),
        },
      });
    } catch (error) {
      const msg = this.agent.redact(error instanceof Error ? error.message : String(error));
      const finishedAt = this.primitives.now();
      this.repo.finishRun(run.id, {
        status: "failed",
        finishedAt,
        execMs: 0,
        collectMs: 0,
        exitCode: null,
        errorCode: "RUN_FAILED",
        errorStage: "application",
        errorMessage: msg,
        usage: null,
      });
      this.appendAndNotify(run.id, {
        type: "run.finished",
        payload: { status: "failed", errorCode: "RUN_FAILED", errorMessage: msg },
      });
    }
  }

  isRunTerminal(runId: string): boolean {
    const run = this.repo.getRun(runId);
    return !run || isTerminalRun(run.status);
  }
}
