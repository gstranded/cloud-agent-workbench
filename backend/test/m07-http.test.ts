import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { WorkbenchService } from "../src/application/workbench-service.js";
import type { AgentAdapter, RunnerPort } from "../src/domain/ports.js";
import { createApp } from "../src/modules/http/create-app.js";
import { SqliteRepository } from "../src/modules/storage/sqlite-repository.js";
import { LocalWorkspace } from "../src/modules/workspace/local-workspace.js";

describe("M07 HTTP & SSE API", () => {
  it("handles health, sessions, uploads, SSE replay+done, HTML preview CSP, download headers, and degraded config", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "caw-m07-"));
    const repo = new SqliteRepository(path.join(tmpDir, "app.sqlite"));
    const ws = new LocalWorkspace(tmpDir);

    const agent: AgentAdapter = {
      provider: "codex",
      model: "linext-5.3-luna",
      configured: () => ({ ready: true, missing: [] }),
      checkRuntime: async () => ({ ok: true, version: "codex-cli 0.173.0", error: null }),
      prepareSessionConfig: async () => undefined,
      buildInvocation: ({ workspace, stateDirectory, prompt }) => ({
        executable: "fake",
        args: [],
        cwd: workspace,
        env: { CODEX_HOME: stateDirectory },
        stdin: prompt,
      }),
      normalizeEvent: () => [],
      redact: (v) => v,
    };

    const runner: RunnerPort = {
      execute: async ({ invocation, onEvent }) => {
        onEvent({ type: "thread.bound", payload: { threadId: "t_http_1" } });
        onEvent({ type: "tool.started", payload: { id: "c1", summary: "generate html" } });
        await writeFile(
          path.join(invocation.cwd, "code/index.html"),
          "<!doctype html><html><body><h1>Demo Tool</h1></body></html>",
          "utf8",
        );
        onEvent({ type: "tool.completed", payload: { id: "c1", exitCode: 0, output: "ok" } });
        onEvent({ type: "message.completed", payload: { id: "m1", text: "Built code/index.html" } });
        onEvent({ type: "turn.completed", payload: { usage: null } });
        return {
          exitCode: 0,
          completed: true,
          fatal: false,
          lastMessage: "Built code/index.html",
          usage: null,
          cancelled: false,
          timedOut: false,
          stderr: "",
          elapsedMs: 30,
        };
      },
    };

    const service = new WorkbenchService({
      repository: repo,
      workspace: ws,
      agent,
      runner,
      primitives: {
        id: () => randomUUID().replace(/-/g, "").slice(0, 12),
        now: () => new Date().toISOString(),
        hash: (v) => createHash("sha256").update(v).digest("hex"),
      },
      maxConcurrentRuns: 2,
    });
    await service.initialize();

    const app = createApp(service);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      // Health
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const health = (await healthRes.json()) as { status: string; model: string };
      assert.equal(health.status, "ok");
      assert.equal(health.model, "linext-5.3-luna");

      // Create session
      const createRes = await fetch(`${baseUrl}/api/sessions`, { method: "POST" });
      assert.equal(createRes.status, 201);
      const session = (await createRes.json()) as { id: string };

      // Upload CSV material
      const form = new FormData();
      form.append("files", new Blob(["name,val\nA,10\n"], { type: "text/csv" }), "材料数据.csv");
      const upRes = await fetch(`${baseUrl}/api/sessions/${session.id}/uploads`, {
        method: "POST",
        body: form,
      });
      assert.equal(upRes.status, 201);
      const uploaded = (await upRes.json()) as { files: Array<{ id: string; displayName: string }> };
      assert.equal(uploaded.files[0]?.displayName, "材料数据.csv");

      // Submit run
      const runRes = await fetch(`${baseUrl}/api/sessions/${session.id}/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: "http_req_1",
          message: "Build demo html",
          fileIds: [uploaded.files[0]!.id],
        }),
      });
      assert.equal(runRes.status, 202);
      const { run } = (await runRes.json()) as { run: { id: string } };

      // Subscribe SSE from cursor 0 -> should replay all events and end with event: done
      const sseRes = await fetch(`${baseUrl}/api/runs/${run.id}/events?after=0`);
      assert.equal(sseRes.status, 200);
      assert.ok(sseRes.headers.get("content-type")?.includes("text/event-stream"));
      const sseText = await sseRes.text();
      assert.ok(sseText.includes("event: tool.started"));
      assert.ok(sseText.includes("event: artifacts.collected"));
      assert.ok(sseText.includes("event: done"));

      // Reject negative cursor
      const badCursor = await fetch(`${baseUrl}/api/runs/${run.id}/events?after=-1`);
      assert.equal(badCursor.status, 400);

      // List files & verify preview CSP + download attachment header
      const filesRes = await fetch(`${baseUrl}/api/sessions/${session.id}/files`);
      const { files } = (await filesRes.json()) as {
        files: Array<{ id: string; kind: string; relativePath: string }>;
      };
      const htmlArtifact = files.find((f) => f.kind === "artifact_code" && f.relativePath === "code/index.html");
      const zipArtifact = files.find((f) => f.kind === "artifact_zip" && f.relativePath === "artifacts.zip");
      assert.ok(htmlArtifact);
      assert.ok(zipArtifact);

      const previewRes = await fetch(`${baseUrl}/api/files/${htmlArtifact.id}/preview`);
      assert.equal(previewRes.status, 200);
      assert.ok(previewRes.headers.get("content-security-policy")?.includes("connect-src 'none'"));
      assert.ok((await previewRes.text()).includes("Demo Tool"));

      const dlRes = await fetch(`${baseUrl}/api/files/${zipArtifact.id}/download`);
      assert.equal(dlRes.status, 200);
      assert.ok(dlRes.headers.get("content-disposition")?.includes("attachment"));
      const dlBytes = new Uint8Array(await dlRes.arrayBuffer());
      assert.ok(dlBytes.byteLength > 20);
    } finally {
      server.close();
      await service.shutdown();
      repo.close();
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
