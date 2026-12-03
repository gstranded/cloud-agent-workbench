import React from "react";
import type {
  ContentResponse,
  FileInfo,
  Health,
  Message,
  Run,
  RunEvent,
  Session,
} from "@cloud-agent/contracts";
import { isActiveRun } from "@cloud-agent/contracts";
import { apiClient, ApiClientError } from "../api/client";

function generateRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

const STORAGE_SELECTED_KEY = "caw.selectedSessionId";

export function useWorkbenchController() {
  const [health, setHealth] = React.useState<Health | null>(null);
  const [sessions, setSessions] = React.useState<Session[]>([]);
  const [selectedSessionId, setSelectedSessionId] = React.useState<string | null>(() => {
    try {
      return localStorage.getItem(STORAGE_SELECTED_KEY);
    } catch {
      return null;
    }
  });

  const [messages, setMessages] = React.useState<Message[]>([]);
  const [runs, setRuns] = React.useState<Run[]>([]);
  const [files, setFiles] = React.useState<FileInfo[]>([]);
  const [eventsByRun, setEventsByRun] = React.useState<Record<string, RunEvent[]>>({});

  const [draftsBySession, setDraftsBySession] = React.useState<Record<string, string>>({});
  const [attachmentsBySession, setAttachmentsBySession] = React.useState<Record<string, string[]>>({});

  const [creating, setCreating] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [cancelling, setCancelling] = React.useState(false);
  const [filesLoading, setFilesLoading] = React.useState(false);
  const [reconnecting, setReconnecting] = React.useState(false);
  const [bannerError, setBannerError] = React.useState<string | null>(null);

  // Preview state
  const [previewFile, setPreviewFile] = React.useState<FileInfo | null>(null);
  const [previewContent, setPreviewContent] = React.useState<ContentResponse | null>(null);
  const [previewLoading, setPreviewLoading] = React.useState(false);
  const [previewError, setPreviewError] = React.useState<string | null>(null);

  const loadEpochRef = React.useRef(0);
  const selectedIdRef = React.useRef<string | null>(selectedSessionId);
  selectedIdRef.current = selectedSessionId;

  const eventsRef = React.useRef<Record<string, RunEvent[]>>(eventsByRun);
  eventsRef.current = eventsByRun;

  const reportError = React.useCallback((err: unknown) => {
    if (err instanceof ApiClientError) {
      setBannerError(err.message);
    } else if (err instanceof Error) {
      setBannerError(err.message);
    } else {
      setBannerError("操作失败，请稍后重试。");
    }
  }, []);

  const refreshHealthAndSessions = React.useCallback(async () => {
    try {
      const [h, list] = await Promise.all([apiClient.getHealth(), apiClient.listSessions()]);
      setHealth(h);
      setSessions(list);
      setSelectedSessionId((current) => {
        if (current && list.some((s) => s.id === current)) return current;
        const first = list[0]?.id ?? null;
        try {
          if (first) localStorage.setItem(STORAGE_SELECTED_KEY, first);
          else localStorage.removeItem(STORAGE_SELECTED_KEY);
        } catch {
          // Ignore storage errors
        }
        return first;
      });
    } catch (err) {
      reportError(err);
    }
  }, [reportError]);

  const appendEventsDedup = React.useCallback((runId: string, incoming: RunEvent[]) => {
    if (incoming.length === 0) return;
    setEventsByRun((prev) => {
      const existing = prev[runId] ?? [];
      const seen = new Set(existing.map((e) => e.seq));
      let changed = false;
      const merged = [...existing];
      for (const ev of incoming) {
        if (!seen.has(ev.seq)) {
          seen.add(ev.seq);
          merged.push(ev);
          changed = true;
        }
      }
      if (!changed) return prev;
      merged.sort((a, b) => a.seq - b.seq);
      return { ...prev, [runId]: merged };
    });
  }, []);

  const loadSessionDetail = React.useCallback(
    async (sessionId: string) => {
      const epoch = ++loadEpochRef.current;
      setFilesLoading(true);
      try {
        const [msgRes, fileList] = await Promise.all([
          apiClient.getMessages(sessionId),
          apiClient.listFiles(sessionId),
        ]);
        if (epoch !== loadEpochRef.current || selectedIdRef.current !== sessionId) return;
        setMessages(msgRes.messages);
        setRuns(msgRes.runs);
        setFiles(fileList);

        // Replay persisted events for completed/historical runs if not yet loaded
        for (const r of msgRes.runs) {
          if (!isActiveRun(r.status) && !(eventsRef.current[r.id]?.length)) {
            const unsub = apiClient.subscribeRunEvents(r.id, 0, {
              onEvent: (ev) => appendEventsDedup(r.id, [ev]),
              onDone: () => unsub(),
              onError: () => unsub(),
            });
          }
        }
      } catch (err) {
        if (epoch === loadEpochRef.current) reportError(err);
      } finally {
        if (epoch === loadEpochRef.current) setFilesLoading(false);
      }
    },
    [appendEventsDedup, reportError],
  );

  // Initial load + 3s sidebar/health poll
  React.useEffect(() => {
    void refreshHealthAndSessions();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshHealthAndSessions();
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [refreshHealthAndSessions]);

  // Load details when selected session changes
  React.useEffect(() => {
    setReconnecting(false);
    setCancelling(false);
    if (!selectedSessionId) {
      setMessages([]);
      setRuns([]);
      setFiles([]);
      return;
    }
    try {
      localStorage.setItem(STORAGE_SELECTED_KEY, selectedSessionId);
    } catch {
      // Ignore storage errors
    }
    void loadSessionDetail(selectedSessionId);
  }, [selectedSessionId, loadSessionDetail]);

  const activeRun = React.useMemo(
    () => runs.find((r) => isActiveRun(r.status)) ?? null,
    [runs],
  );

  // Active run SSE subscription with exponential backoff reconnect & cursor recovery
  React.useEffect(() => {
    if (!activeRun || !selectedSessionId) {
      setReconnecting(false);
      return;
    }

    const runId = activeRun.id;
    const sessionId = selectedSessionId;
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;
      const existing = eventsRef.current[runId] ?? [];
      const afterSeq = existing.length > 0 ? existing[existing.length - 1]!.seq : 0;

      unsubscribe = apiClient.subscribeRunEvents(runId, afterSeq, {
        onEvent: (ev) => {
          if (disposed) return;
          attempt = 0;
          setReconnecting(false);
          appendEventsDedup(runId, [ev]);

          if (ev.type === "run.started") {
            setRuns((prev) =>
              prev.map((r) =>
                r.id === runId && r.status === "queued"
                  ? { ...r, status: "running", startedAt: r.startedAt ?? ev.createdAt }
                  : r,
              ),
            );
          } else if (ev.type === "workspace.changed" || ev.type === "artifacts.collected") {
            void apiClient.listFiles(sessionId).then((fl) => {
              if (!disposed && selectedIdRef.current === sessionId) setFiles(fl);
            }).catch(() => undefined);
          }
        },
        onDone: () => {
          if (disposed) return;
          setReconnecting(false);
          setCancelling(false);
          void loadSessionDetail(sessionId);
          void refreshHealthAndSessions();
        },
        onError: () => {
          if (disposed) return;
          setReconnecting(true);
          const delay = Math.min(5000, 1000 * Math.pow(2, attempt));
          attempt += 1;
          retryTimer = setTimeout(() => {
            if (disposed) return;
            void apiClient
              .getRun(runId)
              .then((fresh) => {
                if (disposed) return;
                if (!isActiveRun(fresh.status)) {
                  setReconnecting(false);
                  void loadSessionDetail(sessionId);
                  void refreshHealthAndSessions();
                } else {
                  connect();
                }
              })
              .catch(() => connect());
          }, delay);
        },
      });
    };

    connect();

    return () => {
      disposed = true;
      if (unsubscribe) unsubscribe();
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [activeRun?.id, selectedSessionId, appendEventsDedup, loadSessionDetail, refreshHealthAndSessions]);

  const selectSession = React.useCallback((id: string) => {
    setBannerError(null);
    setSelectedSessionId(id);
  }, []);

  const createSession = React.useCallback(async (): Promise<Session | null> => {
    setCreating(true);
    setBannerError(null);
    try {
      const created = await apiClient.createSession();
      setSessions((prev) => [created, ...prev]);
      setSelectedSessionId(created.id);
      return created;
    } catch (err) {
      reportError(err);
      return null;
    } finally {
      setCreating(false);
    }
  }, [reportError]);

  const deleteSession = React.useCallback(
    async (id: string) => {
      setBannerError(null);
      try {
        await apiClient.deleteSession(id);
        setSessions((prev) => {
          const next = prev.filter((s) => s.id !== id);
          if (selectedIdRef.current === id) {
            setSelectedSessionId(next[0]?.id ?? null);
          }
          return next;
        });
      } catch (err) {
        reportError(err);
      }
    },
    [reportError],
  );

  const ensureActiveSession = React.useCallback(async (): Promise<string | null> => {
    if (selectedIdRef.current) return selectedIdRef.current;
    const created = await createSession();
    return created?.id ?? null;
  }, [createSession]);

  const uploadFiles = React.useCallback(
    async (rawFiles: File[]) => {
      setBannerError(null);
      const sessionId = await ensureActiveSession();
      if (!sessionId) return;
      setUploading(true);
      try {
        const uploaded = await apiClient.uploadFiles(sessionId, rawFiles);
        setAttachmentsBySession((prev) => ({
          ...prev,
          [sessionId]: [...(prev[sessionId] ?? []), ...uploaded.map((f) => f.id)],
        }));
        const freshFiles = await apiClient.listFiles(sessionId);
        if (selectedIdRef.current === sessionId) setFiles(freshFiles);
      } catch (err) {
        reportError(err);
      } finally {
        setUploading(false);
      }
    },
    [ensureActiveSession, reportError],
  );

  const submitPrompt = React.useCallback(async () => {
    setBannerError(null);
    const sessionId = await ensureActiveSession();
    if (!sessionId) return;

    const draft = (draftsBySession[sessionId] ?? "").trim();
    if (!draft) return;

    const fileIds = attachmentsBySession[sessionId] ?? [];
    setSubmitting(true);
    try {
      await apiClient.submitRun(sessionId, {
        requestId: generateRequestId(),
        message: draft,
        fileIds,
      });
      setDraftsBySession((prev) => ({ ...prev, [sessionId]: "" }));
      setAttachmentsBySession((prev) => ({ ...prev, [sessionId]: [] }));
      await Promise.all([loadSessionDetail(sessionId), refreshHealthAndSessions()]);
    } catch (err) {
      reportError(err);
    } finally {
      setSubmitting(false);
    }
  }, [
    attachmentsBySession,
    draftsBySession,
    ensureActiveSession,
    loadSessionDetail,
    refreshHealthAndSessions,
    reportError,
  ]);

  const retryRun = React.useCallback(
    async (run: Run, resetThread: boolean) => {
      setBannerError(null);
      setSubmitting(true);
      try {
        await apiClient.submitRun(run.sessionId, {
          requestId: generateRequestId(),
          message: run.message,
          fileIds: run.fileIds,
          retryOf: run.id,
          resetThread,
        });
        await Promise.all([loadSessionDetail(run.sessionId), refreshHealthAndSessions()]);
      } catch (err) {
        reportError(err);
      } finally {
        setSubmitting(false);
      }
    },
    [loadSessionDetail, refreshHealthAndSessions, reportError],
  );

  const cancelActiveRun = React.useCallback(async () => {
    if (!activeRun) return;
    setCancelling(true);
    setBannerError(null);
    try {
      const updated = await apiClient.cancelRun(activeRun.id);
      setRuns((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      if (!isActiveRun(updated.status) && selectedIdRef.current) {
        await Promise.all([loadSessionDetail(selectedIdRef.current), refreshHealthAndSessions()]);
      }
    } catch (err) {
      reportError(err);
      setCancelling(false);
    }
  }, [activeRun, loadSessionDetail, refreshHealthAndSessions, reportError]);

  const openPreview = React.useCallback(async (file: FileInfo) => {
    setPreviewFile(file);
    setPreviewContent(null);
    setPreviewError(null);
    setPreviewLoading(true);
    try {
      const res = await apiClient.readFileContent(file.id);
      setPreviewContent(res);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : "加载预览失败");
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  const downloadFile = React.useCallback((file: FileInfo) => {
    const a = document.createElement("a");
    a.href = apiClient.downloadUrl(file.id);
    a.download = file.displayName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, []);

  const currentSession = React.useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) ?? null,
    [sessions, selectedSessionId],
  );

  const currentDraft = selectedSessionId ? draftsBySession[selectedSessionId] ?? "" : "";
  const currentAttachedIds = selectedSessionId ? attachmentsBySession[selectedSessionId] ?? [] : [];
  const currentAttachedFiles = React.useMemo(
    () => currentAttachedIds.map((id) => files.find((f) => f.id === id)).filter((f): f is FileInfo => Boolean(f)),
    [currentAttachedIds, files],
  );

  const setCurrentDraft = React.useCallback(
    (value: string) => {
      if (!selectedSessionId) {
        void createSession().then((created) => {
          if (created) {
            setDraftsBySession((prev) => ({ ...prev, [created.id]: value }));
          }
        });
        return;
      }
      setDraftsBySession((prev) => ({ ...prev, [selectedSessionId]: value }));
    },
    [createSession, selectedSessionId],
  );

  const removeAttachment = React.useCallback(
    (fileId: string) => {
      if (!selectedSessionId) return;
      setAttachmentsBySession((prev) => ({
        ...prev,
        [selectedSessionId]: (prev[selectedSessionId] ?? []).filter((id) => id !== fileId),
      }));
    },
    [selectedSessionId],
  );

  const refreshCurrentFiles = React.useCallback(() => {
    if (!selectedSessionId) return;
    setFilesLoading(true);
    void apiClient
      .listFiles(selectedSessionId)
      .then((list) => {
        if (selectedIdRef.current === selectedSessionId) setFiles(list);
      })
      .catch(reportError)
      .finally(() => setFilesLoading(false));
  }, [reportError, selectedSessionId]);

  return {
    health,
    sessions,
    selectedSessionId,
    currentSession,
    messages,
    runs,
    files,
    eventsByRun,
    activeRun,
    currentDraft,
    currentAttachedFiles,
    creating,
    uploading,
    submitting,
    cancelling,
    filesLoading,
    reconnecting,
    bannerError,
    previewFile,
    previewContent,
    previewLoading,
    previewError,
    previewSrc: previewFile ? apiClient.previewUrl(previewFile.id) : null,
    dismissError: () => setBannerError(null),
    selectSession,
    createSession,
    deleteSession,
    setCurrentDraft,
    uploadFiles,
    removeAttachment,
    submitPrompt,
    retryRun,
    cancelActiveRun,
    refreshCurrentFiles,
    openPreview,
    closePreview: () => setPreviewFile(null),
    downloadFile,
  };
}
