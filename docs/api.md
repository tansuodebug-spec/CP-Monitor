# HTTP API 一览

服务默认监听 `http://127.0.0.1:5590`，所有接口返回 JSON，无鉴权（仅面向本机 / 可信局域网使用）。

密钥类字段**只写不读**：`settings.notify.token`、`settings.notify.secret`、`settings.epd.clientSecret`、`account.test.keyOverride` 不会出现在任何响应里，只返回 `hasToken` / `hasSecret` / `hasClientSecret` / `hasKeyOverride` 布尔标记。写入口一律「留空 = 保持原值」，因此无法通过接口清空已保存的密钥（直接在设置里改成禁用即可）。

用量快照（`accounts[].usage`）也做了两道收口，见 `server/redact.js`：

- `usage.meta` 只保留白名单键 `level` / `warning` / `available`（字符串截 200 字符），适配器返回的其他字段一律丢弃，不会跟着下发或落库；
- `usage.error` 里的上游原文会擦掉疑似密钥：本账号已知凭据（`apiKey` / `accessToken` / `refreshToken` / `clientSecret` / `secretAccessKey`，以及 `test.keyOverride`）替换为 `***`，并兜底擦除 `Bearer …`、`sk-` / `pk-` / `rk-` 开头的串与 `"api_key":"…"` 这类键值对。错误结构、HTTP 状态码与其余文本保持不变，便于诊断。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/providers` | 供应商元数据（表单定义 + 指标定义） |
| GET | `/api/state` | 全量状态：设置 / 调度器 / 账号(含用量快照) / 告警记录 |
| POST | `/api/accounts` | 添加账号（`{providerId,label,fields,thresholds}`，建立即查） |
| PUT | `/api/accounts/:id` | 编辑（密钥留空 = 不修改；可改阈值） |
| DELETE | `/api/accounts/:id` | 删除账号及其快照 |
| POST | `/api/accounts/:id/refresh` | 立即刷新单账号 |
| POST | `/api/accounts/:id/test-now` | 立即执行一次模型调用测试 |
| GET | `/api/accounts/:id/history?range=24h\|3d\|7d\|30d` | 用量历史时间序列（自动降采样） |
| POST | `/api/epd/push` | 立即推送墨水屏（body.epd 可选，传入则先落盘配置） |
| POST | `/api/epd/devices` | 拉取租户下墨水屏设备列表（body.epd 可选） |
| POST | `/api/refresh-all` | 全部刷新 |
| PUT | `/api/settings` | 轮询周期 / 暂停 / 钉钉配置（变更后立即重判告警） |
| POST | `/api/notify/test` | 发送测试告警（返回真实 errcode） |
| DELETE | `/api/alerts` | 清空告警记录 |

墨水屏字段与推送内容说明见 [墨水屏推送](./ink-screen.md)。
