# 测试用例设计：180 个场景

依据：ADR-001、MODULES、公共 DTO 和领域端口。P0 为首版必须满足的功能或边界；P1 为可选/进一步可靠性验证。场景是设计范围，不等同已经执行。自动化入口见 `README.md`，实际结果见 `reports/2026-12-03.md`。

执行时记录 caseId、环境、前置状态、输入、实际结果、证据路径、通过/失败/跳过。数据库、文件、进程和下载内容是主要证据；截图只补充界面状态。涉及重启仅使用测试实例与测试卷。

## M01 契约：10 个场景

| ID | 优先级 | 前置与动作 | 预期与核验 | 自动化/补充 |
| --- | --- | --- | --- | --- |
| D-CON-01 | P0 | 独立编译 contracts | 无 Node I/O、React 或业务依赖；API_VERSION=1 | U-CON-001 + 类型/边界检查 |
| D-CON-02 | P0 | 遍历全部运行状态 | queued/running 活跃，其余终态，分类互斥 | U-CON-002～007 |
| D-CON-03 | P0 | 序列化 Session/Run/File DTO | camelCase，无内部 SQL 行字段 | API 响应核对 |
| D-CON-04 | P0 | 缺 usage 的失败/未执行轮次 | usage=null；未知 reasoning 为 null，不伪造 0 | U-DB-021、真实失败 |
| D-CON-05 | P0 | 成功/失败/取消/恢复时间字段 | ISO UTC；未开始的 startedAt=null | U-DB-015～021 |
| D-CON-06 | P0 | 同一数据从 API 与 SSE 读取 | runId、seq、状态字段一致 | F-API-015 |
| D-CON-07 | P0 | 用实际实现满足领域端口 | 严格 TS 编译通过，无 any 掩盖装配 | qa typecheck + backend typecheck |
| D-CON-08 | P0 | 输入 UTF-8 中文、emoji、换行 | JSON 往返原样，不乱编码 | U-DB-024、U-FS-009 |
| D-CON-09 | P0 | 检查跨层源码导入 | application 不读 fs/SQLite，不导入实现 | check:boundaries |
| D-CON-10 | P1 | 修改公共字段后做消费回归 | 破坏性变更明确 API 版本和消费者改动 | 契约变更审查 |

## M02 存储：20 个场景

| ID | 优先级 | 前置与动作 | 预期与核验 | 自动化/补充 |
| --- | --- | --- | --- | --- |
| D-DB-01 | P0 | 空库新建、查询不存在 ID | 空历史，未知资源 null；会话字段准确 | U-DB-001 |
| D-DB-02 | P0 | 同 sessionId 再建一次 | 拒绝覆盖，原记录不变 | U-DB-002 |
| D-DB-03 | P0 | 重命名已绑定线程会话 | 只改标题/更新时间，thread 保留 | U-DB-003 |
| D-DB-04 | P0 | 绑定 thread 后清空 | null 持久保存，可显式重开上下文 | U-DB-004 |
| D-DB-05 | P0 | 插入 run 时发生冲突 | userMessage 和 run 整体回滚 | U-DB-006～008 |
| D-DB-06 | P0 | 同会话 queued/running 再插入 | SESSION_BUSY；实际行数保持 1 | U-DB-007～008 |
| D-DB-07 | P0 | 不同会话各插活跃 run | 各自独立，不误判全局忙 | U-DB-009 |
| D-DB-08 | P0 | 两会话使用相同 requestId | 幂等作用域为会话，各有 1 run | U-DB-010 |
| D-DB-09 | P0 | 原 run 终态后复用 requestId | IDEMPOTENCY_CONFLICT，不是 SESSION_BUSY | U-DB-011 |
| D-DB-10 | P0 | 向不存在会话写入消息/run/文件 | 外键拒绝，无孤儿记录 | U-DB-012、028 |
| D-DB-11 | P0 | 乱序插入 queued 并领取 | createdAt 顺序；同时间以稳定 ID 决定 | U-DB-013～014 |
| D-DB-12 | P0 | 两连接连续领取 | 不重复领取；已 running 不再领 | U-DB-032；另做多进程压力 |
| D-DB-13 | P0 | 排队时间含时钟回拨 | queueMs 准确且不负数 | U-DB-015～016 |
| D-DB-14 | P0 | queued/running 分别取消 | queued 直接终态；running 记录首次请求时间 | U-DB-017～018 |
| D-DB-15 | P0 | cancel 后晚到成功结果 | 最终 cancelled；重复 cancel 不改时间 | U-DB-019～020 |
| D-DB-16 | P0 | 重试复用原 userMessageId | 新 run、原消息一条、retryOf 正确 | U-DB-022 |
| D-DB-17 | P0 | 存 253 个事件并分页补读 | 全量 seq 恰为 1～253，无重复漏项 | U-DB-024～026 |
| D-DB-18 | P0 | 替换当前工作区文件列表 | 输入与历史成果保留，旧 workspace 移除 | U-DB-027 |
| D-DB-19 | P0 | 重开库、恢复 running、重复恢复 | thread/事件/文件保持；仅 running 中断 | U-DB-029、031 |
| D-DB-20 | P0 | 删除一个会话 | run/message/event/file 级联，另一会话不变 | U-DB-030 |

