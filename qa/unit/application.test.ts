import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Repository } from "../../backend/src/domain/ports.js";
import type { QaApplication } from "../support/implementation.js";
import { contract, eventually, assertCode } from "../support/harness.js";
import { ControlledAgent, ControlledRunner, ControlledWorkspace } from "../support/controlled.js";
import { sha256, T0 } from "../support/data.js";

interface Context {
  app: QaApplication; repo: Repository; runner: ControlledRunner;
  workspace: ControlledWorkspace; agent: ControlledAgent;
}
const request = (message = "测试任务", overrides = {}) => ({ requestId: randomUUID(), message, fileIds: [], ...overrides });
function appCase(id: number, title: string, body: (c: Context) => Promise<void>, concurrency = 2) {
  contract(`U-APP-${String(id).padStart(3, "0")} ${title}`, "createApplication", async (impl, t, dir) => {
    assert.ok(impl.createRepository, "应用测试需要 Repository 装配");
    const repo = impl.createRepository(path.join(dir, "app.sqlite"));
    const runner = new ControlledRunner(), workspace = new ControlledWorkspace(), agent = new ControlledAgent();
    let nextId = 0;
    let clock = Date.parse(T0);
    const app = impl.createApplication!({ repository: repo, workspace, runner, agent,
      primitives: { id: () => `qa_${(++nextId).toString().padStart(8, "0")}`,
        now: () => new Date(clock++).toISOString(), hash: sha256 }, maxConcurrentRuns: concurrency });
    t.after(async () => { runner.releaseAll(); await app.close(); repo.close(); });
    await app.start();
    await body({ app, repo, runner, workspace, agent });
  });
}
appCase(1, "创建会话初始化工作区且不启动模型", async ({ app, repo, runner }) => {
  const s = await app.createSession("新会话");
  assert.equal(repo.getSession(s.id)?.title, "新会话");
  assert.equal(runner.calls.length, 0);
});
appCase(2, "重复完全相同请求返回同一 run 和一条用户消息", async ({ app, repo, runner }) => {
  const s = await app.createSession("幂等"); const q = request();
  const a = await app.submit(s.id, q), b = await app.submit(s.id, q);
  assert.equal(a.id, b.id); assert.equal(repo.listMessages(s.id).filter((m) => m.role === "user").length, 1);
  await eventually(() => runner.calls.length === 1);
});
appCase(3, "相同 requestId 不同内容返回 409 冲突", async ({ app, repo }) => {
  const s = await app.createSession("冲突"); const q = request();
  await app.submit(s.id, q);
  await assert.rejects(app.submit(s.id, { ...q, message: "改内容" }), (e) => assertCode(e, "IDEMPOTENCY_CONFLICT"));
  assert.equal(repo.listRuns(s.id).length, 1);
});
appCase(4, "同会话新请求忙时拒绝且不留下消息", async ({ app, repo }) => {
  const s = await app.createSession("串行"); await app.submit(s.id, request());
  await assert.rejects(app.submit(s.id, request("第二条")), (e) => assertCode(e, "SESSION_BUSY"));
  assert.equal(repo.listMessages(s.id).filter((m) => m.role === "user").length, 1);
});
appCase(5, "默认两个槽，第三会话排队并自动接续", async ({ app, runner }) => {
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const s = await app.createSession(`并发${i}`); runs.push(await app.submit(s.id, request()));
  }
  await eventually(() => runner.calls.length === 2);
  assert.equal((await app.getRun(runs[2]!.id))?.status, "queued");
  runner.finish(0); await eventually(() => runner.calls.length === 3);
  assert.equal(runner.peak, 2);
});
appCase(6, "配置一个槽保持 FIFO", async ({ app, runner }) => {
  for (const name of ["first", "second", "third"]) {
    const s = await app.createSession(name); await app.submit(s.id, request(name));
  }
  await eventually(() => runner.calls.length === 1);
  assert.ok(runner.calls[0]!.options.invocation.stdin.endsWith("first"));
  runner.finish(0); await eventually(() => runner.calls.length === 2);
  assert.ok(runner.calls[1]!.options.invocation.stdin.endsWith("second"));
  runner.finish(1); await eventually(() => runner.calls.length === 3);
  assert.ok(runner.calls[2]!.options.invocation.stdin.endsWith("third"));
  assert.equal(runner.peak, 1);
}, 1);
appCase(7, "queued 取消后不启动 runner", async ({ app, runner }) => {
  const a = await app.createSession("A"), b = await app.createSession("B");
  await app.submit(a.id, request()); const queued = await app.submit(b.id, request());
  await app.cancel(queued.id); runner.finish(0);
  await eventually(async () => (await app.getRun(queued.id))?.status === "cancelled");
  assert.equal(runner.calls.length, 1);
}, 1);
appCase(8, "running 取消触发 AbortSignal 且保存 partial", async ({ app, runner, workspace }) => {
  const s = await app.createSession("取消"); const r = await app.submit(s.id, request());
  await eventually(() => runner.calls.length === 1); await app.cancel(r.id);
  await eventually(async () => (await app.getRun(r.id))?.status === "cancelled");
  assert.equal(runner.calls[0]!.options.signal.aborted, true);
  assert.ok(workspace.collected.some((v) => v.run.id === r.id && v.partial));
});
const outcomes: Array<[string, Record<string, unknown>]> = [
  ["exit 非零", { exitCode: 7 }], ["无完成事件", { completed: false }],
  ["致命事件", { fatal: true }], ["整体超时", { timedOut: true, completed: false }],
];
for (const [i, [title, overrides]] of outcomes.entries()) {
  appCase(9 + i, `${title} 最终不显示成功`, async ({ app, runner }) => {
    const s = await app.createSession("失败"); const r = await app.submit(s.id, request());
    await eventually(() => runner.calls.length === 1); runner.finish(0, overrides);
    await eventually(async () => (await app.getRun(r.id))?.status === "failed");
  });
}
appCase(13, "成功收集成果后落终态并有真实阶段耗时", async ({ app, runner, workspace }) => {
  const s = await app.createSession("成功"); const r = await app.submit(s.id, request());
  await eventually(() => runner.calls.length === 1); runner.finish(0);
  await eventually(async () => (await app.getRun(r.id))?.status === "succeeded");
  const saved = (await app.getRun(r.id))!;
  for (const ms of [saved.queueMs, saved.execMs, saved.collectMs]) assert.ok(typeof ms === "number" && ms >= 0);
  assert.ok(workspace.collected.some((v) => v.run.id === r.id && !v.partial));
});
appCase(14, "下一轮显式 resume 已绑定线程并保持工作区", async ({ app, runner }) => {
  const s = await app.createSession("续聊"); const first = await app.submit(s.id, request());
  await eventually(() => runner.calls.length === 1); runner.finish(0);
  await eventually(async () => (await app.getRun(first.id))?.status === "succeeded");
  await app.submit(s.id, request("继续"));
  await eventually(() => runner.calls.length === 2);
  assert.deepEqual(runner.calls[1]!.options.invocation.args, ["exec", "resume", "qa-thread-1"]);
  assert.equal(runner.calls[0]!.options.invocation.cwd, runner.calls[1]!.options.invocation.cwd);
});
appCase(15, "缺配置可建会话和查历史，不能伪造执行成功", async ({ app, agent, runner }) => {
  agent.ready = false; const s = await app.createSession("缺配置");
  await assert.rejects(app.submit(s.id, request()), (e) => assertCode(e, "CONFIG_MISSING"));
  assert.equal((await app.getMessages(s.id)).messages.length, 0);
  assert.equal(runner.calls.length, 0);
});
appCase(16, "活跃会话删除被拒绝，终态后可删除目录和记录", async ({ app, runner, workspace, repo }) => {
  const s = await app.createSession("删除"); const r = await app.submit(s.id, request());
  await assert.rejects(app.deleteSession(s.id), (e) => assertCode(e, "SESSION_BUSY"));
  await eventually(() => runner.calls.length === 1); runner.finish(0);
  await eventually(async () => (await app.getRun(r.id))?.status === "succeeded");
  await app.deleteSession(s.id); assert.equal(repo.getSession(s.id), null);
  assert.ok(workspace.removed.includes(s.id));
});
appCase(17, "外会话附件不能引用", async ({ app, repo }) => {
  const s = await app.createSession("A"), b = await app.createSession("B");
  repo.saveFiles([{ id: "foreign", sessionId: b.id, runId: null, kind: "input", relativePath: "inputs/a.txt",
    displayName: "a.txt", mime: "text/plain", size: 1, sha256: sha256("x"),
    completeness: "complete", createdAt: new Date().toISOString() }]);
  await assert.rejects(app.submit(s.id, request("使用附件", { fileIds: ["foreign"] })));
  assert.equal(repo.listRuns(s.id).length, 0);
});
appCase(18, "取消终态请求不会改写成功记录", async ({ app, runner }) => {
  const s = await app.createSession("幂等取消"); const r = await app.submit(s.id, request());
  await eventually(() => runner.calls.length === 1); runner.finish(0);
  await eventually(async () => (await app.getRun(r.id))?.status === "succeeded");
  assert.equal((await app.cancel(r.id)).status, "succeeded");
});
appCase(19, "重试生成新 run 但复用原用户消息", async ({ app, runner, repo }) => {
  const s = await app.createSession("重试"); const r = await app.submit(s.id, request());
  await eventually(() => runner.calls.length === 1); runner.finish(0, { fatal: true });
  await eventually(async () => (await app.getRun(r.id))?.status === "failed");
  const retried = await app.submit(s.id, request(r.message, { retryOf: r.id }));
  assert.notEqual(retried.id, r.id); assert.equal(retried.retryOf, r.id);
  assert.equal(repo.listMessages(s.id).filter((m) => m.role === "user").length, 1);
});
appCase(20, "显式 resetThread 保持工作区并采用首轮 exec", async ({ app, runner }) => {
  const s = await app.createSession("清上下文"); const r = await app.submit(s.id, request());
  await eventually(() => runner.calls.length === 1); runner.finish(0);
  await eventually(async () => (await app.getRun(r.id))?.status === "succeeded");
  await app.submit(s.id, request("新上下文", { resetThread: true }));
  await eventually(() => runner.calls.length === 2);
  assert.deepEqual(runner.calls[1]!.options.invocation.args, ["exec"]);
  assert.equal(runner.calls[1]!.options.invocation.cwd, runner.calls[0]!.options.invocation.cwd);
});
