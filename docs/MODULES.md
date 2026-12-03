# 云端 Agent 助手工作台：模块设计

版本：0.1。部署已确认采用双容器、单入口；Node 24，Codex CLI 0.173.0，默认跨会话并发 2，同一会话串行。本文是开发和修改时的模块职责表。

## 1. 模块地图

| 编号 | 模块 | 代码范围 | 对外接口 | 可以依赖 |
| --- | --- | --- | --- | --- |
| M00 | 工程与 Git | 根脚本、配置、README | 安装、检查、构建命令 | 各工程的公开脚本 |
| M01 | 公共契约与领域端口 | `contracts/`、`backend/src/domain/` | DTO、事件、Repository、WorkspacePort、AgentAdapter、RunnerPort | 纯 TS；domain 可依赖 contracts |
| M02 | SQLite 存储 | `backend/src/modules/storage/` | Repository | domain、contracts、node:sqlite |
| M03 | 工作文件与成果 | `backend/src/modules/workspace/` | WorkspacePort | domain、contracts、文件及 ZIP 库 |
| M04 | Codex 适配 | `backend/src/modules/codex/` | AgentAdapter | domain、contracts、配置文件和 CLI 版本检查 |
| M05 | 子进程运行器 | `backend/src/modules/runner/` | RunnerPort | domain、contracts、child_process、流 |
| M06 | 会话与调度用例 | `backend/src/application/` | WorkbenchService | domain、contracts；端口注入 |
| M07 | HTTP 与 SSE | `backend/src/modules/http/` | REST/SSE | application、contracts、HTTP 库 |
| M08 | 前端工作台 | `frontend/` | 浏览器交互 | contracts、REST/SSE、前端库 |
| M09 | 部署与验收 | Dockerfile、Compose、测试、fixtures | 一键启动、模块与端到端验收 | 已完成的模块公开入口 |

`backend/src/main.ts` 为组合入口，允许导入各适配器；这是唯一的跨模块装配点。普通业务代码不得通过它获取全局单例。

## 2. 不可越过的边界

1. 前端不导入 backend，后端不导入 frontend。
2. contracts 无环境变量、文件、数据库、HTTP 或 React 依赖；它不是万能 utils 包。
3. application 不导入 SQLite、fs、Codex 或 runner 实现。
4. storage、workspace、codex、runner 互不导入；共用能力通过端口或明确参数提供。
5. HTTP 路由不包含 SQL、CLI 参数或文件扫描；错误映射和响应头属于 HTTP。
6. Codex 的原始 JSONL 字段仅在适配器中解析；界面消费归一化事件。
7. 前端功能组件以 props 输入、回调输出，由顶层控制器管理选中会话和订阅。
8. 共享类型破坏性变更同时修改 API 版本与消费者验收，不隐式“顺手修别的模块”。

依赖检查命令为 `npm run check:boundaries`。这约束源码导入，不能代替目录权限、进程隔离或实际运行测试。

## 3. 各模块实现合同

### M00：工程与 Git

职责：建立本地 main 分支、关联现有远端、提供独立工程命令、忽略凭据和缓存、统一检查入口。

前后端和 contracts 各有独立 lockfile。根脚本只编排，使用 `npm --prefix ...` 调用；普通前端修改无需重建后端源码。构建公共契约是两个工程消费它的前置步骤。

检查：Git 身份和 origin 正确；无真实密钥进入跟踪文件；安装与编译命令可执行。初始化不自动提交、推送或改动本机全局 Codex。

### M01：公共契约与领域端口

公开 DTO：Session、Run、Message、FileInfo、RunEvent、Usage、Health、CreateRunRequest、MessagesResponse、ContentResponse、ApiError。JSON 字段采用 camelCase，时间采用 UTC ISO 字符串，未知或未提供的用量为 null。

端口定义位于 `backend/src/domain/ports.ts`：

| 端口 | 输入/输出 | 独立性 |
| --- | --- | --- |
| Repository | 会话、运行、消息、事件、文件元数据 | 不暴露 SQL/连接对象 |
| WorkspacePort | sessionId、文件实体 → 路径、内容、成果清单 | 其他模块不自行拼接 `/data` |
| AgentAdapter | 工作路径、threadId、prompt → Invocation；原事件 → AgentEvent | 不管理排队、数据库或浏览器 |
| RunnerPort | Invocation、normalize 回调、AbortSignal → ExecutionResult | 不知道 Codex 配置键 |
| RuntimePrimitives | ID、时间、hash | 业务测试可控制时钟与 ID |

