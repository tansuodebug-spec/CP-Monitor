<div align="center">

# CP-Monitor

**十多家 LLM 订阅的额度，收进一个本地面板；快用超了，钉钉先叫你一声。**

<p align="center">
  <a href="#screenshots">界面截图</a> •
  <a href="#why">为什么用它</a> •
  <a href="#quick-start">快速开始</a> •
  <a href="#features">功能一览</a> •
  <a href="#providers">支持的厂商</a> •
  <a href="#install">安装与启动</a> •
  <a href="#architecture">架构</a> •
  <a href="#docs">文档</a>
</p>

<p align="center">
  <a href="https://github.com/supermanchuria/CP-Monitor/actions/workflows/ci.yml"><img src="https://github.com/supermanchuria/CP-Monitor/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="#install"><img src="https://img.shields.io/badge/node-%E2%89%A5%2022.13-brightgreen" alt="Node ≥ 22.13"></a>
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="dependencies: 0">
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey" alt="platform">
  <img src="https://img.shields.io/badge/telemetry-none-success" alt="telemetry: none">
</p>

</div>

---

## 📝 项目说明

GLM、Kimi、MiniMax、Codex……这些 Coding 订阅大多按 **5 小时 / 周 / 月**窗口计费，超额会被降速甚至停用，但用量分散在十几个控制台里，每个都得单独登录才看得到。本项目在本机定时轮询各家的用量接口，把窗口余量、余额、重置时间汇总成一屏，越线时推送到钉钉群；数据落在本机 SQLite，刷新页面、关浏览器、重启服务都不丢。

---

<a id="screenshots"></a>

## 📷 界面截图

以下截图中的账号名、余额与用量均为**模拟数据**，仅用于展示界面形态；点击图片可查看原图。

| 仪表盘（多账号一屏） | 添加账号（凭据 + 账号级阈值） |
| --- | --- |
| [![仪表盘：多账号用量卡片、进度条与告警状态](docs/screenshot.png)](docs/screenshot.png) | [![添加账号：选择订阅类型、填写凭据与阈值](docs/screenshot-add-account.png)](docs/screenshot-add-account.png) |
| **用量历史（24 小时 / 3 天 / 7 天 / 30 天）** | **墨水屏推送（可选功能）** |
| [![用量历史：剩余量时间曲线与图例](docs/screenshot-history.png)](docs/screenshot-history.png) | [![墨水屏：账号余量摘要与进度条](docs/screenshot-ink-screen.jpg)](docs/screenshot-ink-screen.jpg) |

---

<a id="why"></a>

## 💡 为什么用它

- **一屏看全部**：13 家订阅的 5 小时 / 周 / 月窗口余量与重置时间并排展示，不用挨个登录控制台。
- **越线前提醒**：阈值挂在每个账号上（各家套餐额度不同），同一指标越线只推一次，余量回落后重新武装，不刷屏。
- **关掉页面也在跑**：轮询在后端，网页只是看板；用量快照、30 天历史、告警记录都落本机 SQLite。
- **顺手验活**：给账号排定时模型调用测试，真发一次 chat 请求，确认订阅没被降级、网关没掉。
- **零依赖、无遥测**：不装 npm 包、不连第三方服务器，凭据只存在本机 `data/monitor.db`。

---

<a id="quick-start"></a>

## 🚀 快速开始

