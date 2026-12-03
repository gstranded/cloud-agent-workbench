import React from "react";
import {
  Paperclip,
  Plus,
  ArrowUp,
  Square,
  X,
  Loader2,
  ChevronDown,
  Coins,
  Check,
} from "lucide-react";
import type { FileInfo, Usage } from "@cloud-agent/contracts";
import { formatBytes } from "../../shared/ui";

interface ComposerProps {
  draft: string;
  attachedFiles: FileInfo[];
  busy: boolean;
  cancelling: boolean;
  configured: boolean;
  uploading: boolean;
  submitting: boolean;
  busyReason: string | null;
  modelName: string | null;
  availableModels: string[];
  selectedModel: string | null;
  sessionUsage: Usage;
  onSelectModel: (model: string) => void;
  onDraftChange: (value: string) => void;
  onUploadFiles: (files: File[]) => void;
  onRemoveAttachment: (fileId: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

function formatCompactTokens(total: number): string {
  if (total <= 0) return "0 tokens";
  if (total < 1000) return `${total} tokens`;
  if (total < 1_000_000) return `${(total / 1000).toFixed(1)}K tokens`;
  return `${(total / 1_000_000).toFixed(2)}M tokens`;
}

export function Composer({
  draft,
  attachedFiles,
  busy,
  cancelling,
  configured,
  uploading,
  submitting,
  busyReason,
  modelName,
  availableModels,
  selectedModel,
  sessionUsage,
  onSelectModel,
  onDraftChange,
  onUploadFiles,
  onRemoveAttachment,
  onSubmit,
  onCancel,
}: ComposerProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const [dragOver, setDragOver] = React.useState(false);
  const [modelOpen, setModelOpen] = React.useState(false);

  React.useEffect(() => {
    if (!modelOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setModelOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [modelOpen]);

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    onUploadFiles(Array.from(fileList));
    if (inputRef.current) inputRef.current.value = "";
  };

  const canSend = configured && !busy && !submitting && !uploading && draft.trim().length > 0;
  const totalTokens = sessionUsage.inputTokens + sessionUsage.outputTokens;
  const activeModel = selectedModel ?? modelName ?? "未配置模型";
  const modelList = availableModels.length > 0 ? availableModels : modelName ? [modelName] : [];

  const tokenTooltip =
    totalTokens > 0
      ? `本会话累计真实用量：输入 ${sessionUsage.inputTokens.toLocaleString()}（缓存命中 ${sessionUsage.cachedInputTokens.toLocaleString()}）· 输出 ${sessionUsage.outputTokens.toLocaleString()}`
      : "本会话尚未产生模型 Token 消耗";

  return (
    <div className="mx-auto w-full max-w-[780px] px-4 pb-5 pt-2">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!busy) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (!busy) handleFiles(e.dataTransfer.files);
        }}
        className={`rounded-[22px] border bg-[var(--bg-surface)] shadow-[0_4px_20px_rgba(31,28,24,0.05)] transition ${
          dragOver
            ? "border-[var(--accent)] ring-2 ring-[var(--accent)]/15"
            : "border-[var(--border-warm)] focus-within:border-[var(--border-strong)]"
        }`}
      >
        {/* Attached files strip */}
        {attachedFiles.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-warm)]/70 px-4 py-2">
            {attachedFiles.map((file) => (
              <span
                key={file.id}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-warm)] bg-[var(--bg-sidebar)] px-2.5 py-0.5 text-xs text-[var(--ink-primary)]"
              >
                <Paperclip className="h-3 w-3 text-[var(--accent)]" />
                <span className="max-w-[180px] truncate font-medium">{file.displayName}</span>
                <span className="text-[var(--ink-muted)]">{formatBytes(file.size)}</span>
                {!busy && (
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(file.id)}
                    className="rounded-full p-0.5 text-[var(--ink-muted)] hover:bg-[var(--border-warm)] hover:text-[var(--ink-primary)] cursor-pointer"
                    title="移除引用"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            ))}
          </div>
        )}

        {/* Textarea */}
        <textarea
          data-testid="composer"
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (canSend) onSubmit();
            }
          }}
          rows={3}
          placeholder={
            !configured
              ? "服务端尚未配置模型凭据，可继续浏览历史记录与下载已有成果…"
              : busy
                ? "当前会话正在推进中，可先起草下一条修改意见，或切换到其他会话并行工作…"
                : "让助手开发小工具、修改代码，或拖入 CSV / Markdown 材料分析整理…"
          }
          className="w-full resize-none bg-transparent px-4 pt-3.5 pb-1.5 text-[15px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
        />

        {/* Editorial bottom toolbar matching reference */}
        <div className="flex items-center justify-between gap-2 px-3 pb-3 pt-1">
          {/* Left: circular + upload button + token counter pill */}
          <div className="flex items-center gap-2 min-w-0">
            <input
              ref={inputRef}
              data-testid="upload"
              type="file"
              multiple
              className="hidden"
              onChange={(e) => handleFiles(e.target.files)}
            />
            <button
              type="button"
              disabled={busy || uploading}
              onClick={() => inputRef.current?.click()}
              title="上传工作材料（支持拖拽，UTF-8 文本/CSV/Markdown/代码）"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-45 transition cursor-pointer"
            >
              {uploading ? (
                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
            </button>

            {/* Real Session Token Counter Pill */}
            <div
              title={tokenTooltip}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-warm)] bg-[var(--bg-sidebar)] px-3 py-1 text-xs font-medium text-[var(--ink-secondary)] select-none"
            >
              <Coins className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              <span className="font-code text-[12px] text-[var(--ink-primary)]">
                {formatCompactTokens(totalTokens)}
              </span>
              {sessionUsage.cachedInputTokens > 0 && (
                <span className="hidden sm:inline text-[11px] text-[var(--ink-muted)]">
                  · 缓存 {Math.round((sessionUsage.cachedInputTokens / Math.max(1, sessionUsage.inputTokens)) * 100)}%
                </span>
              )}
            </div>

            {busyReason && (
              <span className="hidden md:inline truncate text-xs text-[var(--amber-fg)]">
                {busyReason}
              </span>
            )}
          </div>

          {/* Right: model selector dropdown + circular send/stop button */}
          <div className="flex items-center gap-2 shrink-0">
            <div ref={menuRef} className="relative">
              <button
                type="button"
                onClick={() => setModelOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-sidebar)] hover:text-[var(--ink-primary)] transition cursor-pointer"
                title="选择可用模型"
              >
                <span className="font-code text-[12px] max-w-[150px] truncate">{activeModel}</span>
                <ChevronDown className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
              </button>

              {modelOpen && (
                <div className="absolute right-0 bottom-10 z-30 w-60 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1.5 shadow-lg">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--ink-muted)]">
                    可用模型（Codex Responses）
                  </div>
                  {modelList.length === 0 ? (
                    <div className="px-2.5 py-2 text-xs text-[var(--ink-muted)]">
                      服务端尚未配置模型
                    </div>
                  ) : (
                    modelList.map((m) => {
                      const isSelected = m === activeModel;
                      return (
                        <button
                          key={m}
                          type="button"
                          onClick={() => {
                            onSelectModel(m);
                            setModelOpen(false);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition cursor-pointer ${
                            isSelected
                              ? "bg-[var(--accent-tint)] text-[var(--accent)] font-medium"
                              : "text-[var(--ink-primary)] hover:bg-[var(--bg-sidebar)]"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="truncate font-code">{m}</div>
                            <div className="text-[10.5px] text-[var(--ink-muted)]">
                              当前环境唯一可用模型
                            </div>
                          </div>
                          {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {busy ? (
              <button
                type="button"
                disabled={cancelling}
                onClick={onCancel}
                title={cancelling ? "正在停止…" : "停止任务"}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--brick-bg)] text-[var(--brick-fg)] border border-[var(--brick-fg)]/30 hover:bg-[#f6d5d2] disabled:opacity-60 transition cursor-pointer"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                data-testid="send"
                disabled={!canSend}
                onClick={onSubmit}
                title="发送任务 (Enter)"
                className={`flex h-8 w-8 items-center justify-center rounded-full transition cursor-pointer ${
                  canSend
                    ? "bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] shadow-xs"
                    : "bg-[#e5dfd5] text-[var(--ink-muted)] cursor-not-allowed"
                }`}
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ArrowUp className="h-4 w-4" />
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
