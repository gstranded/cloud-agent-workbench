import assert from "node:assert/strict";
import path from "node:path";
import type { Repository } from "../../backend/src/domain/ports.js";
import { contract, assertCode } from "../support/harness.js";
import { session, run, insert, finish, file, T0, T1, T2, sha256 } from "../support/data.js";

function repoCase(id: number, title: string, body: (repo: Repository, directory: string) => void) {
  contract(`U-DB-${String(id).padStart(3, "0")} ${title}`, "createRepository", (impl, t, dir) => {
    const repo = impl.createRepository!(path.join(dir, "app.sqlite"));
    t.after(() => repo.close());
    repo.createSession(session());
    body(repo, dir);
  });
}
repoCase(1, "会话字段、空列表与未知 ID", (repo) => {
  assert.deepEqual(repo.getSession("s1"), { ...session(), latestRun: null, turnCount: 0 });
  assert.equal(repo.getSession("missing"), null);
  assert.equal(repo.getRun("missing"), null);
  assert.equal(repo.getFile("missing"), null);
  assert.deepEqual(repo.listMessages("s1"), []);
});
repoCase(2, "重复 sessionId 不覆盖既有记录", (repo) => {
  assert.throws(() => repo.createSession(session("s1", { title: "覆盖" })));
  assert.equal(repo.getSession("s1")?.title, "测试会话");
});
repoCase(3, "重命名保留线程、更新时间与中文", (repo) => {
  repo.bindThread("s1", "thread-a", T1);
  repo.renameSession("s1", "新标题 🚀", T2);
  assert.equal(repo.getSession("s1")?.title, "新标题 🚀");
  assert.equal(repo.getSession("s1")?.providerThreadId, "thread-a");
  assert.equal(repo.getSession("s1")?.updatedAt, T2);
});
repoCase(4, "线程绑定和显式清空", (repo) => {
  repo.bindThread("s1", "thread-a", T1);
  assert.equal(repo.getSession("s1")?.providerThreadId, "thread-a");
  repo.bindThread("s1", null, T2);
  assert.equal(repo.getSession("s1")?.providerThreadId, null);
});
repoCase(5, "排序按最近更新时间，查询不串会话", (repo) => {
  repo.createSession(session("s2", { updatedAt: T1 }));
  assert.equal(repo.listSessions()[0]?.id, "s2");
  repo.renameSession("s1", "置顶", T2);
  assert.equal(repo.listSessions()[0]?.id, "s1");
});
repoCase(6, "run 和 userMessage 原子写入", (repo) => {
  const r = insert(repo);
  assert.deepEqual(repo.getRun(r.id), r);
  assert.equal(repo.listMessages("s1").length, 1);
  assert.equal(repo.getSession("s1")?.turnCount, 1);
  assert.equal(repo.findRequest("s1", r.requestId)?.payloadHash, sha256(r.message));
});
repoCase(7, "同会话 queued 冲突后不留下用户消息", (repo) => {
  insert(repo);
  assert.throws(() => insert(repo, run("r2")), (e) => assertCode(e, "SESSION_BUSY"));
  assert.equal(repo.listRuns("s1").length, 1);
  assert.equal(repo.listMessages("s1").length, 1);
});
repoCase(8, "同会话 running 仍占据唯一活跃槽", (repo) => {
  insert(repo); repo.claimNextRun(T1);
  assert.throws(() => insert(repo, run("r2")), (e) => assertCode(e, "SESSION_BUSY"));
  assert.equal(repo.listMessages("s1").length, 1);
});
repoCase(9, "不同会话可以各有一个活跃任务", (repo) => {
  repo.createSession(session("s2")); insert(repo); insert(repo, run("r2", "s2"));
  assert.equal(repo.findActiveRun("s1")?.id, "r1");
  assert.equal(repo.findActiveRun("s2")?.id, "r2");
});
repoCase(10, "相同 requestId 在不同会话互不冲突", (repo) => {
  repo.createSession(session("s2")); insert(repo);
  insert(repo, run("r2", "s2", { requestId: "q_r1" }));
  assert.equal(repo.findRequest("s2", "q_r1")?.run.id, "r2");
});
repoCase(11, "终态后重复 requestId 仍由幂等唯一键拒绝", (repo) => {
  insert(repo); repo.claimNextRun(T1); repo.finishRun("r1", finish());
  assert.throws(
    () => insert(repo, run("r2", "s1", { requestId: "q_r1" })),
    (e) => assertCode(e, "IDEMPOTENCY_CONFLICT"),
  );
  assert.equal(repo.listMessages("s1").length, 1);
});
repoCase(12, "不存在会话的写入失败且无孤儿 run", (repo) => {
  assert.throws(() => insert(repo, run("orphan", "missing")));
  assert.equal(repo.getRun("orphan"), null);
  assert.deepEqual(repo.listMessages("missing"), []);
});
repoCase(13, "FIFO 使用时间顺序而非插入顺序", (repo) => {
  repo.createSession(session("s2"));
  insert(repo, run("newer", "s1", { createdAt: T1 }));
  insert(repo, run("older", "s2"));
  assert.equal(repo.claimNextRun(T2)?.id, "older");
  assert.equal(repo.claimNextRun(T2)?.id, "newer");
});
repoCase(14, "相同时间的 FIFO 使用稳定 ID", (repo) => {
  repo.createSession(session("s2"));
  insert(repo, run("z", "s1")); insert(repo, run("a", "s2"));
  assert.equal(repo.claimNextRun(T1)?.id, "a");
});
repoCase(15, "领取计算排队时长且不可重复领取", (repo) => {
  insert(repo);
  const claimed = repo.claimNextRun(T2);
  assert.equal(claimed?.queueMs, 2000);
  assert.equal(claimed?.startedAt, T2);
  assert.equal(claimed?.status, "running");
  assert.equal(repo.claimNextRun(T2), null);
});
repoCase(16, "时钟回拨不产生负排队时长", (repo) => {
  insert(repo, run("r1", "s1", { createdAt: T2 }));
  assert.equal(repo.claimNextRun(T0)?.queueMs, 0);
});
repoCase(17, "queued 取消立即终态且不能领取", (repo) => {
  insert(repo);
  const cancelled = repo.requestCancel("r1", T1);
  assert.equal(cancelled?.status, "cancelled");
  assert.equal(cancelled?.finishedAt, T1);
  assert.equal(repo.claimNextRun(T2), null);
});
repoCase(18, "running 取消只请求停止，保持第一次时间", (repo) => {
  insert(repo); repo.claimNextRun(T1);
  assert.equal(repo.requestCancel("r1", T1)?.status, "running");
  assert.equal(repo.requestCancel("r1", T2)?.cancelRequestedAt, T1);
});
repoCase(19, "取消与成功竞态最终不误报成功", (repo) => {
  insert(repo); repo.claimNextRun(T1); repo.requestCancel("r1", T1);
  repo.finishRun("r1", finish());
  assert.equal(repo.getRun("r1")?.status, "cancelled");
});
repoCase(20, "终态取消幂等，未知任务返回 null", (repo) => {
  insert(repo); repo.claimNextRun(T1); repo.finishRun("r1", finish());
  const before = repo.getRun("r1");
  assert.deepEqual(repo.requestCancel("r1", T2), before);
  assert.equal(repo.requestCancel("missing", T2), null);
});
repoCase(21, "错误阶段、用量与三阶段时间保持", (repo) => {
  insert(repo); repo.claimNextRun(T1);
  const usage = { inputTokens: 123, cachedInputTokens: 100, outputTokens: 7, reasoningOutputTokens: null };
  repo.finishRun("r1", finish({ status: "failed", execMs: 700, collectMs: 30,
    exitCode: 2, errorCode: "RUN_FAILED", errorStage: "execute", errorMessage: "失败", usage }));
  const r = repo.getRun("r1")!;
  assert.deepEqual(r.usage, usage);
  assert.deepEqual([r.queueMs, r.execMs, r.collectMs, r.errorCode, r.errorStage], [1000, 700, 30, "RUN_FAILED", "execute"]);
});
repoCase(22, "重试复用原用户消息，轮次不重复", (repo) => {
  insert(repo); repo.finishRun("r1", finish({ status: "failed" }));
  repo.insertRun({ run: run("r2", "s1", { userMessageId: "m_r1", retryOf: "r1" }),
    userMessage: null, payloadHash: "retry" });
  assert.equal(repo.listRuns("s1").length, 2);
  assert.equal(repo.listMessages("s1").length, 1);
  assert.equal(repo.getSession("s1")?.turnCount, 1);
});
repoCase(23, "助手 partial 消息与 user 消息顺序保持", (repo) => {
  insert(repo);
  repo.saveAssistantMessage({ id: "a1", sessionId: "s1", runId: "r1", role: "assistant",
    content: "中断前结果", deliveryStatus: "partial", createdAt: T1 });
  assert.deepEqual(repo.listMessages("s1").map((m) => [m.role, m.deliveryStatus]),
    [["user", "complete"], ["assistant", "partial"]]);
});
repoCase(24, "事件递增、深层 payload 保真、after 为排除游标", (repo) => {
  insert(repo);
  const payload = { text: "中文\n🌏", nested: { values: [1, null, true] } };
  for (let n = 1; n <= 5; n++) {
    assert.equal(repo.appendEvent("r1", { type: "message.completed", payload }, T1).seq, n);
  }
  assert.deepEqual(repo.listEvents("r1", 2).map((e) => e.seq), [3, 4, 5]);
  assert.deepEqual(repo.listEvents("r1", 0)[0]?.payload, payload);
});
repoCase(25, "分页读取超过单页的全量事件无漏项", (repo) => {
  insert(repo);
  for (let n = 0; n < 253; n++) repo.appendEvent("r1", { type: "tool.completed", payload: { n } }, T1);
  const all = [];
  let after = 0;
  for (;;) {
    const page = repo.listEvents("r1", after, 31);
    if (!page.length) break;
    all.push(...page); after = page.at(-1)!.seq;
  }
  assert.deepEqual(all.map((e) => e.seq), Array.from({ length: 253 }, (_, i) => i + 1));
});
repoCase(26, "每个 run 的事件序号独立，未知 run 不能追加", (repo) => {
  repo.createSession(session("s2")); insert(repo); insert(repo, run("r2", "s2"));
  assert.equal(repo.appendEvent("r1", { type: "run.queued", payload: {} }, T0).seq, 1);
  assert.equal(repo.appendEvent("r2", { type: "run.queued", payload: {} }, T0).seq, 1);
  assert.throws(() => repo.appendEvent("missing", { type: "run.queued", payload: {} }, T0));
});
repoCase(27, "替换 workspace 清单保留输入和不可变成果", (repo) => {
  repo.saveFiles([file(), file("old", { kind: "workspace" }), file("artifact", { kind: "artifact_output", runId: "r1" })]);
  repo.replaceWorkspaceFiles("s1", [file("new", { kind: "workspace" })]);
  assert.deepEqual(repo.listFiles("s1").map((f) => f.id).sort(), ["artifact", "f1", "new"]);
  repo.replaceWorkspaceFiles("s1", []);
  assert.deepEqual(repo.listFiles("s1").map((f) => f.id).sort(), ["artifact", "f1"]);
});
repoCase(28, "失败的文件批量写入事务整体回滚", (repo) => {
  assert.throws(() => repo.saveFiles([file(), file("orphan", { sessionId: "missing" })]));
  assert.equal(repo.getFile("f1"), null);
});
repoCase(29, "重启只标记 running，保留 queued 和终态", (repo) => {
  for (const id of ["s2", "s3"]) repo.createSession(session(id));
  insert(repo); insert(repo, run("r2", "s2")); insert(repo, run("r3", "s3"));
  repo.claimNextRun(T1); repo.claimNextRun(T1); repo.finishRun("r2", finish());
  assert.deepEqual(repo.recoverInterrupted(T2).map((r) => r.id), ["r1"]);
  assert.equal(repo.getRun("r1")?.status, "interrupted");
  assert.equal(repo.getRun("r3")?.status, "queued");
  assert.deepEqual(repo.recoverInterrupted(T2), []);
});
repoCase(30, "删除级联 run/messages/events/files，不影响其他会话", (repo) => {
  repo.createSession(session("s2")); insert(repo);
  repo.appendEvent("r1", { type: "run.queued", payload: {} }, T0); repo.saveFiles([file()]);
  repo.deleteSession("s1");
  assert.equal(repo.getRun("r1"), null);
  assert.deepEqual(repo.listMessages("s1"), []);
  assert.deepEqual(repo.listEvents("r1", 0), []);
  assert.deepEqual(repo.listFiles("s1"), []);
  assert.ok(repo.getSession("s2"));
});
contract("U-DB-031 关闭重开后 thread、run、事件和文件仍存在", "createRepository", (impl, t, dir) => {
  const db = path.join(dir, "persistent.sqlite");
  const first = impl.createRepository!(db);
  try {
    first.createSession(session()); first.bindThread("s1", "thread-a", T1);
    insert(first); first.appendEvent("r1", { type: "run.queued", payload: {} }, T0);
    first.saveFiles([file()]);
  } finally { first.close(); }
  const second = impl.createRepository!(db); t.after(() => second.close());
  assert.equal(second.getSession("s1")?.providerThreadId, "thread-a");
  assert.equal(second.getRun("r1")?.status, "queued");
  assert.equal(second.listEvents("r1", 0).length, 1);
  assert.equal(second.getFile("f1")?.sha256, sha256("abc"));
});
contract("U-DB-032 两个数据库连接领取不会重复领取同一 run", "createRepository", (impl, t, dir) => {
  const db = path.join(dir, "multi.sqlite");
  const a = impl.createRepository!(db), b = impl.createRepository!(db);
  t.after(() => { a.close(); b.close(); });
  a.createSession(session()); a.createSession(session("s2"));
  insert(a); insert(a, run("r2", "s2"));
  assert.equal(a.claimNextRun(T1)?.id, "r1");
  assert.equal(b.claimNextRun(T1)?.id, "r2");
  assert.equal(a.claimNextRun(T1), null);
});
