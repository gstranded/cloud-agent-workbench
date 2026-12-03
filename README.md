# 云端 Agent 助手工作台（Cloud Agent Workbench）

将真实 **OpenAI Codex CLI（`0.173.0`）** 的代码开发与日常文件分析能力带到浏览器中的云端工作台。采用**前后端分离双容器架构**与**暖调极简编辑风三栏界面**，支持多会话并发推进、页面关闭/容器重启后持久恢复、三层渐进式执行过程可视化，以及按轮次快照的成果在线预览与打包下载。

> **完整实机演示视频**：[演示视频.mp4](演示视频.mp4)（包含代码开发、日常 CSV 核对/转 Excel、多会话并发切换、成果预览下载及后续迭代全流程）

![云端 Agent 助手工作台桌面实景](qa/reports/2026-12-03-rerun/observed-desktop.png)

---

## 一、核心特性

- **真实 Agent CLI 驱动**：后端直接托管 `@openai/codex@0.173.0`（非交互 `codex exec --json` / `codex exec resume <thread_id> --json`），原生走 OpenAI Responses API（`/v1/responses`），不伪造工具循环。
- **前后端分离 · 单入口一键启动**：
  - `frontend`（`nginx:1.27-alpine`）：托管 React 19 + Vite + Tailwind CSS 生产构建，绑定唯一宿主机入口 `http://127.0.0.1:3000`，将 `/api/*` 反代至后端（SSE 关闭缓冲，上传支持 `110m`）。
  - `backend`（`node:24-bookworm-slim`）：仅监听容器内部 `:3001`，以非 root `node` 用户运行，内含 `node:sqlite`、`@openai/codex@0.173.0`、`python3`、`git`、`ripgrep`、`zip`，挂载 `/data` 持久化命名卷。
- **异步持久化与多会话并发**：
  - 每会话独立工作区（`workspace/{inputs,code,outputs}`）与独立 `CODEX_HOME`（减少 Codex 内部 SQLite 锁竞争、支持重启后原生 `resume`）。
  - 同会话通过数据库部分唯一索引严格串行；跨会话支持配置化并发（默认 `MAX_CONCURRENT_RUNS=2`）与持久化 FIFO 排队。
  - 任务生命周期与浏览器连接解耦，关闭页面、刷新或切到其他会话后任务持续推进，回来按事件游标自动补读。
- **三层渐进式执行可视化**：
  - 状态概览头（自然语言状态 + 实时计时器 + 活跃动作摘要）；
  - 可折叠“工作轨迹”时间线（进度播报、命令卡片、退出码与限额终端输出）；
  - 可展开技术诊断区（`runId`、`threadId`、排队/执行/收集分阶段耗时、真实 Token 用量与非致命告警）。
- **双入口成果预览与获取**：
  - 每轮回复底部内联交付芯片 + 右侧按轮次倒序的不可变成果快照（对比初版与修订版）；
  - 支持安全 Markdown 渲染、CSV 表格化预览、代码行号只读高亮、单文件 HTML 离线沙箱运行预览（`sandbox="allow-scripts allow-downloads"` + 禁网 CSP，支持小工具内导出 CSV），以及单文件、`code.zip` 与全量 `artifacts.zip` 下载。
- **完善的异常与边界处理**：
  - 独立进程组停止（`SIGTERM` → 3 秒后 `SIGKILL` 回收子进程树）、单轮超时保护、请求幂等（`requestId` + `payload_hash`）、同会话 `409 SESSION_BUSY` 保草稿、分层重试（复用原用户消息）与 `THREAD_CORRUPTED` 显式新上下文恢复、容器重启自愈标记 `interrupted`、严格 UTF-8 与 `realpath` 防路径穿越/符号链接拦截、全程凭据正则脱敏。

---

## 二、系统架构

