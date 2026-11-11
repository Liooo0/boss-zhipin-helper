# Changelog

## [Unreleased]

### Added

- README 界面截图（弹窗 / 设置页，干净环境实测截取）

## [1.0.2] - 2026-11-12

### Added

- **平台选择器适配层**: `dom-selectors.js` 新增 `resolvePlatform()` / `getSelectors()`
  - 按 URL 自动解析平台(boss / zhaopin),业务代码无需手动分支
  - zhaopin 命名空间缺失的 section(详情面板/通用)自动回退到顶层定义
  - 新增平台只需在 `SELECTORS` 下加命名空间
- 测试: `tests/dom-selectors.test.js`(node:test,7 用例,零新依赖)
  - 平台解析/命名空间选择/缺失段回退/选择器结构完整性
- GitHub Actions CI(node --test)
- `npm test` 脚本

### Changed

- `ai-reply-assistant.js`: 3 处裸 `document.querySelector` fallback 归并到 `SELECTORS`(去掉冗余回退,集中维护)