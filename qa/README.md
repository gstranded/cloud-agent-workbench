# 测试交接说明

本目录由测试 Agent 维护。业务实现由开发 Agent 维护。测试根据 `contracts/src/index.ts`、`backend/src/domain/ports.ts` 和 `docs/MODULES.md` 编写，没有修改业务源码、根构建脚本或全局 Codex。

## 测试内容

| 入口 | 内容 | 模型调用 |
| --- | --- | --- |
| `unit/contracts.test.ts` | API 版本、状态分类 | 无 |
| `unit/repository.test.ts` | 实际 SQLite、事务回滚、FIFO、幂等、恢复、持久化、级联删除 | 无 |
| `unit/workspace.test.ts` | 实际临时目录、上传边界、UTF-8、symlink、两轮快照、ZIP 解压和哈希 | 无 |
| `unit/agent.test.ts` | 实际 CodexAdapter 的配置、参数、事件归一化、脱敏 | 无 |
| `unit/runner.test.ts` | 实际 ProcessRunner + 真实本地子进程夹具、超时、取消、孙进程清理 | 无 |
| `unit/application.test.ts` | 实际 WorkbenchService + 实际 SQLite + 受控 Agent/Runner/Workspace 端口 | 无 |
| `unit/harness.test.ts` | 跳过、严格失败、导入错误不可掩盖 | 无 |
| `api/test_http.py` | REST、上传、下载、错误体；启用后另测 SSE、原生续聊和真实成果 | 部分用例需要 |
| `browser/test_workbench.py` | 真实 DOM 的会话、草稿、上传、布局；启用后另测执行/下载/HTML/页面关闭 | 部分用例需要 |
| `browser/check_runtime.py` | Chromium 启动能力，不属于应用验收 | 无 |
| `TEST_CASES.md` | 180 个设计场景，含自动化映射和补充验收 | 按场景 |

当前有 205 项可发现自动化测试：单元148、API40、浏览器17。首轮执行结果见 `reports/2026-12-03.md`；最新回归见 `reports/2026-12-03-rerun.md`。不要把设计场景数、测试函数数和参数展开后的执行数相加。

## 上传与材料分析覆盖

| 能力 | 自动化入口 | 核验内容 |
| --- | --- | --- |
| 中文名文本/CSV上传、预览、下载 | U-FS-009、F-API-006、F-UI-005 | 原文件字节、大小、SHA256、归属 |
| 同名材料、批量、大小、非法编码/类型 | U-FS-010～026、F-API-007～010、F-UI-006 | 不覆盖旧材料、精确限额、失败回滚、可读错误 |
| 外会话材料引用 | U-APP-017、F-API-013 | 拒绝引用，不启动任务 |
| CSV完整分析 | F-API-020 | 下载JSON；逐行计数6、总额1287.00、四分类精确相等 |
| 会议材料分析与续聊调整 | F-API-021 | 三行动项的负责人/任务/日期；已确认与待确认；只延期小林一天；原线程、原材料和旧快照保留 |
| 浏览器上传→预览→分析→预览成果→下载→刷新 | F-UI-013 | 6行CSV实际表格预览；请求带上传ID；下载JSON精确核对；刷新后成果仍可读；原材料下载不变 |
| 复杂CSV表格预览与完整下载 | F-UI-014 | 205行、引号/逗号/字段内换行；只预览200行并明确提示；下载保留206行含表头 |
| Markdown材料预览 | F-UI-015 | 正常中文可读；script/onerror/javascript链接不执行 |

会议分析与浏览器材料闭环已有可执行脚本，不只是夹具或设计条目。完整前端与真实模型的**核心验收**已经脚本化，但180个设计场景尚未全部自动化：断网恢复、迟到响应、恶意HTML实际阻断、Docker重启/故障注入等仍有补充验收。PDF/Word/图片解析属于首版未支持的材料类型，当前只验证明确拒绝，不能声称已支持分析。

