/**
 * 无模型 HTTP 集成夹具。使用真实 HTTP、应用、SQLite、文件模块，
 * 只把 Agent/Runner 替换成显式 qa-fixture 端口；不计入真实 Agent 验收。
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { WorkbenchService } from "../backend/src/application/workbench-service.js";
import { SqliteRepository } from "../backend/src/modules/storage/sqlite-repository.js";
import { LocalWorkspace } from "../backend/src/modules/workspace/local-workspace.js";
import { createApp } from "../backend/src/modules/http/create-app.js";
import { ControlledAgent, ControlledRunner } from "./support/controlled.js";
import { sha256 } from "./support/data.js";

const directory = await mkdtemp(path.join(tmpdir(), "cloud-agent-http-qa-"));
const repository = new SqliteRepository(path.join(directory, "app.sqlite"));
const runner = new ControlledRunner();
const service = new WorkbenchService({
  repository, workspace: new LocalWorkspace(directory), agent: new ControlledAgent(), runner,
  primitives: { id: () => randomUUID().replaceAll("-", ""), now: () => new Date().toISOString(), hash: sha256 },
  maxConcurrentRuns: 2,
});
await service.initialize();
const server = createApp(service).listen(Number(process.env.QA_FIXTURE_PORT ?? "43001"), "127.0.0.1", () => {
  console.log("QA HTTP fixture ready; no model requests; port=" + process.env.QA_FIXTURE_PORT);
});
async function close() {
  server.close();
  runner.releaseAll();
  await service.shutdown();
  repository.close();
  await rm(directory, { recursive: true, force: true });
  process.exit(0);
}
process.on("SIGINT", () => { void close(); });
process.on("SIGTERM", () => { void close(); });
