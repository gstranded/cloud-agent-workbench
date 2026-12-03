# 实施与验证记录

日期：2026-12-03。此文件记录实际完成项，与 [开发计划](PLAN.md) 区分。

## 已实际完成

| 项目 | 结果 | 验证方式 |
| --- | --- | --- |
| 本地 Git 初始化 | main 分支，尚无提交 | git status |
| 提交身份配置 | gstranded / hsunshinez@163.com | 本地 git config 查询 |
| 远端关联 | origin 指向 gstranded/cloud-agent-workbench | git remote -v |
| 远端仓库 | 公开空仓库存在 | gh repo view，isPrivate=false |
| Node | v24.22.3 | node --version |
| 本机 Codex | 0.171.0-alpha.13.2，未修改 | codex --version |
| 容器目标 CLI 包 | @openai/codex@0.173.0 在 npm 存在 | npm view 指定版本及 dist.integrity |
| 部署选择 | 双容器、单入口 | 用户确认 |
| 文档与合同初稿 | 已写入 | 源码和文档文件 |

## 用户提供的已有探针

用户报告模型 linext-5.3-luna、Responses 工具执行、原生 thread 续聊、禁用 web_search 和 agents 的成功结果。探针原始文件已清理，本次没有取得或重新查询原探针。

这些结果作为接入实现依据。401 路由响应不等于协议支持的证明；并发目录分离不等于无锁或强安全隔离。

## 尚待验收

完整前后端构建、Docker 运行、真实考试 API 的应用内任务及后续轮次仍需实际执行后更新。当前没有收到考试凭据，真实 API 验收尚未执行。

## 独立 QA 工程（2026-12-03）

已编写 201 项可发现自动化测试（单元148、API39、浏览器14）及180个设计场景。独立 QA 的 npm/Python 依赖、TypeScript检查、Python语法和 Chromium headless启动已验证。

单元严格模式实际为147通过、1失败、0跳过；无模型HTTP集成为24通过、3失败。失败对应存储幂等错误码映射及HTTP非法请求字段校验，未修改业务源码。完整前端、真实模型和Docker场景未验证。

详见 [测试交接](../qa/README.md)、[用例设计](../qa/TEST_CASES.md)、[实际结果与失败证据](../qa/reports/2026-12-03.md)。机器全量清单与完整日志保存在 `qa/reports/`。
