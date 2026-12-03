import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import * as archiverModule from "archiver";
import type { ContentResponse, FileInfo, Run } from "@cloud-agent/contracts";
import { WorkbenchError } from "../../domain/errors.js";
import type { Upload, WorkspacePaths, WorkspacePort } from "../../domain/ports.js";

interface ZipArchiverLike {
  on(event: string, listener: (...args: unknown[]) => void): this;
  pipe(dest: NodeJS.WritableStream): NodeJS.WritableStream;
  file(filename: string, data: { name: string }): this;
  finalize(): Promise<void>;
}

function createZipArchiver(): ZipArchiverLike {
  const mod = archiverModule as unknown as {
    ZipArchive?: new (opts: { zlib: { level: number } }) => ZipArchiverLike;
    default?: (format: "zip", opts: { zlib: { level: number } }) => ZipArchiverLike;
  };
  if (typeof mod.ZipArchive === "function") {
    return new mod.ZipArchive({ zlib: { level: 6 } });
  }
  if (typeof mod.default === "function") {
    return mod.default("zip", { zlib: { level: 6 } });
  }
  throw new Error("Unsupported archiver module export");
}

const MAX_FILES_PER_UPLOAD = 10;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_SESSION_INPUT_BYTES = 100 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 512 * 1024;
const MAX_SCAN_DEPTH = 8;
const MAX_SCAN_FILES = 500;
const MAX_SCAN_TOTAL_BYTES = 200 * 1024 * 1024;

const ALLOWED_EXTENSIONS = new Set([
  ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".jsonl",
  ".yaml", ".yml", ".xml", ".html", ".htm", ".css",
  ".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".tsx",
  ".py", ".sh", ".sql", ".log", ".ini", ".toml", ".svg",
]);

const IGNORED_DIRS = new Set([
  ".git", "node_modules", "__pycache__", ".venv", "venv", ".pytest_cache", ".cache", "dist",
]);

const MIME_BY_EXT: Record<string, string> = {
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".jsx": "text/javascript; charset=utf-8",
  ".ts": "text/typescript; charset=utf-8",
  ".mts": "text/typescript; charset=utf-8",
  ".tsx": "text/typescript; charset=utf-8",
  ".py": "text/x-python; charset=utf-8",
  ".sh": "text/x-shellscript; charset=utf-8",
  ".sql": "text/x-sql; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".ini": "text/plain; charset=utf-8",
  ".toml": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".zip": "application/zip",
};

const AGENTS_MD_CONTENT = `# 工作区约定 (Workspace Guidelines)

你正在「云端 Agent 助手工作台」的独立会话工作区中协作，请遵守以下目录约定：

- \`inputs/\`：用户上传的原始工作材料（只读参考，请勿覆盖或删除）。
- \`code/\`：代码开发任务产出的源码、离线 HTML 小工具与 \`code/README.md\`。
- \`outputs/\`：日常分析、统计整理产出的报告（如 \`outputs/report.md\`）与数据表（如 \`outputs/action-items.csv\`）。

执行要求：
1. 所有新建与修改操作严格限制在当前工作目录内，不要访问目录外的系统文件。
2. 优先使用已有本地工具（如 \`python3\`、\`node\`）实际核对计算与验证结果。
3. 编写代码或较长文件时保持实现精炼紧凑（单次输出避免过长，必要时分步写入），确保在模型单次输出上限内稳定完成。
4. 完成后在最终答复中清晰列出成果文件路径、验证方法与已知限制。
`;

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

function assertSafeId(value: string, label: string): void {
  if (!SAFE_ID_RE.test(value)) {
    throw new WorkbenchError("INVALID_ID", `非法的 ${label} 标识。`, 400, "workspace");
  }
}

