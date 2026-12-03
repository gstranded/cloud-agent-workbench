import React from "react";
import {
  ChevronDown,
  ChevronRight,
  Terminal,
  FileCode2,
  FileText,
  Archive,
  Eye,
  Download,
  RotateCcw,
  RefreshCw,
  AlertCircle,
  Sparkles,
  Wrench,
  Clock,
  Info,
} from "lucide-react";
import type { FileInfo, Message, Run, RunEvent } from "@cloud-agent/contracts";
import { isActiveRun } from "@cloud-agent/contracts";
import {
  formatBytes,
  formatDuration,
  isHtmlArtifact,
  isZipFile,
  MarkdownView,
  StatusBadge,
} from "../../shared/ui";

interface ChatPaneProps {
  messages: Message[];
  runs: Run[];
  eventsByRun: Record<string, RunEvent[]>;
  files: FileInfo[];
  providerThreadId: string | null;
  reconnecting: boolean;
  onPreviewFile: (file: FileInfo) => void;
  onDownloadFile: (file: FileInfo) => void;
  onRetryRun: (run: Run, resetThread: boolean) => void;
  onUseStarter: (prompt: string) => void;
}

interface ToolStep {
  id: string;
  summary: string;
  command: string;
  status: "running" | "completed" | "failed";
  exitCode: number | null;
  output: string;
  truncated: boolean;
}

function deriveTrace(run: Run, events: RunEvent[]) {
  const commentaries: string[] = [];
  const toolMap = new Map<string, ToolStep>();
  const toolOrder: string[] = [];
  const warnings: string[] = [];
  let workspaceChangeCount = 0;

  for (const ev of events) {
    if (ev.type === "tool.started") {
      const id = String(ev.payload.id ?? ev.seq);
      const step: ToolStep = {
        id,
        summary: String(ev.payload.summary ?? ev.payload.command ?? "执行命令"),
        command: String(ev.payload.command ?? ""),
        status: "running",
        exitCode: null,
        output: "",
        truncated: false,
      };
      toolMap.set(id, step);
      if (!toolOrder.includes(id)) toolOrder.push(id);
    } else if (ev.type === "tool.completed") {
      const id = String(ev.payload.id ?? ev.seq);
      const exitCode = typeof ev.payload.exitCode === "number" ? ev.payload.exitCode : null;
      const existing = toolMap.get(id);
      const step: ToolStep = {
        id,
        summary: String(ev.payload.summary ?? existing?.summary ?? "执行命令"),
        command: String(ev.payload.command ?? existing?.command ?? ""),
        status: exitCode === 0 || exitCode === null ? "completed" : "failed",
        exitCode,
        output: String(ev.payload.output ?? ""),
        truncated: Boolean(ev.payload.truncated),
      };
      toolMap.set(id, step);
      if (!toolOrder.includes(id)) toolOrder.push(id);
    } else if (ev.type === "message.completed") {
      const text = String(ev.payload.text ?? "").trim();
      if (text) commentaries.push(text);
    } else if (ev.type === "workspace.changed") {
      workspaceChangeCount += 1;
    } else if (ev.type === "diagnostic.warning") {
      const msg = String(ev.payload.message ?? "");
      if (msg) warnings.push(msg);
    }
  }

  const tools = toolOrder.map((id) => toolMap.get(id)!).filter(Boolean);
  const runningTool = [...tools].reverse().find((t) => t.status === "running");

  let activeHeadline = "";
  if (run.status === "queued") {
    activeHeadline = "正在队列中等待空闲执行槽…";
  } else if (run.status === "running") {
    if (run.cancelRequestedAt) {
      activeHeadline = "正在优雅停止后台进程组…";
    } else if (runningTool) {
      activeHeadline = `正在执行：${runningTool.summary}`;
    } else if (commentaries.length > 0) {
      activeHeadline = commentaries[commentaries.length - 1]!.slice(0, 90);
    } else {
      activeHeadline = "助手正在分析任务并准备工具调用…";
    }
  }

  return {
    tools,
    // Keep pre-final commentaries for trace, avoid duplicating final assistant reply
    interimNotes: commentaries.length > 1 ? commentaries.slice(0, -1) : [],
    liveLastMessage: commentaries.length > 0 ? commentaries[commentaries.length - 1]! : "",
    warnings,
    workspaceChangeCount,
    activeHeadline,
  };
}

