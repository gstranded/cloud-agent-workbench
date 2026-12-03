import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentEvent } from "@cloud-agent/contracts";
import { ProcessRunner } from "../src/modules/runner/process-runner.js";

describe("M05 ProcessRunner", () => {
  it("parses chunked JSONL across boundaries, handles trailing line without newline, and aggregates usage/message", async () => {
    const runner = new ProcessRunner({ runTimeoutMs: 10_000 });
    const events: AgentEvent[] = [];
    const script = `
      const chunks = [
        '{"type":"turn.',
        'started"}\\n{"type":"msg","text":"hi ',
        'world"}\\nnot-json\\n{"type":"done"}'
      ];
      let i = 0;
      const t = setInterval(() => {
        if (i >= chunks.length) { clearInterval(t); return; }
        process.stdout.write(chunks[i++]);
      }, 15);
    `;

    const res = await runner.execute({
      invocation: {
        executable: process.execPath,
        args: ["-e", script],
        cwd: process.cwd(),
        env: { PATH: process.env.PATH ?? "" },
        stdin: "prompt",
      },
      normalize: (raw) => {
        const o = raw as { type?: string; text?: string };
        if (o.type === "turn.started") return [{ type: "run.started", payload: {} }];
        if (o.type === "msg") return [{ type: "message.completed", payload: { text: o.text ?? "" } }];
        if (o.type === "done") {
          return [{
            type: "turn.completed",
            payload: { usage: { inputTokens: 10, cachedInputTokens: 2, outputTokens: 5, reasoningOutputTokens: null } },
          }];
        }
        return [];
      },
      redact: (s) => s,
      onEvent: (ev) => events.push(ev),
      signal: new AbortController().signal,
    });

    assert.equal(res.exitCode, 0);
    assert.equal(res.completed, true);
    assert.equal(res.fatal, false);
    assert.equal(res.lastMessage, "hi world");
    assert.equal(res.usage?.inputTokens, 10);
    assert.ok(events.some((e) => e.type === "diagnostic.unknown"));
  });

  it("cancels process group cleanly including child processes and handles timeouts", async () => {
    const runner = new ProcessRunner({ runTimeoutMs: 10_000, killGraceMs: 300 });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 120);

    const res = await runner.execute({
      invocation: {
        executable: process.execPath,
        args: ["-e", "const { spawn } = require('node:child_process'); spawn('sleep', ['30']); setTimeout(() => {}, 30000);"],
        cwd: process.cwd(),
        env: { PATH: process.env.PATH ?? "" },
        stdin: "",
      },
      normalize: () => [],
      redact: (s) => s,
      onEvent: () => undefined,
      signal: ac.signal,
    });

    assert.equal(res.cancelled, true);
    assert.ok(res.elapsedMs < 3000, `Expected rapid cancel, got ${res.elapsedMs}ms`);

    // Timeout test
    const fastTimeoutRunner = new ProcessRunner({ runTimeoutMs: 150, killGraceMs: 200 });
    const timedOutRes = await fastTimeoutRunner.execute({
      invocation: {
        executable: process.execPath,
        args: ["-e", "setTimeout(() => {}, 10000);"],
        cwd: process.cwd(),
        env: { PATH: process.env.PATH ?? "" },
        stdin: "",
      },
      normalize: () => [],
      redact: (s) => s,
      onEvent: () => undefined,
      signal: new AbortController().signal,
    });
    assert.equal(timedOutRes.timedOut, true);
    assert.equal(timedOutRes.fatal, true);
  });
});
