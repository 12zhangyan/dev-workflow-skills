# Shared board publishing flow

仅在调用方已决定发布看板并写好面向同事的 entry 时加载。本文件只负责安全写入和构建，不规定业务叙述模板。

## 不变量

- 业务数据只通过 `project-html/board-add.js` 写入；禁止整体重写或手工插入 `data/changes.js`。
- entry 使用标准 JSON；字符串换行写 `\n`，Mermaid 也是普通字符串，不使用反引号。
- 看板是人类可读摘要，不复制完整执行文档、diff、Agent prompt、精确 Todo、堆栈或秘密。
- `board-add.js` 负责稳定身份匹配、幂等事件、保留治理状态、备份和记录数回归；失败时不得绕过。

## 输入格式

临时 JSON 必须是包装对象，裸 entry 会被拒绝（`输入缺少 entry/catalog 对象`）：

```json
{ "changelog": "<一句话>", "entry": { "title": "", "date": "YYYY-MM-DD", "docPath": "", "service": "", "module": "", "status": "", "kind": "bug|reading|biz（研发档案省略）" }, "detail": { } }
```

目录与接口元数据以及一句话 `summary` 放在 `entry`；其余正文字段一律放在 `detail`。较新的写入脚本会合并两处，但旧外壳在提供 `detail` 时只读取 `detail` 的正文，留在 `entry` 的叙述会被静默丢弃；按此分工在新旧外壳上都完整。看板只显示下列字段，其他字段名会保留但不显示，不要自造：

- 共用：`date` 是首次建档的本地记录日期（修订沿用，事件时间写入事件或正文）；`summary` 是一句话结论，显示在标题下方和搜索中；`status` 只用看板状态：`bug` 取 `未修复` / `修复中` / `已修复` / `已验证`，其他取 `草稿` / `进行中` / `已完成`；任何类型整体未证实时都写 `待确认`。`background` 为字符串或段落数组；`openQuestions`、`assumptions`、`blockers`、`conflicts` 为字符串数组；`apis` 为 `[{method, url, desc, request?, response?}]`。
- `bug`：`severity`（短标签如 `P1`，显示为类型标签；无依据就省略，看板显示“缺陷”）、`symptom`、`reproSteps[]`、`trigger`、`expected`、`actual`、`impact`、`rootCause`、`fixPlan`、`verifySteps[]`。
- `reading`：`entry`（入口描述，写在 `detail.entry`）、`goals[]`、`scopeIn[]`、`scopeOut[]`、`solution`、`dataFlowSummary`、`coreDesign`、`flowchart`（Mermaid）、`keyImpl[{title, desc}]`、`acceptance[]`。
- `biz`：`roles[{name, channel, scope, desc, entry}]`、`context[{field, source, usage, note}]`、`bizFlow` / `dataFlow` / `sequence` / `stateMachine`（Mermaid）、`dataChanges[{stage, operations[{target, action, fields, check}]}]`、`bizRules[{title, desc}]`、`validations[{stage, rule, failure, check}]`、`testPoints[]`、`dataObjects[{name, phase, action, note}]`。
- 研发档案的 `delivery.plan` 字段见 yan-dev-doc 的发布协议。

主体已证实、个别期望待确认时正常发布，用对应类型的常规状态，待确认项写入 `openQuestions`；整体未证实时按上条写 `待确认`。续写时省略 `status` 保留原状态，显式提供则更新；普通列表用 `[]` 清空，审查 `events` 按 `eventId` 合并，空事件列表保留历史。

## 发布

1. 按 [board-shell-bootstrap.md](board-shell-bootstrap.md) 检查完整性与发布兼容性，按需初始化或修复外壳；永不覆盖已有 `data/`。模板不可用时报告 `BoardPublishSkipped`，不临时发明外壳。
2. 调用共享 `workflow-fs.js prepare-board-entry project-html/data`，创建包含 `{}` 的本次独占临时 JSON 并返回路径；这是已创建的文件，将调用方 entry 填写到该文件（编辑或覆盖本次占位内容，不用仅新建 / `wx` 模式），再运行：

   ```text
   node project-html/board-add.js "<本次返回的绝对路径>"
   ```

   每次发布单独分配输入，不复用固定文件或仅按 deliveryId 命名；同一档案也可能同时更新。遇到 `BOARD_WRITE_LOCKED` 保留本次输入，待持锁者结束后用原文件重试，不删除他人的锁。遇到 `BOARD_WRITE_LOCK_STALE`（同一主机上的持有进程已退出，或锁超过 10 分钟）时运行 `node project-html/board-add.js --unlock-stale`，它只移除复核后仍失效的锁，再用原文件重试；不手工删除锁文件。

   脚本失败时保留临时 JSON 和错误证据，报告 `BoardPublishBlocked`。若出现 `BOARD_ROLLBACK_FAILED`，先核对列出的文件，避免重试覆盖外部改动。成功时 `board-add.js` 自行删除本次分配的 `data/.entry-*/entry.json` 及其空目录；其他位置的输入文件不动，调用方也不另行删除。`data/changes.js.bak` 只保留上一次写入前的单份备份，每次成功写入都会替换。
   `BOARD_WRITE_LOCK_CLEANUP_FAILED` 单独报告锁清理问题。退出码为 0 时继续构建，不重发本次输入。
