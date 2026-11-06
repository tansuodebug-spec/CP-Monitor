# 贡献指南

感谢关注本项目！欢迎通过 Issue 反馈问题、通过 Pull Request 提交改进。

## 开发环境

- Node.js ≥ 22.13（推荐 24 LTS；项目使用内置 `node:sqlite`，版本对照见 README「Node 版本要求」）
- 零依赖：**不需要 `npm install`**，只用 Node 内置模块

```bash
npm start          # 启动服务，默认 http://127.0.0.1:5590
npm test           # 单元测试（node:test，mock fetch，不发真实请求）
```

## 提交前自测

按改动类型选做，但**至少**跑前两项：

| 检查 | 命令 | 说明 |
|---|---|---|
| 语法 | `node --check server/index.js`（或改动到的每个 .js） | CI 会对全部 `.js` 跑一遍 |
| 单测 | `npm test` | 覆盖 provider 解析与注册表契约 |
| 手动冒烟 | `npm start` → 打开页面 → 添加一个账号 | 确认卡片能出数据、控制台无异常 |
| 新增厂商 | 在 `test/providers.test.js` 加一个 mock fetch 用例 | 见下方「为新厂商写测试」 |

## 提交 Issue

- **Bug**：使用 [Bug 报告](./ISSUE_TEMPLATE/bug_report.yml) 模板，附 Node 版本、操作系统、复现步骤与控制台输出（**请脱敏**）。
- **新厂商支持**：使用 [适配新厂商](./ISSUE_TEMPLATE/provider_request.yml) 模板，说明计费方式、凭据形态与已知的额度查询接口。
- **某家突然查不出数据**：使用 [厂商接口失效](./ISSUE_TEMPLATE/api_broken.yml) 模板，附错误文本与开始时间。
- **其他功能建议**：使用 [功能请求](./ISSUE_TEMPLATE/feature_request.yml) 模板。

安全问题请**不要**开公开 Issue，按 [SECURITY.md](./SECURITY.md) 私密上报。

## 提交 Pull Request

1. 从 `main` 拉出功能分支。
2. 保持零依赖原则：**不引入任何 npm 运行时依赖**，只用 Node 内置模块（测试用 `node:test`，也不依赖第三方）。
3. 新增厂商适配器只需在 `server/providers/` 新建文件并在 `index.js` 的 `REGISTRY` 注册，规范见下方。
4. 跑完「提交前自测」再提交，并在 PR 模板里勾选自查项。
5. Commit message 一行摘要即可（建议 Conventional Commits 风格，如 `fix: ...` / `feat: ...` / `docs: ...`）。

## 新增厂商适配器

### 三步接入

1. 新建 `server/providers/xxx.js`，默认导出一个适配器对象（骨架见下）。
2. 在 `server/providers/index.js` 的 `REGISTRY` 数组里注册。
3. 完成：订阅类型下拉、动态表单、卡片、账号级阈值、告警、模板占位符全部自动适配。

### 骨架

```js
export default {
  id: "mimo",
  name: "MiMo",
  tagline: "一句话描述计费方式",

  form: [                                   // 添加账号时的动态表单
    { key: "apiKey", label: "API Key", type: "password", required: true, placeholder: "..." },
    // type 还支持 select(options/default) 与 textarea(粘贴 JSON)
  ],

  meters: [                                 // 该厂商的计费指标（unit 决定一切）
    { key: "quota", name: "本月额度", unit: "percent", thresholdDefault: 90 },
  ],

  // 可选：定时模型调用测试支持（format: "openai" | "anthropic"）
  chat: { format: "openai", defaultModel: "xxx", baseUrl: "https://api.example.com/v1" },

  async fetch(account) {                    // 返回 { ok, meters: [...], meta? } 或 { ok:false, error }
    const key = String(account.credentials.apiKey || "").trim();
    if (!key) return { ok: false, error: "缺少 API Key" };
    // ...请求厂商接口，把用量映射成 Meter
  },
};
```

### Meter 字段

三个 unit 分别该填哪些字段、前端会渲染成什么形态、告警按什么判定：

| unit | 必填字段 | 含义 | 卡片形态 | 告警判定 |
|---|---|---|---|---|
| `percent` | `usedPct`、`resetAt?` | 订阅窗口已用百分比（5 小时 / 每周 / 每月） | 大百分比 + 进度条 | 已用 ≥ 阈值% |
| `credit` | `usedPct`、`used`、`total`、`remaining`、`resetAt?` | 额度池：既有总额也有百分比 | 百分比 + 进度条 + 绝对额度行 | 已用 ≥ 阈值% |
| `currency` | `remaining`、`currency`、`available?`、`note?` | 预付余额：只看剩余金额，无百分比 | 剩余金额 + 可用状态（无进度条） | 剩余金额 ≤ 阈值元 |