验收：contracts 独立编译，领域端口无 Node I/O，实际适配器通过严格类型检查。

### M02：SQLite 存储

负责迁移、短事务、WAL、外键、busy timeout、幂等和部分唯一索引。不得修改工作文件或启动任务。

必须原子完成用户消息和 run 创建；相同 sessionId/requestId 只能生成一个 run。一个会话最多一个 queued/running。事件序号由存储分配，不由前端或多个进程各自计数。领取队列按创建顺序和稳定 ID 排序。

关键验收：重复请求、同会话忙、两会话并发记录、事件序号、重启恢复、删除级联。仅检查 API 状态码不足以验收，需核对实际记录数量。

### M03：工作文件与成果

负责 `sessions/<id>/workspace`、`cli`、`artifacts`，上传校验，文件访问边界，当前工作区扫描，按 run 保存不可变成果。

上传最多 10 个文件、每文件 20 MiB、单批及会话累计 100 MiB。Nginx 请求限额 110 MiB，不能将单文件限额误当整个请求限额。文本使用严格 UTF-8 校验，不静默删除字节。

文件扫描拒绝符号链接、隐藏凭据与依赖目录，限制深度、文件数量和总字节。下载通过 fileId 解析安全路径。快照至少覆盖 code、outputs 和可交付的根目录文件，不能只依赖 CLI 的 file_change 事件。成果压缩包支持 `code.zip`（当存在代码文件时）与本轮全量 `artifacts.zip`（复用 `artifact_zip` 类型）。

删除文件与数据库不是共同原子事务：应用协调失败补偿（先删库再删目录，启动时通过 `pruneOrphanSessions` 兜底回收孤儿目录），文件模块不能自行删数据库。

验收：路径穿越、符号链接、超限上传、同名材料、根目录成果、两轮快照、ZIP 排除项、失败 partial 成果。

### M04：Codex 适配

使用用户提供的实际配置约束：Responses provider、`web_search = "disabled"`、`[agents] enabled = false`、`env_key = "AGENT_API_KEY"`。URL 原样校验，不重复追加 `/v1`；清除粘贴内容中意外的 Markdown 反引号。

首次 `exec` 与续聊 `exec resume` 都使用 spawn 的 cwd 指向工作区，显式 thread ID；不使用 `--last`，不依赖 resume 的 `-C`。配置仅保存环境变量名，不保存密钥。容器固定 0.173.0，本机全局版本不更换。

归一化事件：thread.bound、run.started、message.completed、tool.started/completed、workspace.changed、turn.completed、diagnostic.warning/unknown、run.error。

非终态 `item.type=error` 与顶层 turn.failed/error 分开。自定义模型元数据告警不能导致任务提前失败；命令退出非零也可能随后被 Agent 自主修复。最终终态仍由 CLI 完成事件、进程退出和取消状态共同判断。

验收：真实格式样本、模型元数据 warning、unknown、恶意/缺字段事件、配置不含密钥、首轮与续聊参数不同。

### M05：子进程运行器

接收 Invocation；解析跨数据块的 JSONL 行；注入 normalize 和 redact；采集公开消息、完成标志、用量和有限 stderr；返回 ExecutionResult。

独立进程组、SIGTERM → 3 秒后 SIGKILL，整体超时与模型空闲超时分开。等待 `close` 后释放资源。取消与停止必须处理子进程，不只是主 PID。单行 1 MiB、展示输出 32 KiB、stderr 限额。

验收使用本地子进程夹具验证分块、非法行、非零退出、缺完成事件、超时、取消与子进程清理。夹具不冒充真实 CLI；真实模型验收属于 M09。

### M06：会话与调度用例

唯一业务协调模块。依赖注入 Repository、WorkspacePort、AgentAdapter、RunnerPort。

负责新建/删除会话、请求验证、附件归属、幂等、排队领取、默认并发 2、thread 绑定、取消和终态判定、快照持久化、恢复 interrupted、重试记录及优雅关闭。

状态机：

```text
queued → running → succeeded / failed / cancelled / interrupted
queued → cancelled
```

页面断线不是状态机输入。成功须满足 exit 0、turn.completed、无致命事件、未取消；warning 不算致命。缺 thread ID 的新会话不能伪装成可续聊。

