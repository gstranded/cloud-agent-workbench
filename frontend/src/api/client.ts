import type {
  ApiError,
  ContentResponse,
  CreateRunRequest,
  FileInfo,
  Health,
  MessagesResponse,
  Run,
  RunEvent,
  Session,
} from "@cloud-agent/contracts";

export class ApiClientError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly stage?: string,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

async function parseResponse<T>(res: Response): Promise<T> {
  if (res.status === 204) {
    return undefined as unknown as T;
  }
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const errObj = (parsed as ApiError | null)?.error;
    throw new ApiClientError(
      errObj?.code ?? `HTTP_${res.status}`,
      errObj?.message ?? `请求失败（HTTP ${res.status}）`,
      res.status,
      errObj?.stage,
    );
  }
  return parsed as T;
}

export const apiClient = {
  async getHealth(): Promise<Health> {
    const res = await fetch("/api/health");
    return parseResponse<Health>(res);
  },

  async listSessions(): Promise<Session[]> {
    const res = await fetch("/api/sessions");
    const data = await parseResponse<{ sessions: Session[] }>(res);
    return data.sessions;
  },

  async createSession(title?: string): Promise<Session> {
    const res = await fetch("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(title ? { title } : {}),
    });
    return parseResponse<Session>(res);
  },

  async renameSession(sessionId: string, title: string): Promise<Session> {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    });
    return parseResponse<Session>(res);
  },

  async deleteSession(sessionId: string): Promise<void> {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    });
    await parseResponse<void>(res);
  },

  async getMessages(sessionId: string): Promise<MessagesResponse> {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/messages`);
    return parseResponse<MessagesResponse>(res);
  },

  async submitRun(
    sessionId: string,
    payload: CreateRunRequest,
  ): Promise<{ run: Run; deduplicated: boolean }> {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return parseResponse<{ run: Run; deduplicated: boolean }>(res);
  },

  async getRun(runId: string): Promise<Run> {
    const res = await fetch(`/api/runs/${encodeURIComponent(runId)}`);
    return parseResponse<Run>(res);
  },

  async cancelRun(runId: string): Promise<Run> {
    const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/cancel`, {
      method: "POST",
    });
    return parseResponse<Run>(res);
  },

  async uploadFiles(sessionId: string, files: File[]): Promise<FileInfo[]> {
    const form = new FormData();
    for (const file of files) {
      form.append("files", file, file.name);
    }
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/uploads`, {
      method: "POST",
      body: form,
    });
    const data = await parseResponse<{ files: FileInfo[] }>(res);
    return data.files;
  },

  async listFiles(sessionId: string): Promise<FileInfo[]> {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/files`);
    const data = await parseResponse<{ files: FileInfo[] }>(res);
    return data.files;
  },

  async readFileContent(fileId: string): Promise<ContentResponse> {
    const res = await fetch(`/api/files/${encodeURIComponent(fileId)}/content`);
    return parseResponse<ContentResponse>(res);
  },

  previewUrl(fileId: string): string {
    return `/api/files/${encodeURIComponent(fileId)}/preview`;
  },

  downloadUrl(fileId: string): string {
    return `/api/files/${encodeURIComponent(fileId)}/download`;
  },

  subscribeRunEvents(
    runId: string,
    afterSeq: number,
    handlers: {
      onEvent: (event: RunEvent) => void;
      onDone: (info: { runId: string; status: string }) => void;
      onError: () => void;
    },
  ): () => void {
    const url = `/api/runs/${encodeURIComponent(runId)}/events?after=${Math.max(0, afterSeq)}`;
    const es = new EventSource(url);

    const eventTypes = [
      "run.queued",
      "run.started",
      "run.finished",
      "run.cancel_requested",
      "thread.bound",
      "message.completed",
      "tool.started",
      "tool.completed",
      "workspace.changed",
      "turn.completed",
      "run.error",
      "diagnostic.warning",
      "diagnostic.unknown",
      "artifacts.collected",
    ];

    const onTypedEvent = (e: MessageEvent) => {
      try {
        const parsed = JSON.parse(e.data) as RunEvent;
        handlers.onEvent(parsed);
      } catch {
        // Ignore malformed frame
      }
    };

    for (const type of eventTypes) {
      es.addEventListener(type, onTypedEvent as EventListener);
    }

    es.addEventListener("done", ((e: MessageEvent) => {
      try {
        const info = JSON.parse(e.data) as { runId: string; status: string };
        handlers.onDone(info);
      } catch {
        handlers.onDone({ runId, status: "finished" });
      }
      es.close();
    }) as EventListener);

    es.onerror = () => {
      es.close();
      handlers.onError();
    };

    return () => {
      es.close();
    };
  },
};
