import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.WORKBENCH_URL ?? "http://127.0.0.1:3000";

async function reqJson(urlPath, init = {}) {
  const res = await fetch(`${BASE}${urlPath}`, init);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, headers: res.headers, json, text };
}

async function collectSse(runId, label) {
  const res = await fetch(`${BASE}/api/runs/${runId}/events?after=0`);
  if (res.status !== 200) {
    throw new Error(`SSE failed for ${runId}: HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const events = [];
  let doneEvent = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n\n")) !== -1) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let eventName = "";
      let dataLine = "";
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
      }
      if (!dataLine) continue;
      if (eventName === "done") {
        doneEvent = JSON.parse(dataLine);
        console.log(`[${label}] done:`, JSON.stringify(doneEvent));
      } else {
        const ev = JSON.parse(dataLine);
        events.push(ev);
        if (["thread.bound", "tool.started", "tool.completed", "turn.completed", "run.error", "artifacts.collected", "run.finished"].includes(ev.type)) {
          console.log(`[${label}] #${ev.seq} ${ev.type}`, ev.type === "tool.started" ? ev.payload.summary : ev.type === "run.error" ? ev.payload.message : "");
        }
      }
    }
  }
  return { events, doneEvent };
}

await mkdir(path.join(root, "evidence/runs"), { recursive: true });
await mkdir(path.join(root, "evidence/results"), { recursive: true });

const report = {
  executedAt: new Date().toISOString(),
  baseUrl: BASE,
  checks: {},
};

// 1. Health check
const health = await reqJson("/api/health");
console.log("Health:", health.status, JSON.stringify(health.json));
if (health.status !== 200 || health.json.status !== "ok") {
  throw new Error(`Unhealthy service: ${JSON.stringify(health.json)}`);
}
report.checks.health = health.json;

// 2. Create Session A (Code) & Session B (Daily)
const sessA = (await reqJson("/api/sessions", { method: "POST" })).json;
const sessB = (await reqJson("/api/sessions", { method: "POST" })).json;
console.log("Created Session A:", sessA.id, "Session B:", sessB.id);

// Upload daily materials to Session B
const notesBytes = await readFile(path.join(root, "fixtures/project-notes.md"));
const workCsvBytes = await readFile(path.join(root, "fixtures/work-items.csv"));
const formB = new FormData();
formB.append("files", new Blob([notesBytes], { type: "text/markdown" }), "project-notes.md");
formB.append("files", new Blob([workCsvBytes], { type: "text/csv" }), "work-items.csv");
const upB = await reqJson(`/api/sessions/${sessB.id}/uploads`, { method: "POST", body: formB });
if (upB.status !== 201 || upB.json.files.length !== 2) {
  throw new Error(`Upload B failed: ${JSON.stringify(upB.json)}`);
}
const bFileIds = upB.json.files.map((f) => f.id);
console.log("Uploaded 2 materials to Session B:", bFileIds);

// 3. Submit Session A Turn 1 & Session B Turn 1 CONCURRENTLY!
const codePrompt1 = [
  "开发一个离线 CSV 数据检查小工具，保存为 code/index.html（单文件精简清晰实现，约 160 行以内，便于稳定生成）。",
  "用户能在浏览器选择 CSV，查看行数、列名、空值数量和指定数值列的合计。",
  "支持带引号和逗号的字段，对异常数字给出对应行号，不静默丢弃记录。",
  "不要依赖外部 CDN。界面使用中文，暖色调简洁风格，提供清晰的操作反馈。",
  "写入简明 code/README.md，用 node/python3 快速验证解析逻辑，并说明成果文件路径和已知限制。",
].join("\n");

const dailyPrompt1 = [
  "读取 inputs/ 中上传的 project-notes.md 和 work-items.csv，整理一份项目进展报告。",
  "先用 python3 程序核对工作项总数、各状态数量以及缺失负责人/截止日期数量，再整理进展、待办和阻塞。",
  "保存 outputs/report.md 和 outputs/action-items.csv。",
  "关键结论注明来源文件、CSV 行号或原文段落。",
  "材料未明确的负责人和日期标记为待确认，不自行编造。",
  "最终说明成果路径、核对结果和资料缺口。",
].join("\n");

const runA1Res = await reqJson(`/api/sessions/${sessA.id}/runs`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ requestId: "e2e-code-1", message: codePrompt1, fileIds: [] }),
});
const runB1Res = await reqJson(`/api/sessions/${sessB.id}/runs`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ requestId: "e2e-daily-1", message: dailyPrompt1, fileIds: bFileIds }),
});
if (runA1Res.status !== 202 || runB1Res.status !== 202) {
  throw new Error(`Failed to submit runs: A=${runA1Res.status}, B=${runB1Res.status}`);
}
const runA1Id = runA1Res.json.run.id;
const runB1Id = runB1Res.json.run.id;
console.log("Submitted concurrent runs:", { runA1Id, runB1Id });

