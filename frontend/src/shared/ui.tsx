import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import Papa from "papaparse";
import type { FileInfo, RunStatus } from "@cloud-agent/contracts";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${min}m ${rem}s`;
}

export function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return new Date(ts).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

export function statusMeta(
  status: RunStatus,
  cancelRequested?: boolean,
): { label: string; fg: string; bg: string; pulse?: boolean } {
  if (status === "running" && cancelRequested) {
    return { label: "正在停止", fg: "var(--umber-fg)", bg: "var(--umber-bg)", pulse: true };
  }
  switch (status) {
    case "queued":
      return { label: "排队等待", fg: "var(--slate-fg)", bg: "var(--slate-bg)", pulse: true };
    case "running":
      return { label: "执行中", fg: "var(--amber-fg)", bg: "var(--amber-bg)", pulse: true };
    case "succeeded":
      return { label: "执行成功", fg: "var(--sage-fg)", bg: "var(--sage-bg)" };
    case "failed":
      return { label: "执行失败", fg: "var(--brick-fg)", bg: "var(--brick-bg)" };
    case "cancelled":
      return { label: "已停止", fg: "var(--umber-fg)", bg: "var(--umber-bg)" };
    case "interrupted":
      return { label: "已中断", fg: "var(--umber-fg)", bg: "var(--umber-bg)" };
  }
}

export function StatusBadge({
  status,
  cancelRequested = false,
  compact = false,
}: {
  status: RunStatus;
  cancelRequested?: boolean;
  compact?: boolean;
}) {
  const meta = statusMeta(status, cancelRequested);
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full font-medium whitespace-nowrap ${
        compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-0.5 text-xs"
      }`}
      style={{ color: meta.fg, backgroundColor: meta.bg }}
    >
      <span
        className={`inline-block h-1.5 w-1.5 rounded-full ${meta.pulse ? "animate-gentle-pulse" : ""}`}
        style={{ backgroundColor: meta.fg }}
      />
      {meta.label}
    </span>
  );
}

export function MarkdownView({ content }: { content: string }) {
  return (
    <div className="editorial-prose">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
    </div>
  );
}

export function CsvTableView({ content }: { content: string }) {
  const parsed = React.useMemo(() => {
    const result = Papa.parse<string[]>(content, { skipEmptyLines: "greedy" });
    const rows = result.data ?? [];
    const header = rows[0] ?? [];
    const body = rows.slice(1);
    const maxPreviewRows = 200;
    return {
      header,
      body: body.slice(0, maxPreviewRows),
      totalRows: body.length,
      clipped: body.length > maxPreviewRows,
    };
  }, [content]);

  if (parsed.header.length === 0) {
    return <p className="text-sm text-[var(--ink-secondary)]">表格为空。</p>;
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-[var(--ink-secondary)]">
        <span>
          共 {parsed.header.length} 列 · {parsed.totalRows} 行数据
          {parsed.clipped ? "（仅预览前 200 行，完整数据请下载）" : ""}
        </span>
      </div>
      <div className="overflow-auto rounded-lg border border-[var(--border-warm)] bg-[var(--bg-surface)] max-h-[65vh]">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="bg-[var(--bg-sidebar)] sticky top-0">
              <th className="border-b border-r border-[var(--border-warm)] px-2.5 py-2 text-right font-code text-[var(--ink-muted)] w-10">
                #
              </th>
              {parsed.header.map((col, idx) => (
                <th
                  key={idx}
                  className="border-b border-r border-[var(--border-warm)] px-3 py-2 text-left font-medium text-[var(--ink-primary)] whitespace-nowrap"
                >
                  {col || `列 ${idx + 1}`}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {parsed.body.map((row, rIdx) => (
              <tr key={rIdx} className="hover:bg-[#faf7f2]">
                <td className="border-b border-r border-[var(--border-warm)] px-2.5 py-1.5 text-right font-code text-[var(--ink-muted)]">
                  {rIdx + 2}
                </td>
                {parsed.header.map((_, cIdx) => {
                  const val = row[cIdx] ?? "";
                  return (
                    <td
                      key={cIdx}
                      className="border-b border-r border-[var(--border-warm)] px-3 py-1.5 text-[var(--ink-primary)] whitespace-pre-wrap max-w-[260px]"
                    >
                      {val === "" ? (
                        <span className="italic text-[var(--ink-muted)]">空</span>
                      ) : (
                        val
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function isHtmlArtifact(file: FileInfo): boolean {
  const lower = file.relativePath.toLowerCase();
  return (
    file.kind !== "input" &&
    (file.mime.startsWith("text/html") || lower.endsWith(".html") || lower.endsWith(".htm"))
  );
}

export function isZipFile(file: FileInfo): boolean {
  return file.kind === "artifact_zip" || file.relativePath.toLowerCase().endsWith(".zip");
}

export function isMarkdownFile(file: FileInfo): boolean {
  const lower = file.relativePath.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown");
}

export function isCsvFile(file: FileInfo): boolean {
  const lower = file.relativePath.toLowerCase();
  return lower.endsWith(".csv") || lower.endsWith(".tsv");
}
