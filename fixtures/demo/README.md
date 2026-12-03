# 云端 Agent 工作台演示包

当前演示采用简单CSV方案，制作日期：2026-12-03。数据为模拟文具订单。

| 文件 | 用途 |
| --- | --- |
| [simple/订单明细.csv](simple/订单明细.csv) | 6笔订单，5列数据，3处金额计算错误 |
| [simple/任务1-修正计算.txt](simple/任务1-修正计算.txt) | 第一对话：找出错误并生成修正版CSV |
| [simple/任务2-转成Excel.txt](simple/任务2-转成Excel.txt) | 第二对话：上传修正版CSV并转换为Excel |

手动演示的操作顺序、讲解词和参考结果见 [演示手册](../../docs/demo.md)。

当前CSV为UTF-8、逗号分隔，第一行为表头。手册里的参考答案供演示者核对。

此前的 `case-a/`、`case-b/` 与 `prompts/` 材料作为原案例保留，说明见工作区内的 `docs/demo-复杂案例.md`。