```mermaid
flowchart LR
    U["浏览器工作台<br/>暖调极简编辑风 SPA"]
    F["frontend 容器 (Nginx)<br/>127.0.0.1:3000 → :80<br/>静态资源 + /api 反代 + SSE 无缓冲"]
    B["backend 容器 (Node 24 + Express 5)<br/>内部网络 :3001 · 非 root 运行"]
    C["Codex CLI 0.173.0<br/>每会话独立 CODEX_HOME"]
    M["模型 API (/v1/responses)"]
    D[("命名卷 workbench_data (/data)<br/>app.sqlite + sessions/&lt;id&gt;/{workspace,cli,artifacts}")]

    U -->|"HTTP / SSE"| F
    F -->|"反向代理 /api/*"| B
    B -->|"spawn / 进程组取消"| C
    C -->|"Responses API + 客户端工具"| M
    B --> D
    C --> D
```

后端内部遵循端口与适配器架构（详见 [ADR-002-模块边界.md](docs/adr/ADR-002-模块边界.md) 与 [MODULES.md](docs/MODULES.md)），并由 TypeScript AST 边界检查脚本 `scripts/check-boundaries.mjs` 自动守护，防止跨层耦合。

### Codex CLI 与模型代理适配说明

针对考试模型接口（OpenAI Responses API `/v1/responses`，模型 `linext-5.3-luna`），我们在每会话受控生成的 `CODEX_HOME/config.toml` 中完成了三项关键适配：
1. **禁用服务端/命名空间工具**：显式设置 `web_search = "disabled"` 与 `[agents] enabled = false`，避免新版 Codex 注入 `namespace: multi_agent_v1` 触发代理 `仅支持客户端执行的 function/custom 工具` 报错；
2. **凭据零落盘与防透传**：`config.toml` 仅引用 `env_key = "AGENT_API_KEY"`，并通过 `shell_environment_policy.exclude = ["AGENT_API_KEY", "OPENAI_API_KEY"]`（经 `--strict-config` 验证）降低命令执行环境暴露面；
3. **非致命告警隔离**：自定义模型名会产生 `item.completed`（`item.type = "error"`，提示 `Model metadata not found`），适配器将其归一化为 `diagnostic.warning`，仅顶层 `error` / `turn.failed` 判定为致命失败。

---

## 三、快速启动（Docker Compose）

### 环境要求
- Docker 24+ 与 Docker Compose v2+
- 本地开发或运行单测需要 Node.js 24+

### 1. 配置环境变量
复制示例配置并在本地 `.env` 填入运行时模型参数（`.env` 已加入 `.gitignore` 与 `.dockerignore`，**严禁提交真实密钥**）：

```bash
cp .env.example .env
```

| 环境变量 | 说明 | 默认值 / 要求 |
| --- | --- | --- |
| `APP_PORT` | 宿主机浏览器访问端口（仅绑定 `127.0.0.1`） | `3000` |
| `AGENT_PROVIDER` | Agent 适配器 | `codex` |
| `AGENT_API_BASE_URL` | 模型 API 基址（原样使用，不自动拼 `/v1`） | 必填 |
| `AGENT_API_KEY` | 临时 API 凭据（仅注入 `backend` 运行时环境） | 必填 |
| `AGENT_MODEL` | 可用模型 ID（如 `linext-5.3-luna`） | 必填 |
| `MAX_CONCURRENT_RUNS` | 全局跨会话最大并发任务数（设为 `1` 可严格串行排队） | `2` |
| `RUN_TIMEOUT_MS` | 单轮任务最长执行时间（毫秒） | `480000`（8 分钟） |

> 未配置 `AGENT_API_KEY` 时服务仍可正常启动：顶部会提示缺少的变量名，历史会话浏览、文件预览与成果下载不受影响，提交新任务会明确返回 `503 CONFIG_MISSING`。

### 2. 一键构建与启动

```bash
docker compose up --build -d
docker compose ps
```

