import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExecutionResult, Invocation } from "../../backend/src/domain/ports.js";
import type { AgentEvent } from "../../contracts/src/index.js";
import { contract, eventually } from "../support/harness.js";
import { fixtureNormalize } from "../support/events.js";

const fixture = fileURLToPath(new URL("../fixtures/cli.mjs", import.meta.url));
function runnerCase(id: number, title: string, mode: string,
  check: (result: ExecutionResult, events: AgentEvent[], dir: string) => void | Promise<void>,
  options: { abort?: boolean; timeoutMs?: number; executable?: string; args?: (dir: string) => string[]; stdin?: string } = {}) {
  contract(`U-RUN-${String(id).padStart(3, "0")} ${title}`, "createRunner", async (impl, _t, dir) => {
    const runner = impl.createRunner!({ timeoutMs: options.timeoutMs ?? 5000, idleTimeoutMs: 3000, killGraceMs: 100 });
    const controller = new AbortController();
    const events: AgentEvent[] = [];
    const invocation: Invocation = { executable: options.executable ?? process.execPath,
      args: [fixture, mode, ...(options.args?.(dir) ?? [])], cwd: dir,
      env: { PATH: process.env.PATH ?? "", QA_TOKEN: "qa-only-secret" }, stdin: options.stdin ?? "" };
    const promise = runner.execute({ invocation, normalize: fixtureNormalize,
      redact: (text) => text.replaceAll("qa-only-secret", "[REDACTED]"),
      onEvent: (event) => { events.push(event); }, signal: controller.signal });
    const timer = options.abort ? setTimeout(() => controller.abort(), 300) : undefined;
    try { await check(await promise, events, dir); }
    finally { if (timer) clearTimeout(timer); }
  });
}
runnerCase(1, "真实子进程正常完成并汇总结果", "success", (r, e) => {
  assert.equal(r.exitCode, 0); assert.equal(r.completed, true);
  assert.equal(r.fatal, false); assert.equal(r.lastMessage, "中文结果 🌏");
  assert.equal(r.usage?.inputTokens, 12);
  assert.ok(e.some((v) => v.type === "thread.bound"));
});
runnerCase(2, "跨 chunk/UTF-8 字符及 CRLF 不丢字", "chunks", (r) => {
  assert.equal(r.lastMessage, "中文结果 🌏"); assert.equal(r.completed, true);
});
runnerCase(3, "末尾无换行的 JSONL 仍处理", "no-newline", (r) => {
  assert.equal(r.completed, true); assert.equal(r.lastMessage, "中文结果 🌏");
});
runnerCase(4, "空行不会导致协议失败", "blank", (r) => {
  assert.equal(r.completed, true); assert.equal(r.fatal, false);
});
runnerCase(5, "非法 JSON 必须作为协议故障或明确诊断", "invalid", (r, e) => {
  assert.ok(r.fatal || e.some((v) => ["diagnostic.warning", "diagnostic.unknown", "run.error"].includes(v.type)));
});
runnerCase(6, "exit 0 但无 turn.completed 不标完成", "missing-completed", (r) => {
  assert.equal(r.exitCode, 0); assert.equal(r.completed, false);
});
runnerCase(7, "已收到完成事件但非零退出保留非零值", "nonzero", (r) => {
  assert.equal(r.exitCode, 7); assert.equal(r.completed, true);
});
runnerCase(8, "turn.failed 是致命失败", "fatal", (r) => {
  assert.equal(r.fatal, true); assert.equal(r.completed, false);
});
runnerCase(9, "metadata warning 不使成功任务失败", "warning", (r, e) => {
  assert.equal(r.fatal, false); assert.equal(r.completed, true);
  assert.ok(e.some((v) => v.type === "diagnostic.warning"));
});
runnerCase(10, "stderr 在结果返回前脱敏", "stderr", (r) => {
  assert.ok(!r.stderr.includes("qa-only-secret")); assert.match(r.stderr, /REDACTED/);
});
runnerCase(11, "大量 stderr 不死锁且采集有上限", "stderr-large", (r) => {
  assert.equal(r.completed, true); assert.ok(Buffer.byteLength(r.stderr) <= 1024 * 1024);
});
runnerCase(12, "超过 1 MiB 的单行不能无界缓存", "oversize-line", (r, e) => {
  assert.ok(r.fatal || e.some((v) => v.type === "run.error" || v.type === "diagnostic.warning"));
  assert.ok(Buffer.byteLength(JSON.stringify(e)) < 4096);
});
runnerCase(13, "整体超时能够结束挂起子进程", "hang", (r) => {
  assert.equal(r.timedOut, true); assert.equal(r.cancelled, false);
  assert.ok(r.elapsedMs < 2500);
}, { timeoutMs: 350 });
runnerCase(14, "主动取消挂起子进程", "hang", (r) => {
  assert.equal(r.cancelled, true); assert.equal(r.timedOut, false);
}, { abort: true });
runnerCase(15, "忽略 SIGTERM 的进程升级 SIGKILL 后退出", "ignore-term", (r) => {
  assert.equal(r.cancelled, true); assert.ok(r.elapsedMs < 2500);
}, { abort: true });
runnerCase(16, "取消同时回收孙进程，避免只杀父 PID", "descendants", async (r, _e, dir) => {
  assert.equal(r.cancelled, true);
  const pid = Number(await readFile(path.join(dir, "child.pid"), "utf8"));
  assert.equal(await readFile(path.join(dir, "child.pid.ready"), "utf8"), "ready");
  assert.ok(Number.isInteger(pid) && pid > 1);
  try {
    await eventually(() => {
      try { process.kill(pid, 0); return false; }
      catch (e) { return (e as NodeJS.ErrnoException).code === "ESRCH"; }
    }, 1500, "孙进程退出");
  } finally {
    try { process.kill(pid, "SIGKILL"); } catch { /* 已回收 */ }
  }
}, { abort: true, args: (dir) => [path.join(dir, "child.pid")] });
runnerCase(17, "prompt 经 stdin 保留特殊字符和换行", "stdin", (r) => {
  assert.equal(r.lastMessage, "第一行\n`literal` $(literal) 🌏");
}, { stdin: "第一行\n`literal` $(literal) 🌏" });
runnerCase(18, "参数 shell 元字符作为文本，不触发外部命令", "args", async (r, _e, dir) => {
  assert.match(r.lastMessage, /\$\(touch/);
  await assert.rejects(access(path.join(dir, "injected")));
}, { args: (dir) => [`$(touch ${path.join(dir, "injected")})`] });
runnerCase(19, "不存在的可执行文件返回可诊断失败", "success", (r) => {
  assert.ok(r.fatal || r.exitCode !== 0);
  assert.equal(r.completed, false);
}, { executable: "/nonexistent/cloud-agent-qa-cli" });
