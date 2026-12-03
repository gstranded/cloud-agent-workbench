import React from "react";
import { Paperclip, Send, Square, X, Upload, Loader2 } from "lucide-react";
import type { FileInfo } from "@cloud-agent/contracts";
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
  onDraftChange: (value: string) => void;
  onUploadFiles: (files: File[]) => void;
  onRemoveAttachment: (fileId: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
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
  onDraftChange,
  onUploadFiles,
  onRemoveAttachment,
  onSubmit,
  onCancel,
}: ComposerProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = React.useState(false);

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    onUploadFiles(Array.from(fileList));
    if (inputRef.current) inputRef.current.value = "";
  };

  const canSend = configured && !busy && !submitting && !uploading && draft.trim().length > 0;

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
        className={`rounded-2xl border bg-[var(--bg-surface)] shadow-[0_4px_18px_rgba(31,28,24,0.06)] transition ${
          dragOver
            ? "border-[var(--accent)] ring-2 ring-[var(--accent)]/15"
            : "border-[var(--border-warm)] focus-within:border-[var(--border-strong)]"
        }`}
      >
        {/* Attached files strip */}
        {attachedFiles.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-warm)]/70 px-3.5 py-2">
            {attachedFiles.map((file) => (
              <span
                key={file.id}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-warm)] bg-[var(--bg-sidebar)] px-2.5 py-1 text-xs text-[var(--ink-primary)]"
              >
                <Paperclip className="h-3 w-3 text-[var(--accent)]" />
                <span className="max-w-[180px] truncate font-medium">{file.displayName}</span>
                <span className="text-[var(--ink-muted)]">{formatBytes(file.size)}</span>
                {!busy && (
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(file.id)}
                    className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--border-warm)] hover:text-[var(--ink-primary)] cursor-pointer"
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
                : "描述要开发的工具、修改意见，或拖入 CSV / Markdown / 代码材料开始分析（Enter 发送，Shift+Enter 换行）"
          }
          className="w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[14.5px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
        />

        {/* Bottom action bar */}
        <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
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
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-warm)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)] disabled:opacity-50 transition cursor-pointer"
            >
              {uploading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              {uploading ? "上传中…" : "上传材料"}
            </button>
            {busyReason && (
              <span className="truncate text-xs text-[var(--amber-fg)]">{busyReason}</span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {busy ? (
              <button
                type="button"
                disabled={cancelling}
                onClick={onCancel}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--brick-fg)]/30 bg-[var(--brick-bg)] px-3.5 py-1.5 text-xs font-medium text-[var(--brick-fg)] hover:bg-[#f7d9d7] disabled:opacity-60 transition cursor-pointer"
              >
                <Square className="h-3 w-3 fill-current" />
                {cancelling ? "正在停止…" : "停止任务"}
              </button>
            ) : (
              <button
                type="button"
                data-testid="send"
                disabled={!canSend}
                onClick={onSubmit}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-45 transition cursor-pointer"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                发送任务
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