打开浏览器访问：**`http://localhost:3000`**

查看服务日志或健康状态：

```bash
curl -s http://localhost:3000/api/health
docker compose logs -f backend
```

### 3. 数据卷管理与重启

- **保留数据重启**（历史会话、工作区文件、成果快照与 Codex thread 全部保留）：
  ```bash
  docker compose down && docker compose up -d
  ```
- **清空持久卷重新开始**（谨慎操作，会删除 `workbench_data` 命名卷）：
  ```bash
  docker compose down -v
  ```

---

## 四、使用指南与双场景演示

仓库内置两套开箱即用的演示材料与 Prompt（详见 [简单演示指南](docs/demo.md)、[双场景进阶演示](docs/demo-复杂案例.md) 与 [演示材料目录](fixtures/demo/README.md)）：

### 场景一：代码开发与多轮迭代（离线小工具）
1. 点击左侧 **「新建会话」**，提交开发离线单文件网页工具（如中文待办清单或离线 CSV 数据检查工具，保存至 `code/index.html` + `code/README.md`）的指令；
2. 观察实时折叠工作轨迹中的命令执行与输出，完成后点击内联成果卡或右侧 **「成果」→ `code/index.html` →「运行」**，在离线沙箱 iframe（`sandbox="allow-scripts allow-downloads"` + 禁网 CSP）中直接交互验证；
3. 同一会话继续提出修改意见（如增加“导出异常行 CSV”或新交互功能），Codex 经原生 `resume` 复用上下文完成增量修改，右侧保留第 1 轮与第 2 轮独立快照，支持单文件预览、下载与 `code.zip` / `artifacts.zip` 打包下载。

### 场景二：日常材料上传分析与后续整理（并行多会话）
1. 在会话 A 运行期间新建 **会话 B**，点击左下角 **`+`** 或拖拽上传工作材料（如 `fixtures/demo/simple/订单明细.csv` 或 `fixtures/project-notes.md` + `fixtures/work-items.csv`）；
2. 要求助手用 `python3` 复算核对并输出修正后的 CSV / Excel（`.xlsx`）或结构化 Markdown 报告（`outputs/report.md`、`outputs/action-items.csv`），未明确字段标“待确认”；
3. 在线预览渲染后的 Markdown 报告与表格化 CSV，再追问进行二次整理或分组，对比两轮快照并下载成果。

---

## 五、本地开发与测试命令

```bash
# 安装 contracts / backend / frontend 独立依赖
npm run setup

# 架构模块边界 AST 检查 + 全栈 TypeScript 类型检查 + 后端单元测试
npm run check

# 仅运行边界检查 / 独立数据基准复算
npm run check:boundaries
node scripts/verify-demo.mjs

# 独立 QA 严格模式单元测试（148 项）
npm --prefix qa run test:strict

# 开发模式（前端 Vite :5173 代理 /api 到后端 :3001）
npm run dev:backend
npm run dev:frontend
```

---

## 六、实际验证结果与证据

详细实测记录与 QA 回归报告见 [docs/verification.md](docs/verification.md) 与 [qa/reports/2026-12-03-rerun.md](qa/reports/2026-12-03-rerun.md)：

- **架构与静态检查**：`npm run check:boundaries`（20 个源码文件通过）、`npm run typecheck`（contracts / backend / frontend 全通过）；
- **单元与集成自动化**：独立 QA 严格模式单元合同测试 **148/148 通过**，无模型 HTTP API 回归 **27/27 通过**，Docker 双容器健康启动（非 root `uid=1000(node)`，`codex-cli 0.173.0`）；
- **环境与真实脱敏事件流**：[evidence/environment.txt](evidence/environment.txt)、[evidence/runs/](evidence/runs/)。

---

## 七、工程取舍与已知限制

