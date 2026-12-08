## 变更摘要 / Summary

<!-- 说明本 PR 解决的问题、核心设计取舍与涉及模块 -->

- ...

## 变更类型 / Type of Change

- [ ] Bug fix（缺陷修复）
- [ ] Feature（新功能）
- [ ] Polish / Docs / CI（视觉打磨、文档或流水线）
- [ ] Refactor / Perf（重构或性能优化）

## 本地验证清单 / Verification Checklist

- [ ] `CGO_ENABLED=0` 下完成 Go 构建、静态检查与测试（不启用 `-race`）
- [ ] 前端通过 `cd web && bun run typecheck && bun test && bun run build:web`
- [ ] 通过仓库统一门禁 `./tools/gate/run.sh`（Go 4/4 + FE + 4/4 CDP 审计 + 8/8 契约）
- [ ] 已核验改动中无个人绝对路径、私钥/Token 或真实账本文件（`yunshu.db`）
- [ ] 如涉及金额逻辑：严格使用 `int64` 整数最小货币单位（`minor`），零浮点运算
- [ ] 如涉及 UI 组件：零硬编码十六进制色值，浅色与深色模式均已核验