需要 Node ≥ 22.13（其余版本见 [安装与启动](#install)）。

```bash
git clone https://github.com/supermanchuria/CP-Monitor.git
cd CP-Monitor
npm start        # 启动后打开 http://127.0.0.1:5590
```

打开页面后：

- **首次启动看到的是空看板**（「暂无账号」），这是正常现象。
- 点「＋ 添加账号」→ 选订阅类型 → 填凭据与**该账号自己的告警阈值**，保存后会立即查询一次，卡片随即出现数据。
- 想先收告警：点「🔔 告警设置」→ 填钉钉机器人 Webhook →「发送测试消息」能拿到真实回执。

没装 Node、版本不够、想换端口、机器上没有 git，或想用一键脚本 / Docker？看 [安装与启动](#install)。

> [!WARNING]
> 服务默认监听 `0.0.0.0`，只在本机用请以 `HOST=127.0.0.1 npm start` 启动；凭据保存在本机 `data/` 目录，完整说明见 [安全提示](#security)。

---

<a id="features"></a>

## ✨ 功能一览

- 每账号独立阈值 + 钉钉告警（关键词 / 加签 / 两者），标题与正文模板支持占位符
- 用量历史曲线：24 小时 / 3 天 / 7 天 / 30 天，零依赖 SVG 渲染
- 定时模型调用测试：工作日或自选周几，可为中转网关覆盖接口地址、模型名与 Key
- 墨水屏推送（可选功能，[文档](docs/ink-screen.md)）
- 单文件 SQLite 存储，旧版 JSON 数据自动迁移

---

<a id="providers"></a>

## 🔌 支持的厂商

| 订阅类型            | 凭据                                                                                 | 计费模型       | 监控指标                                                           |
| ------------------- | ------------------------------------------------------------------------------------ | -------------- | ------------------------------------------------------------------ |
| GLM Coding Plan     | API Key（open.bigmodel.cn / api.z.ai）；团队版可加组织/项目 ID（自动走 `?type=2`） | 订阅窗口百分比 | 5 小时窗口、每周窗口                                               |
| Kiro                | Kiro-account-manager 导出的账号 JSON                                                 | 累计 Credit 池 | 本月额度；token 过期自动刷新（OIDC）并写回                         |
| DeepSeek            | API Key（`sk-...`）                                                                | 预付充值余额   | 剩余金额（赠送/充值明细）                                          |
| Kimi For Coding     | API Key                                                                              | 订阅额度池     | 5 小时 + 每周窗口（次数额度 + 重置时间）                           |
| MiniMax Coding Plan | API Key（国内 minimaxi.com / 国际 minimax.io）                                       | 订阅窗口百分比 | 5 小时 + 每周窗口（无周限额套餐自动隐藏周桶）                      |
| OpenCode Go         | API Key                                                                              | 订阅美元额度   | 5 小时 / 每周 / 每月三窗口百分比                                   |
| ZenMux              | API Key + 用量接口 URL（网关地址各实例不同）                                         | 订阅窗口百分比 | 5 小时 + 7 天窗口（附美元金额明细）                                |
| 火山方舟            | 火山云 AccessKeyID / SecretAccessKey（OpenAPI 签名）                                 | 订阅额度池     | Agent Plan（5h/周/月，绝对额度）或 Coding Plan（百分比），自动探测 |
| StepFun             | API Key                                                                              | 预付充值余额   | 剩余金额（现金/代金券明细，CNY）                                   |
| SiliconFlow         | API Key（国内 CNY / 国际 USD）                                                       | 预付充值余额   | 剩余金额（充值/赠送明细）                                          |
| OpenRouter          | API Key（`sk-or-v1-...`）                                                          | 预付 Credits   | 已用 / 总额 / 剩余（USD，可算百分比）                              |
| ChatGPT Codex       | Codex CLI 的 `~/.codex/auth.json` 整段粘贴（OAuth token，自动刷新）                | 订阅窗口百分比 | 5 小时 / 每周窗口已用 % + 重置时间                                 |
| Novita AI           | API Key                                                                              | 预付充值余额   | 剩余金额（USD，原始单位 0.0001 USD 已换算）                        |

接口口径来源与暂未支持的厂商见 [各厂商接入方式](#providers-detail)。

---

<a id="install"></a>

## 📦 安装与启动

### 1. 安装 Node.js

需要 **Node.js 22.13 及以上（24 LTS 最佳）**，其余版本见下方对照表。已装过可用 `node -v` 确认，没装则任选一种方式：

- 官网安装包（推荐）：[https://nodejs.org](https://nodejs.org) 下载 LTS 版本，一路默认安装。
- macOS 用 Homebrew：`brew install node`
- Windows 用 winget：`winget install OpenJS.NodeJS.LTS`
- 已有版本管理器：`nvm install 24 && nvm use 24`

### 2. 下载代码并进入目录

```bash
git clone https://github.com/supermanchuria/CP-Monitor.git
cd CP-Monitor
```

没有 git 时，可在仓库页面点 **Code → Download ZIP**，解压后进入该目录。

### 3. 启动

```bash
npm start            # 或 node server/index.js
# 自定义端口：node server/index.js 8080   或   PORT=8080 npm start
```

不想手敲命令就用一键脚本，三个平台都覆盖：

| 方式          | 命令                     | 说明                                                      |
| ------------- | ------------------------ | --------------------------------------------------------- |
| npm（通用）   | `npm start`            | 需 Node ≥ 22.13，任何平台可用                            |
| Windows       | 双击 `start.bat`       | 自动切到脚本目录，关闭窗口即停止                          |
| macOS / Linux | `./start.sh`           | 首次 `chmod +x start.sh`；参数透传：`./start.sh 8080` |
| Docker        | `docker compose up -d` | 数据落在 `./data`，详见下方 [用 Docker 运行](#docker)    |

<a id="docker"></a>

#### 用 Docker 运行

镜像就是 `node:24-alpine` 加源码，构建时无需 `npm install`：

```bash
docker compose up -d      # 构建并在后台启动，访问 http://<主机IP>:5590
docker compose logs -f    # 查看轮询日志
docker compose down       # 停止（./data 保留）
```

不用 compose 时：

```bash
docker build -t llm-usage-monitor .
docker run -d --name llm-usage-monitor -p 5590:5590 \
  -v "$PWD/data:/app/data" --restart unless-stopped llm-usage-monitor
```

- **持久化**：容器内数据库在 `/app/data/monitor.db`，挂载到宿主机 `./data` 后删容器也不丢账号与配置。
- **端口**：容器监听 `5590`，改映射即可（如 `-p 8080:5590`）。
- **健康检查**：镜像自带 `HEALTHCHECK`（请求 `/api/state`），`docker ps` 能看到 healthy 状态。
- Windows PowerShell 中挂载路径写 `${PWD}/data:/app/data` 即可。

### 4. 打开仪表盘

浏览器访问 [http://127.0.0.1:5590](http://127.0.0.1:5590)（默认监听 `0.0.0.0`，局域网可用本机 IP 访问）。首次启动会自动在项目下创建 `data/monitor.db`。

### 5. 读取间隔与暂停

工具栏下拉切换（30 秒 ~ 30 分钟），改完立即生效；「暂停轮询」后沿用上次快照，恢复后继续。

---

<a id="providers-detail"></a>

## 🔍 各厂商接入方式

额度/余额查询口径的来源说明见 [致谢](#thanks)；各家的凭据要求与监控指标见上表 [支持的厂商](#providers)。

<details>
<summary><b>暂未支持的厂商</b></summary>

- **Qwen**：未发现可用的用量/余额查询接口。
- **Xiaomi MiMo**：控制台登录态与开放 API 的权限划分不同，API Key 无法查询套餐额度，官方文档亦无相应端点，暂无合规的接入方式。

欢迎补充调研结论，提 Issue 说明即可。

</details>

---

<a id="architecture"></a>

## 🏗 架构

```
server/
├── index.js            HTTP 服务 + REST API + 静态托管 + 调度装配
├── scheduler.js        自重排定时器（周期前端可配，最小 15s，防重入）
├── db.js               SQLite 连接（node:sqlite 内置模块）+ 建表 + 旧版 JSON 一次性迁移
├── history.js          用量历史时间序列（history_points 表，30 天保留、写入即裁剪、查询降采样）
├── store.js            SQLite 持久化封装（accounts / settings / usage / alerts / tests）
├── alerts.js           告警引擎：越线判定 / 去重(armed) / 模板渲染 / 日志
├── dingtalk.js         钉钉 Webhook（关键词/加签，服务端可读 errcode 回执）
├── epd.js              墨水屏推送（moZHIOffice 开放平台签名与组件模板）
├── testScheduler.js    定时模型调用测试调度
└── providers/          ← 供应商适配器（新增厂商只动这里）
    ├── index.js        注册表 + Meter 计费抽象说明 + 共享工具
    ├── glm.js  kiro.js  deepseek.js          （首批三厂商）
    ├── kimi.js  minimax.js  opencode.js      （订阅窗口类）
    ├── zenmux.js  volcengine.js              （网关 / AK·SK 签名类）
    └── stepfun.js  siliconflow.js  openrouter.js  novita.js  （余额类）
web/                    无框架单页（index.html / app.js / style.css），5s 轮询 /api/state
data/                   运行时生成：monitor.db（SQLite，WAL 模式）；json-backup/ 为旧版 JSON 迁移留档
```

### 新增厂商

所有厂商的用量都会被归一成若干 **Meter（计费指标）**，只有 `percent`（订阅窗口百分比）、`credit`（额度池）、`currency`（预付余额）三种 unit。unit 决定了卡片长什么样、告警按什么判定——所以新增一家厂商只需要专注适配器本身，界面和告警逻辑完全不用碰。

流程就三步：在 `server/providers/xxx.js` 写一个适配器 → 在 `server/providers/index.js` 的 `REGISTRY` 注册 → 完成，前端表单、卡片、账号级阈值、告警、墨水屏模板占位符全部自动适配。

Meter 各字段的含义、三个 unit 对应的卡片形态与告警判定、错误处理约定、mock fetch 测试模板与提交前 checklist，见 [CONTRIBUTING.md · 新增厂商适配器](.github/CONTRIBUTING.md#新增厂商适配器)。

---

<a id="features-detail"></a>

## 🧪 功能细节

<details>
<summary><b>定时模型调用测试</b></summary>

每个账号可单独开启「定时模型调用测试」，到点由**后端**直接调用该账号的 chat 接口，验证模型能否正常工作（页面关着照常执行，结果存在 SQLite `tests` 表）：

- **开关 / 时间 / 周期**：按账号独立设置；重复周期支持工作日快捷键及周一~周日自选。
- **提示词**：完全自定义；请求只含这条用户消息，**不附加任何系统提示词**。
- **调用地址 / 模型 / 密钥覆盖**：默认走官方接口与订阅默认模型；走中转网关时可手工覆盖调用地址（支持填网关根地址、`/v1` 或完整接口路径）、模型名，网关发独立 Key 时可覆盖密钥（留空沿用账号 Key）。
- **结果**：卡片上显示计划与最近一次结果（✓ 延迟 + 回复摘要 / ✕ 错误原因），保留最近 20 条历史；卡片 ▶ 按钮可随时手动立即测试。

协议支持：OpenAI 兼容（GLM、DeepSeek、OpenCode Go、ZenMux、StepFun、SiliconFlow、OpenRouter、Novita）与 Anthropic 兼容（Kimi For Coding、MiniMax Coding Plan）。**不支持**：Kiro（CodeWhisperer 私有事件流协议）、火山方舟（推理需 Ark API Key，账号凭据是 OpenAPI AK/SK）。

</details>

<details>
<summary><b>用量历史仪表盘</b></summary>

每次轮询成功后，后端把各指标的「剩余量」记为时间序列（SQLite 表 `history_points`，保留 **30 天**，写入即裁剪，即时落盘）：

- percent 指标存剩余百分比（100 − 已用%）；credit / currency 指标存剩余绝对值。
- 卡片 **📊 按钮**打开该账号的历史仪表盘（弹窗），支持 24 小时 / 3 天 / 7 天 / 30 天四个区间切换，悬停查看各系列数值。
- **视图规则**：
  - 小时视图（≤3 天）：窗口类指标全部展示（5 小时 + 每周…的剩余%锯齿/曲线）；
  - 天视图（7 / 30 天）：窗口类只展示最长周期（每周，有月窗口则展示月）的剩余曲线，避免 5 小时锯齿淹没细节；
  - 余额（currency）与额度池（credit）：任何区间直接展示剩余曲线。
- 删除账号时其历史一并清理。图表为零依赖 SVG 渲染（曲线 + 图例 + 网格 + 悬停参考线/数值浮层）。

</details>

<details>
<summary><b>告警行为</b></summary>

- 同一账号同一指标**越线只推一次**，回落到阈值另一侧后重新武装（防止每轮轮询刷屏）。
- 阈值/开关变更后立即对已有快照重判，无需等下一轮询。
- 每条推送（含失败原因）记录在页面底部「告警记录」，保留最近 50 条。
- 消息标题/正文模板支持占位符：通用 `{供应商}{账号}{窗口}{已用}{剩余}{阈值}{重置}{时间}`；额度池 `{额度已用}{额度总额}{额度剩余}`；余额 `{剩余金额}{币种}{可用状态}{明细}`。

</details>

<details>
<summary><b>墨水屏推送（可选）</b></summary>

支持把全部账号的用量摘要推送到墨水屏开放平台设备，含默认布局与自定义模板（`{5小时余量}`、`{周条}`、`{1.套餐名}` 等占位变量）、设备在线拉取、与读取间隔对齐的推送频率。

完整的配置步骤与变量表见 [墨水屏推送文档](docs/ink-screen.md)。

</details>

---

<a id="docs"></a>

## 📚 文档

| 文档                                      | 内容                                        |
| ----------------------------------------- | ------------------------------------------- |
| [安装与启动](#install)                     | Node 版本对照、端口、三平台一键脚本、Docker |
| [各厂商接入方式](#providers-detail)        | 接口口径来源、暂未支持的厂商                |
| [架构与新增厂商](#architecture)            | 目录结构、Meter 计费抽象、新增厂商三步      |
| [CONTRIBUTING.md](.github/CONTRIBUTING.md) | 开发自测、新增厂商指南与 checklist          |
| [功能细节](#features-detail)               | 定时测试、历史视图、告警去重与模板          |
| [墨水屏推送](docs/ink-screen.md)           | 开放平台配置、模板变量                      |
| [HTTP API](docs/api.md)                    | 全部接口一览                                |

---

<a id="security"></a>

## 🔒 安全提示

> [!WARNING]
> - API Key / Kiro 凭据 / 钉钉加签密钥 / 墨水屏 Client Secret **明文**保存在本机 `data/monitor.db`（SQLite），请勿外传该目录；
> - HTTP 接口**不回传**这些密钥：`/api/state` 等响应只给 `hasToken` / `hasSecret` / `hasClientSecret` / `hasKeyOverride` 标记，表单留空表示保持原值；
> - 用量快照只保留白名单字段（`meta` 仅 `level` / `warning` / `available`），供应商返回的错误文本在下发前会擦掉疑似密钥（本账号凭据、`Bearer …`、`sk-…` 等），具体见 [HTTP API](docs/api.md)；
> - 服务**没有任何登录鉴权**。默认监听 `0.0.0.0` 便于局域网访问，任何能访问该端口的人都可以读取账号列表、增删账号、修改设置——只在本机用请 `HOST=127.0.0.1 npm start`；需要多人访问请自行在反向代理层加认证。

---

## ⚖️ 免责声明

- 本项目仅用于读取和展示**用户自己账号**的用量与余额数据，所有凭据均由用户自行填写，本项目不提供、不存储、不鼓励任何形式的凭据共享或账号代管。
- 部分供应商的用量/余额接口并非官方公开文档接口，解析口径来自社区项目与公开页面的整理，**厂商随时可能变更接口导致功能失效**，本项目不对各接口的持续可用性作任何承诺。
- Kiro 适配仅解析用户在自己设备上通过 Kiro-account-manager 导出的账号文件，与该第三方工具无关联；Kiro 适配同样仅用于监控用户自己的账号。
- 本项目与上述各厂商（GLM / Z.ai、Kiro / AWS、DeepSeek、Kimi / Moonshot、MiniMax、OpenAI 等）均**无官方关联**，未获得任何厂商的认可或赞助。所有产品名称、Logo 与商标均归其各自所有者所有，仅在描述性用途下引用。

---

## 🤝 贡献与安全

- 开发环境、自测方法、新增厂商指南与提交前 checklist：[CONTRIBUTING.md](.github/CONTRIBUTING.md)
- 安全问题（含凭据明文存储的设计边界）请按 [SECURITY.md](.github/SECURITY.md) 私密上报，勿开公开 Issue。

---

## 📄 License

[MIT](LICENSE) © 2026 supermanchuria

---

<a id="thanks"></a>

## 🙏 致谢

本项目的多个供应商适配器（GLM Coding Plan、ChatGPT Codex、OpenCode Go、Novita 等）的用量解析口径移植自开源项目 [cc-switch](https://github.com/farion1231/cc-switch)（Claude Code / Codex / Gemini CLI 供应商配置切换工具）。感谢 cc-switch 的开源实现——各厂商未文档化的接口形态与计费口径整理工作大半由它趟平，本项目得以站在它的肩膀上。

---

<div align="center">

如果这个项目对你有帮助，欢迎给一个 ⭐️ Star！

**[快速开始](#quick-start)** • **[支持的厂商](#providers)** • **[问题反馈](https://github.com/supermanchuria/CP-Monitor/issues)**

<sub>本地运行 · 零依赖 · 无遥测</sub>

</div>