## 安装与运行

从仓库根目录执行：

```bash
npm --prefix qa ci
npm --prefix contracts run build
npm --prefix qa run typecheck
npm --prefix qa test

python3 -m venv /tmp/cloud-agent-qa-venv
/tmp/cloud-agent-qa-venv/bin/python -m pip install -r qa/requirements.txt
PLAYWRIGHT_BROWSERS_PATH=/tmp/cloud-agent-qa-browsers \
  /tmp/cloud-agent-qa-venv/bin/python -m playwright install chromium
```

当前机器已安装 QA 的 npm 依赖、上述 `/tmp` Python 环境和 Chromium。`/tmp` 可能被系统清理；清理后按命令重建即可。测试运行需要 Node 24，Python 3.9 或更高；推荐 Python 3.11+。

单元模块目前已接入已存在的公开构造器：

```bash
npm --prefix qa run test:strict
# 单独复现模块或 case，选项应置于文件名之前：
cd qa
./node_modules/.bin/tsx --test --test-name-pattern='U-DB-011' unit/repository.test.ts
```

严格模式中缺少工厂就是失败；普通模式中明确显示 SKIP。如果 adapter 文件存在但导入失败、类型检查失败或断言失败，均不能以“模块未开发”跳过。

无模型 API 集成可独立启动真实 HTTP/应用/存储/文件模块，Agent 与 Runner 使用明确标识的 QA 夹具：

```bash
/tmp/cloud-agent-qa-venv/bin/python qa/run_api_fixture.py
# 输出完整日志和 JUnit XML；退出码保留 pytest 结果。
```

该夹具只在 `qa/serve-fixture.ts` 内装配，不进入生产入口。它不能证明 Codex、模型、成果生成和浏览器闭环通过。默认只选择 `not agent` 的 API 用例。

完整服务启动后执行：

```bash
cd qa
QA_BASE_URL=http://127.0.0.1:3000 \
  /tmp/cloud-agent-qa-venv/bin/python -m pytest api -m 'not agent' -q
QA_BASE_URL=http://127.0.0.1:3000 \
PLAYWRIGHT_BROWSERS_PATH=/tmp/cloud-agent-qa-browsers \
  /tmp/cloud-agent-qa-venv/bin/python -m pytest browser -m 'not agent' \
  --browser chromium --screenshot only-on-failure --tracing retain-on-failure
```

真实 Agent 验收需要服务已配置模型。不要将真实 key 写进 QA 文件、参数或报告。使用已经由服务端注入的凭据：

```bash
cd qa
QA_BASE_URL=http://127.0.0.1:3000 QA_ALLOW_AGENT_RUNS=1 \
PLAYWRIGHT_BROWSERS_PATH=/tmp/cloud-agent-qa-browsers \
QA_REQUIRE_IMPLEMENTATION=1 \
  /tmp/cloud-agent-qa-venv/bin/python -m pytest api browser -m 'not p1' \
  --browser chromium --screenshot only-on-failure --tracing retain-on-failure \
  --junitxml=/tmp/cloud-agent-qa-full.xml
```

`QA_ALLOW_AGENT_RUNS=1` 启用会消耗模型调用的用例。每个用例只清理自己创建的会话，不删除现有会话或持久卷。只读的成果/SSE/游标API用例共用一个已完成的QA轮次，减少重复模型调用；测试不会改写该轮次。

可选参数：`QA_EVIDENCE_DIR=/tmp/cloud-agent-qa-evidence` 归档QA轮次元数据、完整SSE与小型成果；`QA_BROWSER_URL` 可指定独立前端测试入口，API默认仍使用 `QA_BASE_URL`。不要将独立入口测试结果混写为运行中旧镜像已通过。`poll_run` 每轮默认等待120秒，可用 `QA_RUN_TIMEOUT_SECONDS` 调整，超时即失败，清理时仅取消该用例自己的任务。