## M03 文件：25 个场景

| ID | 优先级 | 前置与动作 | 预期与核验 | 自动化/补充 |
| --- | --- | --- | --- | --- |
| D-FS-01 | P0 | 新建与重复初始化目录 | workspace/state 独立；不覆盖用户 AGENTS | U-FS-001～002 |
| D-FS-02 | P0 | sessionId 带 ../、绝对路径、分隔符 | 明确拒绝，不创建外部目录 | U-FS-003～008 |
| D-FS-03 | P0 | 中文 CSV 上传并下载 | 字节、size、SHA256 完全相同 | U-FS-009、F-API-006 |
| D-FS-04 | P0 | 两次/批内同名材料 | 不覆盖；独立 ID/路径/内容 | U-FS-010、F-API-010 |
| D-FS-05 | P0 | 空批次与 0 字节文本 | 空批次拒绝；空文本可读 | U-FS-011 |
| D-FS-06 | P0 | 10 个与 11 个材料 | 前者允许，后者拒绝且不落盘 | U-FS-012 |
| D-FS-07 | P0 | 20 MiB 与 20 MiB+1 | 精确单文件边界 | U-FS-013、F-API-009 |
| D-FS-08 | P0 | 累计恰好 100 MiB 与超过 1 字节 | 前者允许，后者配额拒绝 | U-FS-014 |
| D-FS-09 | P0 | 6 个 17 MiB 文本同批上传 | 每文件合规仍因批量总额超限拒绝 | U-FS-015 |
| D-FS-10 | P0 | 非法 UTF-8、截断多字节、NUL | 不能静默删字节或作为文本接受 | U-FS-016～019 |
| D-FS-11 | P0 | exe/pdf/.env/pem 上传 | 首版类型或凭据拒绝 | U-FS-020～023 |
| D-FS-12 | P0 | 文件名含路径、控制字符、中文 | 拒绝或安全清洗；真实路径不得逃逸 | U-FS-024 + 控制字符补充 |
| D-FS-13 | P0 | 批内前文件有效后文件非法 | 全批失败，前文件无残留 | U-FS-025 |
| D-FS-14 | P0 | 上传后数据库写入失败 | 仅回滚本批文件，旧材料仍在 | U-FS-026 + 应用故障注入 |
| D-FS-15 | P0 | 扫描隐藏、auth.json、依赖、symlink | 清单和 ZIP 均排除 | U-FS-027、036 |
| D-FS-16 | P0 | FileInfo 含绝对路径、../、反斜杠、NUL | resolveFile 拒绝 | U-FS-028～031 |
| D-FS-17 | P0 | 直接文件和中间目录 symlink | 两种越界路径均不能读取 | U-FS-032 |
| D-FS-18 | P0 | outputs/code/根目录都有成果 | 三类都能采集；逐文件核对哈希 | U-FS-033 |
| D-FS-19 | P0 | 两轮修改同名报告 | 旧轮完整不变，新轮内容不同 | U-FS-034、F-API-018 |
| D-FS-20 | P0 | 失败/取消时已有成果 | 清单和 ZIP completeness=partial | U-FS-035 |
| D-FS-21 | P0 | 解压 code.zip/artifacts.zip | 真内容相符，无材料/凭据/依赖/穿越条目 | U-FS-036 |
| D-FS-22 | P0 | 512 KiB+1 ASCII、中文恰在截断边缘 | 标注截断；完整下载仍完整；UTF-8 无替换字 | U-FS-037 + 中文边界补充 |
| D-FS-23 | P0 | 删除/孤儿目录恢复 | 幂等、只回收孤儿、不影响活跃记录 | U-FS-038～039 |
| D-FS-24 | P1 | 超深、500+ 文件、200 MiB+工作区 | 遵守扫描限额；明确说明未完整收集 | 限额压力验收 |
| D-FS-25 | P1 | 快照/上传中磁盘满、权限失效 | 明确失败、无假成功，可重试清理 | 测试目录故障注入 |

