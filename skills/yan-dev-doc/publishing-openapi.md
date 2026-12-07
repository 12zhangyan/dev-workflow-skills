# OpenAPI / Apifox 条件发布

只在新增接口，或请求、响应、鉴权、状态码、错误语义发生契约变化时执行。纯内部行为变化和仅调用既有接口不生成规范。

## 产物与边界

- 新方案写入同一需求的 `api/contract.openapi.yaml`，多服务用不同文件名。已有规范续改沿用其路径。方案按项目约定保存在需求目录之外时，沿用项目接口目录或 `docs/apifox/<日期>/`。以源 md 与 YAML 路径幂等更新 `docs/apifox/INDEX.md`，保留无关行，链接按索引目录生成相对地址并逐段编码。根目录路径用于看板，索引链接使用相对路径。仅授权单文件时省略派生文件和索引。
- 规范只包含主方案本轮已收敛的新增或契约变化接口；核对数量、共同/各自入参和返回值与需求一致。尚未裁决的接口不写成可导入契约，主方案保留待确认项。
- 若同时发布看板，才写 `apiSpecPath`、`apiIndexPath` 和非空 `apis[]`。已发布契约经确认撤回时，保留旧文件作为历史，在方案与相关索引标明撤回，并在获授权发布时以 `apiSpecPath: null`、`apiIndexPath: null`、`apis: []` 清除可导入入口。

## 验证

用 [workflow-fs.js](../_shared/scripts/workflow-fs.js) 创建目录、检查冲突并定位本 Skill 的 `scripts/validate-openapi.js`：

```text
node <helper> resolve-skill-file yan-dev-doc scripts/validate-openapi.js
node <validator> <apiSpecPath>
node <helper> contains docs/apifox/INDEX.md <encodedRelativeApiLink>
node <helper> contains docs/apifox/INDEX.md <encodedRelativePlanLink>
```

校验至少覆盖 OpenAPI 3.x、HTTP operation、`operationId` 非空/唯一和本地 `$ref`。含 `$ref` 的 YAML 在没有可用解析器时返回 `OPENAPI_VALIDATION_UNAVAILABLE`，不得当作通过；可使用已有 `yaml/js-yaml`，或以 JSON 语法写同一 `.openapi.yaml` 并用内置解析器校验，不自动新增依赖。校验器能启动但报告内容错误时必须修复，不能降级绕过。若仅因沙箱禁止执行工作区外脚本，可在工作区内做等价静态检查并记录 `OPENAPI_VALIDATION_MODE=light:workspace-inline`。任何静态校验都不能证明需求理解正确、用户已认可方案或 Apifox 实际导入成功。

完成时报告实际 YAML、索引、源 md、校验模式和未确认字段；不自动 add、commit、push，也不声称已经完成真实导入。