function mimeForName(name: string): string {
  const ext = path.extname(name).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

function sha256Buffer(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function sha256File(filePath: string): Promise<{ sha256: string; size: number }> {
  const handle = await open(filePath, "r");
  try {
    const info = await handle.stat();
    const hash = createHash("sha256");
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let offset = 0;
    while (offset < info.size) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
      if (bytesRead <= 0) break;
      hash.update(chunk.subarray(0, bytesRead));
      offset += bytesRead;
    }
    return { sha256: hash.digest("hex"), size: info.size };
  } finally {
    await handle.close();
  }
}

function sanitizeFileName(rawName: string): string {
  const base = path.basename(rawName.replace(/\\/g, "/")).trim();
  const cleaned = base.replace(/[\x00-\x1f<>:"|?*]/g, "_").replace(/\s+/g, " ");
  if (!cleaned || cleaned === "." || cleaned === ".." || cleaned.startsWith(".")) {
    throw new WorkbenchError("FILE_TYPE_UNSUPPORTED", `不支持的文件名：${rawName}`, 415, "workspace");
  }
  const lower = cleaned.toLowerCase();
  if (lower === ".env" || lower.startsWith(".env.") || lower.endsWith(".key") || lower.endsWith(".pem")) {
    throw new WorkbenchError("FILE_TYPE_UNSUPPORTED", `禁止上传敏感凭据文件：${cleaned}`, 415, "workspace");
  }
  const ext = path.extname(lower);
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new WorkbenchError(
      "FILE_TYPE_UNSUPPORTED",
      `不支持的文件类型 (${ext || "无扩展名"})，仅支持 UTF-8 文本、Markdown、CSV、JSON 与常见代码文件。`,
      415,
      "workspace",
    );
  }
  return cleaned;
}

function validateStrictUtf8(bytes: Uint8Array, name: string): void {
  if (bytes.includes(0)) {
    throw new WorkbenchError(
      "FILE_TYPE_UNSUPPORTED",
      `文件 ${name} 包含二进制空字节，仅支持 UTF-8 文本文件。`,
      415,
      "workspace",
    );
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new WorkbenchError(
      "FILE_TYPE_UNSUPPORTED",
      `文件 ${name} 不是有效的 UTF-8 编码。`,
      415,
      "workspace",
    );
  }
}

function isSecretOrHidden(name: string): boolean {
  const lower = name.toLowerCase();
  if (name.startsWith(".")) return true;
  if (lower === "auth.json" || lower.endsWith(".pem") || lower.endsWith(".key")) return true;
  return false;
}

async function createZipFromEntries(
  zipPath: string,
  entries: Array<{ absPath: string; archiveName: string }>,
): Promise<void> {
  await mkdir(path.dirname(zipPath), { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const output = createWriteStream(zipPath);
    const archive = createZipArchiver();
    output.on("close", () => resolve());
    output.on("error", reject);
    archive.on("error", (err: unknown) => reject(err));
    archive.pipe(output);
    for (const entry of entries) {
      archive.file(entry.absPath, { name: entry.archiveName });
    }
    void archive.finalize();
  });
}

export class LocalWorkspace implements WorkspacePort {
  private readonly sessionsRoot: string;

  constructor(private readonly dataDir: string) {
    this.sessionsRoot = path.join(path.resolve(dataDir), "sessions");
  }

  private sessionDir(sessionId: string): string {
    assertSafeId(sessionId, "sessionId");
    return path.join(this.sessionsRoot, sessionId);
  }

  private pathsFor(sessionId: string): WorkspacePaths & {
    root: string;
    artifacts: string;
    inputs: string;
    code: string;
    outputs: string;
  } {
    const root = this.sessionDir(sessionId);
    const workspace = path.join(root, "workspace");
    return {
      root,
      workspace,
      stateDirectory: path.join(root, "cli"),
      artifacts: path.join(root, "artifacts"),
      inputs: path.join(workspace, "inputs"),
      code: path.join(workspace, "code"),
      outputs: path.join(workspace, "outputs"),
    };
  }

  async ensureSession(sessionId: string): Promise<WorkspacePaths> {
    const p = this.pathsFor(sessionId);
    await mkdir(p.inputs, { recursive: true });
    await mkdir(p.code, { recursive: true });
    await mkdir(p.outputs, { recursive: true });
    await mkdir(p.stateDirectory, { recursive: true });
    await mkdir(p.artifacts, { recursive: true });

    const agentsMd = path.join(p.workspace, "AGENTS.md");
    try {
      await stat(agentsMd);
    } catch {
      await writeFile(agentsMd, AGENTS_MD_CONTENT, "utf8");
    }

    return { workspace: p.workspace, stateDirectory: p.stateDirectory };
  }

  async removeSession(sessionId: string): Promise<void> {
    const dir = this.sessionDir(sessionId);
    await rm(dir, { recursive: true, force: true });
  }

  async pruneOrphanSessions(activeSessionIds: Set<string>): Promise<void> {
    let entries;
    try {
      entries = await readdir(this.sessionsRoot, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!SAFE_ID_RE.test(entry.name)) continue;
      if (!activeSessionIds.has(entry.name)) {
        await rm(path.join(this.sessionsRoot, entry.name), { recursive: true, force: true });
      }
    }
  }

  async upload(
    sessionId: string,
    uploads: Upload[],
    existingInputBytes: number,
  ): Promise<FileInfo[]> {
    if (uploads.length === 0) {
      throw new WorkbenchError("UPLOAD_EMPTY", "请至少选择一个文件上传。", 400, "workspace");
    }
    if (uploads.length > MAX_FILES_PER_UPLOAD) {
      throw new WorkbenchError(
        "UPLOAD_TOO_LARGE",
        `单次最多上传 ${MAX_FILES_PER_UPLOAD} 个文件。`,
        413,
        "workspace",
      );
    }

    let batchBytes = 0;
    const prepared: Array<{ cleanName: string; bytes: Uint8Array }> = [];
    for (const item of uploads) {
      const cleanName = sanitizeFileName(item.name);
      if (item.bytes.byteLength > MAX_FILE_BYTES) {
        throw new WorkbenchError(
          "UPLOAD_TOO_LARGE",
          `文件 ${cleanName} 超过单文件 20 MiB 限制。`,
          413,
          "workspace",
        );
      }
      batchBytes += item.bytes.byteLength;
      validateStrictUtf8(item.bytes, cleanName);
      prepared.push({ cleanName, bytes: item.bytes });
    }

    if (batchBytes > MAX_SESSION_INPUT_BYTES || existingInputBytes + batchBytes > MAX_SESSION_INPUT_BYTES) {
      throw new WorkbenchError(
        "UPLOAD_TOO_LARGE",
        "上传总大小超过单会话 100 MiB 配额。",
        413,
        "workspace",
      );
    }

    const p = this.pathsFor(sessionId);
    await this.ensureSession(sessionId);

    const existingNames = new Set(await readdir(p.inputs).catch(() => []));
    const writtenPaths: string[] = [];
    const results: FileInfo[] = [];
    const now = new Date().toISOString();

    try {
      for (const item of prepared) {
        const ext = path.extname(item.cleanName);
        const stem = item.cleanName.slice(0, item.cleanName.length - ext.length);
        let storedName = item.cleanName;
        let idx = 2;
        while (existingNames.has(storedName)) {
          storedName = `${stem}-${idx}${ext}`;
          idx += 1;
        }
        existingNames.add(storedName);

        const targetPath = path.join(p.inputs, storedName);
        await writeFile(targetPath, item.bytes);
        writtenPaths.push(targetPath);

        results.push({
          id: `file_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          sessionId,
          runId: null,
          kind: "input",
          relativePath: `inputs/${storedName}`,
          displayName: storedName,
          mime: mimeForName(storedName),
          size: item.bytes.byteLength,
          sha256: sha256Buffer(item.bytes),
          completeness: "complete",
          createdAt: now,
        });
      }
      return results;
    } catch (error) {
      await Promise.all(writtenPaths.map((wp) => rm(wp, { force: true }).catch(() => undefined)));
      throw error;
    }
  }

  async rollbackUploads(files: FileInfo[]): Promise<void> {
    for (const file of files) {
      try {
        const abs = await this.resolveFile(file);
        await rm(abs, { force: true });
      } catch {
        // Ignore rollback cleanup errors
      }
    }
  }

  private async walkSafeFiles(
    baseDir: string,
    relativePrefix: string,
    state: { count: number; totalBytes: number },
    depth = 0,
  ): Promise<Array<{ absPath: string; relPath: string; size: number }>> {
    if (depth > MAX_SCAN_DEPTH) return [];
    let entries;
    try {
      entries = await readdir(baseDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const collected: Array<{ absPath: string; relPath: string; size: number }> = [];
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (isSecretOrHidden(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const absPath = path.join(baseDir, entry.name);
      const relPath = relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        const nested = await this.walkSafeFiles(absPath, relPath, state, depth + 1);
        collected.push(...nested);
      } else if (entry.isFile()) {
        const st = await lstat(absPath);
        if (st.isSymbolicLink()) continue;
        if (state.count >= MAX_SCAN_FILES) break;
        if (state.totalBytes + st.size > MAX_SCAN_TOTAL_BYTES) continue;
        state.count += 1;
        state.totalBytes += st.size;
        collected.push({ absPath, relPath, size: st.size });
      }
    }
    return collected;
  }

  async scanWorkspace(sessionId: string): Promise<FileInfo[]> {
    const p = this.pathsFor(sessionId);
    await this.ensureSession(sessionId);
    const state = { count: 0, totalBytes: 0 };
    const entries = await this.walkSafeFiles(p.workspace, "", state);
    const now = new Date().toISOString();
    const results: FileInfo[] = [];

    for (const entry of entries) {
      if (entry.relPath === "AGENTS.md") continue;
      const { sha256, size } = await sha256File(entry.absPath);
      results.push({
        id: `file_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        sessionId,
        runId: null,
        kind: "workspace",
        relativePath: entry.relPath,
        displayName: path.basename(entry.relPath),
        mime: mimeForName(entry.relPath),
        size,
        sha256,
        completeness: "complete",
        createdAt: now,
      });
    }
    return results;
  }

  async collectArtifacts(run: Run, partial: boolean): Promise<FileInfo[]> {
    assertSafeId(run.id, "runId");
    const p = this.pathsFor(run.sessionId);
    await this.ensureSession(run.sessionId);
    const runArtifactRoot = path.join(p.artifacts, run.id);
    await mkdir(runArtifactRoot, { recursive: true });

    const completeness = partial ? "partial" : "complete";
    const now = new Date().toISOString();
    const results: FileInfo[] = [];
    const codeEntriesForZip: Array<{ absPath: string; archiveName: string }> = [];
    const allEntriesForZip: Array<{ absPath: string; archiveName: string }> = [];

    const state = { count: 0, totalBytes: 0 };
    const outputFiles = await this.walkSafeFiles(p.outputs, "", state);
    const codeFiles = await this.walkSafeFiles(p.code, "", state);

    // Fallback: capture root-level deliverables directly in workspace/ (excluding inputs, code, outputs, AGENTS.md)
    const rootDeliverables: Array<{ absPath: string; relPath: string }> = [];
    const topEntries = await readdir(p.workspace, { withFileTypes: true }).catch(() => []);
    for (const entry of topEntries) {
      if (entry.isSymbolicLink() || isSecretOrHidden(entry.name)) continue;
      if (entry.name === "inputs" || entry.name === "code" || entry.name === "outputs" || entry.name === "AGENTS.md") {
        continue;
      }
      if (entry.isFile()) {
        rootDeliverables.push({
          absPath: path.join(p.workspace, entry.name),
          relPath: entry.name,
        });
      }
    }

    const usedOutputRels = new Set<string>();
    for (const f of outputFiles) {
      const destRel = `outputs/${f.relPath}`;
      const destAbs = path.join(runArtifactRoot, destRel);
      await mkdir(path.dirname(destAbs), { recursive: true });
      await copyFile(f.absPath, destAbs);
      usedOutputRels.add(f.relPath);
      allEntriesForZip.push({ absPath: destAbs, archiveName: destRel });

      const { sha256, size } = await sha256File(destAbs);
      results.push({
        id: `file_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        sessionId: run.sessionId,
        runId: run.id,
        kind: "artifact_output",
        relativePath: destRel,
        displayName: f.relPath,
        mime: mimeForName(f.relPath),
        size,
        sha256,
        completeness,
        createdAt: now,
      });
    }

    for (const f of rootDeliverables) {
      if (usedOutputRels.has(f.relPath)) continue;
      const destRel = `outputs/${f.relPath}`;
      const destAbs = path.join(runArtifactRoot, destRel);
      await mkdir(path.dirname(destAbs), { recursive: true });
      await copyFile(f.absPath, destAbs);
      allEntriesForZip.push({ absPath: destAbs, archiveName: destRel });

      const { sha256, size } = await sha256File(destAbs);
      results.push({
        id: `file_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        sessionId: run.sessionId,
        runId: run.id,
        kind: "artifact_output",
        relativePath: destRel,
        displayName: f.relPath,
        mime: mimeForName(f.relPath),
        size,
        sha256,
        completeness,
        createdAt: now,
      });
    }

    for (const f of codeFiles) {
      const destRel = `code/${f.relPath}`;
      const destAbs = path.join(runArtifactRoot, destRel);
      await mkdir(path.dirname(destAbs), { recursive: true });
      await copyFile(f.absPath, destAbs);
      codeEntriesForZip.push({ absPath: destAbs, archiveName: f.relPath });
      allEntriesForZip.push({ absPath: destAbs, archiveName: destRel });

      const { sha256, size } = await sha256File(destAbs);
      results.push({
        id: `file_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        sessionId: run.sessionId,
        runId: run.id,
        kind: "artifact_code",
        relativePath: destRel,
        displayName: `code/${f.relPath}`,
        mime: mimeForName(f.relPath),
        size,
        sha256,
        completeness,
        createdAt: now,
      });
    }

    if (codeEntriesForZip.length > 0) {
      const codeZipRel = "code.zip";
      const codeZipAbs = path.join(runArtifactRoot, codeZipRel);
      await createZipFromEntries(codeZipAbs, codeEntriesForZip);
      const { sha256, size } = await sha256File(codeZipAbs);
      results.push({
        id: `file_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        sessionId: run.sessionId,
        runId: run.id,
        kind: "artifact_zip",
        relativePath: codeZipRel,
        displayName: "code.zip",
        mime: "application/zip",
        size,
        sha256,
        completeness,
        createdAt: now,
      });
    }

    if (allEntriesForZip.length > 0) {
      const bundleZipRel = "artifacts.zip";
      const bundleZipAbs = path.join(runArtifactRoot, bundleZipRel);
      await createZipFromEntries(bundleZipAbs, allEntriesForZip);
      const { sha256, size } = await sha256File(bundleZipAbs);
      results.push({
        id: `file_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        sessionId: run.sessionId,
        runId: run.id,
        kind: "artifact_zip",
        relativePath: bundleZipRel,
        displayName: "artifacts.zip",
        mime: "application/zip",
        size,
        sha256,
        completeness,
        createdAt: now,
      });
    }

    return results;
  }

  async resolveFile(file: FileInfo): Promise<string> {
    const p = this.pathsFor(file.sessionId);
    let baseRoot: string;
    if (file.kind === "input" || file.kind === "workspace") {
      baseRoot = p.workspace;
    } else {
      if (!file.runId) {
        throw new WorkbenchError("FILE_NOT_FOUND", "成果缺少归属轮次。", 404, "workspace");
      }
      assertSafeId(file.runId, "runId");
      baseRoot = path.join(p.artifacts, file.runId);
    }

    const rel = file.relativePath;
    if (!rel || rel.includes("\0") || path.isAbsolute(rel)) {
      throw new WorkbenchError("FORBIDDEN_PATH", "非法文件路径。", 403, "workspace");
    }
    const normalized = path.posix.normalize(rel.replace(/\\/g, "/"));
    if (normalized === "." || normalized === ".." || normalized.startsWith("../") || normalized.includes("/../")) {
      throw new WorkbenchError("FORBIDDEN_PATH", "拒绝路径穿越访问。", 403, "workspace");
    }

    const candidate = path.resolve(baseRoot, normalized);
    let baseReal: string;
    try {
      baseReal = await realpath(baseRoot);
    } catch {
      throw new WorkbenchError("FILE_NOT_FOUND", "文件所在目录不存在。", 404, "workspace");
    }

    let lst;
    try {
      lst = await lstat(candidate);
    } catch {
      throw new WorkbenchError("FILE_NOT_FOUND", "文件不存在或已被清理。", 404, "workspace");
    }
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new WorkbenchError("FORBIDDEN_PATH", "拒绝访问符号链接或非普通文件。", 403, "workspace");
    }

    const resolvedReal = await realpath(candidate);
    if (!resolvedReal.startsWith(baseReal + path.sep)) {
      throw new WorkbenchError("FORBIDDEN_PATH", "文件路径越界。", 403, "workspace");
    }
    return resolvedReal;
  }

  async readContent(file: FileInfo): Promise<ContentResponse> {
    const absPath = await this.resolveFile(file);
    const handle = await open(absPath, "r");
    try {
      const info = await handle.stat();
      const bytesToRead = Math.min(info.size, MAX_PREVIEW_BYTES);
      const buf = Buffer.alloc(bytesToRead);
      if (bytesToRead > 0) {
        await handle.read(buf, 0, bytesToRead, 0);
      }
      return {
        content: buf.toString("utf8"),
        truncated: info.size > MAX_PREVIEW_BYTES,
        mime: file.mime,
        size: info.size,
      };
    } finally {
      await handle.close();
    }
  }
}