## M04 Codex：20 个场景

| ID | 优先级 | 前置与动作 | 预期与核验 | 自动化/补充 |
| --- | --- | --- | --- | --- |
| D-CLI-01 | P0 | 缺 key/base/model | ready=false，准确缺配置列表 | U-CLI-001、002 |
| D-CLI-02 | P0 | provider config 生成 | responses、env_key、禁 web_search/subagent | U-CLI-003 |
| D-CLI-03 | P0 | config/目录检查 | 不含明文 key，不创建 auth.json | U-CLI-003～004 |
| D-CLI-04 | P0 | base URL 粘贴带反引号或尾斜杠 | 清洗后 URL 正确，不重复 /v1 | 配置补充回归 |
| D-CLI-05 | P0 | 非 HTTP URL、空模型 | 不能被视为可用配置 | configured 校验补充 |
| D-CLI-06 | P0 | 首轮 invocation | exec --json，cwd，stdin，独立 CODEX_HOME | U-CLI-005 |
| D-CLI-07 | P0 | 续聊 invocation | exec resume 精确 thread，无 -C/--last | U-CLI-006 |
| D-CLI-08 | P0 | 两会话连续构建调用 | 环境对象与 CODEX_HOME 互不覆盖 | U-CLI-007 |
| D-CLI-09 | P0 | 明文 key/Bearer 出现在日志 | 公开结果脱敏，普通文本保留 | U-CLI-008、028 |
| D-CLI-10 | P0 | thread.started/turn.started | 绑定线程/运行开始归一化 | U-CLI-009～010 |
| D-CLI-11 | P0 | agent_message 中间与最终消息 | 文本和换行保持，按步骤展示 | U-CLI-011 + 两条消息补充 |
| D-CLI-12 | P0 | command_execution start/complete | 工具卡含命令、输出、exitCode | U-CLI-012～013 |
| D-CLI-13 | P0 | file_change 带多个 changes | workspace.changed，无跨模块 CLI 泄漏 | U-CLI-014 |
| D-CLI-14 | P0 | turn.completed 含 usage/cache | camelCase 用量真实保留 | U-CLI-015、F-API-014 |
| D-CLI-15 | P0 | item.error 模型 metadata 告警 | diagnostic.warning，无 run.error | U-CLI-016 |
| D-CLI-16 | P0 | turn.failed/顶层 error | 归一化为 run.error | U-CLI-017～018 |
| D-CLI-17 | P0 | 单次命令非零后 Agent 自修复 | 工具错误不提前终结整轮 | U-CLI-019 + 真实工具任务 |
| D-CLI-18 | P0 | null/array/缺 item/未知 type | 不崩溃、不伪造完成或致命失败 | U-CLI-020～027 |
| D-CLI-19 | P0 | 检查 CLI 版本命令 | 不触发模型；本机版本不被替换 | runtime 检查 + Docker版本 |
| D-CLI-20 | P0 | Docker0.173真实工具和 resume | 保存实际 JSONL，禁用工具约束真实生效 | 真实模型验收 |

