// ─── 研发变更档案目录 ────────────────────────────────────────────────────────
// 方案与分析文档落盘后默认创建或更新交付档案；package/repair/loop 匹配到已有档案时续写同一 deliveryId，check 默认不写入。
// bug-fix、code-reading、biz-flow 保留各自记录类型。
// 渲染逻辑在 js/board.js（不要在本文件写逻辑）。
// 手工修改时保持 JS 语法合法：每条记录末尾带逗号，追加标记行不可删除。

// ─── HTML 变更日志 ──────────────────────────────────────────────────────────
const htmlChangelog = [
  {
    "date": "2026-06-08",
    "desc": "初始化 HTML 展示页（卡片布局）"
  },
  {
    "date": "2026-06-08",
    "desc": "重设计为飞书知识库风格，左侧模块树 + 右侧文档详情"
  },
  {
    "date": "2026-06-08",
    "desc": "新增接口文档、流程图（Mermaid）、关键实现、代码变更章节，增加 HTML 变更日志"
  },
  {
    "date": "2026-06-08",
    "desc": "新增 Bug 看板（🐛 记录、严重度、根因分析），与开发文档共用展示页"
  },
  {
    "date": "2026-06-08",
    "desc": "新增搜索 / 类型筛选 / 仅未完成过滤；状态标签可点击切换并本地保存；侧边栏状态色点 + 日期倒序"
  },
  {
    "date": "2026-06-10",
    "desc": "看板重构为多文件架构（index.html / css / js / data 分离）；新增微服务→模块两级分组、浏览索引首页、接口索引、md 源文档链接；修复 Mermaid CDN 不可达时整页白屏"
  },
  {
    "date": "2026-06-11",
    "desc": "视觉升级为纸面编辑部风格（参考 WMS 迁移方案文档）：衬线大标题 + 朱砂强调色 + 纸张底色，墨色表头斑马纹表格、偏移阴影统计卡、双细线分隔、mono 小标签"
  },
  {
    "date": "2026-06-11",
    "desc": "外壳 v3：新增 BOARD_VERSION 版本号（skill 自动升级外壳）、代码阅读记录类型（kind:reading，/code-reading 登记）、mermaid 本地 vendor（内网可用，CDN 兜底）"
  },
  {
    "date": "2026-06-11",
    "desc": "外壳 v4：看板定位调整为面向人类的独立技术说明（md 面向 AI 执行）——叙述字段支持 \\n 多段落渲染，skill 撰写完整叙述而非摘录 md 片段"
  },
  {
    "date": "2026-06-16",
    "desc": "外壳 v5：新增 build.js（每条记录生成自包含单页 pages/<slug>.html，可单独发人）、docs/INDEX.md 文档总索引与首次历史归档；新增业务流记录类型（kind:biz，/biz-flow 登记，含业务流转/数据流/时序图，面向测试）"
  },
  {
    "date": "2026-07-01",
    "desc": "外壳 v14：新增首页阅读路线、详情页读者速览与执行口径，帮助同事先看结论、再看改动范围和下一步动作"
  },
  {
    "date": "2026-07-01",
    "desc": "外壳 v15：新增代码审查标签样式，配合 /review-fix 登记 Review 修复交接文档"
  },
  {
    "date": "2026-07-02",
    "desc": "外壳 v16：视觉升级为业务研发共读工作台，新增首页业务/研发双入口与详情页双视角摘要"
  },
  {
    "date": "2026-07-03",
    "desc": "外壳 v19：看板视觉打磨为飞书式浅色工作台，浅色侧栏、蓝色主强调、轻阴影卡片与更清爽的信息层级"
  },
  {
    "date": "2026-07-03",
    "desc": "外壳 v20：新增 Apifox/OpenAPI YAML 链接字段，详情页与接口索引可直接打开独立接口规范和索引文件"
  },
  {
    "date": "2026-07-04",
    "desc": "外壳 v21：接口索引显示 operationId，支持接口级 specPath，并在文档总索引输出 OpenAPI 链接列"
  },
  {
    "date": "2026-07-18",
    "desc": "新增文档：看板分层与归档治理"
  },
  {
    "date": "2026-07-18",
    "desc": "新增增量方案：看板人类方案与 Agent 文档职责分离"
  },
  {
    "date": "2026-07-18",
    "desc": "外壳数据迁移：3 条记录拆分为轻量目录 + 人类方案详情"
  },
  {
    "date": "2026-10-20",
    "desc": "新增方案：参考 superpowers 优化 Skill 集"
  },
  {
    "date": "2026-10-20",
    "desc": "完成：参考 superpowers 优化 Skill 集（评测后保留有效规则、删除无差异规则，并已安装）"
  },
  {
    "date": "2026-10-20",
    "desc": "更新范围为最终实际内容：参考 superpowers 优化 Skill 集"
  },
  {
    "date": "2026-10-22",
    "desc": "标注 SVN 零命令已被 #35 的本地只读规则取代"
  },
  {
    "date": "2026-12-07",
    "desc": "新增按需求归档与开发工作流优化方案"
  },
  {
    "date": "2026-12-21",
    "desc": "新增开发方案，用本地 CI 减少重复审查"
  },
  // ─── 在此行上方追加变更日志 ───
];