// Verify idempotency + busy guard while A is running!
const idempA1 = await reqJson(`/api/sessions/${sessA.id}/runs`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ requestId: "e2e-code-1", message: codePrompt1, fileIds: [] }),
});
const busyA1 = await reqJson(`/api/sessions/${sessA.id}/runs`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ requestId: "e2e-code-busy", message: "extra", fileIds: [] }),
});
const healthDuring = await reqJson("/api/health");
report.checks.concurrencyAndGuards = {
  activeRunsObserved: healthDuring.json.activeRuns,
  idempotentSameRun: idempA1.status === 202 && idempA1.json.deduplicated === true && idempA1.json.run.id === runA1Id,
  busyRejected409: busyA1.status === 409 && busyA1.json?.error?.code === "SESSION_BUSY",
};
console.log("Concurrency & Guards:", JSON.stringify(report.checks.concurrencyAndGuards));

// Stream both SSEs concurrently until completion
const [sseA1, sseB1] = await Promise.all([collectSse(runA1Id, "A1"), collectSse(runB1Id, "B1")]);
await writeFile(
  path.join(root, "evidence/runs/code-initial.events.jsonl"),
  sseA1.events.map((e) => JSON.stringify(e)).join("\n") + "\n",
  "utf8",
);
await writeFile(
  path.join(root, "evidence/runs/daily-initial.events.jsonl"),
  sseB1.events.map((e) => JSON.stringify(e)).join("\n") + "\n",
  "utf8",
);

const runA1Final = (await reqJson(`/api/runs/${runA1Id}`)).json;
const runB1Final = (await reqJson(`/api/runs/${runB1Id}`)).json;
console.log("Turn 1 Finished:", {
  A: { status: runA1Final.status, execMs: runA1Final.execMs, usage: runA1Final.usage },
  B: { status: runB1Final.status, execMs: runB1Final.execMs, usage: runB1Final.usage },
});
if (runA1Final.status !== "succeeded" || runB1Final.status !== "succeeded") {
  throw new Error(`Turn 1 failed: A=${JSON.stringify(runA1Final)} B=${JSON.stringify(runB1Final)}`);
}

// Check Session A & B thread IDs + Round 1 files + CSP preview
const sessionsAfter1 = (await reqJson("/api/sessions")).json.sessions;
const sessAState1 = sessionsAfter1.find((s) => s.id === sessA.id);
const sessBState1 = sessionsAfter1.find((s) => s.id === sessB.id);
const filesA1 = (await reqJson(`/api/sessions/${sessA.id}/files`)).json.files;
const filesB1 = (await reqJson(`/api/sessions/${sessB.id}/files`)).json.files;

const htmlA1 = filesA1.find((f) => f.runId === runA1Id && f.relativePath === "code/index.html");
if (!htmlA1) throw new Error("Session A Turn 1 missing code/index.html artifact");
const previewCheck = await fetch(`${BASE}/api/files/${htmlA1.id}/preview`);
const previewCsp = previewCheck.headers.get("content-security-policy") ?? "";
console.log("HTML Preview HTTP:", previewCheck.status, "CSP:", previewCsp);

// 4. Turn 2 Follow-ups on BOTH Session A and Session B concurrently (resuming same threads!)
const codePrompt2 = [
  "在刚才的 code/index.html 工具上增加“导出异常行 CSV”功能。",
  "保留原有统计功能，导出的异常行 CSV 要包含原始行号和异常原因列，使用浏览器离线 Blob 下载。",
  "补充 code/README.md，并重新验证原有行为和新增行为。",
].join("\n");

const dailyPrompt2 = [
  "把刚才的待办重新整理为“今天处理”、“本周处理”和“待确认/无法判断”三组，",
  "仅根据材料中的日期和明确优先级分类，不能判断的单列，不得编造日期或负责人。",
  "为每条待办保留负责人、依据和待确认项，更新 outputs/report.md 和 outputs/action-items.csv。",
].join("\n");

const runA2Res = await reqJson(`/api/sessions/${sessA.id}/runs`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ requestId: "e2e-code-2", message: codePrompt2, fileIds: [] }),
});
const runB2Res = await reqJson(`/api/sessions/${sessB.id}/runs`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ requestId: "e2e-daily-2", message: dailyPrompt2, fileIds: [] }),
});
const runA2Id = runA2Res.json.run.id;
const runB2Id = runB2Res.json.run.id;
console.log("Submitted Turn 2 resume runs:", { runA2Id, runB2Id });

const [sseA2, sseB2] = await Promise.all([collectSse(runA2Id, "A2"), collectSse(runB2Id, "B2")]);
await writeFile(
  path.join(root, "evidence/runs/code-followup.events.jsonl"),
  sseA2.events.map((e) => JSON.stringify(e)).join("\n") + "\n",
  "utf8",
);
await writeFile(
  path.join(root, "evidence/runs/daily-followup.events.jsonl"),
  sseB2.events.map((e) => JSON.stringify(e)).join("\n") + "\n",
  "utf8",
);