## M05 Runner：20 个场景

| ID | 优先级 | 前置与动作 | 预期与核验 | 自动化/补充 |
| --- | --- | --- | --- | --- |
| D-RUN-01 | P0 | 本地进程输出完整 JSONL | 完成、exitCode、消息、usage 均正确 | U-RUN-001 |
| D-RUN-02 | P0 | 每字节分块，含 UTF-8/CRLF | 正确拼行，无乱字/丢字 | U-RUN-002 |
| D-RUN-03 | P0 | 末行无换行/含多空行 | 尾行处理，空行不失败 | U-RUN-003～004 |
| D-RUN-04 | P0 | 输出非法 JSON | 明确诊断，不无声丢弃 | U-RUN-005 |
| D-RUN-05 | P0 | exit0 无 turn.completed | completed=false，应用不得成功 | U-RUN-006 |
| D-RUN-06 | P0 | 完成事件后 exit7 | 不丢退出码，应用最终失败 | U-RUN-007 |
| D-RUN-07 | P0 | turn.failed | fatal=true，无伪完成 | U-RUN-008 |
| D-RUN-08 | P0 | warning 后正常完成 | warning 非致命，仍成功 | U-RUN-009 |
| D-RUN-09 | P0 | stderr 带测试密钥 | 返回与广播前脱敏 | U-RUN-010 |
| D-RUN-10 | P0 | 2 MiB stderr 持续写 | 无管道死锁、内存/展示有上限 | U-RUN-011 |
| D-RUN-11 | P0 | 单行超过 1 MiB | 丢弃/故障有诊断，不能无界缓存 | U-RUN-012 |
| D-RUN-12 | P0 | 挂起到整体超时 | timedOut，终止进程组，释放槽 | U-RUN-013 |
| D-RUN-13 | P0 | 运行期间 AbortSignal | cancelled；不能误算超时 | U-RUN-014 |
| D-RUN-14 | P0 | 子进程忽略 SIGTERM | 宽限后 SIGKILL，等待退出 | U-RUN-015 |
| D-RUN-15 | P0 | 父进程启动孙进程后取消 | 两者回收；ready 证明孙进程真实启动 | U-RUN-016 |
| D-RUN-16 | P0 | prompt 含引号/换行/$()/反引号 | stdin 保真，不执行文本中的命令 | U-RUN-017～018 |
| D-RUN-17 | P0 | executable 不存在 | 可诊断 spawn 失败，结束状态确定 | U-RUN-019 |
| D-RUN-18 | P0 | 启动前 signal 已 aborted | 不启动任何子进程，立即 cancelled | 额外取消前置验收 |
| D-RUN-19 | P0 | stdout 结束、close 后还有缓冲 | 完成事件不漏，close 后才释放资源 | 尾流/重复运行压力 |
| D-RUN-20 | P1 | 模型空闲超时与整体超时分别触发 | 明确区分 provider idle 与 runner timeout | provider故障注入 |

## M06 调度与用例：25 个场景

