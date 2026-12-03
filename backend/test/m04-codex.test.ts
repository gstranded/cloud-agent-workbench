import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { CodexAdapter } from "../src/modules/codex/codex-adapter.js";

describe("M04 CodexAdapter", () => {
  it("generates secret-free config with web_search disabled and [agents] enabled=false, and builds exec vs resume args", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "caw-m04-"));
    try {
      const secret = "exam_SuperSecretValue_1234567890";
      const adapter = new CodexAdapter({
        apiBaseUrl: "`https://showmevibecode.up.railway.app/api/model/v1`",
        apiKey: secret,
        model: "`linext-5.3-luna`",
      });

      assert.deepEqual(adapter.configured(), { ready: true, missing: [] });
      assert.equal(adapter.model, "linext-5.3-luna");

      await adapter.prepareSessionConfig(tmpDir);
      const toml = await readFile(path.join(tmpDir, "config.toml"), "utf8");
      assert.ok(!toml.includes(secret), "config.toml must NEVER include plaintext API key");
      assert.ok(toml.includes('web_search = "disabled"'));
      assert.ok(toml.includes("[agents]\nenabled = false"));
      assert.ok(toml.includes('env_key = "AGENT_API_KEY"'));
      assert.ok(toml.includes('exclude = ["AGENT_API_KEY", "OPENAI_API_KEY"]'));
      assert.ok(toml.includes('base_url = "https://showmevibecode.up.railway.app/api/model/v1"'));

      const first = adapter.buildInvocation({
        workspace: "/data/s1/workspace",
        stateDirectory: tmpDir,
        threadId: null,
        prompt: "hello",
      });
      assert.ok(first.args.includes("exec"));
      assert.ok(!first.args.includes("resume"));
      assert.equal(first.cwd, "/data/s1/workspace");
      assert.equal(first.env.CODEX_HOME, tmpDir);
      assert.equal(first.env.AGENT_API_KEY, secret);

      const second = adapter.buildInvocation({
        workspace: "/data/s1/workspace",
        stateDirectory: tmpDir,
        threadId: "thread_xyz",
        prompt: "follow up",
      });
      assert.equal(second.args[0], "exec");
      assert.equal(second.args[1], "resume");
      assert.ok(second.args.includes("thread_xyz"));
      assert.ok(!second.args.includes("--color"));

      // Redaction check
      assert.equal(
        adapter.redact(`Authorization: Bearer ${secret} failed`),
        "Authorization: Bearer [REDACTED_KEY] failed",
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("normalizes real Codex JSONL events, treating model metadata error item as non-fatal warning and top-level error as fatal", () => {
    const adapter = new CodexAdapter({
      apiBaseUrl: "https://example.com/v1",
      apiKey: "exam_dummy_1234567890",
      model: "linext-5.3-luna",
    });

    assert.deepEqual(
      adapter.normalizeEvent({ type: "thread.started", thread_id: "t_1" }),
      [{ type: "thread.bound", payload: { threadId: "t_1" } }],
    );

    // Non-fatal metadata warning must map to diagnostic.warning (NOT run.error!)
    const warningEvents = adapter.normalizeEvent({
      type: "item.completed",
      item: {
        id: "item_0",
        type: "error",
        message: "Model metadata for `linext-5.3-luna` not found.",
      },
    });
    assert.equal(warningEvents[0]?.type, "diagnostic.warning");

    // Reasoning trace must be omitted
    assert.deepEqual(
      adapter.normalizeEvent({ type: "item.completed", item: { id: "r1", type: "reasoning", text: "secret" } }),
      [],
    );

    // Command execution start & complete
    const cmdStart = adapter.normalizeEvent({
      type: "item.started",
      item: { id: "i4", type: "command_execution", command: '/bin/bash -lc "wc -c hello.txt"' },
    });
    assert.equal(cmdStart[0]?.type, "tool.started");
    assert.equal(cmdStart[0]?.payload.summary, "wc -c hello.txt");

    // Turn completed usage
    const done = adapter.normalizeEvent({
      type: "turn.completed",
      usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20, reasoning_output_tokens: 5 },
    });
    assert.equal(done[0]?.type, "turn.completed");
    assert.deepEqual(done[0]?.payload.usage, {
      inputTokens: 100,
      cachedInputTokens: 40,
      outputTokens: 20,
      reasoningOutputTokens: 5,
    });

    // Top-level turn.failed must be fatal run.error
    const failed = adapter.normalizeEvent({
      type: "turn.failed",
      error: { message: "401 Unauthorized exam_dummy_1234567890" },
    });
    assert.equal(failed[0]?.type, "run.error");
    assert.ok(!String(failed[0]?.payload.message).includes("exam_dummy_1234567890"));
  });
});
