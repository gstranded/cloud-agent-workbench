import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { WorkbenchService } from "./application/workbench-service.js";
import { CodexAdapter } from "./modules/codex/codex-adapter.js";
import { createApp } from "./modules/http/create-app.js";
import { ProcessRunner } from "./modules/runner/process-runner.js";
import { SqliteRepository } from "./modules/storage/sqlite-repository.js";
import { LocalWorkspace } from "./modules/workspace/local-workspace.js";

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const port = parsePositiveInt(process.env.BACKEND_PORT ?? process.env.PORT, 3001);
const host = process.env.BACKEND_HOST ?? "0.0.0.0";
const dataDir = path.resolve(process.env.DATA_DIR ?? "/data");
const runTimeoutMs = parsePositiveInt(process.env.RUN_TIMEOUT_MS, 480_000);
const maxConcurrentRuns = parsePositiveInt(process.env.MAX_CONCURRENT_RUNS, 2);
const streamIdleTimeoutMs = parsePositiveInt(process.env.STREAM_IDLE_TIMEOUT_MS, 90_000);

const repository = new SqliteRepository(path.join(dataDir, "app.sqlite"));
const workspace = new LocalWorkspace(dataDir);
const agent = new CodexAdapter({
  executable: process.env.CODEX_BIN ?? "codex",
  apiBaseUrl: process.env.AGENT_API_BASE_URL ?? "",
  apiKey: process.env.AGENT_API_KEY ?? "",
  model: process.env.AGENT_MODEL ?? "",
  streamIdleTimeoutMs,
});
const runner = new ProcessRunner({ runTimeoutMs });

const service = new WorkbenchService({
  repository,
  workspace,
  agent,
  runner,
  primitives: {
    id: () => randomUUID().replace(/-/g, "").slice(0, 16),
    now: () => new Date().toISOString(),
    hash: (value: string) => createHash("sha256").update(value).digest("hex"),
  },
  maxConcurrentRuns,
});

await service.initialize();

const app = createApp(service);
const server = app.listen(port, host, () => {
  const cfg = agent.configured();
  console.log(
    JSON.stringify({
      event: "backend.started",
      host,
      port,
      dataDir,
      maxConcurrentRuns,
      configured: cfg.ready,
      missingConfig: cfg.missing,
      model: agent.model,
    }),
  );
});

let closing = false;
async function gracefulShutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  console.log(JSON.stringify({ event: "backend.shutdown", signal }));
  server.close();
  await service.shutdown();
  repository.close();
  process.exit(0);
}

process.on("SIGTERM", () => {
  void gracefulShutdown("SIGTERM");
});
process.on("SIGINT", () => {
  void gracefulShutdown("SIGINT");
});