| ID | 优先级 | 前置与动作 | 预期与核验 | 自动化/补充 |
| --- | --- | --- | --- | --- |
| D-APP-01 | P0 | 新会话建目录/写库 | 没有任务时不启动 runner | U-APP-001 |
| D-APP-02 | P0 | 双击同 requestId 同 payload | 返回同 run，1 用户消息，1 次执行 | U-APP-002 |
| D-APP-03 | P0 | 同 requestId 改内容/附件 | 409 IDEMPOTENCY_CONFLICT | U-APP-003 + 改附件补充 |
| D-APP-04 | P0 | 同会话忙时新请求 | 409，不插入第二用户消息 | U-APP-004 |
| D-APP-05 | P0 | 并发2时发起3个会话任务 | peak=2，第三 queued，释放后自动运行 | U-APP-005 |
| D-APP-06 | P0 | 并发1时发起三个任务 | first→second→third，真实启动顺序一致 | U-APP-006 |
| D-APP-07 | P0 | 取消 queued 后释放前序 | 被取消任务不调用 runner | U-APP-007 |
| D-APP-08 | P0 | 取消 running | AbortSignal生效，partial快照，槽释放 | U-APP-008 |
| D-APP-09 | P0 | exit 非零但 completed | 最终 failed | U-APP-009 |
| D-APP-10 | P0 | exit0 但无 completed | 最终 failed，保留已有内容 | U-APP-010 |
| D-APP-11 | P0 | completed 与 fatal 同时存在 | 最终 failed | U-APP-011 |
| D-APP-12 | P0 | timeout 返回 | failed/RUN_TIMEOUT，能发新任务 | U-APP-012 |
| D-APP-13 | P0 | 成功后 collect 完成 | 最后落 succeeded，三阶段时间非负 | U-APP-013 |
| D-APP-14 | P0 | 线程绑定后第二轮 | 精确 resume，同 cwd | U-APP-014 |
| D-APP-15 | P0 | 无 key 时浏览和发起任务 | 历史可读，提交 CONFIG_MISSING | U-APP-015 |
| D-APP-16 | P0 | 删除忙会话/终态会话 | 忙拒绝，完成后库和目录删除 | U-APP-016 |
| D-APP-17 | P0 | 外会话/不存在附件 | 拒绝归属，不启动 run | U-APP-017 |
| D-APP-18 | P0 | 已终态重复取消 | 不改写最终结果 | U-APP-018 |
| D-APP-19 | P0 | failed 后 retryOf | 新run、原userMessage一条、来源可查 | U-APP-019 |
| D-APP-20 | P0 | 显式 resetThread 后发任务 | 清上下文，保留目录，采用 exec | U-APP-020 |
| D-APP-21 | P0 | 页面断连/切换无服务调用 | 不取消 runner，不改变执行状态 | F-UI-012、断线验收 |
| D-APP-22 | P0 | running+queued 时重启 | running interrupted，queued 恢复排队；无自动重复已运行任务 | U-DB-029 + 服务重启 |
| D-APP-23 | P0 | shutdown 时仍有子进程 | abort/等待退出，残留 running 不装成功 | 优雅关闭实际进程验收 |
| D-APP-24 | P0 | 目录创建/DB写入/快照失败 | 补偿或明确失败；无不可达会话/假成果 | 故障注入，实际库/盘核对 |
| D-APP-25 | P1 | 100 次并发提交、取消、删除竞争 | 每会话≤1活跃；全局≤上限；无漏领/悬挂 | 可重复竞态压力 |

## M07 HTTP/SSE：20 个场景

| ID | 优先级 | 前置与动作 | 预期与核验 | 自动化/补充 |
| --- | --- | --- | --- | --- |
| D-API-01 | P0 | /health 在配置齐全/缺失时调用 | 不调用模型，不泄漏 key，状态真实 | F-API-001、U-APP-015 |
| D-API-02 | P0 | 创建→列表→空历史→删除 | ID/标题/线程正确，删除后404 | F-API-002 |
| D-API-03 | P0 | 不存在session/run/file | JSON404，无默认 HTML 错误页 | F-API-003 |
| D-API-04 | P0 | 空/错类型 run 请求体 | JSON400，不产生run/userMessage | F-API-004 |
| D-API-05 | P0 | fileIds字符串/null，resetThread字符串 | 拒绝，不能静默转为空或忽略 | F-API-004参数展开 |
| D-API-06 | P0 | malformed JSON | 标准 INVALID_JSON，非500 | F-API-005 |
| D-API-07 | P0 | multipart中文材料并预览/下载 | hash/size/字节准确，attachment头合法 | F-API-006 |
| D-API-08 | P0 | 不支持类型/非法编码/超数量/超20MiB | 415/413，标准错误码 | F-API-007～009 |
| D-API-09 | P0 | 上传合规大批次经过 Nginx | 110MiB请求限制与20/100MiB规则不混淆 | Nginx路径大文件验收 |
| D-API-10 | P0 | 同名上传 | 下载旧材料内容保持 | F-API-010 |
| D-API-11 | P1 | PATCH标题与空标题 | 更新正确，空白400 | F-API-011 |
| D-API-12 | P0 | 相同请求重复/不同payload | 同一run/409，实际行数1 | F-API-012 |
| D-API-13 | P0 | 外会话附件引用 | 400/403/404归属拒绝，无新增run | F-API-013 |
| D-API-14 | P0 | 真实任务生成已知文本 | 下载严格等于qa-ok，用量真实 | F-API-014 |
| D-API-15 | P0 | 终态 SSE 从0和中间seq重放 | 递增不重不漏，最后done | F-API-015 |
| D-API-16 | P0 | after负数/小数/NaN/字母/超安全整数 | 400，不能默默当0 | F-API-016 + 整数上限补充 |
| D-API-17 | P0 | Header与query游标同时给定 | 取最大有效值，只发其后事件 | F-API-017 |
| D-API-18 | P0 | 实时断连/慢客户端/终态积压 | 不杀run；重连补齐；done在全部事件后 | SSE背压/断线故障注入 |
| D-API-19 | P0 | resume、取消、删除忙会话 | 原thread保持，取消幂等，忙删除409 | F-API-018～019 |
| D-API-20 | P0 | HTML成果与非HTML/input preview | HTML隔离CSP；错误类型不能在线执行 | F-UI-011 + 类型拒绝补充 |

