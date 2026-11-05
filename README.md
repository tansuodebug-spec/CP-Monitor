# LLM 用量监控 · 多厂商订阅告警

监控 GLM / Kiro / DeepSeek / Kimi / MiniMax / OpenCode Go / ZenMux / 火山方舟 / StepFun / SiliconFlow / OpenRouter / Novita 等 LLM 订阅的用量与余额，越线时通过**钉钉群机器人**推送告警。后端定时轮询 + Web 仪表盘，**页面刷新、浏览器关闭、服务重启都不丢数据**（用量快照持久化在本机 `data/`）。

零依赖：只需 Node.js ≥ 22.5（内置 fetch / crypto / node:sqlite），无需 `npm install`。

## 快速开始

```bash
npm start            # 或 node server/index.js
# 自定义端口：node server/index.js 8080   或   PORT=8080 npm start
```

打开 <http://127.0.0.1:5590>（默认监听 `0.0.0.0`，局域网可用本机 IP 访问）。

1. **添加账号**：点「＋ 添加账号」→ 选择订阅类型 → 按提示填写凭据与**该账号自己的告警阈值**，保存即查。
2. **告警设置**：点「🔔 告警设置」→ 填钉钉机器人 Webhook（关键词/加签）→ 「发送测试消息」可拿到真实回执（服务端发送，能读到 errcode）。
3. **读取间隔**：工具栏下拉切换（30 秒 ~ 30 分钟），改完立即生效；「暂停轮询」后沿用上次快照。

## 各厂商接入方式

