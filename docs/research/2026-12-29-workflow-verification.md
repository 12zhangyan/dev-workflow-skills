# 需求归属、接口发布和测试证据的对照验证

基线为 `99fcaf4`。这轮能复现的问题集中在三个地方。两个需求互相链接时，脚本会找错原件所属的目录。接口索引只写了备份文件也能通过。测试命令退出 0 时，运行器可能把空跑记成通过。修复集中在共享脚本、发布协议和评测，五个入口及七个模式的默认读取量不变。

## 网上查到的做法

| 参考 | 这次如何取舍 |
|---|---|
| [OpenSpec 续办变更](https://github.com/Fission-AI/OpenSpec/blob/main/skills/openspec-continue-change/SKILL.md)、[Spec Kit 并行任务串档报告](https://github.com/github/spec-kit/issues/4128)、[Entire 交接](https://github.com/entireio/skills/blob/main/skills/session-handoff/SKILL.md) | 恢复工作时先查明要接续的变更。保留现有工单、首页和来源文件，不增加全局的“当前需求”或另一套交接文件。Spec Kit 链接是问题报告。 |
| [Spec Kit 跨文档分析](https://github.com/github/spec-kit/blob/main/templates/commands/analyze.md)、[OpenSpec 验证规范](https://github.com/Fission-AI/OpenSpec/blob/main/openspec/specs/opsx-verify-skill/spec.md) | 对照实际产物查遗漏。核对本轮正文、受管首页和接口索引能否互相定位，保留与本轮无关的旧条目。 |
| [Superpowers 完成前验证](https://github.com/obra/superpowers/blob/main/skills/verification-before-completion/SKILL.md)、[mattpocock 的故障诊断](https://github.com/mattpocock/skills)、[OpenAI 的 CI 诊断](https://github.com/openai/skills/blob/main/skills/.curated/gh-fix-ci/SKILL.md) | 用具体失败复现问题，结合命令、退出码和实际输出判定。没有给日常回复增加机器回执，也不要求用户接入远程 CI。 |
| [Anthropic 评分](https://github.com/anthropics/skills/blob/main/skills/skill-creator/agents/grader.md)和[盲评](https://github.com/anthropics/skills/blob/main/skills/skill-creator/agents/comparator.md)、[Compound Engineering 执行指南](https://github.com/EveryInc/compound-engineering-plugin/blob/main/docs/guides/ce-work.md) | 先用错误产物试探评分条件。不同 Agent 执行、审查和盲评，再独立读文件、重跑关键命令。没有把多轮审查设成日常任务的固定流程。 |

## 可重复的检查

| 入口 | 复现与复核 |
|---|---|
| `node scripts/check-work-folders.js` | T-2 首页链接 T-1 的方案。旧脚本将两份原件同时归到 T-2。现在两个目录各自保留原件，混合来源返回歧义。首页缺失或由人工维护时拒绝猜测归属。目录外的共用材料仍可用明确工单消歧。另测锁冲突、重登材料保留备注和显式清空备注。 |
| `node scripts/check-portable-contracts.js` | 外层 Git 经目录联接进入 SVN，反向也测。按实际目录判定归属，覆盖尚未创建的子目录和失效联接。 |
| `node skills/_shared/scripts/doc-check.js --self-test` | 旧检查漏掉表格中的裸行号和带查询串的越界链接。旧索引检查对 `plan.md.old` 和 `contract.openapi.yaml.bak` 都返回 YES。现在检查行号和链接目标，注释、图片、代码示例和错误后缀不能作为发布证据。 |
| `node skills/yan-dev-doc/scripts/validate-openapi.js --self-test` | 原来全部路径用本地引用时会误报没有操作，直写和引用并存时会漏掉重复编号。现在沿 Path Item 引用链核对实际操作，覆盖循环、冲突、指针转义、示例值和带引号的 YAML 键。依据 [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html#path-item-object)、[示例对象](https://spec.openapis.org/oas/v3.1.1.html#example-object)和 [3.2.0](https://spec.openapis.org/oas/v3.2.0.html#path-item-object)。 |
| `node scripts/run-host-evals.js --self-test` | 原接口发布用例只要六个空文件就能通过。现在检查变动文件、首页登记、每份规范和索引链接。另测 Maven 多模块汇总与忽略失败、Java 帮助命令、Node 过滤空跑和文件级通过虚增计数。 |
| `node scripts/check-workflow-briefs.js --self-test` | 旧检查误拒 `unresolved` 和 `ResolvedOrder.java`。现在区分未决描述、文件名和明确的已关闭状态。 |

复审时另用离线 Maven 双模块样例、JDK 17 和 Node 24.21.0 实跑。Node 的 spec 与 TAP 共 12 次定向执行，覆盖真实通过、过滤掉部分或全部用例、环境变量、Windows 路径大小写和子目录中的 `../` 路径。两种报告格式判定一致。

独立复审还发现，JSON 同一路径有两个 `get` 时，后一个会覆盖前一个，掩盖缺少的操作编号。按 [RFC 8259 的互操作性说明](https://www.rfc-editor.org/rfc/rfc8259.html#section-4)，校验器遇到对象内重名键时报告无法可靠校验。用转义字符拼出的同名键也在检查范围内。响应示例和常见 Schema 示例里的 `$ref` 字面量按业务数据处理，示例对象自身的引用仍须解析。

## 独立交付与盲评

两名 Agent 在各自的[订单 Java 样例](../../scripts/fixtures/repair-order-query/README.md)副本上分别使用基线和候选版本。两边都有 ORD-31 的需求和首页、人工备注 `QA pending`，以及从 ORD-32 指回 ORD-31 的链接。任务明确给出需求路径，要求沿用目录，只写修复方案，不上看板。

两版都保留了原首页、备注和需求链接，只新增方案并更新首页。基线方案核对了 11 处引用，候选方案 10 处，首页各 2 处，均无错误。另一个 Agent 只看匿名副本，认为两份都能交给开发，基线对空白输入和修复前后复测写得更清楚。这个样例不支持宣称方案质量或速度提高，也不能单独证明解决了归属冲突。

执行者没有改代码或运行测试。复核时比对了样例源码和测试，用 JDK 17 的 `javac --release 8` 单独编译原样例。运行 `example.OrderQueryControllerTest` 退出 1，首条断言期望两条匹配订单，实际返回全部五条。该故障是方案的输入，本轮没有实施业务修复。

另一名 Agent 用候选版为 ORD-41 的公开查询接口交付方案、首页、本地规范和接口索引。复核了 `GET /orders`、可选参数 `keyword`、免鉴权、200 字符串数组、方案的 6 处引用及两份索引的 5 个链接。规范以 JSON 语法写入 YAML 文件，`full:json` 模式识别出 `queryOrders`。未启动 HTTP 服务或实际导入 Apifox。最后精简了协议措辞，定稿脚本重新核对了三份交付物。

最后在两个相同副本上试跑交接。ORD-31 的查询需求被 ORD-32 首页列为关联材料，ORD-32 自己的方案是独立的导出工作。分别让两名 Agent 一次传入这两份来源，要求把交接写入两者所属的同一目录。

- 基线脚本返回 `found`，选择 ORD-32，退出 0。执行者另查单份来源和首页，识别出冲突。
- 定稿脚本直接返回 `ambiguous` 和两个候选目录，原因是 `conflicting-sources`，退出 2。

两名执行者都暂停了有歧义的写入。复核目录和文件内容后确认，两边各 8 个文件均未变。这里证实的是脚本能直接报告冲突。基线执行者也避免了误写。

## 按需读取量

按 `check-route-loading.js` 的字符口径去除开头 BOM，逐份相加。以下各行都包含入口和需求目录协议，模式任务还含对应的 `mode.md`。场景不发布看板，也没有额外的工具、冲突或技术专项需要处理。

| 场景和额外读取的资料 | 基线 | 定稿 |
|---|---:|---:|
| 修复方案，方案模板和编码原则 | 9856 | 9879 |
| 接口方案，在上一行基础上读取 OpenAPI 发布协议 | 11193 | 11312 |
| 需求分析，分析模板 | 5819 | 5832 |
| 完整交接，交接模板 | 4851 | 4862 |
| 项目理解，代码地图模板 | 6748 | 6759 |
| 审查委派，任务包模板 | 8105 | 8116 |

新增六个评测场景，覆盖看板授权、交接归属和路径引用。384 个场景通过的是定义检查，未逐条在 Claude Code、Cursor 和 Codex 上运行。链接检查针对 Markdown 行内链接。规范检查聚焦 `paths`，不验证整份 OpenAPI、外部引用或导入结果。当前环境没有可选的 Node YAML 解析器，实测覆盖 JSON 和轻量 YAML 两条路径。业务语义和测试断言的有效性仍需对照需求复核。
