---
name: yan-code-review
description: 只读审查、本地 CI、提交前后核对、修复指定 findings、审查并修复或组织独立评审。未授权修改保持只读。普通开发、局部问答不触发。兼容 review-check、review-repair、review-loop、review-fix。
---

# Code Review

## 目标

根据用户意图选择最小权限模式，用真实代码、diff、VCS 和验证证据发现或关闭问题。模式决定写权限，不规定 Agent 的审查顺序、角色数量、测试组合或表达格式。

## 路由

| 意图 | 模式 | 权限 |
|---|---|---|
| 仅验证、核对提交、只读 Review 或找问题 | `check` | 不改源码，只按请求验证或审查 |
| 只修复指定的已有问题 | `repair` | 可改问题涉及的代码与测试 |
| 明确要求审查并按需修复（可附带已知 findings 作为首审输入） | `loop` | 可在授权范围内修改 |
| 独立多 reviewer、外部分发、汇总结果或修复交接 | `package` | 可写必要协作产物，不改业务代码 |

旧名称映射：`review-check` → `check`，`review-repair` → `repair`，`review-loop` → `loop`，`review-fix` → `package`（生成任务包与修复交接，不直接改代码）。模糊 review 选 `check`。当前明确意图优先，同任务 Brief 仅作线索，不能授权或自动重开协作。

确定模式后只读取对应入口：

- [check](modes/check/mode.md)
- [repair](modes/repair/mode.md)
- [loop](modes/loop/mode.md)
- [package](modes/package/mode.md)

只有宿主能力影响执行时读取 [宿主能力](../_shared/host-capabilities.md)；需要提问或处理冲突时读取 [交互策略](../_shared/interaction-policy.md)；实际接收或生成 Brief 时读取 [Workflow Brief](../_shared/workflow-brief.md)。模式入口会说明其余资源的按需条件，不预加载其他模式。

## 不可越过的边界

- `check` 不改代码、测试或正式文档；`repair` 必须有可定位的问题；`loop` 必须有明确修改授权。
- 多 reviewer 保持独立，只汇总真实返回；委派失败不编造 findings。
- 看板：`repair`、`loop`、`package` 的发布所有者默认同步已有交付档案，`check` 仅在用户明确要求记录生命周期时同步。内部 reviewer/repair 不发布，由协调者至多汇总写入一次。用户明确不要看板或仅有 PR/提交而无交付身份时跳过。
- 同步前用共享 `workflow-fs.js lookup-delivery project-html/data/changes.js [--id <deliveryId>] [--path <来源方案 docPath>]` 只读查询，传入已知的编号和路径，至少一项。仅 `matched` 时读取 [看板发布流程](../_shared/board-publish-flow.md)。`missing` 不新建孤立 Review 条目。身份冲突或目录读取失败时保留错误，暂停发布，不删减条件重试。无发布动作时不输出看板状态字段。
- 数据库只读；不执行 DDL、数据修复，不写入或暴露凭据。
- 不自动 add、commit、push、merge、发布或回滚无关改动。
- finding 保留稳定 ID、定位、证据和影响；修复方向或验证建议只在有把握且有助于后续时给出。材料不足不冒充通过；审查中断、超限或部分失败也不能由零 findings 推导为通过。

## 输出

先给结论、关键证据、改动、验证和风险。finding 沿用 check 定义的稳定 ID，注明严重度、定位、影响和状态。仅路由含混、机器交接或用户要求时补 `CodeReviewMode` 和状态字段。
