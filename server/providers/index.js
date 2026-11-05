/**
 * providers/index.js — 供应商注册表
 *
 * ───────────────────────── 计费抽象（重要） ─────────────────────────
 * 任何厂商的用量最终被归一成若干个 Meter（计费指标）：
 *
 *   {
 *     key, name,                      // 指标标识与显示名
 *     unit: "percent" | "credit" | "currency",
 *                                    // percent : 订阅窗口百分比（GLM 5小时/每周）
 *                                    // credit  : 额度池（Kiro 月度 Credit，有总额可算百分比）
 *                                    // currency: 预付余额（DeepSeek 充值金额，只关心剩余）
 *     usedPct?,                       // percent / credit 用：已用百分比
 *     used?, total?, remaining?,      // credit / currency 用：绝对数值
 *     currency?,                      // currency 用：CNY / USD
 *     resetAt?,                       // 重置时间（毫秒时间戳），余额类无
 *     note?, available?               // 附注（如赠送/充值明细）、账户可用状态
 *   }
 *
 * 阈值语义由 unit 决定（alerts.js 统一实现，厂商零重复）：
 *   percent / credit → 已用 ≥ N% 触发
 *   currency         → 剩余金额 ≤ N 元 触发
 *
 * 新增厂商（mimo / minimax / …）只需三步：
 *   1. 新建 server/providers/xxx.js，导出 { id, name, tagline, form, meters, fetch }
 *   2. 在下方 REGISTRY 数组注册
 *   3. 完成。前端表单、卡片、阈值设置、告警全部自动适配
 * ─────────────────────────────────────────────────────────────────────
 */
"use strict";

import glm from "./glm.js";
import kiro from "./kiro.js";
import deepseek from "./deepseek.js";
import codex from "./codex.js";
import kimi from "./kimi.js";
import minimax from "./minimax.js";
import opencode from "./opencode.js";
import zenmux from "./zenmux.js";
import volcengine from "./volcengine.js";
import stepfun from "./stepfun.js";
import siliconflow from "./siliconflow.js";
import openrouter from "./openrouter.js";
import novita from "./novita.js";

const REGISTRY = [glm, kiro, deepseek, codex, kimi, minimax, opencode, zenmux, volcengine, stepfun, siliconflow, openrouter, novita];

export function getProvider(id) {
  return REGISTRY.find((p) => p.id === id) || null;
}

/** 供 /api/providers 返回的元数据（不含 fetch 实现） */
export function providerSummaries() {
  return REGISTRY.map((p) => ({
    id: p.id,
    name: p.name,
    tagline: p.tagline,
    form: p.form,
    meters: p.meters,
    chat: {
      supported: !!(p.chat && p.chat.supported !== false),
      defaultModel: (p.chat && p.chat.defaultModel) || "",
      unsupportedReason: (p.chat && p.chat.unsupportedReason) || "",
    },
  }));
}

export function maskKey(k) {
  k = String(k || "");
  if (!k) return "";
  return k.length <= 10 ? "••••" : k.slice(0, 4) + "····" + k.slice(-4);
}

/* ── 适配器共享工具 ── */

