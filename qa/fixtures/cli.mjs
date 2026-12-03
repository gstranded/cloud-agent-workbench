// 确定性的本地子进程夹具；不是 Codex，不发送模型请求。
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const mode = process.argv[2] ?? "success";
const line = (event) => process.stdout.write(JSON.stringify(event) + "\n");
const started = { type: "thread.started", thread_id: "qa-thread" };
const message = { type: "item.completed", item: { id: "m1", type: "agent_message", text: "中文结果 🌏" } };
const completed = { type: "turn.completed", usage: { input_tokens: 12, cached_input_tokens: 3, output_tokens: 4 } };
if (mode === "child") {
  writeFileSync(process.argv[3], "ready");
  setInterval(() => {}, 1000);
} else if (mode === "descendants") {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "child", process.argv[3] + ".ready"], { stdio: "ignore" });
  writeFileSync(process.argv[3], String(child.pid));
  line(started);
  setInterval(() => {}, 1000);
} else if (mode === "hang" || mode === "ignore-term") {
  if (mode === "ignore-term") process.on("SIGTERM", () => {});
  line(started);
  setInterval(() => {}, 1000);
} else if (mode === "chunks") {
  const bytes = Buffer.from(JSON.stringify(message) + "\r\n" + JSON.stringify(completed) + "\n");
  for (let i = 0; i < bytes.length; i++) {
    process.stdout.write(bytes.subarray(i, i + 1));
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
} else if (mode === "no-newline") {
  line(message); process.stdout.write(JSON.stringify(completed));
} else if (mode === "invalid") {
  process.stdout.write("{broken-json}\n"); line(completed);
} else if (mode === "blank") {
  process.stdout.write("\n\r\n"); line(message); line(completed);
} else if (mode === "missing-completed") {
  line(message);
} else if (mode === "nonzero") {
  line(message); line(completed); process.exitCode = 7;
} else if (mode === "fatal") {
  line({ type: "turn.failed", error: { message: "upstream failure" } }); process.exitCode = 1;
} else if (mode === "warning") {
  line({ type: "item.completed", item: { id: "warning", type: "error", message: "Model metadata not found" } });
  line(message); line(completed);
} else if (mode === "stderr") {
  process.stderr.write("qa-only-secret\n"); line(message); line(completed);
} else if (mode === "stderr-large") {
  process.stderr.write("E".repeat(2 * 1024 * 1024)); line(completed);
} else if (mode === "oversize-line") {
  process.stdout.write("X".repeat(1024 * 1024 + 1) + "\n");
} else if (mode === "args") {
  line({ type: "item.completed", item: { type: "agent_message", id: "args", text: process.argv[3] } }); line(completed);
} else if (mode === "stdin") {
  let input = ""; for await (const chunk of process.stdin) input += chunk;
  line({ type: "item.completed", item: { type: "agent_message", id: "stdin", text: input } }); line(completed);
} else {
  line(started); line(message); line(completed);
}
