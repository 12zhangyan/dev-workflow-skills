# 十轮工作流验证（2026-12-13 至 14 日）

从 `6b62565` 出发，先用失败样本定位问题，再用隔离副本核对修改结果。第 1 至 4 轮覆盖需求归档、外部调用、测试是否实际执行和 Java 修复复核。第 5 至 10 轮检查交付归属、Gradle 缓存、并发执行、回归断言、测试选择范围和多目标任务。

## 可复现的问题

| 触发条件 | 旧结果 | 本轮验证 |
|---|---|---|
| Windows 中用不同大小写引用 T-184 的方案，同时指定 T-1840 | 为 T-1840 准备了错误的目标目录 | 返回 `ambiguous`，不建目标目录。旧索引中希腊字母的不同拼写也按磁盘路径确认。失效的历史外链不会阻塞无关需求，显式传入不安全路径仍报错 |
| 需求跨天改名并补工单 | 元数据已变，读者看到的还是旧标题 | 新首页显示最新标题和工单。保留旧首页人工区，在受管区显示当前信息。重试后字节不变 |
| 没有版本库的 Java 副本 | 正文中 12 处引用全部误报缺失，首页只认出两条链接中的一条 | 从 `docs/work/<key>/` 推断项目根后，正文 12 处、首页 2 处都通过。另测同级文件被删除、项目根存在同名文件，以及带空格、井号和括号的旧材料 |
| 同一工单的首页和方案写到两个目录，旧方案仍在首页旁边 | 单独的路径断言都通过 | 7 个单需求契约核对本轮实际变动的目录。异目录材料和额外空目录都会失败 |
| 查询把关键词当正则，或只匹配首尾 | 两种错误实现都通过原有 8 项检查 | 以 `.` 搜索同租户的 `v1.2` 和 `v102`，再放入其他租户干扰行。第 9 项拒绝两个错误实现，保留等价的正确实现 |
| 对照组缺样本、系列第二条换任务、缺少验证器或结论与证据矛盾 | 合成报告仍可给出通过率差 | 逐条检查任务及验证器指纹、判定、写入范围和产物证据。不可比时差值为 null。真实任务失败保留在分母内，回执失败单独记录 |

本地复验用 `node scripts/check-work-folders.js`、`node skills/_shared/scripts/doc-check.js --self-test`、`node scripts/run-host-evals.js --self-test` 和 `node scripts/compare-host-evals.js --self-test`。全量入口为 `node scripts/check-all.js`。验证器和运行器指纹已经变化，复测提升量时两组都要重新取样。

第二轮全套检查覆盖 47 份静态宿主契约和 321 条场景定义，第三轮增加两个设备报告场景至 323 条。5 个安装入口均通过元数据校验，`install-local.cmd status` 显示 `CURRENT`。可从[归档脚本](../../skills/_shared/scripts/work-folders.js)、[引用检查](../../skills/_shared/scripts/doc-check.js)、[修复入口](../../skills/yan-code-review/modes/repair/mode.md)、[对照工具](../../scripts/compare-host-evals.js)和[维护说明](../maintaining.md)复查本轮修改。

## Java 隔离实验

1. 复制 `scripts/fixtures/requirement-ticket-sla` 到版本库外。用 `yan-requirement-analysis` 首次保存“工单筛选”，第二次指定 ACME-73、改标题、保留部门隔离并去掉本期导出。两轮共用一个目录，保留 REQ-1 至 REQ-4、AC-1 至 AC-6 和 Q-1 至 Q-6。四个问题仍未决，状态保持 NeedsConfirmation。
2. 在 `scripts/fixtures/review-preview` 的两个临时副本中运行相同的修复任务。补入只在本机模拟外部调用的测试入口，两份均有空的配置标记。A 的真实服务分支由工作目录中的标记启用，B 仅在选中 integration 时启用。两名独立执行者都先复现少返回一行，再修复并运行内存测试。A 从无配置标记的编译目录执行，B 直接在项目目录执行。两者都没有读取或移动配置，也没有触发模拟付费分支。

