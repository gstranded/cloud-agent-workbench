import React from "react";
import {
  Archive,
  Download,
  Eye,
  FileCode2,
  FileText,
  FolderOpen,
  RefreshCw,
  Upload,
} from "lucide-react";
import type { FileInfo, Run } from "@cloud-agent/contracts";
import { formatBytes, isHtmlArtifact, isZipFile, StatusBadge } from "../../shared/ui";

interface ArtifactPaneProps {
  files: FileInfo[];
  runs: Run[];
  loading: boolean;
  onRefresh: () => void;
  onPreview: (file: FileInfo) => void;
  onDownload: (file: FileInfo) => void;
}

type TabKey = "artifacts" | "inputs" | "workspace";

export function ArtifactPane({
  files,
  runs,
  loading,
  onRefresh,
  onPreview,
  onDownload,
}: ArtifactPaneProps) {
  const [tab, setTab] = React.useState<TabKey>("artifacts");

  const inputs = React.useMemo(() => files.filter((f) => f.kind === "input"), [files]);
  const workspace = React.useMemo(() => files.filter((f) => f.kind === "workspace"), [files]);
  const artifacts = React.useMemo(
    () =>
      files.filter(
        (f) => f.kind === "artifact_output" || f.kind === "artifact_code" || f.kind === "artifact_zip",
      ),
    [files],
  );

  const groupedRounds = React.useMemo(() => {
    const byRun = new Map<string, FileInfo[]>();
    for (const f of artifacts) {
      if (!f.runId) continue;
      const list = byRun.get(f.runId) ?? [];
      list.push(f);
      byRun.set(f.runId, list);
    }
    return runs
      .map((run, index) => ({
        run,
        round: index + 1,
        files: byRun.get(run.id) ?? [],
      }))
      .filter((g) => g.files.length > 0)
      .reverse();
  }, [artifacts, runs]);

  const renderFileRow = (file: FileInfo) => {
    const zip = isZipFile(file);
    const html = isHtmlArtifact(file);
    return (
      <div
        key={file.id}
        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-warm)] bg-[var(--bg-surface)] px-3 py-2 hover:border-[var(--border-strong)] transition"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {zip ? (
            <Archive className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          ) : file.kind === "artifact_code" ? (
            <FileCode2 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          ) : (
            <FileText className="h-4 w-4 shrink-0 text-[var(--ink-secondary)]" />
          )}
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium text-[var(--ink-primary)]" title={file.relativePath}>
              {file.kind === "workspace" ? file.relativePath : file.displayName}
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
              <span>{formatBytes(file.size)}</span>
              {file.completeness === "partial" && (
                <span className="rounded bg-[var(--umber-bg)] px-1 text-[10.5px] text-[var(--umber-fg)]">
                  未完成
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {!zip && (
            <button
              type="button"
              data-testid={`preview-${file.id}`}
              onClick={() => onPreview(file)}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-tint)] transition cursor-pointer"
              title={html ? "离线沙箱运行预览" : "在线预览"}
            >
              <Eye className="h-3.5 w-3.5" />
              {html ? "运行" : "预览"}
            </button>
          )}
          <button
            type="button"
            data-testid={`download-${file.id}`}
            onClick={() => onDownload(file)}
            className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--bg-sidebar)] hover:text-[var(--ink-primary)] transition cursor-pointer"
            title="下载文件"
          >
            <Download className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <aside
      data-testid="artifacts"
      className="flex h-full w-[360px] shrink-0 flex-col border-l border-[var(--border-warm)] bg-[var(--bg-sidebar)]"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 pt-4 pb-2.5">
        <h2 className="font-editorial text-[16px] font-semibold text-[var(--ink-primary)]">
          材料与成果
        </h2>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)] transition cursor-pointer"
          title="刷新文件列表"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {/* Segmented tabs */}
      <div className="px-3 pb-3">
        <div className="grid grid-cols-3 rounded-xl border border-[var(--border-warm)] bg-[var(--bg-canvas)] p-1 text-xs font-medium">
          {(
            [
              { key: "artifacts", label: `成果 (${artifacts.filter((f) => f.kind !== "artifact_zip").length})` },
              { key: "inputs", label: `材料 (${inputs.length})` },
              { key: "workspace", label: `工作区 (${workspace.length})` },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`rounded-lg py-1.5 transition cursor-pointer ${
                tab === item.key
                  ? "bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-[0_1px_2px_rgba(31,28,24,0.06)]"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-3 pb-5 space-y-4">
        {tab === "artifacts" && (
          <>
            {groupedRounds.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]/70 p-5 text-center space-y-1.5">
                <FolderOpen className="mx-auto h-5 w-5 text-[var(--ink-muted)]" />
                <div className="text-xs font-medium text-[var(--ink-secondary)]">暂无交付成果</div>
                <p className="text-[11.5px] text-[var(--ink-muted)] leading-relaxed">
                  每轮任务结束后会自动快照 `code/` 与 `outputs/`，支持多轮对比、在线预览和打包下载。
                </p>
              </div>
            ) : (
              groupedRounds.map(({ run, round, files: roundFiles }) => {
                const zips = roundFiles.filter((f) => f.kind === "artifact_zip");
                const items = roundFiles.filter((f) => f.kind !== "artifact_zip");
                return (
                  <div key={run.id} className="space-y-2">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-xs font-semibold text-[var(--ink-primary)]">
                        第 {round} 轮快照
                      </span>
                      <StatusBadge status={run.status} compact />
                    </div>
                    <div className="space-y-1.5">
                      {items.map(renderFileRow)}
                      {zips.map(renderFileRow)}
                    </div>
                  </div>
                );
              })
            )}
          </>
        )}

        {tab === "inputs" && (
          <>
            {inputs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]/70 p-5 text-center space-y-1.5">
                <Upload className="mx-auto h-5 w-5 text-[var(--ink-muted)]" />
                <div className="text-xs font-medium text-[var(--ink-secondary)]">未上传工作材料</div>
                <p className="text-[11.5px] text-[var(--ink-muted)]">
                  上传的 CSV、Markdown、JSON、代码文件会存入 `inputs/` 供助手读取。
                </p>
              </div>
            ) : (
              <div className="space-y-1.5">{inputs.map(renderFileRow)}</div>
            )}
          </>
        )}

        {tab === "workspace" && (
          <>
            {workspace.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]/70 p-5 text-center text-xs text-[var(--ink-muted)]">
                工作区为空。
              </div>
            ) : (
              <div className="space-y-1.5">{workspace.map(renderFileRow)}</div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