阈值语义由 unit 决定，告警与卡片渲染在 `alerts.js` / `web/app.js` 统一实现，**适配器里不要重复写判定逻辑**。

### 默认阈值与账号级覆盖

`meters[].thresholdDefault` 只是兜底值。实际生效的阈值挂在**每个账号**上（`account.thresholds`，按 meter 的 `key` 存），因为同一家厂商的个人版 / 团队版套餐额度不同，用户添加账号时可以逐个指标改。适配器只需要给一个合理的 `thresholdDefault`，不用关心覆盖逻辑。

### 错误处理约定

- 网络异常、非 JSON、字段缺失都要 `return { ok: false, error: "可读中文原因" }`，**不要 throw**（`server/index.js` 会兜底，但错误信息会变成「适配器异常」）。
- 401/403 请带上 `status` 字段并给出「API Key 无效或已过期」之类的提示。
- 凭据轮换（如 OAuth refresh token）用 `ctx.persistAccounts()` 写回，参考 `kiro.js` / `codex.js`。
- 凭据复杂时实现 `parseImport(text)`，把用户粘贴的导出 JSON 解析成 `{ label, credentials }`。

### meta 与错误文本（会对外下发）

`fetch()` 的返回值会进 `/api/state` 并落库，所以 `server/redact.js` 在写入快照前做了两道收口：

- **`meta` 走白名单**：只保留 `level` / `warning` / `available` 三个键（字符串截 200 字符），其他字段一律丢弃。想把套餐名、提示文案给前端看，就只用这三个键；确需新键时先改 `META_ALLOWED`，并确认它不含凭据、请求头或完整响应。
- **`error` 会擦密钥**：本账号 `credentials` 中字段名含 key / token / secret 的值、`test.keyOverride`，以及 `Bearer …`、`sk-…`、`"api_key":"…"` 这类形状会被替换成 `***`，其余文本保留。

所以把上游错误体截断后放进 `error` 是安全的（便于用户诊断），但**不要**主动拼接请求头、`Authorization` 或完整响应。

### 为新厂商写测试

在 `test/providers.test.js` 里照抄一个 mock fetch 用例，不需要真实 Key：

```js
test("xxx：把响应映射成 percent 指标", async () => {
  const calls = mockFetch({
    data: { used: 42, limit: 100, reset_at: "2026-01-01T00:00:00Z" },
  });

  const res = await xxx.fetch({ credentials: { apiKey: "test-key" } });

  assert.equal(res.ok, true);
  assert.equal(res.meters[0].unit, "percent");
  assert.equal(res.meters[0].usedPct, 42);
  assert.equal(calls[0].url, "https://api.example.com/usage");
});
```

跑 `npm test` 通过即可。

### 提交前 checklist

- [ ] 适配器文件放在 `server/providers/`，id 用小写短横线（如 `openrouter`），不与现有 id 重复
- [ ] 已在 `server/providers/index.js` 的 `REGISTRY` 注册
- [ ] `form` 里每个凭据字段都有 `label`，密钥类字段 `type: "password"`
- [ ] `meters` 的 key 稳定（改动会让历史阈值与曲线对不上），unit 取值合法
- [ ] 每家厂商至少一个 mock fetch 用例，覆盖成功路径与一个失败路径
- [ ] `meta` 只使用白名单键（`level` / `warning` / `available`），没有把请求头、凭据或整段响应塞进去
- [ ] `node --check` 与 `npm test` 均通过
- [ ] README「支持的厂商」表格补一行；若该厂商不支持模型调用测试，在「定时模型调用测试」小节注明原因
- [ ] 未提交任何真实凭据、`data/` 或 `monitor.db`
- [ ] 实际启动服务，添加该厂商账号验证卡片渲染（可用测试 Key 观察错误分支）

## 代码风格

- 既有代码为无框架、无构建步骤的纯 ESM JavaScript，请保持一致。
- 注释使用中文或英文均可，与所在文件现状保持一致。
- 不要提交 `data/` 目录（含用户凭据的 SQLite 文件）。

## 行为准则

请保持友善、专业的交流氛围。
