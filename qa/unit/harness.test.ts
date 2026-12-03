import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const tsx = fileURLToPath(new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url));
function gate(strict: boolean, contents: string) {
  const directory = mkdtempSync(path.join(tmpdir(), "cloud-agent-gate-"));
  const adapter = path.join(directory, "adapter.mjs");
  try {
    writeFileSync(adapter, contents);
    const env: NodeJS.ProcessEnv = { ...process.env, QA_REQUIRE_IMPLEMENTATION: strict ? "1" : "0", QA_ADAPTER_MODULE: adapter };
    // 子测试是独立 CLI 验收，不能继承父 node:test 的 worker IPC 上下文。
    delete env.NODE_TEST_CONTEXT;
    return spawnSync(process.execPath, [tsx, "--test", "--test-reporter=tap", "fixtures/gate.ts"], {
      cwd, env,
      encoding: "utf8", timeout: 10000,
    });
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
test("U-QA-001 缺实现明确 SKIP，不能记成通过", () => {
  const r = gate(false, "export default {};");
  assert.equal(r.status, 0); assert.match(r.stdout, /# SKIP/);
  assert.match(r.stdout, /# pass 0/);
});
test("U-QA-002 严格模式缺实现必须非零退出", () => {
  const r = gate(true, "export default {};");
  assert.notEqual(r.status, 0); assert.match(r.stdout, /尚未接入/);
});
test("U-QA-003 已配置 adapter 导入失败不能被掩盖为 SKIP", () => {
  const r = gate(false, "throw new Error('QA_IMPORT_BROKEN'); export default {};");
  assert.notEqual(r.status, 0); assert.match(r.stdout, /QA_IMPORT_BROKEN/);
  assert.doesNotMatch(r.stdout, /# SKIP/);
});
