# 更新日志

本项目的重要变更记录在此，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### 安全

- 接口不再回传密钥明文：`/api/state` 与 `PUT /api/settings` 的响应中，钉钉 `token` / 加签 `secret` / 墨水屏 `clientSecret` / 模型测试 `keyOverride` 只保留 `hasToken` / `hasSecret` / `hasClientSecret` / `hasKeyOverride` 标记，写入口改为「留空 = 保持原值」。
- 新增 `server/redact.js`：用量快照的 `meta` 改为白名单（`level` / `warning` / `available`），`error` 中的上游原文在落库与下发前擦除疑似密钥（本账号凭据、`Bearer …`、`sk-…` 等），并补充对应单测。

## [1.0.0] - 2026-11-05

首个公开版本。

### 新增

- 13 家 LLM 订阅的用量 / 余额监控：GLM Coding Plan、Kiro、DeepSeek、Kimi For Coding、MiniMax Coding Plan、OpenCode Go、ZenMux、火山方舟、StepFun、SiliconFlow、OpenRouter、ChatGPT Codex、Novita AI
- Provider × Meter 计费抽象（`percent` / `credit` / `currency`），新厂商只需一个适配器文件
- 每个账号独立阈值 + 钉钉告警（关键词 / 加签），越线只推一次、回落后重新武装，模板支持占位符
- 用量历史曲线（24 小时 / 3 天 / 7 天 / 30 天，零依赖 SVG）
- 定时模型调用测试（工作日 / 自选周几，支持中转网关覆盖地址、模型与 Key）
- 墨水屏推送（moZHIOffice 开放平台，默认布局 + 自定义组件模板）
- SQLite 单文件存储（`data/monitor.db`），旧版 JSON 数据自动迁移
- 三平台启动方式：`npm start` / `start.bat` / `start.sh`，以及 Dockerfile 与 docker-compose
- 单元测试（`npm test`，mock fetch）与 GitHub Actions CI
