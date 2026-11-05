/**
 * opencode.js — OpenCode Go（$10/月订阅，三时间窗口美元额度）
 *
 * 接口：GET https://opencode.ai/zen/go/v1/usage（只认 Bearer；推理侧 /messages 只认
 *       x-api-key，两者不能互换）。响应 usage.rolling|weekly|monthly：
 *       { status: "ok"|"rate-limited", percent: 0-100 已用, resetsAt: ISO8601 }。
 *       percent 为 0 时 resetsAt 是「now+窗口时长」的占位值，丢弃不展示倒计时。
 *       口径移植自 cc-switch parse_opencode_go_tiers（端点未文档化，形态曾变过，逐窗口防御解析）。
 */
"use strict";

import { num, toResetMs, getJSON } from "./index.js";

const USAGE_API = "https://opencode.ai/zen/go/v1/usage";
const WINDOWS = [
  ["rolling", "5h", "5 小时窗口"],
  ["weekly", "weekly", "每周窗口"],
  ["monthly", "monthly", "每月窗口"],
];

export default {
  id: "opencode",
  name: "OpenCode Go",
  tagline: "OpenCode Go 订阅 · 5 小时 / 周 / 月三窗口美元额度（百分比）",

  form: [
    { key: "apiKey", label: "API Key", type: "password", required: true, placeholder: "OpenCode Go 的 API Key" },
  ],

  meters: [
    { key: "5h", name: "5 小时窗口", unit: "percent", window: "5h", thresholdDefault: 90 },
    { key: "weekly", name: "每周窗口", unit: "percent", window: "weekly", thresholdDefault: 90 },
    { key: "monthly", name: "每月窗口", unit: "percent", window: "monthly", thresholdDefault: 90 },
  ],

  chat: {
    // /zen/go/v1 是 OpenAI 兼容 Chat（/zen/go 则为 Anthropic /messages，见 cc-switch 注释）
    format: "openai",
    defaultModel: "deepseek-v4-flash",
    baseUrl: "https://opencode.ai/zen/go/v1",
  },

  async fetch(account) {
    const key = String(account.credentials.apiKey || "").trim();
    if (!key) return { ok: false, error: "缺少 API Key" };

    let resp;
    try {
      resp = await getJSON(USAGE_API, key);
    } catch (e) {
      return { ok: false, error: `网络请求失败：${e.message}` };
    }
    if (resp.status === 401 || resp.status === 403) {
      return { ok: false, status: resp.status, error: `API Key 无效或已过期（HTTP ${resp.status}）` };
    }
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      return { ok: false, status: resp.status, error: `HTTP ${resp.status}: ${text.slice(0, 200)}` };
    }
    let body;
    try { body = await resp.json(); } catch { return { ok: false, error: "响应不是 JSON" }; }

    const usage = (body && body.usage) || {};
    const meters = [];
    for (const [src, key, name] of WINDOWS) {
      const win = usage[src];
      if (!win) continue;
      const percent = num(win.percent);
      if (percent == null) continue; // 缺失/不可解析的窗口跳过，不整体失败
      meters.push({
        key, name, unit: "percent",
        usedPct: percent,
        resetAt: percent > 0 ? toResetMs(win.resetsAt) : null,
      });
    }
    if (meters.length === 0) return { ok: true, meters, meta: { warning: "响应中没有可解析的窗口数据" } };
    return { ok: true, meters };
  },
};
