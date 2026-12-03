import React from "react";
import {
  X,
  Download,
  Copy,
  Check,
  Maximize2,
  Minimize2,
  ShieldCheck,
  Loader2,
} from "lucide-react";
import type { ContentResponse, FileInfo } from "@cloud-agent/contracts";
import {
  CsvTableView,
  formatBytes,
  isCsvFile,
  isHtmlArtifact,
  isMarkdownFile,
  MarkdownView,
} from "../../shared/ui";

interface PreviewModalProps {
  file: FileInfo | null;
  content: ContentResponse | null;
  loading: boolean;
  error: string | null;
  previewSrc: string | null;
  onClose: () => void;
  onDownload: (file: FileInfo) => void;
}

export function PreviewModal({
  file,
  content,
  loading,
  error,
  previewSrc,
  onClose,
  onDownload,
}: PreviewModalProps) {
  const [fullscreen, setFullscreen] = React.useState(false);
  const [viewMode, setViewMode] = React.useState<"rich" | "raw">("rich");
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    setViewMode("rich");
    setCopied(false);
  }, [file?.id]);

  React.useEffect(() => {
    if (!file) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [file, onClose]);

  if (!file) return null;

  const htmlMode = isHtmlArtifact(file);
  const mdMode = isMarkdownFile(file);
  const csvMode = isCsvFile(file);
  const hasRichToggle = htmlMode || mdMode || csvMode;

  const handleCopy = async () => {
    if (!content?.content) return;
    await navigator.clipboard.writeText(content.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1f1c18]/45 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`flex flex-col rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden transition-all ${
          fullscreen ? "h-[95vh] w-[96vw]" : "h-[82vh] w-full max-w-[960px]"
        }`}
      >
        {/* Top bar */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-warm)] bg-[var(--bg-sidebar)] px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="truncate font-editorial text-base font-semibold text-[var(--ink-primary)]">
                {file.displayName}
              </h3>
              <span className="font-code text-xs text-[var(--ink-muted)] shrink-0">
                {formatBytes(file.size)}
              </span>
              {file.completeness === "partial" && (
                <span className="rounded bg-[var(--umber-bg)] px-1.5 py-0.5 text-[11px] text-[var(--umber-fg)]">
                  未完成成果
                </span>
              )}
            </div>
            <div className="truncate font-code text-[11px] text-[var(--ink-muted)]">
              {file.relativePath}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {hasRichToggle && (
              <div className="mr-1 inline-flex rounded-lg border border-[var(--border-warm)] bg-[var(--bg-canvas)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setViewMode("rich")}
                  className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                    viewMode === "rich"
                      ? "bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-2xs"
                      : "text-[var(--ink-secondary)]"
                  }`}
                >
                  {htmlMode ? "沙箱运行" : csvMode ? "表格视图" : "渲染预览"}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("raw")}
                  className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                    viewMode === "raw"
                      ? "bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-2xs"
                      : "text-[var(--ink-secondary)]"
                  }`}
                >
                  源码
                </button>
              </div>
            )}

            {content && (
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-warm)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[var(--sage-fg)]" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? "已复制" : "复制"}
              </button>
            )}

            <button
              type="button"
              onClick={() => onDownload(file)}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              下载
            </button>

            <button
              type="button"
              onClick={() => setFullscreen((v) => !v)}
              className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--bg-surface)] cursor-pointer"
              title={fullscreen ? "还原窗口" : "全屏预览"}
            >
              {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--bg-surface)] cursor-pointer"
              title="关闭 (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Sandbox security notice for HTML preview */}
        {htmlMode && viewMode === "rich" && (
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-warm)] bg-[var(--sage-bg)] px-4 py-1.5 text-xs text-[var(--sage-fg)]">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5" />
              离线沙箱预览（sandbox="allow-scripts allow-downloads" · 已阻断联网与工作台 DOM 访问）
            </span>
          </div>
        )}

        {/* Truncation banner */}
        {content?.truncated && viewMode !== "rich" && (
          <div className="border-b border-[var(--border-warm)] bg-[var(--amber-bg)] px-4 py-1.5 text-xs text-[var(--amber-fg)]">
            预览仅展示前 512 KiB，请点击右上角“下载”获取完整文件。
          </div>
        )}

        {/* Preview Body */}
        <div className="flex-1 overflow-auto bg-[var(--bg-canvas)]">
          {htmlMode && viewMode === "rich" && previewSrc ? (
            <iframe
              data-testid="html-preview"
              title={file.displayName}
              src={previewSrc}
              sandbox="allow-scripts allow-downloads"
              className="h-full w-full border-0 bg-white"
            />
          ) : loading ? (
            <div className="flex h-full items-center justify-center gap-2 text-sm text-[var(--ink-secondary)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
              正在加载预览内容…
            </div>
          ) : error ? (
            <div className="p-6 text-sm text-[var(--brick-fg)]">{error}</div>
          ) : content ? (
            <div className="p-6">
              {mdMode && viewMode === "rich" ? (
                <div className="mx-auto max-w-[740px] rounded-2xl border border-[var(--border-warm)] bg-[var(--bg-surface)] p-7 shadow-2xs">
                  <MarkdownView content={content.content} />
                </div>
              ) : csvMode && viewMode === "rich" ? (
                <CsvTableView content={content.content} />
              ) : (
                <div className="overflow-auto rounded-xl border border-[var(--border-warm)] bg-[var(--bg-code)] p-4">
                  <pre className="font-code text-[12.5px] leading-relaxed text-[var(--ink-primary)] whitespace-pre">
                    {content.content.split("\n").map((line, idx) => (
                      <div key={idx} className="flex">
                        <span className="mr-4 inline-block w-10 select-none text-right text-[var(--ink-muted)]">
                          {idx + 1}
                        </span>
                        <span className="flex-1 whitespace-pre-wrap break-all">{line}</span>
                      </div>
                    ))}
                  </pre>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
