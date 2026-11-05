## 变更说明

<!-- 简述本次改动做了什么、为什么 -->

## 变更类型

- [ ] 新厂商适配器（`server/providers/`）
- [ ] Bug 修复
- [ ] 新功能
- [ ] 文档
- [ ] 重构 / 其他

## 自查清单

- [ ] 保持零依赖：未引入任何 npm 运行时依赖
- [ ] `node --check` 语法自检通过（改动到的 .js 文件），`npm test` 通过
- [ ] 未提交 `data/` 目录或任何真实凭据（API Key、monitor.db 等）
- [ ] 涉及新厂商时：已在 `server/providers/index.js` 的 `REGISTRY` 注册，加了 mock fetch 测试，README 厂商表格已更新
- [ ] 涉及 UI 时：已在浏览器实际验证过页面

## 相关 Issue

<!-- 关联的 Issue 编号，如 Closes #12 -->