记录 queueMs、execMs、collectMs，避免把排队和用户等待混入执行时长。

验收：注入受控 runner 独立测试调度、同会话串行、跨会话并发上限、FIFO、取消竞态、断线无影响、重启队列恢复。

### M07：HTTP 与 SSE

完整路径以 ADR-001 的 REST/SSE 表为准。统一错误体 `{error:{code,message,stage}}`。上传中间件只负责解码请求，实际材料规则交给应用/文件模块。

SSE 从应用的 `getEvents` 读取持久化事件，按 seq 补读；恢复游标取 URL after 与 Last-Event-ID 的最大有效值，负数/非整数拒绝。事件先落库再发送，终态所有事件发完后发送 done。断线只清理订阅和计时器。

预览 CSP 和下载 Content-Disposition 在 HTTP 层设置。HTML iframe 不允许 same-origin/top-navigation/联网；允许脚本与离线 blob 导出。

验收：API 请求校验、持久事件补读、正常终态关闭、慢连接背压、上传限额、预览 CSP、取消不随 SSE 断线触发。

### M08：前端工作台

| 子模块 | 所有文件 | 输入/输出 |
| --- | --- | --- |
| API 客户端 | `src/api/` | REST/SSE 封装，不保存组件状态 |
| 应用控制器 | `src/app/` | 选中会话、各会话草稿、轮次数据、订阅游标 |
| 会话栏 | `src/features/sessions/` | sessions、selectedId、选择/新增/删除回调 |
| 对话与轨迹 | `src/features/conversation/` | messages、runs、按 run 分组的 events |
| 输入与材料 | `src/features/composer/` | 草稿、附件、忙状态、提交/上传/停止回调 |
| 成果与预览 | `src/features/artifacts/` | FileInfo、内容读取、下载、打开预览 |
| 通用展示 | `src/shared/` | 状态徽章、Markdown、安全 CSV 表格、格式化 |
| 主题 | `src/styles/` | ADR 中暖调颜色、字体与布局 token |

会话功能区之间不直接互相 import；App 组合组件。预览可以独立替换，不要求后端识别 React。保留草稿、处理请求过期响应、切换时关闭旧 EventSource，避免 A 的响应覆盖 B。

验收：真实浏览器新建/上传/发送、忙状态、切换、刷新恢复、错误提示、预览与完整下载、窄屏布局。没有配置凭据时展示真实未配置状态，不能显示模拟成果。

### M09：部署与验收

前端 Nginx、后端 Node/Codex；仅前端发布 localhost 入口。后端持久卷、非 root、独立 CODEX_HOME。由于前后端依赖 `"@cloud-agent/contracts": "file:../contracts"`，Compose 中两个服务的 `build.context` 必须为仓库根目录 `.`（分别指定 `dockerfile: backend/Dockerfile` 与 `dockerfile: frontend/Dockerfile`），在镜像构建阶段先构建 `contracts/`。Nginx 关闭 SSE buffering，统一 /api 代理和 110 MiB 上传限额。

测试分三层：纯接口与模块、无模型的服务集成、真实考试 API 的应用 Agent 任务。前两层不等同第三层。用户探针摘要是已有证据；Docker 中 0.173.0 的真实工具和 resume 仍要单独验收。

## 4. 常见修改的影响范围

| 修改 | 通常只改 | 必须回归 |
| --- | --- | --- |
| 调整颜色/布局 | M08 styles/组件 | 浏览器可读性与响应式 |
| 增加预览类型 | M08 预览，必要时 M03 内容读取/M07 响应头 | MIME、隔离、下载 |
| 换 CLI/配置键 | M04 | M05 事件协议和 M09 工具/续聊 |
| 改并发数 | 配置 + M06 | FIFO、同会话限制、资源和取消 |
| 换数据库 | 新的 M02 实现 | Repository 合同及恢复 |
| 修改文件目录 | M03 | 上传、续聊工作路径、快照和下载 |
| 修改公共 API 字段 | M01 + 对应服务与消费者 | API 版本与全链路 |

## 5. 证据和限制

每会话 CODEX_HOME 减少 Codex 状态数据库共享竞争，不能保证主数据库或其他资源无竞争，也不是多租户强隔离。现有实测只证明成功执行过对应组合，不推导为 Docker 0.173.0 已通过。

自动检查、构建和实际运行结果统一记录于 [verification](verification.md)。开发进度见 [PLAN](PLAN.md)。