若只运行部分模块，严格模式配合显式选择测试文件，不能将未选模块宣布通过。首版不做的 P1 用 `-m 'not p1'` 明确排除；全量 P0 应做到失败 0、跳过 0，再执行 Docker 和成果人工验收。

## 装配接口

`qa/implementation.ts` 为测试装配层，将已实现构造器映射到 `qa/support/implementation.ts`。现在连接：

- `SqliteRepository(dbPath)`。
- `LocalWorkspace(dataDir)`。
- `CodexAdapter({apiBaseUrl, apiKey, model, executable})`。
- `ProcessRunner({runTimeoutMs, killGraceMs})`。
- `WorkbenchService(options)`，将 `initialize/submitRun/cancelRun/shutdown` 映射成测试 facade。

构造器变化只修改 QA 装配层。不得为了让测试通过复制出第二套 Repository 或业务调度实现。`ControlledRunner` 等只模拟外部依赖和时间控制，不模拟待测的业务服务。

也可设置 `QA_ADAPTER_MODULE=/absolute/path/adapter.ts`；该文件必须默认导出工厂对象。工厂类型位于 `qa/support/implementation.ts`。`idleTimeoutMs` 当前没有映射到 Runner，实际模型空闲超时由 Codex provider 配置承担，需另做集成验收。

## 前端测试选择器协议

当前前端源码和新Docker镜像已实现下表协议。运行测试前实际检查目标页面DOM，再对齐选择器或重建测试镜像；不要添加仅为测试存在、用户无法使用的功能。

| data-testid | 元素与行为 |
| --- | --- |
| `workbench` | 应用加载完成后的工作台根节点 |
| `session-list` | 会话列表容器 |
| `session-new` | 新建会话按钮 |
| `session-<sessionId>` | 可点击的会话行；选中项设置 `aria-current="true"` |
| `composer` | 输入任务的 textarea |
| `send` | 发送按钮；空消息、忙状态下禁用 |
| `upload` | 实际 file input，支持 set_input_files |
| `artifacts` | 材料和成果展示区域 |
| `run-status` | 当前轮次状态，成功含“成功” |
| `error` | 当前可见且非空的错误提示 |
| `download-<fileId>` | 对应文件的完整下载按钮 |
| `preview-<fileId>` | 对应 HTML 的打开预览按钮 |
| `html-preview` | 带 sandbox 的实际 iframe |

浏览器用例不以假页面或固定 DOM 验收业务。`workbench` fixture 通过真实API创建空QA会话，预先设置已选择会话后加载页面并等待networkidle，避免最近的其他开发会话持续SSE影响初始等待；同时监听实际pageerror。响应式检查覆盖390、768、1440像素宽。等待结束状态而非固定睡眠。持久化与进程取消应核对数据库和实际子进程，不能只看UI状态文案。

## 成果基准与交接要求

`fixtures/transactions.csv` 全量 6 行，总额 **1287.00**；餐饮 42.00、交通 10.00、房租 1200.00、娱乐 35.00。真实分析测试下载并解析生成的 JSON 后精确比较，不接受最终回答“已完成”。

`fixtures/meeting.txt` 有三个行动项：小高/后端接口/12 月 5 日；小林/前端页面/12 月 6 日；小陈/测试报告/12 月 7 日。应逐项核对，不得把“待确认”改成已决事项。

`fixtures/cli.mjs` 和事件数据是明确的合成夹具。用户以前的实测原始 JSONL 已被清理，当前测试不能冒称使用了那些原始样本。上线前保存一次经脱敏的真实 CLI JSONL，再回归归一化。

开发 Agent 接手后：先看最新回归报告 → 修业务问题并核对镜像是否更新 → 复跑对应 case → 运行全模块严格模式 → 运行无模型 API → 检查前端 DOM → 执行真实模型/续聊/材料分析/成果/Docker 场景 → 记录失败、跳过和证据。不要把断言改成实现当前错误行为以获得绿灯。