| 维度 | 当前实现取舍 | 已知限制与后续演进方向 |
| --- | --- | --- |
| **隔离边界** | 单后端非 root 容器 + 每会话独立工作区与 `CODEX_HOME` + `127.0.0.1` 仅本机监听 | 属于面向可信单用户的逻辑隔离，非多租户 OS 级强沙箱；多用户/公网需拆分为每任务独立临时执行容器 |
| **并发与调度** | 单进程持久化调度，同会话严格串行，跨会话默认 `MAX_CONCURRENT_RUNS=2` + FIFO 排队 | 禁止后端多副本部署，防止重复领取；大规模场景需独立 worker 与分布式队列 |
| **流式粒度** | `codex exec --json` 事件/步骤级流式推送（非实验性 `app-server`） | 界面按进度播报与命令步骤实时更新，而非逐字符打字机流；换取了进程组级干净取消与高稳定性 |
| **上游输出上限** | 遵循代理协议，不注入未声明支持的 `reasoning.effort`，通过 `AGENTS.md` 引导精简分步生成 | 考试代理单次响应上限 `max_output_tokens=8192`，超长单次代码生成可能触发截断，建议拆分步骤或精简单文件体积 |
| **重启恢复** | 容器重启保留全部 SQLite 历史、工作区、成果快照及 `CODEX_HOME` thread | 不会原地恢复中断中的子进程，重启时自动标记 `interrupted` 并保留已有部分成果供用户重试或续聊 |
| **文件与预览范围** | 支持 UTF-8 文本/Markdown/CSV/JSON/常见代码上传（单文件 ≤ 20 MiB，单会话 ≤ 100 MiB）；单文件 HTML 离线沙箱预览 | 首版不支持 PDF/DOCX/XLSX/扫描件解析；多文件或需后端服务的代码项目需下载 `code.zip` 本地运行 |
| **存储引擎** | Node 24 内置 `node:sqlite`（WAL + 短事务），零原生编译依赖 | 当前在 Node 24 中为 Release Candidate，已锁定 Node 24 并经 148 项严格单测回归 |

---

## 八、仓库结构与设计文档

```text
cloud-agent-workbench/
├── compose.yaml                # 双容器编排（frontend Nginx + backend Node/Codex）
├── .env.example                # 运行时环境变量样例（无密钥）
├── contracts/                  # 公共纯 TypeScript REST/SSE DTO 契约
├── backend/                    # Node 24 + Express 5 + node:sqlite + Codex 0.173.0
│   ├── Dockerfile
│   ├── src/domain/             # 无 I/O 领域端口与错误模型
│   ├── src/application/        # WorkbenchService 调度、状态机、重试与恢复
│   ├── src/modules/            # storage / workspace / codex / runner / http
│   └── test/                   # 模块单元测试与 HTTP 集成测试
├── frontend/                   # React 19 + Vite + Tailwind CSS（暖调极简编辑风）
│   ├── Dockerfile & nginx.conf
│   └── src/                    # api / app / features/{sessions,conversation,composer,artifacts} / shared
├── fixtures/                   # 演示用 CSV 与 Markdown 材料
├── scripts/                    # 边界检查、基准复算、E2E 验收与截图脚本
├── qa/                         # 独立 QA 自动化测试工程（148 单元 + 39 API + 14 浏览器）
├── docs/                       # ADR-001 / ADR-002 / MODULES / PLAN / demo / verification
└── evidence/                   # 脱敏运行日志、截图与实测摘要
```

- 应用架构决策：[docs/adr/ADR-001.md](docs/adr/ADR-001.md)
- 模块边界决策：[docs/adr/ADR-002-模块边界.md](docs/adr/ADR-002-模块边界.md)
- 模块职责清单：[docs/MODULES.md](docs/MODULES.md)
- 分模块开发计划：[docs/PLAN.md](docs/PLAN.md)
- 演示材料与流程：[docs/demo.md](docs/demo.md)
- 实际验证记录：[docs/verification.md](docs/verification.md)
