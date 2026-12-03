import React from "react";
import {
  PanelLeft,
  PanelRight,
  AlertTriangle,
  X,
  Cpu,
} from "lucide-react";
import { useWorkbenchController } from "./app/useWorkbenchController";
import { Sidebar } from "./features/sessions/Sidebar";
import { ChatPane } from "./features/conversation/ChatPane";
import { Composer } from "./features/composer/Composer";
import { ArtifactPane } from "./features/artifacts/ArtifactPane";
import { PreviewModal } from "./features/artifacts/PreviewModal";
import { StatusBadge } from "./shared/ui";

export function App() {
  const ctrl = useWorkbenchController();
  const [desktopRightOpen, setDesktopRightOpen] = React.useState(true);
  const [mobileLeftOpen, setMobileLeftOpen] = React.useState(false);
  const [mobileRightOpen, setMobileRightOpen] = React.useState(false);
  const [selectedModel, setSelectedModel] = React.useState<string | null>(null);

  const sessionUsage = React.useMemo(() => {
    let inputTokens = 0;
    let cachedInputTokens = 0;
    let outputTokens = 0;
    let reasoningOutputTokens = 0;
    let hasReasoning = false;
    for (const run of ctrl.runs) {
      if (!run.usage) continue;
      inputTokens += run.usage.inputTokens;
      cachedInputTokens += run.usage.cachedInputTokens;
      outputTokens += run.usage.outputTokens;
      if (run.usage.reasoningOutputTokens !== null) {
        reasoningOutputTokens += run.usage.reasoningOutputTokens;
        hasReasoning = true;
      }
    }
    return {
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningOutputTokens: hasReasoning ? reasoningOutputTokens : null,
    };
  }, [ctrl.runs]);

  const availableModels = React.useMemo(
    () => (ctrl.health?.model ? [ctrl.health.model] : []),
    [ctrl.health?.model],
  );

  const busy = Boolean(ctrl.activeRun);
  const configured = ctrl.health ? ctrl.health.configured : true;

  const busyReason = ctrl.activeRun
    ? ctrl.activeRun.cancelRequestedAt
      ? "正在停止当前任务…"
      : ctrl.activeRun.status === "queued"
        ? "任务已排队等待空闲执行槽，可切到其他会话继续工作"
        : "助手正在后台推进，切走或关闭页面也不会中断"
    : null;

  return (
    <div
      data-testid="workbench"
      className="relative flex h-screen w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--ink-primary)]"
    >
      {/* Mobile drawer backdrop (hidden on >= 1024px via pure CSS) */}
      {(mobileLeftOpen || mobileRightOpen) && (
        <div
          className="fixed inset-0 z-30 bg-[#1f1c18]/30 backdrop-blur-[1px] lg:hidden"
          onClick={() => {
            setMobileLeftOpen(false);
            setMobileRightOpen(false);
          }}
        />
      )}

      {/* Left Sidebar: pure CSS responsive — hidden on <1024px unless mobile drawer opened */}
      <div
        className={
          mobileLeftOpen
            ? "fixed inset-y-0 left-0 z-40 h-full max-w-[85vw] shadow-2xl lg:static lg:z-auto lg:max-w-none lg:shadow-none shrink-0"
            : "hidden lg:block h-full shrink-0"
        }
      >
        <Sidebar
          sessions={ctrl.sessions}
          selectedSessionId={ctrl.selectedSessionId}
          health={ctrl.health}
          creating={ctrl.creating}
          onSelect={(id) => {
            ctrl.selectSession(id);
            setMobileLeftOpen(false);
          }}
          onCreate={() => {
            void ctrl.createSession();
            setMobileLeftOpen(false);
          }}
          onDelete={(id) => void ctrl.deleteSession(id)}
        />
      </div>

      {/* Center Editorial Main Column */}
      <main className="flex min-w-0 flex-1 flex-col bg-[var(--bg-canvas)]">
        {/* Minimalist Top Header */}
        <header className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-warm)] bg-[var(--bg-canvas)]/90 px-4 backdrop-blur-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => {
                setMobileLeftOpen((v) => !v);
                setMobileRightOpen(false);
              }}
              className="lg:hidden rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--bg-sidebar)] cursor-pointer"
              title="切换会话栏"
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            <h2 className="truncate font-editorial text-[16px] font-semibold text-[var(--ink-primary)]">
              {ctrl.currentSession?.title ?? "云端 Agent 助手工作台"}
            </h2>
            {ctrl.activeRun && (
              <span data-testid="run-status">
                <StatusBadge
                  status={ctrl.activeRun.status}
                  cancelRequested={Boolean(ctrl.activeRun.cancelRequestedAt)}
                  compact
                />
              </span>
            )}
            {!ctrl.activeRun && ctrl.runs.length > 0 && (
              <span data-testid="run-status">
                <StatusBadge
                  status={ctrl.runs[ctrl.runs.length - 1]!.status}
                  compact
                />
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {ctrl.health?.model && (
              <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-[var(--border-warm)] bg-[var(--bg-surface)] px-2.5 py-1 font-code text-[11.5px] text-[var(--ink-secondary)]">
                <Cpu className="h-3 w-3 text-[var(--accent)]" />
                {ctrl.health.model}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                if (typeof window !== "undefined" && window.innerWidth >= 1024) {
                  setDesktopRightOpen((v) => !v);
                } else {
                  setMobileRightOpen((v) => !v);
                  setMobileLeftOpen(false);
                }
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition cursor-pointer ${
                desktopRightOpen || mobileRightOpen
                  ? "border-[var(--border-strong)] bg-[var(--bg-sidebar)] text-[var(--ink-primary)]"
                  : "border-[var(--border-warm)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
              title="切换材料与成果栏"
            >
              <PanelRight className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">材料与成果</span>
            </button>
          </div>
        </header>

        {/* Unconfigured / Runtime Degraded Banner */}
        {ctrl.health && !ctrl.health.configured && (
          <div className="flex items-center gap-2 border-b border-[var(--amber-fg)]/20 bg-[var(--amber-bg)] px-4 py-2 text-xs text-[var(--amber-fg)]">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              服务端尚未配置模型凭据（缺少：{ctrl.health.missingConfig.join("、")}）。请在宿主机 `.env` 填写并重启后端容器；历史会话浏览与已有成果下载仍可正常使用。
            </span>
          </div>
        )}

        {/* Actionable Error Toast Banner */}
        {ctrl.bannerError && (
          <div className="mx-auto mt-3 w-full max-w-[740px] px-4">
            <div
              data-testid="error"
              className="flex items-center justify-between gap-3 rounded-xl border border-[var(--brick-fg)]/25 bg-[var(--brick-bg)] px-3.5 py-2 text-xs text-[var(--brick-fg)]"
            >
              <span className="break-words">{ctrl.bannerError}</span>
              <button
                type="button"
                onClick={ctrl.dismissError}
                className="rounded p-0.5 hover:bg-black/5 cursor-pointer shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Conversation Flow */}
        <ChatPane
          messages={ctrl.messages}
          runs={ctrl.runs}
          eventsByRun={ctrl.eventsByRun}
          files={ctrl.files}
          providerThreadId={ctrl.currentSession?.providerThreadId ?? null}
          reconnecting={ctrl.reconnecting}
          onPreviewFile={(file) => void ctrl.openPreview(file)}
          onDownloadFile={ctrl.downloadFile}
          onRetryRun={(run, resetThread) => void ctrl.retryRun(run, resetThread)}
          onUseStarter={ctrl.setCurrentDraft}
        />

        {/* Floating Warm Composer */}
        <Composer
          draft={ctrl.currentDraft}
          attachedFiles={ctrl.currentAttachedFiles}
          busy={busy}
          cancelling={ctrl.cancelling || Boolean(ctrl.activeRun?.cancelRequestedAt)}
          configured={configured}
          uploading={ctrl.uploading}
          submitting={ctrl.submitting}
          busyReason={busyReason}
          modelName={ctrl.health?.model ?? null}
          availableModels={availableModels}
          selectedModel={selectedModel ?? ctrl.health?.model ?? null}
          sessionUsage={sessionUsage}
          onSelectModel={setSelectedModel}
          onDraftChange={ctrl.setCurrentDraft}
          onUploadFiles={(fl) => void ctrl.uploadFiles(fl)}
          onRemoveAttachment={ctrl.removeAttachment}
          onSubmit={() => void ctrl.submitPrompt()}
          onCancel={() => void ctrl.cancelActiveRun()}
        />
      </main>

      {/* Right Artifact & Workspace Inspector: pure CSS responsive */}
      <div
        className={
          mobileRightOpen
            ? "fixed inset-y-0 right-0 z-40 h-full max-w-[90vw] shadow-2xl lg:static lg:z-auto lg:max-w-none lg:shadow-none shrink-0"
            : desktopRightOpen
              ? "hidden lg:block h-full shrink-0"
              : "hidden"
        }
      >
        <ArtifactPane
          files={ctrl.files}
          runs={ctrl.runs}
          loading={ctrl.filesLoading}
          onRefresh={ctrl.refreshCurrentFiles}
          onPreview={(file) => void ctrl.openPreview(file)}
          onDownload={ctrl.downloadFile}
        />
      </div>

      {/* Rich Multi-Format Preview Modal */}
      <PreviewModal
        file={ctrl.previewFile}
        content={ctrl.previewContent}
        loading={ctrl.previewLoading}
        error={ctrl.previewError}
        previewSrc={ctrl.previewSrc}
        onClose={ctrl.closePreview}
        onDownload={ctrl.downloadFile}
      />
    </div>
  );
}
