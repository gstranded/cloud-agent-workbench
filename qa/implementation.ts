import { access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { QaImplementation } from "./support/implementation.js";

// 默认只装配已确认构造器签名的模块；导入错误会让测试失败，绝不降级成跳过。
async function exists(url: URL): Promise<boolean> {
  try { await access(fileURLToPath(url)); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
const implementation: QaImplementation = {};
const storage = new URL("../backend/src/modules/storage/sqlite-repository.ts", import.meta.url);
if (await exists(storage)) {
  const module = await import(storage.href);
  implementation.createRepository = (dbPath) => new module.SqliteRepository(dbPath);
}
const workspace = new URL("../backend/src/modules/workspace/local-workspace.ts", import.meta.url);
if (await exists(workspace)) {
  const module = await import(workspace.href);
  implementation.createWorkspace = (dataDir) => new module.LocalWorkspace(dataDir);
}
const codex = new URL("../backend/src/modules/codex/codex-adapter.ts", import.meta.url);
if (await exists(codex)) {
  const module = await import(codex.href);
  implementation.createAgent = (options) => new module.CodexAdapter({
    executable: options.executable, apiBaseUrl: options.baseUrl,
    apiKey: options.apiKey ?? "", model: options.model,
  });
}
const runner = new URL("../backend/src/modules/runner/process-runner.ts", import.meta.url);
if (await exists(runner)) {
  const module = await import(runner.href);
  implementation.createRunner = (options) => new module.ProcessRunner({
    runTimeoutMs: options.timeoutMs, killGraceMs: options.killGraceMs,
  });
}
const application = new URL("../backend/src/application/workbench-service.ts", import.meta.url);
if (await exists(application)) {
  const module = await import(application.href);
  implementation.createApplication = (options) => {
    const service = new module.WorkbenchService(options);
    return {
      createSession: (title) => service.createSession(title),
      submit: async (id, request) => service.submitRun(id, request).run,
      cancel: async (id) => service.cancelRun(id),
      deleteSession: (id) => service.deleteSession(id),
      getRun: async (id) => service.getRun(id),
      getMessages: async (id) => service.getMessages(id),
      start: () => service.initialize(),
      close: () => service.shutdown(),
    };
  };
}
// Runner 暂无独立 idleTimeout 选项，模型空闲超时仍由 Codex provider 配置负责。
export default implementation;