额度/余额查询口径移植自开源项目 [cc-switch](https://github.com/farion1231/cc-switch) 的 `coding_plan.rs` / `balance.rs`。

| 订阅类型 | 凭据 | 计费模型 | 监控指标 |
|---|---|---|---|
| GLM Coding Plan | API Key（open.bigmodel.cn / api.z.ai）；团队版可加组织/项目 ID（自动走 `?type=2`） | 订阅窗口百分比 | 5 小时窗口、每周窗口 |
| Kiro | Kiro-account-manager 导出的账号 JSON | 累计 Credit 池 | 本月额度；token 过期自动刷新（OIDC）并写回 |
| DeepSeek | API Key（`sk-...`） | 预付充值余额 | 剩余金额（赠送/充值明细） |
| Kimi For Coding | API Key | 订阅额度池 | 5 小时 + 每周窗口（次数额度 + 重置时间） |
| MiniMax Coding Plan | API Key（国内 minimaxi.com / 国际 minimax.io） | 订阅窗口百分比 | 5 小时 + 每周窗口（无周限额套餐自动隐藏周桶） |
| OpenCode Go | API Key | 订阅美元额度 | 5 小时 / 每周 / 每月三窗口百分比 |
| ZenMux | API Key + 用量接口 URL（网关地址各实例不同） | 订阅窗口百分比 | 5 小时 + 7 天窗口（附美元金额明细） |
| 火山方舟 | 火山云 AccessKeyID / SecretAccessKey（OpenAPI 签名） | 订阅额度池 | Agent Plan（5h/周/月，绝对额度）或 Coding Plan（百分比），自动探测 |
| StepFun | API Key | 预付充值余额 | 剩余金额（现金/代金券明细，CNY） |
| SiliconFlow | API Key（国内 CNY / 国际 USD） | 预付充值余额 | 剩余金额（充值/赠送明细） |
| OpenRouter | API Key（`sk-or-v1-...`） | 预付 Credits | 已用 / 总额 / 剩余（USD，可算百分比） |
| ChatGPT Codex | Codex CLI 的 `~/.codex/auth.json` 整段粘贴（OAuth token，自动刷新） | 订阅窗口百分比 | 5 小时 / 每周窗口已用 % + 重置时间 |
| Novita AI | API Key | 预付充值余额 | 剩余金额（USD，原始单位 0.0001 USD 已换算） |

**暂未支持**（已逐一调研确认）：

- **Qwen**：无任何用量/余额查询接口。
- **Xiaomi MiMo**：控制台有套餐额度接口（`platform.xiaomimimo.com/api/v1/tokenPlan/list` 等，从其前端代码逆向确认），但只认**小米账号登录会话**（account.xiaomi.com OAuth），API Key 仅能调推理接口，无法查额度；如需支持只能走手动粘贴会话 Cookie 的方案（有效期未知）。官方 API 文档无 balance/quota 端点。
- **ChatGPT Codex**：已支持（见上表）——凭据来自 Codex CLI 的 auth.json（OAuth token），端点为 chatgpt.com/backend-api/wham/usage，refreshToken 轮换自动写回。

## 架构

```
server/
├── index.js            HTTP 服务 + REST API + 静态托管 + 调度装配
├── scheduler.js        自重排定时器（周期前端可配，最小 15s，防重入）
├── db.js               SQLite 连接（node:sqlite 内置模块）+ 建表 + 旧版 JSON 一次性迁移
├── history.js          用量历史时间序列（history_points 表，30 天保留、写入即裁剪、查询降采样）
├── store.js            SQLite 持久化封装（accounts / settings / usage / alerts / tests）
├── alerts.js           告警引擎：越线判定 / 去重(armed) / 模板渲染 / 日志
├── dingtalk.js         钉钉 Webhook（关键词/加签，服务端可读 errcode 回执）
└── providers/          ← 供应商适配器（新增厂商只动这里）
    ├── index.js        注册表 + Meter 计费抽象说明 + 共享工具
    ├── glm.js  kiro.js  deepseek.js          （首批三厂商）
    ├── kimi.js  minimax.js  opencode.js      （订阅窗口类）
    ├── zenmux.js  volcengine.js              （网关 / AK·SK 签名类）
    └── stepfun.js  siliconflow.js  openrouter.js  novita.js  （余额类）
web/                    无框架单页（index.html / app.js / style.css），5s 轮询 /api/state
data/                   运行时生成：monitor.db（SQLite，WAL 模式）；json-backup/ 为旧版 JSON 迁移留档
```

### 计费抽象：Provider × Meter

任何厂商的用量都归一成若干 **Meter（计费指标）**，计费差异由 `unit` 表达，阈值语义、卡片形态、告警判定全部由 unit 自动决定，**同种计费逻辑零重复实现**：

| unit | 语义 | 卡片形态 | 告警判定 |
|---|---|---|---|
| `percent` | 订阅窗口百分比（GLM 5h/每周） | 大百分比 + 进度条 | 已用 ≥ 阈值% |
| `credit` | 额度池（Kiro 月度 Credit） | 百分比 + 进度条 + 绝对额度行 | 已用 ≥ 阈值% |
| `currency` | 预付余额（DeepSeek 充值金额） | 剩余金额 + 可用状态（无进度条） | 剩余金额 ≤ 阈值元 |

**阈值挂在每个账号上**（`account.thresholds`，按指标键）：每个账号计费方式和额度不同，添加/编辑账号时单独设置，未设置时用供应商默认值。

### 新增厂商（mimo / minimax / …）

1. 新建 `server/providers/xxx.js`：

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
  async fetch(account, ctx) {               // 返回 { ok, meters: [...], meta? } 或 { ok:false, error }
    // ...请求厂商接口，把用量映射成 Meter：
    // percent: { key, name, unit:"percent", usedPct, resetAt }
    // credit:  { key, name, unit:"credit",  usedPct, used, total, remaining, resetAt }
    // currency:{ key, name, unit:"currency", remaining, currency:"CNY", available? , note? }
  },
};
```

2. 在 `server/providers/index.js` 的 `REGISTRY` 数组里注册。
3. 完成。订阅类型下拉、动态表单、卡片、账号级阈值、告警、模板占位符全部自动适配。

若凭据复杂（如 Kiro），可额外实现 `parseImport(text)`：把用户粘贴的导出 JSON 解析成 `{ label, credentials }`。

## 定时模型调用测试

每个账号可单独开启「定时模型调用测试」，到点由**后端**直接调用该账号的 chat 接口，验证模型能否正常工作（页面关着照常执行，结果存在 SQLite `tests` 表）：

- **开关 / 时间 / 周期**：按账号独立设置；重复周期支持工作日快捷键及周一~周日自选。
- **提示词**：完全自定义；请求只含这条用户消息，**不附加任何系统提示词**。
- **调用地址 / 模型 / 密钥覆盖**：默认走官方接口与订阅默认模型；走中转网关时可手工覆盖调用地址（支持填网关根地址、`/v1` 或完整接口路径）、模型名，网关发独立 Key 时可覆盖密钥（留空沿用账号 Key）。
- **结果**：卡片上显示计划与最近一次结果（✓ 延迟 + 回复摘要 / ✕ 错误原因），保留最近 20 条历史；卡片 ▶ 按钮可随时手动立即测试。

协议支持：OpenAI 兼容（GLM、DeepSeek、OpenCode Go、ZenMux、StepFun、SiliconFlow、OpenRouter、Novita）与 Anthropic 兼容（Kimi For Coding、MiniMax Coding Plan）。**不支持**：Kiro（CodeWhisperer 私有事件流协议）、火山方舟（推理需 Ark API Key，账号凭据是 OpenAPI AK/SK）。

## 用量历史仪表盘

每次轮询成功后，后端把各指标的「剩余量」记为时间序列（SQLite 表 `history_points`，保留 **30 天**，写入即裁剪，即时落盘）：

- percent 指标存剩余百分比（100 − 已用%）；credit / currency 指标存剩余绝对值。
- 卡片 **📊 按钮**打开该账号的历史仪表盘（弹窗），支持 24 小时 / 3 天 / 7 天 / 30 天四个区间切换，悬停查看各系列数值。
- **视图规则**：
  - 小时视图（≤3 天）：窗口类指标全部展示（5 小时 + 每周…的剩余%锯齿/曲线）；
  - 天视图（7 / 30 天）：窗口类只展示最长周期（每周，有月窗口则展示月）的剩余曲线，避免 5 小时锯齿淹没细节；
  - 余额（currency）与额度池（credit）：任何区间直接展示剩余曲线。
- 删除账号时其历史一并清理。图表为零依赖 SVG 渲染（曲线 + 图例 + 网格 + 悬停参考线/数值浮层）。

## 墨水屏推送（开放平台）

支持把全部账号的用量摘要推送到墨水屏开放平台（mozhioffice）设备，设置面板「墨水屏推送」区配置：

- **凭据**：环境（test / prod）+ 租户 ID（APPID）/ Client ID / Client Secret，保存在本机数据库（`settings` 表）。
- **设备**：填好认证后点「获取设备列表」在线拉取租户下设备（含型号与在线状态）下拉选择。
- **推送频率**：与「读取间隔」复用——每次轮询完成即推送，设备刷新周期自动取整分钟对齐（1–120 分钟）。
- **触发**：轮询后自动推送（全量替换式）；面板「立即推送测试」可手动推一次。
- **推送内容两种模式**：
  - **默认布局**（模板留空）：每账号一个区块——左侧账号名（24/16 号），右侧两行「5小时余量 + 进度条」「周余量 + 进度条」（进度条右对齐到余量下方；RECT 描边做底、实心做填充，填充宽 = 已用% 1:1，越线显示红色）；余额/额度池账号为单行（名称 + 右对齐金额）。字号固定 32/24/16/12（设备阶梯 12/16/24/32/40/48）。4.2 寸最多 3 账号，超出在时间右侧红字 `+N`。
  - **自定义模板**：粘贴 components JSON，任意字符串字段可用变量占位；**整串恰为一个占位符时保留原始类型**（如 `"width": "{1.5小时条}"` 替换为数字）：

    | 变量 | 说明 | 示例 |
    |---|---|---|
    | `{套餐名}` | 账号名称 | Max账号 |
    | `{供应商}` | 供应商名 | GLM Coding Plan |
    | `{5小时余量}` | 5 小时窗口剩余 | 85% |
    | `{周余量}` / `{月余量}` | 每周 / 每月窗口剩余 | 47% |
    | `{5小时重置日期}` | 5 小时窗口重置时间 | 10/14 21:49 |
    | `{周重置时间}` | 每周窗口重置时间 | 10/19 08:07 |
    | `{账号余额}` | 余额数字（无单位） | 551.74 |
    | `{额度剩余}` / `{额度总额}` | 额度池剩余 / 总额 | 105.4 / 200 |
    | `{5小时条}` / `{周条}` / `{月条}` | 进度条填充像素宽（内宽 100px，已用% 1:1），用于 RECT 的 width | 67 |
    | `{更新时间}` | 推送时刻 | 10/14 15:00 |

    多套餐用**序号前缀**取指定账号：`{1.套餐名}`、`{2.周余量}`…（序号 = 账号卡片左上角的 `#编号`）；不带序号 = 第一个有此数据的账号；变量无数据时替换为空串，**替换后 data 为空或几何字段非数字的组件自动剔除**（避免平台 90010 校验失败）。字号仅支持 12/16/24/32/40/48。

