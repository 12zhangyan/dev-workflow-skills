# OpenAPI / Apifox 条件发布

只在新增接口，或请求、响应、鉴权、状态码、错误语义发生契约变化时执行。纯内部行为变化和仅调用既有接口不生成规范。

## 产物与边界

- 新规范写入同一需求的 `api/contract.openapi.yaml`，多服务分文件，续改沿用原路径。方案在需求目录外时，使用项目接口目录或 `docs/apifox/<日期>/`。仅授权单文件时省略派生文件和索引。
- 按源 md 和 YAML 路径更新 `docs/apifox/INDEX.md`，不重复登记，保留无关行。索引用相对该文件的 Markdown 行内链接，逐段编码。看板用项目根相对路径。
- 规范只收录主方案本轮已明确的新增或变更接口。按需求核对数量、共用及各自的入参和返回值。未决接口留在主方案待确认。
- 若同时发布看板，才写 `apiSpecPath`、`apiIndexPath` 和非空 `apis[]`。已发布契约经确认撤回时，保留旧文件作为历史，在方案与相关索引标明撤回，并在获授权发布时以 `apiSpecPath: null`、`apiIndexPath: null`、`apis: []` 清除可导入入口。

## 验证

用 [workflow-fs.js](../_shared/scripts/workflow-fs.js) 创建目录、检查冲突并定位校验器。逐份检查规范，再用 [doc-check.js](../_shared/scripts/doc-check.js) 的 `links` 核对索引中的 Markdown 相对链接。命令参数填项目根相对路径，多份规范依次列出。

```text
node <helper> resolve-skill-file yan-dev-doc scripts/validate-openapi.js
node <validator> <apiSpecPath>
node <doc-check> links docs/apifox/INDEX.md <planPath> <apiSpecPath>
```

校验器检查 OpenAPI 3.x 版本号和本地 JSON Pointer，沿本地 `$ref` 展开 Path Item，核对 `paths` 中每个 HTTP 操作的 `operationId` 非空且唯一。未引用组件、回调和 Webhook 不计入操作数。这项检查不覆盖整份规范。

缺少 YAML 解析器时，含 `$ref` 或 `additionalOperations` 的 YAML 返回 `OPENAPI_VALIDATION_UNAVAILABLE`，不得当作通过。可使用已有 `yaml/js-yaml`，或以 JSON 语法写同一 `.openapi.yaml` 并用内置解析器校验，不自动新增依赖。外部 Path Item 引用不会联网解析。校验器报告内容错误时修复后重验，不能降级绕过。仅因沙箱禁止执行工作区外脚本时，可在工作区内做等价静态检查并记录 `OPENAPI_VALIDATION_MODE=light:workspace-inline`。静态校验不能证明需求理解正确、用户已认可方案或 Apifox 实际导入成功。

交付时列出实际 YAML、索引、源 md、校验模式和未确认字段。不自动 add、commit 或 push。
