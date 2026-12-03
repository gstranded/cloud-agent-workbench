import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "backend/package.json"));
const ts = require("typescript");
const violations = [];

async function walk(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
  }
  return files;
}
function owner(file) {
  const p = path.relative(root, file).split(path.sep).join("/");
  if (p.startsWith("contracts/src/")) return "contracts";
  if (p.startsWith("backend/src/domain/")) return "domain";
  if (p.startsWith("backend/src/application/")) return "application";
  const backendModule = p.match(/^backend\/src\/modules\/([^/]+)\//);
  if (backendModule) return `backend:${backendModule[1]}`;
  if (p.startsWith("backend/src/")) return "composition";
  const feature = p.match(/^frontend\/src\/features\/([^/]+)\//);
  if (feature) return `frontend:${feature[1]}`;
  if (p.startsWith("frontend/src/api/")) return "frontend:api";
  if (p.startsWith("frontend/src/app/")) return "frontend:app";
  if (p.startsWith("frontend/src/shared/")) return "frontend:shared";
  if (p.startsWith("frontend/src/")) return "frontend:composition";
  return "outside";
}
function check(file, specifier, position) {
  const from = owner(file);
  const relative = specifier.startsWith(".");
  const to = relative ? owner(path.resolve(path.dirname(file), specifier)) : "external";
  let valid = true;
  if (relative && to === "outside") valid = false;
  if (from === "contracts") valid = relative && to === "contracts";
  if (from === "domain") valid = to === "domain" || specifier === "@cloud-agent/contracts";
  if (from === "application") {
    valid = to === "application" || to === "domain" || specifier === "@cloud-agent/contracts";
  }
  if (from.startsWith("backend:")) {
    const permitted = new Set([from, "domain", "contracts", "external"]);
    if (from === "backend:http") permitted.add("application");
    valid = permitted.has(to);
  }
  if (from === "composition" && to.startsWith("frontend:")) valid = false;
  if (from.startsWith("frontend:")) {
    if (["domain", "application", "composition"].includes(to) || to.startsWith("backend:")) valid = false;
    if (from !== "frontend:composition" && to.startsWith("frontend:")) {
      const allowed = new Set([from, "frontend:shared", "frontend:api"]);
      if (from === "frontend:shared") allowed.delete("frontend:api");
      if (from === "frontend:api") allowed.delete("frontend:shared");
      valid = valid && allowed.has(to);
    }
    if (specifier.startsWith("node:")) valid = false;
  }
  if (!valid) violations.push(`${path.relative(root, file)}:${position} ${from} → ${specifier} (${to})`);
}
const files = [
  ...await walk(path.join(root, "contracts/src")),
  ...await walk(path.join(root, "backend/src")),
  ...await walk(path.join(root, "frontend/src")),
];
for (const file of files) {
  const source = ts.createSourceFile(file, await readFile(file, "utf8"), ts.ScriptTarget.Latest, true);
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      check(file, node.moduleSpecifier.text, source.getLineAndCharacterOfPosition(node.pos).line + 1);
    }
    if (ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteralLike(argument)) {
        check(file, argument.text, source.getLineAndCharacterOfPosition(node.pos).line + 1);
      } else {
        violations.push(`${path.relative(root, file)}:禁止无法静态检查的动态模块加载`);
      }
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)) {
      check(file, node.argument.literal.text, source.getLineAndCharacterOfPosition(node.pos).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}
if (violations.length) {
  console.error(`模块依赖检查失败：\n${violations.join("\n")}`);
  process.exitCode = 1;
} else {
  console.log(`模块依赖检查通过：${files.length} 个源码文件。`);
}
