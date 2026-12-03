import assert from "node:assert/strict";
import { mkdir, writeFile, readFile, stat, symlink, access, realpath } from "node:fs/promises";
import path from "node:path";
import type { WorkspacePort, WorkspacePaths } from "../../backend/src/domain/ports.js";
import { contract, assertCode } from "../support/harness.js";
import { file, run, sha256 } from "../support/data.js";
import { readZip } from "../support/zip.js";

const MiB = 1024 * 1024;
function workspaceCase(id: number, title: string,
  body: (ws: WorkspacePort, p: WorkspacePaths, dir: string) => Promise<void>) {
  contract(`U-FS-${String(id).padStart(3, "0")} ${title}`, "createWorkspace", async (impl, _t, dir) => {
    const ws = impl.createWorkspace!(dir);
    const p = await ws.ensureSession("s1");
    await body(ws, p, dir);
  });
}
workspaceCase(1, "初始化目录与 AGENTS 约定，重复初始化不覆盖", async (ws, p) => {
  for (const target of [p.workspace, p.stateDirectory]) assert.ok((await stat(target)).isDirectory());
  const agents = path.join(p.workspace, "AGENTS.md");
  assert.match(await readFile(agents, "utf8"), /inputs|材料/);
  await writeFile(agents, "用户补充约定");
  await ws.ensureSession("s1");
  assert.equal(await readFile(agents, "utf8"), "用户补充约定");
});
workspaceCase(2, "两会话 workspace 和 CODEX_HOME 不同", async (ws, p) => {
  const other = await ws.ensureSession("s2");
  assert.notEqual(p.workspace, other.workspace);
  assert.notEqual(p.stateDirectory, other.stateDirectory);
});
for (const [i, id] of ["../escape", "/tmp/escape", "a/b", "a\\b", "", ".."].entries()) {
  workspaceCase(3 + i, `拒绝非法 sessionId ${JSON.stringify(id)}`, async (ws) => {
    await assert.rejects(ws.ensureSession(id));
  });
}
workspaceCase(9, "中文 UTF-8 上传、大小和 SHA256 逐字节一致", async (ws) => {
  const bytes = Buffer.from("交通,金额\n地铁,4.50\n🌏");
  const [f] = await ws.upload("s1", [{ name: "账单.csv", bytes }], 0);
  assert.ok(f); assert.equal(f.kind, "input");
  assert.equal(f.sha256, sha256(bytes)); assert.equal(f.size, bytes.length);
  assert.deepEqual(await readFile(await ws.resolveFile(f)), bytes);
  assert.equal((await ws.readContent(f)).content, bytes.toString("utf8"));
});
workspaceCase(10, "同名上传两个不同材料都保留", async (ws) => {
  const a = await ws.upload("s1", [{ name: "note.txt", bytes: Buffer.from("first") }], 0);
  const b = await ws.upload("s1", [{ name: "note.txt", bytes: Buffer.from("second") }], 5);
  assert.notEqual(a[0]!.relativePath, b[0]!.relativePath);
  assert.equal(await readFile(await ws.resolveFile(a[0]!), "utf8"), "first");
  assert.equal(await readFile(await ws.resolveFile(b[0]!), "utf8"), "second");
});
workspaceCase(11, "空批次拒绝，空文本文件允许", async (ws) => {
  await assert.rejects(ws.upload("s1", [], 0));
  const [f] = await ws.upload("s1", [{ name: "empty.txt", bytes: Buffer.alloc(0) }], 0);
  assert.equal(f?.size, 0);
  assert.equal((await ws.readContent(f!)).content, "");
});
workspaceCase(12, "10 个材料允许，11 个拒绝且不留下文件", async (ws) => {
  const uploads = Array.from({ length: 10 }, (_, i) => ({ name: `${i}.txt`, bytes: Buffer.from("x") }));
  assert.equal((await ws.upload("s1", uploads, 0)).length, 10);
  await assert.rejects(ws.upload("s1", [...uploads, { name: "11.txt", bytes: Buffer.from("x") }], 10),
    (e) => assertCode(e, "UPLOAD_TOO_LARGE"));
  assert.equal((await ws.scanWorkspace("s1")).filter((f) => f.relativePath.includes("inputs/")).length, 10);
});
workspaceCase(13, "20 MiB 允许，超过一字节拒绝", async (ws) => {
  const accepted = await ws.upload("s1", [{ name: "limit.txt", bytes: Buffer.alloc(20 * MiB, 65) }], 0);
  assert.equal(accepted[0]?.size, 20 * MiB);
  await assert.rejects(ws.upload("s1", [{ name: "over.txt", bytes: Buffer.alloc(20 * MiB + 1, 65) }], 20 * MiB),
    (e) => assertCode(e, "UPLOAD_TOO_LARGE"));
});
workspaceCase(14, "会话累计恰好 100 MiB 允许，超过一字节拒绝", async (ws) => {
  assert.equal((await ws.upload("s1", [{ name: "last.txt", bytes: Buffer.from("a") }], 100 * MiB - 1)).length, 1);
  await assert.rejects(ws.upload("s1", [{ name: "over.txt", bytes: Buffer.from("b") }], 100 * MiB),
    (e) => assertCode(e, "UPLOAD_TOO_LARGE"));
});
workspaceCase(15, "单批超过 100 MiB 拒绝，不能把单文件限额当批限额", async (ws) => {
  const bytes = Buffer.alloc(17 * MiB, 65);
  await assert.rejects(ws.upload("s1", Array.from({ length: 6 }, (_, i) => ({ name: `${i}.txt`, bytes })), 0),
    (e) => assertCode(e, "UPLOAD_TOO_LARGE"));
});
for (const [i, bytes] of [Buffer.from([0xc3, 0x28]), Buffer.from([0xe4, 0xb8]), Buffer.from([0xff]), Buffer.from([65, 0, 66])].entries()) {
  workspaceCase(16 + i, `拒绝非法 UTF-8/二进制样本 ${i + 1}`, async (ws) => {
    await assert.rejects(ws.upload("s1", [{ name: "bad.txt", bytes }], 0));
    assert.deepEqual(await ws.scanWorkspace("s1"), []);
  });
}
for (const [i, name] of ["a.exe", "a.pdf", ".env", "private.pem"].entries()) {
  workspaceCase(20 + i, `首版拒绝 ${name}`, async (ws) => {
    await assert.rejects(ws.upload("s1", [{ name, bytes: Buffer.from("abc") }], 0),
      (e) => assertCode(e, "FILE_TYPE_UNSUPPORTED"));
  });
}
workspaceCase(24, "上传路径名拒绝或安全清洗，不能写出工作区", async (ws, p, dir) => {
  let accepted;
  try {
    accepted = await ws.upload("s1", [{ name: "../../escaped.txt", bytes: Buffer.from("safe") }], 0);
  } catch (error) {
    assert.ok(error instanceof Error);
    assert.ok("code" in error, "必须是明确的文件名校验错误");
  }
  if (accepted) {
    const f = accepted[0]; assert.ok(f);
    assert.ok((await ws.resolveFile(f)).startsWith(await realpath(p.workspace) + path.sep));
    assert.ok(!f.relativePath.includes(".."));
  }
  await assert.rejects(access(path.join(dir, "escaped.txt")));
});
workspaceCase(25, "批内后一个非法材料不能留下前一个材料", async (ws) => {
  await assert.rejects(ws.upload("s1", [
    { name: "valid.txt", bytes: Buffer.from("okay") },
    { name: "invalid.exe", bytes: Buffer.from("bad") },
  ], 0));
  assert.deepEqual(await ws.scanWorkspace("s1"), []);
});
workspaceCase(26, "回滚新上传不删除旧材料", async (ws) => {
  const old = await ws.upload("s1", [{ name: "old.txt", bytes: Buffer.from("old") }], 0);
  const next = await ws.upload("s1", [{ name: "new.txt", bytes: Buffer.from("new") }], 3);
  await ws.rollbackUploads(next);
  assert.equal(await readFile(await ws.resolveFile(old[0]!), "utf8"), "old");
  await assert.rejects(ws.resolveFile(next[0]!));
});
workspaceCase(27, "扫描排除隐藏文件、凭据、依赖和符号链接", async (ws, p, dir) => {
  await writeFile(path.join(p.workspace, "visible.txt"), "yes");
  await writeFile(path.join(p.workspace, ".env"), "secret");
  await writeFile(path.join(p.workspace, "auth.json"), "secret");
  await mkdir(path.join(p.workspace, "node_modules"));
  await writeFile(path.join(p.workspace, "node_modules", "dep.js"), "dependency");
  const outside = path.join(dir, "outside.txt"); await writeFile(outside, "outside");
  await symlink(outside, path.join(p.workspace, "link.txt"));
  assert.deepEqual((await ws.scanWorkspace("s1")).map((f) => f.relativePath), ["visible.txt"]);
});
for (const [i, relativePath] of ["../../outside.txt", "/etc/passwd", "..\\outside.txt", "bad\0.txt"].entries()) {
  workspaceCase(28 + i, `文件解析拒绝越界路径 ${JSON.stringify(relativePath)}`, async (ws) => {
    await assert.rejects(ws.resolveFile(file("bad", { relativePath })));
  });
}
workspaceCase(32, "直接及中间目录 symlink 越界均拒绝", async (ws, p, dir) => {
  const outside = path.join(dir, "outside"); await mkdir(outside); await writeFile(path.join(outside, "secret.txt"), "secret");
  await symlink(path.join(outside, "secret.txt"), path.join(p.workspace, "direct.txt"));
  await symlink(outside, path.join(p.workspace, "nested"));
  for (const relativePath of ["direct.txt", "nested/secret.txt"]) {
    await assert.rejects(ws.resolveFile(file("bad", { kind: "workspace", relativePath })));
  }
});
workspaceCase(33, "成果快照覆盖 code、outputs 和根目录成果", async (ws, p) => {
  await writeFile(path.join(p.workspace, "code", "app.py"), "print('ok')");
  await writeFile(path.join(p.workspace, "outputs", "report.md"), "# 报告");
  await writeFile(path.join(p.workspace, "root.csv"), "a,b\n1,2");
  const files = await ws.collectArtifacts(run(), false);
  assert.ok(files.some((f) => f.kind === "artifact_code" && f.displayName.endsWith("app.py")));
  for (const name of ["report.md", "root.csv"]) assert.ok(files.some((f) => f.displayName.endsWith(name)));
  for (const f of files) assert.equal(f.sha256, sha256(await readFile(await ws.resolveFile(f))));
});
workspaceCase(34, "两轮快照不可变，工作区后续修改不污染旧轮", async (ws, p) => {
  const report = path.join(p.workspace, "outputs", "report.md");
  await writeFile(report, "version-one");
  const first = (await ws.collectArtifacts(run("r1"), false)).find((f) => f.displayName === "report.md")!;
  assert.ok(first);
  await writeFile(report, "version-two");
  const second = (await ws.collectArtifacts(run("r2"), false)).find((f) => f.displayName === "report.md")!;
  assert.equal(await readFile(await ws.resolveFile(first), "utf8"), "version-one");
  assert.equal(await readFile(await ws.resolveFile(second), "utf8"), "version-two");
  assert.notEqual(first.sha256, second.sha256);
});
workspaceCase(35, "失败/取消的部分成果全部标记 partial", async (ws, p) => {
  await writeFile(path.join(p.workspace, "outputs", "partial.md"), "未完成");
  const files = await ws.collectArtifacts(run(), true);
  assert.ok(files.length > 0);
  assert.ok(files.every((f) => f.completeness === "partial" && f.runId === "r1"));
});
workspaceCase(36, "ZIP 实际解压核对内容并排除 inputs、凭据、依赖", async (ws, p) => {
  await writeFile(path.join(p.workspace, "code", "main.py"), "print(42)");
  await writeFile(path.join(p.workspace, "code", ".env"), "secret");
  await mkdir(path.join(p.workspace, "code", "node_modules"));
  await writeFile(path.join(p.workspace, "code", "node_modules", "dep.js"), "dep");
  await writeFile(path.join(p.workspace, "outputs", "report.md"), "result");
  await ws.upload("s1", [{ name: "source.txt", bytes: Buffer.from("input") }], 0);
  const files = await ws.collectArtifacts(run(), false);
  const codeZip = files.find((f) => f.displayName === "code.zip");
  const allZip = files.find((f) => f.displayName === "artifacts.zip");
  assert.ok(codeZip); assert.ok(allZip);
  const code = await readZip(await ws.resolveFile(codeZip));
  const all = await readZip(await ws.resolveFile(allZip));
  assert.equal(code.get("main.py")?.toString(), "print(42)");
  assert.equal(all.get("code/main.py")?.toString(), "print(42)");
  assert.equal(all.get("outputs/report.md")?.toString(), "result");
  assert.ok([...all.keys()].every((key) => !/inputs|node_modules|\.env|\.\./.test(key)));
});
workspaceCase(37, "预览 512 KiB 截断标记准确，完整文件可读取", async (ws) => {
  const bytes = Buffer.alloc(512 * 1024 + 1, 65);
  const [f] = await ws.upload("s1", [{ name: "big.txt", bytes }], 0);
  const preview = await ws.readContent(f!);
  assert.equal(preview.truncated, true);
  assert.ok(Buffer.byteLength(preview.content) <= 512 * 1024);
  assert.equal((await readFile(await ws.resolveFile(f!))).length, bytes.length);
});
workspaceCase(38, "删除会话幂等且保留另一会话", async (ws, p) => {
  const other = await ws.ensureSession("s2");
  await ws.removeSession("s1"); await ws.removeSession("s1");
  await assert.rejects(access(p.workspace)); await access(other.workspace);
});
workspaceCase(39, "启动清理孤儿目录，仅保留数据库已有会话", async (ws, p) => {
  const orphan = await ws.ensureSession("orphan");
  await ws.pruneOrphanSessions(new Set(["s1"]));
  await access(p.workspace); await assert.rejects(access(orphan.workspace));
});