/** JSON 数值解析：兼容数字与字符串（如 100 与 "100"） */
export function num(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** 重置时间归一为毫秒时间戳：兼容 ISO 字符串 / 秒 / 毫秒（≤0 视为无） */
export function toResetMs(v) {
  if (v == null) return null;
  if (typeof v === "string") {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n; // 秒级 < 1e12，毫秒 ≥ 1e12
}

/** 统一的 GET + Bearer 请求：返回 { resp, body }，网络异常抛错由适配器捕获 */
export async function getJSON(url, apiKey, { headers = {}, timeoutMs = 15_000 } = {}) {
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json", ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  return resp;
}

/* ── 模型调用测试（chat 能力）──
 * 供应商声明 chat: { format: "openai"|"anthropic", defaultModel, baseUrl(cred)|string,
 *                    supported?: false, unsupportedReason? }
 * 用户可在账号的测试配置里覆盖：调用地址 baseUrl（中转网关）、模型 model、密钥 keyOverride。
 * 测试请求只发用户提示词本身（messages 里不含任何 system 消息）。
 */

/** 调用地址解析：完整接口路径直接用；版本段结尾追加方法路径；其余按 OpenAI/Anthropic 惯例补 /v1 */
export function resolveChatPath(format, base) {
  base = String(base || "").trim().replace(/\/+$/, "");
  if (!base) return "";
  if (/\/(chat\/completions|messages)$/.test(base)) return base;
  const hasVersion = /\/v\d+$/.test(base);
  if (format === "anthropic") return base + (hasVersion ? "/messages" : "/v1/messages");
  return base + (hasVersion ? "/chat/completions" : "/v1/chat/completions");
}

/** 执行一次模型调用测试。返回 { ok, model?, url?, latencyMs?, reply?, error? } */
export async function runChat(provider, account, cfg) {
  const chat = provider.chat;
  if (!chat || chat.supported === false) {
    return { ok: false, error: (chat && chat.unsupportedReason) || "该订阅类型暂不支持自动调用测试" };
  }
  const prompt = String(cfg.prompt || "").trim();
  if (!prompt) return { ok: false, error: "提示词为空" };
  const model = String(cfg.model || "").trim() || chat.defaultModel || "";
  if (!model) return { ok: false, error: "未填写模型名，请在账号编辑里补充" };
  const official = typeof chat.baseUrl === "function" ? chat.baseUrl(account.credentials || {}) : chat.baseUrl;
  const url = resolveChatPath(chat.format, String(cfg.baseUrl || "").trim() || official);
  const key = String(cfg.keyOverride || "").trim()
    || String(account.credentials.apiKey || account.credentials.accessToken || "").trim();
  if (!key) return { ok: false, model, error: "缺少 API Key" };

  // 只发用户提示词本身，不附加任何系统提示词
  let headers;
  let body;
  if (chat.format === "anthropic") {
    headers = {
      Authorization: `Bearer ${key}`, "x-api-key": key,
      "anthropic-version": "2023-06-01", "Content-Type": "application/json",
    };
    body = { model, max_tokens: 1024, messages: [{ role: "user", content: prompt }] };
  } else {
    headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
    body = { model, stream: false, messages: [{ role: "user", content: prompt }] };
  }

  const started = Date.now();
  let resp;
  try {
    resp = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    return { ok: false, model, url, error: `请求失败：${e.message}` };
  }
  const latencyMs = Date.now() - started;
  if (resp.status === 401 || resp.status === 403) {
    return { ok: false, model, url, latencyMs, error: `鉴权失败（HTTP ${resp.status}），检查 Key 或密钥覆盖` };
  }
  let data;
  try { data = await resp.json(); } catch {
    return { ok: false, model, url, latencyMs, error: `HTTP ${resp.status}，响应不是 JSON` };
  }
  if (!resp.ok) {
    const msg = (data && (data.error && (data.error.message || data.error.msg) || data.message || data.msg)) || "";
    return { ok: false, model, url, latencyMs, error: `HTTP ${resp.status}${msg ? "：" + msg : ""}`.slice(0, 300) };
  }
  let reply = "";
  if (chat.format === "anthropic") {
    const parts = Array.isArray(data && data.content) ? data.content : [];
    reply = parts.map((p) => (p && p.type === "text" ? p.text : "")).join("").trim();
  } else {
    const m = data && data.choices && data.choices[0] && data.choices[0].message;
    reply = String((m && (m.content || m.reasoning_content)) || "").trim();
  }
  if (!reply) {
    return { ok: false, model, url, latencyMs, error: "接口返回 200 但没有文本内容（可能被安全策略拦截或模型无输出）" };
  }
  return { ok: true, model, url, latencyMs, reply: reply.slice(0, 200) };
}