// ─── 轻量目录数据 ────────────────────────────────────────────────────────────
// 首页、搜索和筛选只读取这里；人类方案正文位于 data/details/<detailId>.js，点击后加载。
// md 是 Agent 执行文档；看板详情是独立撰写的人类方案，不是 md 摘录。
// Agent 专属字段 changeList / todos / stackTrace / codeLocation 禁止进入目录和详情。
// 目录字段由 board-add.js 白名单控制；禁止手工整体重写本文件。
const changes = [
  {
    "service": "dev-workflow-skills",
    "module": "HTML 看板",
    "title": "AI变更记录-HTML展示页",
    "date": "2026-06-08",
    "type": "新功能",
    "complexity": "中等",
    "status": "草稿",
    "branch": "main",
    "docPath": "docs/2026-06-08/AI变更记录-HTML展示页.md",
    "apis": [],
    "detailId": "d-64e88fe567050fce",
    "detailPath": "data/details/d-64e88fe567050fce.js",
    "summary": "项目里的 AI 开发文档以 md 形式散落在 docs/ 各日期目录下，要回溯一次改动得先知道日期、再逐个打开文件，对不写代码的同事几乎不可用。",
    "searchText": "AI变更记录-HTML展示页 dev-workflow-skills HTML 看板 新功能 项目里的 AI 开发文档以 md 形式散落在 docs/ 各日期目录下，要回溯一次改动得先知道日期、再逐个打开文件，对不写代码的同事几乎不可用。 在 project-html/ 目录下创建 HTML/CSS/JS 展示页 支持按服务/模块分组，左侧树导航，右侧文档详情 数据独立存放，每次执行 yan-dev-doc 后自动追加 纯静态多文件页面：外壳、样式、渲染逻辑、数据四个文件分离，浏览器直接打开即可，不依赖任何服务器。 每次运行 /yan-dev-doc 或 /bug-fix 时，skill 只向 data/changes.js 追加一条记录，外壳文件保持不动；流程图"
  },
  {
    "service": "dev-workflow-skills",
    "module": "HTML 看板",
    "title": "看板分层与归档治理",
    "date": "2026-07-18",
    "updatedAt": "2026-07-18",
    "type": "重构",
    "complexity": "中等",
    "status": "草稿",
    "branch": "main",
    "docPath": "docs/2026-07-18/看板分层与归档治理.md",
    "apis": [],
    "detailId": "d-324c20b2e5f3e5de",
    "detailPath": "data/details/d-324c20b2e5f3e5de.js",
    "summary": "看板已经能够集中展示开发文档、Bug、代码阅读和业务流，但记录会永久累积在同一个列表中。",
    "searchText": "看板分层与归档治理 dev-workflow-skills HTML 看板 重构 看板已经能够集中展示开发文档、Bug、代码阅读和业务流，但记录会永久累积在同一个列表中。 将看板划分为工作台、待办库和档案库，默认聚焦近期或置顶工作 限制首页默认渲染数量，同时保留历史筛选与搜索能力 让常规详情页共享静态资源，并保留按需导出自包含页面的能力 浏览器端根据显式 lifecycle、pinned、updatedAt/date 和完成状态把记录分成工作台、待办库和档案库，默认只显示工作台。首页保留汇总和最近更新，但详细记录改成固定批量列表，需要时再加载更多。 常规 pages 页面继"
  },
  {
    "service": "dev-workflow-skills",
    "module": "HTML 看板",
    "title": "看板人类方案与 Agent 文档职责分离",
    "date": "2026-07-18",
    "updatedAt": "2026-07-18",
    "type": "重构",
    "complexity": "复杂",
    "status": "草稿",
    "branch": "main",
    "docPath": "docs/2026-07-18/看板人类方案与Agent文档职责分离.md",
    "apis": [],
    "detailId": "d-e3e4d6ea051b3f0e",
    "detailPath": "data/details/d-e3e4d6ea051b3f0e.js",
    "summary": "看板与 md 面向不同读者：看板要让没有参与开发的人理解为什么改、方案如何运转和关键取舍，md 则要让 Agent 精确执行文件修改、Todo 和验证。",
    "searchText": "看板人类方案与 Agent 文档职责分离 dev-workflow-skills HTML 看板 重构 看板与 md 面向不同读者：看板要让没有参与开发的人理解为什么改、方案如何运转和关键取舍，md 则要让 Agent 精确执行文件修改、Todo 和验证。 保持看板人类方案与 md Agent 指令独立撰写 将轻量目录与人类方案详情拆开，详情按点击加载 删除看板中的精确代码清单、Agent Todo、堆栈和代码定位等执行型重复字段 changes.js 只保留标题、归属、状态、生命周期、摘要、搜索文本和 detailPath；每条人类方案写入独立 details/<detailId>.js。浏览索引只加载目录，点击详情时再通过本地 script 标签加载对应方案。 b"
  },
  {
    "updatedAt": "2026-10-22",
    "service": "dev-workflow-skills",
    "module": "Skill 行为与评测",
    "title": "参考 superpowers 优化 Skill 集",
    "date": "2026-10-20",
    "status": "已完成",
    "docPath": "docs/2026-10-20/参考superpowers优化Skill集.md",
    "currentGate": "submit",
    "deliveryId": "DLV-4A58EFE50B",
    "detailId": "d-4a58efe50b054c69",
    "detailPath": "data/details/d-4a58efe50b054c69.js",
    "summary": "参考 superpowers 补强 Skill 集，但每条规则都要先测出真实问题才保留。",
    "searchText": "参考 superpowers 优化 Skill 集 dev-workflow-skills Skill 行为与评测 参考 superpowers 补强 Skill 集，但每条规则都要先测出真实问题才保留。 Completed 参考 superpowers 补强 Skill 集，但每条规则都要先测出真实问题才保留。最终留下 3 条有证据的规则，删掉 4 条没有效果的，并修好了评测本身的几个漏洞。 仓库在 10-10 已借用过 superpowers 的系统化调试思路，10-13 又明确不设默认 TDD 和默认双 reviewer。这次不再照搬它的流程，只补还没借、又不与现有理念冲突的部分。 superpowers 的实测结论是：压力下的违规用识别表或具体字眼自查更有效；输出形状问题用正向配方更有效；给规则追加例外从句会削弱效果。当前 Skill 大多用带例外的长句写成，评测也基本只跑一次。 评测运行器支持重复采样和通过率对比，并修好隔离：不再误读本机已安装的旧版 Skill 审查报告的问题编号统一为 IM-1 这类格式 复审对每个原问题给出“已解决 / 未解决”，范围外的观察不让循环继续 SVN 管理的目录不执行任何 svn 命令，只对 Git 检查版本状态（2026-10-22 起改为允许本地只读的 svn 命令，见 #35） 上线后逐条复验，删掉去掉后行为没有差别的规则 不新增第"
  },
  {
    "updatedAt": "2026-12-07",
    "title": "把同一需求的材料放到一起",
    "date": "2026-12-07",
    "status": "草稿",
    "docPath": "docs/2026-12-07/按需求归档与工作流优化.md",
    "deliveryId": "DLV-9D29806ADA",
    "currentGate": "plan",
    "detailId": "d-9d29806ada35d4ab",
    "detailPath": "data/details/d-9d29806ada35d4ab.js",
    "summary": "方案已生成，尚未实施。",
    "searchText": "把同一需求的材料放到一起 方案已生成，尚未实施。 Draft 每个需求有一个固定的文件夹。首页告诉读者当前做到哪里、哪里还要确认，以及应该打开哪份材料。 同一件事的澄清、设计和审查可能在不同日期完成。按日期和材料类型翻找时，很难判断哪一版结论还有效。 首次保存材料时确定归属。以后通过工单号、已有文档或交接链接回到原处。产品在需求原文中更新规则，开发据此修订方案，测试能看出哪些旧结果需要重新核对。 同名工单独立存放。归属有歧义时先列出候选，避免串写。 历史资料和多项需求共用的说明保留原址，从首页进入。 只有需要留档的工作才增加文件。纯讨论和只读分析照常进行。 换一位没参加讨论的同事，只给首页就能找到当前结论、未决问题和下一步。 跨天更名后仍能找到原方案。重复更新保留人工补充和既有审查记录。"
  },
  {
    "updatedAt": "2026-12-21",
    "service": "dev-workflow-skills",
    "module": "Skill 行为与评测",
    "title": "用本地 CI 减少重复审查",
    "date": "2026-12-21",
    "status": "进行中",
    "docPath": "docs/work/2026-12-21-本地CI与质量门禁优化/plan.md",
    "deliveryId": "DLV-7BD4FFABE5",
    "currentGate": "verification",
    "detailId": "d-7bd4ffabe53c5719",
    "detailPath": "data/details/d-7bd4ffabe53c5719.js",
    "summary": "本地 20 项检查通过，已区分局部检查和全量检查。",
    "searchText": "用本地 CI 减少重复审查 dev-workflow-skills Skill 行为与评测 本地 20 项检查通过，已区分局部检查和全量检查。 Completed 个人开发时，常规改动已有可靠测试，就可以直接看结果。碰到跨用户访问、订单状态等风险，再集中复核关键行为。 有个订单样例的三条测试都通过了，其中一条用替身接收新状态，真实提交逻辑根本没被调用。另一个容易误读的地方是，只选一项检查也会收到全部通过的提示。 让检查结果写清实际范围，再用会暴露错误的样例检验测试是否有效。直接开发时按项目要求运行检查，修复后只补受影响的部分，保留项目要求的全量验证。 本仓库的检查结果、评测样例，以及个人开发时如何使用已有的本地验证和审查能力。 不自动修改其他项目，不增设提交钩子。用户指定的审查和项目规定的必检项继续执行。 本地通过，宿主对照待补 给真实订单提交加入错误后，原先的三项测试仍然通过，改成调用真实提交的测试成功抓住了错误。两组预览修复均通过普通和含空值输入。宿主未能完整执行配对任务。 在能执行命令的宿主上复测相同任务，核对必检遗漏和额外审查次数。"
  },
  // ─── 在此行上方追加新记录 ───
];
