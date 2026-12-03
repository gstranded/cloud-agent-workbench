import React from "react";
import { Plus, Trash2, CheckCircle2, AlertTriangle, Loader2 } from "lucide-react";
import type { Health, Session } from "@cloud-agent/contracts";
import { isActiveRun } from "@cloud-agent/contracts";
import { formatRelativeTime, StatusBadge } from "../../shared/ui";

interface SidebarProps {
  sessions: Session[];
  selectedSessionId: string | null;
  health: Health | null;
  creating: boolean;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onDelete: (id: string) => void;
}

export function Sidebar({
  sessions,
  selectedSessionId,
  health,
  creating,
  onSelect,
  onCreate,
  onDelete,
}: SidebarProps) {
  return (
    <aside className="flex h-full w-[264px] shrink-0 flex-col border-r border-[var(--border-warm)] bg-[var(--bg-sidebar)]">
      {/* Brand header */}
      <div className="flex items-center justify-between px-4 pt-5 pb-3">
        <div>
          <h1 className="font-editorial text-[19px] font-semibold tracking-tight text-[var(--ink-primary)] leading-tight">
            云端工作台
          </h1>
          <p className="text-[11.5px] text-[var(--ink-secondary)] mt-0.5">
            Agent 协作与交付空间
          </p>
        </div>
      </div>

      {/* New session CTA */}
      <div className="px-3 pb-3">
        <button
          type="button"
          data-testid="session-new"
          onClick={onCreate}
          disabled={creating}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-3.5 py-2.5 text-sm font-medium text-white shadow-xs transition hover:bg-[var(--accent-hover)] disabled:opacity-60 cursor-pointer"
        >
          {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          新建会话
        </button>
      </div>

      {/* Session list */}
      <div data-testid="session-list" className="flex-1 overflow-y-auto px-2.5 pb-4 space-y-1">
        <div className="px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
          历史工作（{sessions.length}）
        </div>
        {sessions.length === 0 ? (
          <div className="mx-1 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]/60 p-4 text-center text-xs text-[var(--ink-secondary)]">
            还没有会话，点击上方按钮开启第一项工作。
          </div>
        ) : (
          sessions.map((session) => {
            const active = session.id === selectedSessionId;
            const latest = session.latestRun;
            const busy = latest ? isActiveRun(latest.status) : false;

            return (
              <div
                key={session.id}
                data-testid={`session-${session.id}`}
                aria-current={active ? "true" : undefined}
                onClick={() => onSelect(session.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(session.id);
                  }
                }}
                className={`group relative flex flex-col gap-1.5 rounded-xl px-3 py-2.5 text-left transition cursor-pointer border ${
                  active
                    ? "bg-[var(--bg-surface)] border-[var(--border-strong)] shadow-[0_1px_2px_rgba(31,28,24,0.04)]"
                    : "border-transparent hover:bg-[var(--bg-surface)]/65"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span
                    className={`line-clamp-2 text-[13.5px] leading-snug ${
                      active ? "font-semibold text-[var(--ink-primary)]" : "font-medium text-[var(--ink-primary)]/90"
                    }`}
                  >
                    {session.title}
                  </span>
                  {!busy && (
                    <button
                      type="button"
                      title="删除会话"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete(session.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 rounded-md p-1 text-[var(--ink-muted)] hover:bg-[var(--brick-bg)] hover:text-[var(--brick-fg)] transition cursor-pointer shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] text-[var(--ink-muted)]">
                    {formatRelativeTime(session.updatedAt)}
                    {session.turnCount > 0 ? ` · ${session.turnCount} 轮` : ""}
                  </span>
                  {latest && (
                    <StatusBadge
                      status={latest.status}
                      cancelRequested={Boolean(latest.cancelRequestedAt)}
                      compact
                    />
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Footer health indicator */}
      <div className="border-t border-[var(--border-warm)] px-3.5 py-2.5 bg-[var(--bg-sidebar)]">
        {health ? (
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5 min-w-0">
              {health.status === "ok" ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--sage-fg)]" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--amber-fg)]" />
              )}
              <span className="truncate text-[var(--ink-secondary)]">
                {health.status === "ok"
                  ? `${health.agent.version ?? "Codex 就绪"}`
                  : !health.configured
                    ? "待配置 API 凭据"
                    : "运行时异常"}
              </span>
            </div>
            <span className="font-code text-[11px] text-[var(--ink-muted)] shrink-0">
              {health.activeRuns}/{health.maxConcurrentRuns}
            </span>
          </div>
        ) : (
          <div className="text-xs text-[var(--ink-muted)]">正在连接服务端…</div>
        )}
      </div>
    </aside>
  );
}
