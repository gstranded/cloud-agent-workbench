import assert from "node:assert/strict";
import { test } from "node:test";
import { RUN_STATUSES, API_VERSION, isActiveRun, isTerminalRun } from "../../contracts/src/index.js";

test("U-CON-001 API v1 与六个状态保持已冻结契约", () => {
  assert.equal(API_VERSION, 1);
  assert.deepEqual([...RUN_STATUSES], ["queued", "running", "succeeded", "failed", "cancelled", "interrupted"]);
});
for (const [index, status] of RUN_STATUSES.entries()) {
  test(`U-CON-${String(index + 2).padStart(3, "0")} ${status} 活跃/终态互斥`, () => {
    const active = status === "queued" || status === "running";
    assert.equal(isActiveRun(status), active);
    assert.equal(isTerminalRun(status), !active);
  });
}