- **接口实现**：token（client_credentials，缓存至数据库 kv 表）+ 业务请求 HMAC-SHA256 签名（ts/nonce/METHOD/PATH/bodyHash，见开放平台文档 §3.3）；token 失效自动重取重试。

## API 一览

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

## 告警行为

- 同一账号同一指标**越线只推一次**，回落到阈值另一侧后重新武装（防止每轮轮询刷屏）。
- 阈值/开关变更后立即对已有快照重判，无需等下一轮询。
- 每条推送（含失败原因）记录在页面底部「告警记录」，保留最近 50 条。
- 消息标题/正文模板支持占位符：通用 `{供应商}{账号}{窗口}{已用}{剩余}{阈值}{重置}{时间}`；额度池 `{额度已用}{额度总额}{额度剩余}`；余额 `{剩余金额}{币种}{可用状态}{明细}`。

## 安全提示

- API Key / Kiro 凭据 / 钉钉加签密钥**明文**保存在本机 `data/monitor.db`（SQLite），请勿外传该目录；`data/` 已在 `.gitignore` 中。
- 服务默认监听 `0.0.0.0` 便于局域网访问，如只在本机用可 `HOST=127.0.0.1 npm start`。

## 致谢

本项目的多个供应商适配器（GLM Coding Plan、ChatGPT Codex、OpenCode Go、Novita 等）的用量解析口径移植自开源项目 [cc-switch](https://github.com/farion1231/cc-switch)（Claude Code / Codex / Gemini CLI 供应商配置切换工具）。感谢 cc-switch 的开源实现——各厂商未文档化的接口形态与计费口径整理工作大半由它趟平，本项目得以站在它的肩膀上。