3. 写入成功后运行 `node project-html/build.js`。只有明确需要单文件外发时才加 `--standalone "<docPath 或 slug>"`。构建失败报告 `BoardBuildBlocked`，不抹掉已成功写入的数据，也不宣称派生产物已生成。

首次自动初始化 `project-html/` 时明确告知用户新建了看板及其路径；首次创建或新增文件时只报告实际文件和 VCS 状态；是否 add 由项目规则与用户授权决定，不建议目录级兜底，不代用户执行。

## Review 生命周期

Review 在稳定 `deliveryId` 或 `sourceDocPath` 匹配到已有档案、且当前协调者拥有发布职责时更新同一档案：repair/loop/package 默认同步，check 需用户明确要求记录生命周期，用户明确不要看板时跳过。内部 reviewer/repair 零发布，协调者至多汇总写入一次；身份缺失或档案不存在时不得创建孤立 Review 条目。

沿用旧外壳时，先确认写入器能在持锁期间核对所有显式身份是否唯一且一致。缺少此能力时报告 `BoardPublishBlocked`，保留主任务结果。

Review 写入在包装对象顶层加 `"requireExisting": true`，把查询返回的 `deliveryId`、`docPath` 分别放入 `entry.deliveryId`、`entry.sourceDocPath`，缺失的字段省略。脚本持锁重新匹配交付档案（排除 `bug`/`reading`/`biz`）。`BOARD_TARGET_NOT_FOUND` 时报告 `BoardPublishSkipped`，不去掉该字段重试。`BOARD_TARGET_CONFLICT` 表示身份有歧义或已变化，保留输入并报告 `BoardPublishBlocked`。

Review entry 只需提供稳定身份、当前结论、有人类意义的摘要，以及有信息增益的 findings/验证/下一动作。保留 finding ID 和稳定 `eventId`；重跑更新同一事件。字段与状态按实际结果裁剪，不为填完整模板制造空数组或状态标签。

看板只显示下列 Review 字段，不要自造字段名或改放其他位置：

- `entry`：身份 `deliveryId` 或 `sourceDocPath`；阶段确有推进时才写 `currentGate`（`plan` / `implementation` / `verification` / `review` / `submit`），省略则保留原阶段；可选 `gateStatus`（`blocked` 时阶段条标红）与 `reviewState`（短标签）。
- `detail.delivery.review.events[]`：每轮一个事件，必填稳定 `eventId`；可选 `mode`、`conclusion` 或 `title`、`date`、`summary`、`findings[{id, status, problem}]`、`scopeType`、`verification.status`、`gateStatus`、`next`（读者下一步）。最后一个事件作为“最近审查”展示。

```json
{ "requireExisting": true,
  "entry": { "sourceDocPath": "docs/work/<key>/plan.md", "currentGate": "review", "reviewState": "findings" },
  "detail": { "delivery": { "review": { "events": [ { "eventId": "loop:<任务>:1", "mode": "loop", "conclusion": "Findings",
    "summary": "<一句话结论>", "findings": [ { "id": "IM-1", "status": "open", "problem": "<问题与影响>" } ],
    "verification": { "status": "NotRun" }, "next": "<读者下一步>" } ] } } } }
```

## 完成证据

报告 `board-add.js` 结果、实际 catalog/detail 路径、`build.js` 结果（含它重写的 `docs/INDEX.md`）、未生成内容和 VCS 边界。只有脚本真实成功才声称 Published；本来不发布看板的路径（ImpactAnalysis、未要求记录生命周期的 check、无匹配档案的 review）不输出看板状态占位；默认发布路径未发布时，由调用方报告 `BoardPublishSkipped`/`BoardPublishBlocked` 及原因。