## M08 浏览器：25 个场景

| ID | 优先级 | 前置与动作 | 预期与核验 | 自动化/补充 |
| --- | --- | --- | --- | --- |
| D-UI-01 | P0 | 首次访问完整前端 | 三栏/输入/会话/成果可用，无pageerror | F-UI-001 |
| D-UI-02 | P0 | 新建按钮 | 服务创建新会话，选中项正确 | F-UI-002 |
| D-UI-03 | P0 | 无文本或纯空格 | send禁用，不请求执行 | F-UI-003 |
| D-UI-04 | P0 | A/B分别编辑未发送草稿并切换 | 各自草稿恢复，互不覆盖 | F-UI-004 |
| D-UI-05 | P0 | 中文名材料上传 | 显示实际材料名和正确归属 | F-UI-005、F-UI-013材料闭环 |
| D-UI-06 | P0 | 非法类型上传 | 可读错误，后续正常上传可继续 | F-UI-006 |
| D-UI-07 | P0 | 390/768/1440宽 | 核心控件可见，无页面横向溢出 | F-UI-007 |
| D-UI-08 | P0 | 标题含HTML事件处理器 | 仅显示文本，不执行脚本 | F-UI-008 |
| D-UI-09 | P0 | 真实发送直到完成后刷新 | 状态/成果/历史恢复 | F-UI-009 |
| D-UI-10 | P0 | 下载真实成果 | 浏览器下载完整字节，不是截断预览 | F-UI-010 |
| D-UI-11 | P0 | 单HTML成果打开预览 | iframe和响应CSP正确 | F-UI-011 |
| D-UI-12 | P0 | 任务运行时关闭页面 | 服务继续完成 | F-UI-012 |
| D-UI-13 | P0 | 正在执行时切会话 | 旧订阅清理，任务继续，新会话不串消息 | DOM/SSE监听验收 |
| D-UI-14 | P0 | A请求延迟，切到B后A返回 | A响应不能覆盖B的消息/文件 | 浏览器route延迟注入 |
| D-UI-15 | P0 | 断网再恢复，刷新后重新订阅 | seq不重复，轨迹与库一致 | 浏览器offline/online |
| D-UI-16 | P0 | 连续双击发送 | 一用户气泡一run，按钮忙状态有效 | UI请求计数+数据库 |
| D-UI-17 | P0 | 点击停止 | 队列取消/运行取消分辨，不能立即假成功 | 实际run+PID核对 |
| D-UI-18 | P0 | 失败后点重试 | 新run标明来源，不重复用户气泡 | UI+历史核对 |
| D-UI-19 | P0 | 无模型配置进入页面 | 清晰提示未配置，仍可查历史 | 无key完整服务 |
| D-UI-20 | P0 | Markdown含script/img/onerror/javascript | 不执行；正常Markdown语义仍显示 | fixtures/unsafe.md |
| D-UI-21 | P0 | CSV>200行、逗号/引号/换行字段 | 合法解析，200行截断说明，下载全量 | CSV预览夹具补充 |
| D-UI-22 | P0 | HTML尝试联网/parent/顶层导航/表单 | CSP+sandbox实际阻断；离线脚本可用 | 恶意HTML控制网络/DOM |
| D-UI-23 | P0 | HTML离线blob导出CSV | 正常下载，不需same-origin权限 | 实际点击导出 |
| D-UI-24 | P0 | 多轮同名成果选择旧轮 | 不覆盖选中版本，下载哈希匹配该轮 | 两轮UI验收 |
| D-UI-25 | P1 | 键盘/焦点/长中文/错误重试 | 核心按钮可键盘操作，错误可恢复 | 可访问性与易用性验收 |

