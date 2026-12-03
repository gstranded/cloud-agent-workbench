import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { AgentAdapter } from "../../backend/src/domain/ports.js";
import { contract } from "../support/harness.js";

// 合成夹具来自已记录的 CLI 格式；不宣称是保留的原始线上样本。
const KEY = "qa-synthetic-key-never-real";
function agentCase(id: number, title: string, body: (agent: AgentAdapter, dir: string) => Promise<void> | void,
  options: { key?: boolean; baseUrl?: string } = {}) {
  contract(`U-CLI-${String(id).padStart(3, "0")} ${title}`, "createAgent", async (impl, _t, dir) => {
    const agent = impl.createAgent!({ baseUrl: options.baseUrl ?? "https://showmevibecode.up.railway.app/api/model/v1",
      model: "linext-5.3-luna", apiKey: options.key === false ? undefined : KEY, executable: process.execPath });
    await body(agent, dir);
  });
}
agentCase(1, "凭据缺失明确报告未配置", (agent) => {
  assert.equal(agent.configured().ready, false); assert.ok(agent.configured().missing.length > 0);
}, { key: false });
agentCase(2, "凭据齐全且 model/provider 可查询", (agent) => {
  assert.equal(agent.configured().ready, true);
  assert.equal(agent.provider, "codex"); assert.equal(agent.model, "linext-5.3-luna");
});
agentCase(3, "配置不含明文密钥并禁用远端工具", async (agent, dir) => {
  await agent.prepareSessionConfig(dir);
  const config = await readFile(path.join(dir, "config.toml"), "utf8");
  assert.ok(!config.includes(KEY));
  assert.match(config, /env_key\s*=\s*"AGENT_API_KEY"/);
  assert.match(config, /web_search\s*=\s*"disabled"/);
  assert.match(config, /\[agents\]\s*\n\s*enabled\s*=\s*false/);
  assert.match(config, /wire_api\s*=\s*"responses"/);
  assert.equal((config.match(/\/api\/model\/v1/g) ?? []).length, 1);
});
agentCase(4, "初始化目录只保存配置，不能创建 auth.json", async (agent, dir) => {
  await agent.prepareSessionConfig(dir);
  assert.ok(!(await readdir(dir)).includes("auth.json"));
  assert.ok((await stat(path.join(dir, "config.toml"))).isFile());
});
agentCase(5, "首轮 exec 用 cwd、独立 CODEX_HOME 和 stdin", (agent, dir) => {
  const prompt = "创建文件\n`hello` $(literal)";
  const v = agent.buildInvocation({ workspace: path.join(dir, "workspace"), stateDirectory: path.join(dir, "cli"),
    threadId: null, prompt });
  assert.equal(v.args[0], "exec"); assert.ok(v.args.includes("--json"));
  assert.ok(v.args.includes("--skip-git-repo-check"));
  assert.ok(v.args.includes("--dangerously-bypass-approvals-and-sandbox"));
  assert.equal(v.cwd, path.join(dir, "workspace"));
  assert.equal(v.env.CODEX_HOME, path.join(dir, "cli"));
  assert.equal(v.env.AGENT_API_KEY, KEY); assert.equal(v.stdin, prompt);
  assert.ok(!v.args.includes(KEY));
});
agentCase(6, "resume 指定 thread，不能使用 -C/--last", (agent, dir) => {
  const v = agent.buildInvocation({ workspace: dir, stateDirectory: path.join(dir, "cli"),
    threadId: "thread-exact", prompt: "继续" });
  assert.deepEqual(v.args.slice(0, 2), ["exec", "resume"]);
  assert.ok(v.args.includes("thread-exact"));
  assert.ok(!v.args.includes("-C") && !v.args.includes("--last"));
  assert.equal(v.cwd, dir);
});
agentCase(7, "两会话调用环境互不覆盖", (agent, dir) => {
  const a = agent.buildInvocation({ workspace: `${dir}/a`, stateDirectory: `${dir}/a-cli`, threadId: null, prompt: "A" });
  const b = agent.buildInvocation({ workspace: `${dir}/b`, stateDirectory: `${dir}/b-cli`, threadId: null, prompt: "B" });
  assert.notEqual(a.env.CODEX_HOME, b.env.CODEX_HOME);
  assert.equal(a.stdin, "A");
});
agentCase(8, "精确密钥及 Authorization 不进入公开事件", (agent) => {
  const redacted = agent.redact(`error: ${KEY}; Authorization: Bearer ${KEY}`);
  assert.ok(!redacted.includes(KEY));
  assert.match(agent.redact("正常的中文内容"), /正常的中文内容/);
});
const events: Array<[string, unknown, string]> = [
  ["线程绑定", { type: "thread.started", thread_id: "thread-a" }, "thread.bound"],
  ["轮次开始", { type: "turn.started" }, "run.started"],
  ["最终消息", { type: "item.completed", item: { id: "m1", type: "agent_message", text: "你好🌏" } }, "message.completed"],
  ["工具开始", { type: "item.started", item: { id: "t1", type: "command_execution", command: "wc -c hello.txt" } }, "tool.started"],
  ["工具完成", { type: "item.completed", item: { id: "t1", type: "command_execution", command: "wc", aggregated_output: "4", exit_code: 0 } }, "tool.completed"],
  ["工作区变化", { type: "item.completed", item: { id: "f1", type: "file_change", changes: [{ path: "hello.txt", kind: "add" }] } }, "workspace.changed"],
  ["轮次完成", { type: "turn.completed", usage: { input_tokens: 12, cached_input_tokens: 7, output_tokens: 3 } }, "turn.completed"],
  ["元数据告警", { type: "item.completed", item: { id: "e1", type: "error", message: "Model metadata not found" } }, "diagnostic.warning"],
  ["致命轮次失败", { type: "turn.failed", error: { message: "model refused" } }, "run.error"],
  ["顶层错误", { type: "error", message: "transport failure" }, "run.error"],
];
for (const [i, [title, raw, expected]] of events.entries()) {
  agentCase(9 + i, `归一化 ${title}`, (agent) => {
    const normalized = agent.normalizeEvent(raw);
    assert.ok(normalized.some((e) => e.type === expected), JSON.stringify(normalized));
    if (expected === "diagnostic.warning") assert.ok(normalized.every((e) => e.type !== "run.error"));
  });
}
agentCase(19, "工具非零退出不是 Agent 致命失败", (agent) => {
  const e = agent.normalizeEvent({ type: "item.completed", item: { id: "t1", type: "command_execution",
    command: "false", aggregated_output: "err", exit_code: 1 } });
  assert.ok(e.some((v) => v.type === "tool.completed"));
  assert.ok(e.every((v) => v.type !== "run.error"));
});
for (const [i, raw] of [null, [], "plain", 42, {}, { type: "item.completed" }, { type: "item.completed", item: null }].entries()) {
  agentCase(20 + i, `缺字段/非法对象 ${i + 1} 不使适配器崩溃`, (agent) => {
    const normalized = agent.normalizeEvent(raw);
    assert.ok(Array.isArray(normalized));
    for (const e of normalized) { assert.equal(typeof e.type, "string"); assert.equal(typeof e.payload, "object"); }
  });
}
agentCase(27, "未知事件不误判为完成或致命错误", (agent) => {
  const events = agent.normalizeEvent({ type: "future.new_event", value: "new" });
  assert.ok(events.every((e) => e.type !== "turn.completed" && e.type !== "run.error"));
});
agentCase(28, "事件 payload 中的真实配置密钥也被脱敏", (agent) => {
  const events = agent.normalizeEvent({ type: "item.completed", item: { id: "m1", type: "agent_message", text: KEY } });
  // 适配器输出也不能携带密钥；Runner 的独立脱敏另有回归。
  assert.ok(!JSON.stringify(events).includes(KEY));
});
