---
name: yan-project-analysis
description: 分析代码结构、调用链、契约影响、事故根因或业务流。问因只读取证，明确要求时记录事故。局部字段或方法解释、单项接口查询、直接开发与修复不触发。兼容 code-reading、bug-fix、biz-flow。
---

# Project Analysis 统一入口

按读者与结果选择最小分析模式；本 Skill 只分析和产出知识材料，不直接实现或修复代码。

## 模式选择

| 用户期望 | 模式 | 默认产物 |
|---|---|---|
| 理解调用链、代码结构、接口契约或兼容影响；生成代码地图 | `understanding` | 影响分析默认聊天零写入；明确要求代码地图时生成文档 |
| 排查故障或记录事故 | `incident` | 聊天给根因证据，要求记录才写 `analysis/incident.md` |
| 给测试/产品讲清角色入口、业务流、数据流、状态和阶段数据变化 | `business` | 需求目录下的 `analysis/business.md` |

`code-reading / bug-fix / biz-flow` 分别映射到 `understanding / incident / business`。局部问题直接核实后答。明确实施或沿用已确认方案时直接开发，指定 Review 问题走 `yan-code-review repair`。

## 自主路由

- 单一结果只选一个 mode。复合任务按读者、产物或权限拆分。授权内可并行只读取证，每个产物由一人整合并核对版本、范围和冲突。
- 能说明目标行为、影响和证据边界时结束。按缺口定向补读，不扩展到无关巡检、实现或审计。
- 证据缺失时保留可证实部分：`understanding` 给影响边界或取证项，`incident` 给诊断计划，`business` 给草稿或 blocker，不编造调用链、根因或闭环。
- 只有歧义会改变写权限、路径或结论边界且证据不能裁决时才提问；无人值守先完成安全的只读部分，受影响写入标 `Blocked`。
- 选定的 `mode.md` 缺失或不可读时报告 `Blocked: AnalysisModeResourceUnavailable`，不加载其他 mode 代替。

## 渐进加载

仅当宿主差异实际影响可用能力、写权限或委派方式时，才读取 [三端宿主能力协议](../_shared/host-capabilities.md)，不臆造工具名。

需要提问、处理证据冲突或无人值守缺材料时，才读取 [../_shared/interaction-policy.md](../_shared/interaction-policy.md)。输入或输出实际使用 `【Workflow Brief】` 时才读取 [../_shared/workflow-brief.md](../_shared/workflow-brief.md)，把 Brief 当作证据索引而不是事实证明。

选定模式后只读取：

- `understanding`：[modes/understanding/mode.md](modes/understanding/mode.md)
- `incident`：[modes/incident/mode.md](modes/incident/mode.md)
- `business`：[modes/business/mode.md](modes/business/mode.md)

模板只按所选 mode 内的链接和条件读取；根入口不直接加载任何 mode 的模板。

## 统一边界

`ImpactAnalysis` 严格零写入；`incident` 不把未证实假设写成根因；`business` 不编造入口、状态或数据闭环。CodeMap、incident、business 文档实际落盘后默认发布 HTML 看板（项目尚无看板时初始化）；用户明确不要看板、只允许指定文件或要求只读时跳过，ImpactAnalysis 始终不写。数据库只读，不执行 DDL 或数据修复；不自动 add、commit 或 push。持久产物按选定 mode 的目录协议定位。

持久文档落盘后用 [doc-check.js](../_shared/scripts/doc-check.js) 的 `refs <文档>` 核对仓库路径和 `路径:行` 引用：`MISSING` 只能是正文已标为外部或未找到的路径，`LINE_OUT_OF_RANGE` 必须改正；无法改正的定位改标为假设，不保留看似可核验的错误引用。

## 输出

先回答问题，说明证据、缺口和实际产物。只在旧名称、看板实际参与或默认发布未完成时补充状态。
