import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { FileInfo, Run } from "@cloud-agent/contracts";
import { WorkbenchError } from "../src/domain/errors.js";
import { LocalWorkspace } from "../src/modules/workspace/local-workspace.js";

function makeRun(sessionId: string, runId: string): Run {
  return {
    id: runId,
    sessionId,
    userMessageId: "msg_1",
    requestId: `req_${runId}`,
    message: "do work",
    fileIds: [],
    status: "running",
    retryOf: null,
    cancelRequestedAt: null,
    createdAt: "2026-12-03T07:00:00.000Z",
    startedAt: "2026-12-03T07:00:01.000Z",
    finishedAt: null,
    queueMs: 1000,
    execMs: null,
    collectMs: null,
    exitCode: null,
    errorCode: null,
    errorStage: null,
    errorMessage: null,
    usage: null,
  };
}

describe("M03 LocalWorkspace", () => {
  it("validates uploads, handles duplicate names, blocks path traversal & symlinks, and collects versioned artifacts + zips", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "caw-m03-"));
    try {
      const ws = new LocalWorkspace(tmpDir);
      const paths = await ws.ensureSession("sess_demo");

      // Upload valid UTF-8 CSV + duplicate name disambiguation
      const uploaded1 = await ws.upload(
        "sess_demo",
        [{ name: "notes.csv", bytes: new TextEncoder().encode("a,b\n1,2\n") }],
        0,
      );
      assert.equal(uploaded1.length, 1);
      assert.equal(uploaded1[0]?.relativePath, "inputs/notes.csv");

      const uploaded2 = await ws.upload(
        "sess_demo",
        [{ name: "notes.csv", bytes: new TextEncoder().encode("a,b\n3,4\n") }],
        uploaded1[0]!.size,
      );
      assert.equal(uploaded2[0]?.relativePath, "inputs/notes-2.csv");

      // Reject binary / invalid UTF-8 and unsupported extensions
      await assert.rejects(
        () => ws.upload("sess_demo", [{ name: "bad.txt", bytes: new Uint8Array([0xff, 0xfe, 0x00]) }], 0),
        (err: unknown) => err instanceof WorkbenchError && err.code === "FILE_TYPE_UNSUPPORTED" && err.statusCode === 415,
      );
      await assert.rejects(
        () => ws.upload("sess_demo", [{ name: "evil.exe", bytes: new TextEncoder().encode("hi") }], 0),
        (err: unknown) => err instanceof WorkbenchError && err.code === "FILE_TYPE_UNSUPPORTED",
      );

      // Create Round 1 deliverables (code + outputs + root fallback) + ignored symlink
      await writeFile(path.join(paths.workspace, "code/index.html"), "<h1>v1</h1>", "utf8");
      await writeFile(path.join(paths.workspace, "outputs/report.md"), "# Report v1", "utf8");
      await writeFile(path.join(paths.workspace, "summary.txt"), "root summary", "utf8");
      await symlink("/etc/hosts", path.join(paths.workspace, "outputs/escape.txt"));

      const r1Artifacts = await ws.collectArtifacts(makeRun("sess_demo", "run_1"), false);
      const r1Names = r1Artifacts.map((f) => `${f.kind}:${f.relativePath}`).sort();
      assert.ok(r1Names.includes("artifact_code:code/index.html"));
      assert.ok(r1Names.includes("artifact_output:outputs/report.md"));
      assert.ok(r1Names.includes("artifact_output:outputs/summary.txt"));
      assert.ok(r1Names.includes("artifact_zip:code.zip"));
      assert.ok(r1Names.includes("artifact_zip:artifacts.zip"));
      // Symlink must NOT be collected
      assert.ok(!r1Names.some((n) => n.includes("escape.txt")));

      // Round 2 overwrites code/index.html, Round 1 snapshot stays immutable!
      await writeFile(path.join(paths.workspace, "code/index.html"), "<h1>v2</h1>", "utf8");
      const r2Artifacts = await ws.collectArtifacts(makeRun("sess_demo", "run_2"), true);
      const r1Html = r1Artifacts.find((f) => f.relativePath === "code/index.html")!;
      const r2Html = r2Artifacts.find((f) => f.relativePath === "code/index.html")!;
      assert.equal(r1Html.completeness, "complete");
      assert.equal(r2Html.completeness, "partial");
      assert.equal((await ws.readContent(r1Html)).content, "<h1>v1</h1>");
      assert.equal((await ws.readContent(r2Html)).content, "<h1>v2</h1>");

      // Block path traversal and symlink direct resolveFile
      const badTraversal: FileInfo = { ...r1Html, relativePath: "../../../etc/passwd" };
      await assert.rejects(
        () => ws.resolveFile(badTraversal),
        (err: unknown) => err instanceof WorkbenchError && err.code === "FORBIDDEN_PATH",
      );
      const badSymlink: FileInfo = { ...uploaded1[0]!, kind: "workspace", relativePath: "outputs/escape.txt" };
      await assert.rejects(
        () => ws.resolveFile(badSymlink),
        (err: unknown) => err instanceof WorkbenchError && err.code === "FORBIDDEN_PATH",
      );

      // Orphan session pruning
      await ws.ensureSession("sess_orphan");
      await ws.pruneOrphanSessions(new Set(["sess_demo"]));
      const scanned = await ws.scanWorkspace("sess_demo");
      assert.ok(scanned.some((f) => f.relativePath === "code/index.html"));
      assert.ok(!scanned.some((f) => f.relativePath === "AGENTS.md"));
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