## M09 Docker与真实交付：15 个场景

| ID | 优先级 | 前置与动作 | 预期与核验 | 自动化/补充 |
| --- | --- | --- | --- | --- |
| D-DEP-01 | P0 | 干净checkout构建两镜像 | 根context构建contracts，无本机node_modules依赖 | docker compose build |
| D-DEP-02 | P0 | 无key启动双容器 | localhost单入口可访问，health degraded诚实 | 干净卷启动 |
| D-DEP-03 | P0 | inspect端口和USER | 只有前端发布localhost，后端非root | compose config/inspect |
| D-DEP-04 | P0 | 从浏览器走Nginx看实时轨迹 | SSE buffering关闭，心跳和事件及时到达 | 与后端直连时序对比 |
| D-DEP-05 | P0 | 验证容器CLI版本与工具配置 | Codex0.173，responses/禁远端工具生效 | version+实际请求证据 |
| D-DEP-06 | P0 | 真实代码任务 | 生成能运行的代码，测试执行成功，ZIP可还原 | 下载执行/截图/日志 |
| D-DEP-07 | P0 | 代码任务续聊 | 原thread，修改功能与文件，旧快照保持 | F-API-018 + 代码验收 |
| D-DEP-08 | P0 | 上传6行交易分析 | 总1287.00，四分类精确，逐行计数6 | F-API-020、F-UI-013完整浏览器流程 |
| D-DEP-09 | P0 | 会议纪要分析并后续调整 | 三行动项/负责人/日期准确，待确认不伪造；只延期指定负责人；原thread和旧成果不变 | F-API-021，两轮真实模型 |
| D-DEP-10 | P0 | 多会话并发2与配置1 | 真实并行/排队；数据和thread互不混用 | 运行时间线+CODEX_HOME |
| D-DEP-11 | P0 | running时重启后端 | interrupted，保留成果/线程，用户可续聊 | 测试卷重启验收 |
| D-DEP-12 | P0 | 完成后down/up保留卷 | 全量历史、下载、resume保持 | 哈希/实际历史比对 |
| D-DEP-13 | P0 | 上游401/400/429/断流/超时 | 清晰阶段和错误，无无限自动重跑 | 可控代理故障注入 |
| D-DEP-14 | P0 | 准备公开仓库/README | 源码齐全、配置/启动/限制可复现、无密钥 | 交付检查；提交推送按用户授权 |
| D-DEP-15 | P0 | 汇总测试与演示证据 | 失败/跳过分别列出，真实Agent与夹具分开 | reports + verification |

## 执行顺序与判定

先跑 U 系列无模型合同测试，再跑无模型 API；前端完成后跑真实 DOM。之后跑真实 Agent 的代码/日常任务、原线程续聊、正确成果下载，最后跑 Docker 重启与交付验收。P0 的数据库/文件/取消/幂等失败应先修复再做演示。

没有运行真实模型，不得宣布“Agent 闭环通过”；没有前端 DOM，不得宣布“浏览器功能通过”；没有解压并检查成果，不得只凭 ZIP 存在宣布成果正确。人工场景未执行时标记“未验证”，自动化跳过时保留原因。