const runA2Final = (await reqJson(`/api/runs/${runA2Id}`)).json;
const runB2Final = (await reqJson(`/api/runs/${runB2Id}`)).json;
console.log("Turn 2 Finished:", {
  A: { status: runA2Final.status, execMs: runA2Final.execMs, usage: runA2Final.usage },
  B: { status: runB2Final.status, execMs: runB2Final.execMs, usage: runB2Final.usage },
});
if (runA2Final.status !== "succeeded" || runB2Final.status !== "succeeded") {
  throw new Error(`Turn 2 failed: A=${JSON.stringify(runA2Final)} B=${JSON.stringify(runB2Final)}`);
}

const sessionsAfter2 = (await reqJson("/api/sessions")).json.sessions;
const sessAState2 = sessionsAfter2.find((s) => s.id === sessA.id);
const sessBState2 = sessionsAfter2.find((s) => s.id === sessB.id);
const filesA2 = (await reqJson(`/api/sessions/${sessA.id}/files`)).json.files;
const filesB2 = (await reqJson(`/api/sessions/${sessB.id}/files`)).json.files;

const htmlA2 = filesA2.find((f) => f.runId === runA2Id && f.relativePath === "code/index.html");
const reportB2 = filesB2.find((f) => f.runId === runB2Id && f.relativePath === "outputs/report.md");
const csvB2 = filesB2.find((f) => f.runId === runB2Id && f.relativePath === "outputs/action-items.csv");

// 5. Exception checks: cancel a running task + bad upload rejection
const sessC = (await reqJson("/api/sessions", { method: "POST", body: JSON.stringify({ title: "异常与取消验证" }), headers: { "Content-Type": "application/json" } })).json;
const badForm = new FormData();
badForm.append("files", new Blob([new Uint8Array([0xff, 0xfe, 0x00])], { type: "application/octet-stream" }), "bad.exe");
const badUpRes = await reqJson(`/api/sessions/${sessC.id}/uploads`, { method: "POST", body: badForm });

const runC = (await reqJson(`/api/sessions/${sessC.id}/runs`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    requestId: "e2e-cancel-1",
    message: "Run `sleep 25` via shell command and then say done.",
    fileIds: [],
  }),
})).json.run;

await new Promise((r) => setTimeout(r, 2500));
const cancelRes = await reqJson(`/api/runs/${runC.id}/cancel`, { method: "POST" });
await collectSse(runC.id, "C-cancel");
const runCFinal = (await reqJson(`/api/runs/${runC.id}`)).json;
console.log("Cancel verification:", { cancelHttp: cancelRes.status, finalStatus: runCFinal.status });

report.checks.codeSession = {
  sessionId: sessA.id,
  threadPreserved: Boolean(sessAState1.providerThreadId) && sessAState1.providerThreadId === sessAState2.providerThreadId,
  threadId: sessAState2.providerThreadId,
  round1: { runId: runA1Id, status: runA1Final.status, execMs: runA1Final.execMs, usage: runA1Final.usage, htmlSha256: htmlA1.sha256 },
  round2: { runId: runA2Id, status: runA2Final.status, execMs: runA2Final.execMs, usage: runA2Final.usage, htmlSha256: htmlA2?.sha256 ?? null },
  snapshotsDistinct: Boolean(htmlA2) && htmlA1.sha256 !== htmlA2.sha256,
  previewStatus: previewCheck.status,
  previewCsp,
};

report.checks.dailySession = {
  sessionId: sessB.id,
  threadPreserved: Boolean(sessBState1.providerThreadId) && sessBState1.providerThreadId === sessBState2.providerThreadId,
  threadId: sessBState2.providerThreadId,
  round1: { runId: runB1Id, status: runB1Final.status, execMs: runB1Final.execMs, usage: runB1Final.usage },
  round2: { runId: runB2Id, status: runB2Final.status, execMs: runB2Final.execMs, usage: runB2Final.usage, reportId: reportB2?.id, csvId: csvB2?.id },
  reportPreview: reportB2 ? (await reqJson(`/api/files/${reportB2.id}/content`)).json.content.slice(0, 600) : null,
};

report.checks.exceptionHandling = {
  badUploadRejected415: badUpRes.status === 415 && badUpRes.json?.error?.code === "FILE_TYPE_UNSUPPORTED",
  cancelRunId: runC.id,
  cancelFinalStatus: runCFinal.status,
};

await writeFile(
  path.join(root, "evidence/results/verification.json"),
  JSON.stringify(report, null, 2) + "\n",
  "utf8",
);
console.log("E2E Verification Summary written to evidence/results/verification.json");