function LiveElapsed({ startedAt, execMs, active }: { startedAt: string | null; execMs: number | null; active: boolean }) {
  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => {
    if (!active || !startedAt) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [active, startedAt]);

  if (!active) {
    return <span>{formatDuration(execMs)}</span>;
  }
  if (!startedAt) {
    return <span>等待启动</span>;
  }
  const elapsed = Math.max(0, now - Date.parse(startedAt));
  return <span>{formatDuration(elapsed)}</span>;
}

function RunBlock({
  run,
  roundIndex,
  assistantMessage,
  events,
  runFiles,
  providerThreadId,
  onPreviewFile,
  onDownloadFile,
  onRetryRun,
}: {
  run: Run;
  roundIndex: number;
  assistantMessage: Message | null;
  events: RunEvent[];
  runFiles: FileInfo[];
  providerThreadId: string | null;
  onPreviewFile: (file: FileInfo) => void;
  onDownloadFile: (file: FileInfo) => void;
  onRetryRun: (run: Run, resetThread: boolean) => void;
}) {
  const active = isActiveRun(run.status);
  const [traceExpanded, setTraceExpanded] = React.useState(active);
  const [diagExpanded, setDiagExpanded] = React.useState(false);
  const [openToolIds, setOpenToolIds] = React.useState<Record<string, boolean>>({});

  React.useEffect(() => {
    if (active) setTraceExpanded(true);
    else if (run.status === "succeeded") setTraceExpanded(false);
  }, [active, run.status]);

  const trace = React.useMemo(() => deriveTrace(run, events), [run, events]);
  const displayContent =
    assistantMessage?.content ||
    (!active && trace.liveLastMessage ? trace.liveLastMessage : "");

  const deliverables = runFiles.filter(
    (f) => f.kind === "artifact_code" || f.kind === "artifact_output" || f.kind === "artifact_zip",
  );
  const primaryDeliverables = deliverables.filter((f) => f.kind !== "artifact_zip");
  const zipDeliverables = deliverables.filter((f) => f.kind === "artifact_zip");

  const toggleTool = (id: string) =>
    setOpenToolIds((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <div className="space-y-3">
      {/* Layer 1 + 2: Progressive Work Trace Card */}
      <div className="rounded-xl border border-[var(--border-warm)] bg-[var(--bg-surface)] overflow-hidden">
        <button
          type="button"
          onClick={() => setTraceExpanded((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-[#faf8f4] transition cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {traceExpanded ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
            )}
            <StatusBadge status={run.status} cancelRequested={Boolean(run.cancelRequestedAt)} compact />
            {run.retryOf && (
              <span className="rounded bg-[var(--accent-tint)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                重试轮次
              </span>
            )}
            <span className="truncate text-xs text-[var(--ink-secondary)]">
              {active
                ? trace.activeHeadline
                : `第 ${roundIndex} 轮 · 执行 ${trace.tools.length} 条命令${
                    primaryDeliverables.length > 0 ? ` · 产出 ${primaryDeliverables.length} 个文件` : ""
                  }`}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0 font-code text-[11.5px] text-[var(--ink-muted)]">
            <Clock className="h-3 w-3" />
            <LiveElapsed startedAt={run.startedAt} execMs={run.execMs} active={active} />
          </div>
        </button>

        {traceExpanded && (
          <div className="border-t border-[var(--border-warm)]/80 bg-[#fcfbf9] px-3.5 py-3 space-y-2.5">
            {trace.interimNotes.map((note, idx) => (
              <div
                key={idx}
                className="flex items-start gap-2 text-xs text-[var(--ink-secondary)] leading-relaxed"
              >
                <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                <span>{note}</span>
              </div>
            ))}

            {trace.tools.length === 0 && active && (
              <div className="text-xs text-[var(--ink-muted)] italic">
                {run.status === "queued"
                  ? "任务已持久化排队，前序任务完成后会自动开始执行…"
                  : "已连接 Codex CLI，等待首条工具活动或回复事件…"}
              </div>
            )}

            {trace.tools.map((tool) => {
              const expanded = Boolean(openToolIds[tool.id]);
              return (
                <div
                  key={tool.id}
                  className="rounded-lg border border-[var(--border-warm)] bg-[var(--bg-surface)] overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => toggleTool(tool.id)}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-[#faf8f4] cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" />
                      <span className="truncate font-code text-xs text-[var(--ink-primary)]">
                        {tool.summary}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {tool.status === "running" ? (
                        <span className="text-[11px] font-medium text-[var(--amber-fg)]">运行中…</span>
                      ) : (
                        <span
                          className="rounded px-1.5 py-0.5 font-code text-[11px]"
                          style={{
                            color: tool.exitCode === 0 ? "var(--sage-fg)" : "var(--brick-fg)",
                            backgroundColor: tool.exitCode === 0 ? "var(--sage-bg)" : "var(--brick-bg)",
                          }}
                        >
                          exit {tool.exitCode ?? 0}
                        </span>
                      )}
                      {expanded ? (
                        <ChevronDown className="h-3 w-3 text-[var(--ink-muted)]" />
                      ) : (
                        <ChevronRight className="h-3 w-3 text-[var(--ink-muted)]" />
                      )}
                    </div>
                  </button>

                  {expanded && (
                    <div className="border-t border-[var(--border-warm)]/70 bg-[var(--bg-code)] px-3 py-2.5 space-y-2">
                      {tool.command && (
                        <div className="font-code text-[11.5px] text-[var(--ink-secondary)] break-all">
                          $ {tool.command}
                        </div>
                      )}
                      {tool.output ? (
                        <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words font-code text-[11.5px] leading-relaxed text-[var(--ink-primary)]">
                          {tool.output}
                        </pre>
                      ) : (
                        <div className="text-[11.5px] text-[var(--ink-muted)] italic">（无标准输出）</div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Layer 3: Expandable Technical Diagnostics */}
            <div className="pt-1 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setDiagExpanded((v) => !v)}
                className="inline-flex items-center gap-1 text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)] cursor-pointer"
              >
                <Info className="h-3 w-3" />
                {diagExpanded ? "收起技术诊断" : "技术诊断与用量"}
              </button>
              {run.usage && (
                <span className="font-code text-[11px] text-[var(--ink-muted)]">
                  in {run.usage.inputTokens.toLocaleString()} (cache {run.usage.cachedInputTokens.toLocaleString()}) · out{" "}
                  {run.usage.outputTokens.toLocaleString()}
                </span>
              )}
            </div>

            {diagExpanded && (
              <div className="rounded-lg border border-[var(--border-warm)] bg-[var(--bg-code)] p-2.5 font-code text-[11px] text-[var(--ink-secondary)] space-y-1">
                <div>runId: {run.id}</div>
                <div>threadId: {providerThreadId ?? "尚未绑定"}</div>
                <div>
                  阶段耗时: 排队 {formatDuration(run.queueMs)} / 执行 {formatDuration(run.execMs)} / 收集{" "}
                  {formatDuration(run.collectMs)} · exitCode: {run.exitCode ?? "—"}
                </div>
                {trace.warnings.length > 0 && (
                  <div className="pt-1 text-[var(--amber-fg)]">
                    非致命告警: {trace.warnings.join(" | ")}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Assistant Editorial Answer */}
      {displayContent && (
        <div className="px-1">
          {assistantMessage?.deliveryStatus === "partial" && (
            <div className="mb-1.5 inline-flex items-center gap-1 rounded bg-[var(--umber-bg)] px-2 py-0.5 text-[11px] text-[var(--umber-fg)]">
              部分回复（任务未完整结束）
            </div>
          )}
          <MarkdownView content={displayContent} />
        </div>
      )}

      {/* Failure / Interrupted / Cancelled Feedback & Recovery Actions */}
      {(run.status === "failed" || run.status === "interrupted" || run.status === "cancelled") && (
        <div
          className="rounded-xl border px-4 py-3 text-xs space-y-2.5"
          style={{
            borderColor: run.status === "failed" ? "rgba(181,61,55,0.28)" : "var(--border-strong)",
            backgroundColor: run.status === "failed" ? "var(--brick-bg)" : "var(--umber-bg)",
            color: run.status === "failed" ? "var(--brick-fg)" : "var(--umber-fg)",
          }}
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-0.5 min-w-0">
              <div className="font-medium">
                {run.status === "cancelled"
                  ? "已按要求停止本轮执行"
                  : run.status === "interrupted"
                    ? "任务因服务重启中断"
                    : `执行未完成${run.errorCode ? `（${run.errorCode}）` : ""}`}
              </div>
              {run.errorMessage && (
                <p className="break-words opacity-90 leading-relaxed">{run.errorMessage}</p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => onRetryRun(run, false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-current/25 bg-white/80 px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] hover:bg-white transition cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              重试本轮
            </button>
            {run.errorCode === "THREAD_CORRUPTED" && (
              <button
                type="button"
                onClick={() => onRetryRun(run, true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] transition cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                保留工作区文件，开启新上下文继续
              </button>
            )}
          </div>
        </div>
      )}

      {/* Inline Deliverable Chips (Entry Point #1 for deliverables) */}
      {deliverables.length > 0 && (
        <div className="rounded-xl border border-[var(--border-warm)] bg-[var(--bg-sidebar)]/65 px-3.5 py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--ink-secondary)]">
              本轮交付成果（第 {roundIndex} 轮快照）
              {deliverables[0]?.completeness === "partial" && (
                <span className="ml-2 rounded bg-[var(--umber-bg)] px-1.5 py-0.5 text-[11px] text-[var(--umber-fg)]">
                  未完成成果
                </span>
              )}
            </span>
            {zipDeliverables.length > 0 && (
              <div className="flex items-center gap-1.5">
                {zipDeliverables.map((zip) => (
                  <button
                    key={zip.id}
                    type="button"
                    onClick={() => onDownloadFile(zip)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-warm)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition cursor-pointer"
                  >
                    <Archive className="h-3 w-3" />
                    下载 {zip.displayName}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {primaryDeliverables.map((file) => (
              <div
                key={file.id}
                className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-warm)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs shadow-[0_1px_2px_rgba(31,28,24,0.03)]"
              >
                {file.kind === "artifact_code" ? (
                  <FileCode2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                ) : (
                  <FileText className="h-3.5 w-3.5 text-[var(--sage-fg)]" />
                )}
                <span className="font-medium text-[var(--ink-primary)]">{file.displayName}</span>
                <span className="text-[11px] text-[var(--ink-muted)]">{formatBytes(file.size)}</span>
                {!isZipFile(file) && (
                  <button
                    type="button"
                    onClick={() => onPreviewFile(file)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-tint)] cursor-pointer"
                  >
                    <Eye className="h-3 w-3" />
                    {isHtmlArtifact(file) ? "运行预览" : "预览"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onDownloadFile(file)}
                  className="rounded p-1 text-[var(--ink-secondary)] hover:bg-[var(--bg-sidebar)] hover:text-[var(--ink-primary)] cursor-pointer"
                  title="下载文件"
                >
                  <Download className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function ChatPane({
  messages,
  runs,
  eventsByRun,
  files,
  providerThreadId,
  reconnecting,
  onPreviewFile,
  onDownloadFile,
  onRetryRun,
  onUseStarter,
}: ChatPaneProps) {
  const bottomRef = React.useRef<HTMLDivElement>(null);

  const userMessages = React.useMemo(
    () => messages.filter((m) => m.role === "user"),
    [messages],
  );
  const assistantByRun = React.useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) {
      if (m.role === "assistant") map.set(m.runId, m);
    }
    return map;
  }, [messages]);

  const runsByUserMsg = React.useMemo(() => {
    const map = new Map<string, Run[]>();
    for (const r of runs) {
      const list = map.get(r.userMessageId) ?? [];
      list.push(r);
      map.set(r.userMessageId, list);
    }
    return map;
  }, [runs]);

  const filesByRun = React.useMemo(() => {
    const map = new Map<string, FileInfo[]>();
    for (const f of files) {
      if (!f.runId) continue;
      const list = map.get(f.runId) ?? [];
      list.push(f);
      map.set(f.runId, list);
    }
    return map;
  }, [files]);

  const runIndexMap = React.useMemo(() => {
    const map = new Map<string, number>();
    runs.forEach((r, idx) => map.set(r.id, idx + 1));
    return map;
  }, [runs]);

  React.useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [userMessages.length, runs.length]);

  if (userMessages.length === 0) {
    return (
      <div className="flex-1 overflow-y-auto px-4 py-10">
        <div className="mx-auto flex max-w-[680px] flex-col items-center text-center pt-10 space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border-warm)] bg-[var(--bg-surface)] px-3.5 py-1 text-xs text-[var(--ink-secondary)]">
            <Wrench className="h-3.5 w-3.5 text-[var(--accent)]" />
            由真实 Codex CLI 驱动 · 独立持久化工作区
          </div>

          <div className="space-y-2.5">
            <h2 className="font-editorial text-3xl font-semibold tracking-tight text-[var(--ink-primary)]">
              今天想推进哪项工作？
            </h2>
            <p className="text-sm text-[var(--ink-secondary)] max-w-[500px] mx-auto leading-relaxed">
              交付一个小工具开发任务，或上传工作材料请助手分析整理。执行过程透明可查，成果按轮次留档，关闭页面后依然持续推进。
            </p>
          </div>

          <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2 pt-2 text-left">
            <button
              type="button"
              onClick={() =>
                onUseStarter(
                  "开发一个离线 CSV 数据检查小工具，保存为 code/index.html。用户能在浏览器选择 CSV，查看行数、列名、空值数量和指定数值列的合计；支持带引号和逗号的字段，对异常数字给出对应行号，不静默丢弃记录。不要依赖外部 CDN，界面使用中文，写入 code/README.md 并执行验证检查。",
                )
              }
              className="group rounded-2xl border border-[var(--border-warm)] bg-[var(--bg-surface)] p-4 hover:border-[var(--accent)]/60 hover:shadow-sm transition cursor-pointer"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)] group-hover:text-[var(--accent)]">
                <FileCode2 className="h-4 w-4 text-[var(--accent)]" />
                代码开发 · 离线 CSV 检查工具
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                生成单文件离线 HTML 工具与 README，完成后可直接在工作台沙箱运行预览，并多轮迭代新功能。
              </p>
            </button>

            <button
              type="button"
              onClick={() =>
                onUseStarter(
                  "读取 inputs/ 中上传的项目记录和工作项 CSV，整理一份项目进展报告。先用程序核对工作项总数和各状态数量，再整理进展、待办和阻塞；保存 outputs/report.md 和 outputs/action-items.csv，关键结论注明来源与行号，未明确负责人和日期标为待确认。",
                )
              }
              className="group rounded-2xl border border-[var(--border-warm)] bg-[var(--bg-surface)] p-4 hover:border-[var(--accent)]/60 hover:shadow-sm transition cursor-pointer"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)] group-hover:text-[var(--accent)]">
                <FileText className="h-4 w-4 text-[var(--sage-fg)]" />
                日常工作 · 材料核对与报告整理
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                点击下方上传 CSV / Markdown 材料，由助手用程序复算统计并产出可预览、可下载的结构化报告。
              </p>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6">
      <div className="mx-auto w-full max-w-[740px] space-y-8">
        {reconnecting && (
          <div className="rounded-xl border border-[var(--amber-fg)]/25 bg-[var(--amber-bg)] px-3.5 py-2 text-xs text-[var(--amber-fg)]">
            事件流连接短暂中断，正在自动重连并从断点补读进展…
          </div>
        )}

        {userMessages.map((userMsg) => {
          const linkedRuns = runsByUserMsg.get(userMsg.id) ?? [];
          const attachedIds = linkedRuns[0]?.fileIds ?? [];
          const attachedFiles = attachedIds
            .map((id) => files.find((f) => f.id === id))
            .filter((f): f is FileInfo => Boolean(f));

          return (
            <div key={userMsg.id} className="space-y-4">
              {/* User message editorial card */}
              <div className="flex justify-end">
                <div className="max-w-[88%] rounded-2xl border border-[var(--border-warm)] bg-[var(--bg-sidebar)] px-4 py-3 text-[14.5px] leading-relaxed text-[var(--ink-primary)] whitespace-pre-wrap">
                  {attachedFiles.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {attachedFiles.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => onPreviewFile(f)}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] text-[var(--ink-secondary)] hover:text-[var(--accent)] cursor-pointer"
                        >
                          <FileText className="h-3 w-3" />
                          {f.displayName}
                        </button>
                      ))}
                    </div>
                  )}
                  {userMsg.content}
                </div>
              </div>

              {/* Linked runs (original + retries grouped cleanly under the same user message) */}
              {linkedRuns.map((run) => (
                <RunBlock
                  key={run.id}
                  run={run}
                  roundIndex={runIndexMap.get(run.id) ?? 1}
                  assistantMessage={assistantByRun.get(run.id) ?? null}
                  events={eventsByRun[run.id] ?? []}
                  runFiles={filesByRun.get(run.id) ?? []}
                  providerThreadId={providerThreadId}
                  onPreviewFile={onPreviewFile}
                  onDownloadFile={onDownloadFile}
                  onRetryRun={onRetryRun}
                />
              ))}
            </div>
          );
        })}

        <div ref={bottomRef} />
      </div>
    </div>
  );
}