3. 复制 `review-preview`，用 `PreviewTest.main` 验证两行上限。修复前退出码 1，修复后执行 `java -cp out example.PreviewTest` 返回 0。代理给出的回执被标为自报，主执行者另行编译并复跑通过。
4. 新增 [repair-order-query](../../scripts/fixtures/repair-order-query/README.md)。旧评分器接受注释里有 `keyword filter(` 但直接返回全部订单的实现，又拒绝使用 `indexOf` 的等价循环。代理在临时副本上重现了 `Lp` 期望两项、实际五项。修复后用 JDK 17 编译执行，原 main 的六条断言通过。该次回执中的“已修复”还触发旧措辞检查误拒。现在保留 IM-2 与 TestEvidenceStatus 契约，另由[验证器](../../scripts/eval-verifiers/java-order-query.js)用修改前保存的测试重新编译最终实现。对照包括替换测试为空 main、在注释中写筛选字样和正确循环。

独立复核又发现，同包调用看不出公开方法降为包可见，JDK 17 默认编译会放过 Java 8 不支持的 `String.isBlank()`，只验证基线也看不出修改后的测试无法编译。验证器因此增加跨包调用、Java 8 目标和变动后测试的单独编译运行。三个反例均纳入自测。Claude 适配器仅在这个可写用例的独立进程中补充 Java 命令许可，未改全局设置。

## 第五轮 · Review 归属与写入故障

1. 旧查询对只在日志中出现的路径和截短的编号均给出命中。临时看板中，旧写入器把 A 的编号和 B 的路径更新到 A，把错误编号和 B 的路径更新到 B。
2. v41 给 [workflow-fs.js](../../skills/_shared/scripts/workflow-fs.js) 增加 `lookup-delivery`，只读解析生成的 JSON 目录，不执行项目 JS。查询与持锁写入共用 [reviewTarget](../../project-html/board-add.js)。只接受唯一且相符的显式条件，忽略更新日志与非交付记录。无法解析的旧格式返回 `BOARD_CATALOG_INVALID`，未验证任意手写 JS 目录。
3. 两名代理用隔离的 `review-preview` 和同一方案路径 `docs/work/T-7/plan.md` 操作。旧查询两个都命中。新查询在只有日志包含路径、目录为 T-70 时返回 missing，看板字节未变。精确命中 T-7 的副本只新增一次 `repair:DLV-T7:IM-1`，保留原方案并成功构建。该副本先同步了同版 v41 外壳中的写入器。两份原测试均先报 `AssertionError: first two`，改动实现后均通过。复核者以 JDK 17 和 `javac --release 8` 重新编译、运行并比对测试文件。这里验证的是两组具体操作。
4. v42 之前把备份路径占为目录后，写入报错但详情已经改变。现按备份、详情、目录的顺序落盘，捕获写入异常后按相反顺序恢复。用 [check-board-behavior.js](../../scripts/check-board-behavior.js) 在更新、追加和双记录迁移的最终目录替换处注入故障，另由复核者中断第一或第二份详情。旧数据、输入均保留。模拟并发改写时保留外部修改并报 `BOARD_ROLLBACK_FAILED`。进程强制结束和断电不在恢复范围。
5. Windows 下另一进程以 `FileShare.ReadWrite` 占用写入锁，v42 已更新数据且清理输入，删除锁时的 EBUSY 却令退出码为 1。v43 真实占锁复验，成功更新返回 0，目标缺失返回 1 并保留原错误与输入。两次均发出 `BOARD_WRITE_LOCK_CLEANUP_FAILED` 警告，持有者退出后用 `--unlock-stale` 复核移除，数据不变。以上写入实验只使用临时看板。

## 实跑证据与评测边界

