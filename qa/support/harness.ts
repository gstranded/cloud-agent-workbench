import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test, type TestContext } from "node:test";
import type { QaImplementation, Capability } from "./implementation.js";

const target = process.env.QA_ADAPTER_MODULE
  ? pathToFileURL(path.resolve(process.env.QA_ADAPTER_MODULE)).href
  : new URL("../implementation.ts", import.meta.url).href;
let loaded: Promise<QaImplementation> | undefined;
function load(): Promise<QaImplementation> {
  return loaded ??= import(target).then((module) => {
    assert.ok(module.default && typeof module.default === "object", "QA adapter 必须默认导出工厂对象");
    return module.default as QaImplementation;
  });
}
export function contract(
  name: string, capability: Capability,
  body: (implementation: QaImplementation, t: TestContext, directory: string) => Promise<void> | void,
): void {
  test(name, { timeout: 15000 }, async (t) => {
    const implementation = await load();
    if (typeof implementation[capability] !== "function") {
      const reason = `${capability} 尚未接入；参见 qa/README.md`;
      if (process.env.QA_REQUIRE_IMPLEMENTATION === "1") assert.fail(reason);
      t.skip(reason);
      return;
    }
    const directory = await mkdtemp(path.join(tmpdir(), "cloud-agent-qa-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await body(implementation, t, directory);
  });
}
export async function eventually(
  predicate: () => boolean | Promise<boolean>, timeoutMs = 2500, description = "condition",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, `等待超时：${description}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
export function assertCode(error: unknown, code: string): boolean {
  assert.ok(error && typeof error === "object" && "code" in error, "错误必须有 code");
  assert.equal(error.code, code);
  return true;
}
