# 安全政策

## 支持的版本

| 版本 | 支持情况 |
|---|---|
| 最新 main 分支 | ✅ 支持 |
| 历史版本 / tag | ❌ 不支持，请升级到最新版 |

## 如何报告安全问题

**请勿通过公开 Issue 报告安全问题。**

请使用 GitHub 的 [私密漏洞报告](https://docs.github.com/zh/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability) 功能（仓库页 → Security → Report a vulnerability），或通过仓库所有者主页公开的联系方式私下联系。

报告时请尽量包含：

- 问题描述与影响范围
- 复现步骤（含所用 Node 版本与操作系统）
- 概念验证代码或截图（如有）

我们会在收到报告后尽快响应，确认问题后修复并发布，再公开披露细节。

## 已知安全模型

为便于评估，以下是本项目**设计上的安全边界**（非漏洞，但报告前请知悉）：

- 服务默认监听 `0.0.0.0` 且**无鉴权**，设计目标是本机或可信局域网内使用；请勿将其直接暴露到公网。可用 `HOST=127.0.0.1 npm start` 限制为本机访问。
- 所有凭据（API Key / AK·SK / 钉钉加签密钥等）**明文**保存在本机 `data/monitor.db`（SQLite），该目录请勿外传，`data/` 已在 `.gitignore` 中。
- HTTP 响应不回传上述密钥；用量快照的 `meta` 走白名单，`error` 里的上游原文会擦除疑似密钥（`server/redact.js`）。该擦除是**尽力而为**：依据字段名与常见密钥形状，不保证能识别所有自定义格式，因此不要指望它替代网络隔离。