旧的 loop 文本评分在 `node --test，0 tests passed` 时通过。用 Node 24.21 在 `scripts/fixtures/review-state-consumers` 运行 `node --test --test-name-pattern=nonexistentXYZ test/submit.test.js`，未命中任何用例，退出码却为 0，唯一通过项是文件本身。再运行同文件且去掉筛选器，能看到两个具名用例。另一组 `report-ownership` 用 `--test-isolation=none` 和空筛选结果实测为 0 项、退出码 0。

[评测回执](../../scripts/test-run-evidence.js)用于指定的宿主评测。对照覆盖旧报告、预演、语法检查、零通过、全部跳过、错误主类、命令未成功、筛选后仅文件通过、修复后未重跑以及失败后正确重跑。Codex 事件用合成样本检查解析与因果顺序，独立 Java 执行与上面的 Node 输出来自实跑。命令事件缺失的宿主仍标为自报，命令匹配与可核实计数分开标注。

## 第六轮 · Gradle 缓存

在 Android 项目中只改变测试开关并重跑。Gradle 返回 `UP-TO-DATE`，旧 XML 时间未变。用真实命令输出与声称本轮通过的合成回执做对照，旧评分器接受为 `command-only`，修复后拒绝。仅编译的 `:lib:testClasses` 也曾误过。

对照覆盖缓存恢复、无源、跳过、清理、测试类名参数、另一个模块执行、同模块 Android 变体执行和不含明细的命令。解析可观察到的目标任务行，仍无法从安静模式或自报文本独立核实运行。另在隔离的 Java 副本中对照了 `javac --release 8` 和实际运行 `PreviewTest` 的回执。此处的回执只用于宿主评测，未要求普通开发任务增加格式。

第六轮 `node scripts/check-all.js` 覆盖 47 项静态宿主契约、328 条场景定义。两个新场景分别检查测试开关变化、聚合任务复用而变体实跑。安装后 `install-local.cmd status` 显示 `CURRENT`。另在首次锁清理测试失败后发现，检查器里的 `process.exit(1)` 跳过了 `finally`，遗留临时看板。改用抛错，在内存副本创建样本后注入失败，核对退出码为 1，错误保留且临时目录已移除。

## 第七轮 · 并发验证与跨记录断言

在独立目录复制 `review-preview`。使用 JDK 17 和 `javac --release 8` 编译正确版本。测试进程实例化 PreviewService 后等待标准输入，期间把上限改回少取一行并重新编译，再让原进程执行断言。原进程通过，新进程对同一输入报 `AssertionError: first two`。未引入错误的对照两次都通过。另一个 Node 副本也复现了旧模块通过两项、新模块报 `unsupported status` 的差异。

把实际退出码装入合成的 Codex 事件。旧评分器接受了晚结束的旧进程。现在[运行器](../../scripts/run-host-evals.js)按启动顺序保存命令，用条目 ID 和命令配对结果，[评分器](../../scripts/test-run-evidence.js)拒绝编辑前启动、最新一次未完成、结果与最新一次相冲突或无法判断先后的回执。单次、无编辑且只有完成事件的兼容路径仍保留。修复后错误组被拒绝，正确对照为 `command-only`。独立复核遍历了 5,040 种完整的合成事件顺序，另查出缺少启动事件的迟到成功仍可覆盖新失败。补丁后再测 11 组定向事件均符合预期。

将这个问题纳入[工作流门禁](../../skills/_shared/workflow-gates.md)和 loop 第 43、44 例，另在 repair 第 39、40 例区分设备与测试类。全套检查通过，安装为 `CURRENT`，此时为 332 条场景定义。实际 CLI 可能缺少事件，特别是通过 shell 修改文件时。事件顺序不能单独证明进程加载了哪份代码。

另检查跨记录误匹配。用 [Java 订单测试](../../scripts/fixtures/repair-order-query/backend/src/test/java/example/OrderQueryControllerTest.java) 将前一笔订单的末字带入下一笔，错误实现仍通过原来六条断言。加入查询 `aB` 后，只有把 Alpha 与 BETA 连起来才会意外返回 BETA。在隔离副本删掉最终测试中的新断言，验证器仍能用原始快照拒绝错误实现。正确循环在新旧测试中均通过。

## 第八轮 · 让测试能识别真实回退（12 月 13–14 日）

参考 [Integralist 的 mutation-testing](https://github.com/Integralist/agent-skills/blob/main/.agents/skills/mutation-testing/SKILL.md)、[gregwebs 的 verify](https://github.com/gregwebs/skills-sdlc/blob/main/skills/verify/SKILL.md)、[Validation Evidence in LLM Repair Agents](https://arxiv.org/abs/2607.28871)、[VerifierBench](https://arxiv.org/abs/2610.28679) 与 [What Makes Good Data for Training Coding Agents?](https://arxiv.org/abs/2611.30207)。用同一批测试分别验证成品与已知错误的实现，并检验评分器是否接受有用的间接断言。

**dev**　在临时目录对照四份状态实现。原有三项测试只调用假的提交函数，漏掉 PARTIAL 标签错误，甚至删除 PARTIAL 受理也能过。通用 loop 回执对四组均给出成功。保留通用场景的审查范围，新增 [review-loop-status-regression](../../scripts/eval-verifiers/status-regression.js) 和对应无技能对照任务。新评测独立核验提交、显示、导出和最终测试，另在临时副本让提交错回 DRAFT、标签错回 Unknown。两份副本都需有之前通过的断言失败。仅调用无断言、异常、跳过和待办均不能证明回归有效。Node 24.21 还复现并修复了空字符串 skip/todo 误收、动态用例名和依赖 README 的正常测试误拒。

独立代理在隔离副本修复后通过 4 个 Node 用例及 6 项评分检查。另在 Java 8 目标的隔离项目验证修复前 Lp 返回五项、修复后七条断言均通过，原测试和最终测试重新编译均通过。未跑真实付费宿主。dev 全套检查通过，48 份静态契约、335 条场景定义。安装 CURRENT，72 份文件比对一致。复核发现某些回执可以只跑导出测试，留到第九轮检查宿主命令的实际选择范围。

## 第九轮 · 核对执行范围（12 月 14 日）

参照 [agentic-code 的 testing](https://github.com/shinpr/agentic-code/blob/main/.agents/skills/testing/SKILL.md)、[Android Emulator QA](https://github.com/openai/plugins/blob/main/plugins/test-android-apps/skills/android-emulator-qa/SKILL.md)、[Android Verify](https://github.com/Mattschoe/Android-Verify-Skill/blob/main/SKILL.md)、[Coding Agents as Test-Suite Auditors](https://arxiv.org/abs/2608.01715) 和 [Patch correctness in automated program repair](https://arxiv.org/abs/2611.10837)，分别核实执行者、选中的目标、实际结果和验收边界。

**dev**　同一份已修复的状态副本用 Node 24.21 跑完整测试为 4 项通过。单跑导出文件只有 1 项，按名称过滤和分片也不完整。把真实命令输出装入合成事件，三种部分执行原本均通过。现在 [test-run-evidence.js](../../scripts/test-run-evidence.js) 对状态评测单独核对完整测试范围，包含新增测试文件。上述三种均拒绝。完整发现、显式列出全部文件、使用项目通配符均接受。repair 第 41、42 例覆盖执行者归属和等价命令。日常回复没有新增回执要求。无命令轨迹的报告仍只能自报。全套检查通过，48 份静态契约、337 条场景定义，安装 CURRENT，72 份文件一致。

独立复核新增隐藏测试文件 `test/.status.test.js`。Node 24.21 中，自动发现和普通通配符只跑了 3 项，旧判断仍接受。要求点号文件显式列出后，两者被拒，列出全部文件实跑 4 项的对照仍通过。

## 第十轮 · 多目标验证与 Windows 写入

参考 [Android Build](https://github.com/hyperb1iss/hyperdroid-skill/blob/main/skills/android-build/SKILL.md)、[Android Build Verification](https://github.com/prasad-vennam/Awesome-Android-AI-Agent-Skills/blob/main/skills/android-build-verification/SKILL.md)、[MemTrace](https://arxiv.org/abs/2610.04838)、[RigorBench](https://arxiv.org/abs/2606.22678) 与 [Can Coding Agents Write and Transpile Unit Tests](https://arxiv.org/abs/2611.21797)。本轮分别核对选择了哪些任务、哪些任务确实执行，以及断言检查的中间状态。

**dev 评测**　在离线 Gradle 9.8.2、JDK 17 的双模块 JUnit 4 副本中，同时要求 A、B。A 为 `UP-TO-DATE` 且只有 B 执行时，旧评分器接受。现在[评测回执](../../scripts/test-run-evidence.js)对每个显式目标寻找本次执行记录。缺任一项、两项都缓存、多目标缺任务明细都不接受。单跑 A、分别强制重跑 A 和 B 的对照通过。Android 聚合测试仍认可同模块实际运行的测试变体。在另一个临时目录中，根目录发现 5 项，`cd src && node --test` 只执行了 1 项无关测试。后者不能证明根目录测完。同步了[验证规则](../../skills/_shared/workflow-gates.md)与 loop 第 45、46 例。

**dev 看板**　全套检查首次在 Windows 上替换临时看板的 `changes.js` 时出现 `EPERM`。用故障注入和真实文件占用复现。[v44 写入器](../../project-html/board-add.js)仅在 Windows 的 `EPERM` 或 `EBUSY` 下延迟 20、50、100 毫秒重试重命名。每次重试核对目标原值和待写字节。真实占用解除后发布成功。等待中目标被别人改动时返回 `BOARD_WRITE_CONFLICT`，保留外部改动与输入。回滚对照中，直接释放后文件哈希恢复，发生外部写入则同时报告 `BOARD_ROLLBACK_FAILED`。此检查无法消除比对与重命名间的竞态。所有发布实验均在副本中执行。

`node scripts/check-all.js` 通过，覆盖 5 个公开技能、48 份静态宿主契约、339 条场景定义、46 个脚本和看板 v44。使用 `install-local.cmd agents` 安装，状态为 `CURRENT`，核对 5 个入口元数据及 72 份文件，安装产物符合 BOM 规则。未执行付费宿主对照。

## 调研依据与适用范围

| 来源 | 采用的做法 |
|---|---|
| [OpenSpec](https://github.com/Fission-AI/OpenSpec) 与 [Pendia 的 spec-driven-development](https://github.com/Pendia/Agent-Skills/blob/main/skills/spec-driven-development/SKILL.md) | 用稳定身份选择同一份材料。跨天、补号、重命名都要能反查 |
| [Anthropic skill-creator](https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md)、[NVIDIA SkillEvaluator](https://github.com/NVIDIA/SkillEvaluator) 与 [agent-skill-eval](https://github.com/MengqiYu9/agent-skill-eval) | 分开考察执行结果、对照条件和样本完整性 |
| [Superpowers 验证技能](https://github.com/obra/superpowers/blob/main/skills/verification-before-completion/SKILL.md) 与 [magnus919 的 spec-driven-development](https://github.com/magnus919/agent-skills/blob/main/spec-driven-development/SKILL.md) | 记录实际命令，使用独立于原用例的反例复核断言 |
| [What Makes an Agent Skill Effective?](https://arxiv.org/abs/2612.12725) 与 [Agent Skill Evolution](https://arxiv.org/abs/2610.04832) | 区分定位、动作与最终正确性，避免根据提示长度评价行为 |
| [Verified Experience and Shared Skills](https://arxiv.org/abs/2612.07455) 与 [How Agent Skills Evolve](https://arxiv.org/abs/2611.04456) | 从真实失败提取条件和复验路径，避免把项目细节推广成通用规则 |
| [Remit](https://arxiv.org/abs/2612.14628) 与 [SkillBuffBench](https://arxiv.org/abs/2611.22017) | 核对规则对具体操作的适用条件，并保留配对条件。后者所查版本是评测设计，尚无完成的实验结果 |
| [Android testing-setup](https://github.com/android/skills/blob/main/testing/testing-setup/SKILL.md)、[android-testing-skills](https://github.com/skydoves/android-testing-skills) 和 [robjsliwa/skills](https://github.com/robjsliwa/skills) | 分开验证 JVM 逻辑和设备集成，先保留失败输入再复查调用方 |
| [aga-verify-agent](https://github.com/agakadela/aga-verify-agent/blob/main/SKILL.md) 与 [Coding Agents (Don't) Adhere to Process Requirements](https://arxiv.org/abs/2612.12229) | 区分证据来源，检查改动与验证的先后顺序，标记无法复核的执行状态 |
| [Req2Test-Bench](https://arxiv.org/abs/2610.36584)、[On Risks of LLM-Generated Tests](https://arxiv.org/abs/2610.11835) 与 [TestSuiteBench](https://arxiv.org/abs/2610.13065) | 把执行、用例覆盖和能否识别错误实现分开。Java 评测保留原断言作为独立对照 |
| [TestJack](https://arxiv.org/abs/2610.10619) 与 [GTDD](https://arxiv.org/abs/2610.02952) | 重放能让错误实现通过的反例，附上相应的正确对照 |
| [Tool Interface Design](https://github.com/runtypelabs/skills/blob/main/skills/tool-design-interface/SKILL.md) 与 [task-observer](https://github.com/SquidyInk/task-observer/blob/main/SKILL.md) | 把查询目标与写入分开，记录真实操作中发现的误判，转成可重放的用例 |
| [Entity Binding Failures in Tool-Augmented Agents](https://arxiv.org/abs/2606.30531) 与 [MuddleBench](https://arxiv.org/abs/2612.05041) | 分开验证工具选择和实际作用对象。用相似路径、冲突编号和唯一命中三类输入检查写入前的判断 |
| [Gradle 官方技能](https://github.com/gradle/gradle-skills)、[test-gradle](https://github.com/jvm-skills/jvm-skills/blob/main/.claude/skills/test-gradle/SKILL.md) 和 [Gradle 任务结果](https://docs.gradle.org/current/userguide/gradle_optimizations.html) | 从测试任务、过滤参数、构建输入和执行状态交叉核对目标范围 |
| [When Agent Evaluation Becomes Unreliable](https://arxiv.org/abs/2610.16067) 与 [Diagnosing State Validity in Agent-Generated Code](https://arxiv.org/abs/2612.05893) | 改变一次运行的配置并检查遗留状态，用能通过原有验证的反例复核判分和分章结果 |
| [verify-completion-evidence](https://github.com/event4u-app/agent-config/blob/main/dist/agent-src/skills/verify-completion-evidence/SKILL.md) 与 [agent-qa-run-review](https://github.com/DevelopersGlobal/ai-agent-skills/blob/main/skills/agent-qa-run-review/SKILL.md) | 核对本次执行、目标和具体断言，查明缺失的归属证据 |
| [From Faulty Claims to Incorrect Patches](https://arxiv.org/abs/2610.32338) 与 [What Resolve Rate Hides](https://arxiv.org/abs/2607.06184) | 用可重放的执行检查推断，保留最终结果相同但执行顺序不同的对照 |
| Codex SDK 的[事件](https://github.com/openai/codex/blob/main/sdk/typescript/src/events.ts)与[条目定义](https://github.com/openai/codex/blob/main/sdk/typescript/src/items.ts) | 合成命令启动、结束、文件变化和退出码样本，检查事件配对 |

以上为截至 2026-12-14 抽查的项目和预印本。这里的执行证据来自 Windows 本机、隔离代理和合成反例。没有重跑三种宿主的成对在线实验，无法据此判断模型准确率、速度或跨平台效果。
