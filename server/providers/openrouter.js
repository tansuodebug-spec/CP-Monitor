/**
 * openrouter.js — OpenRouter（预付 Credits，美元）
 *
 * 接口：GET https://openrouter.ai/api/v1/credits（Bearer）
 * 响应：{ data: { total_credits, total_usage } }（USD）
 *       remaining = total_credits - total_usage，有总额 → credit Meter。
 */
"use strict";

import { num, getJSON } from "./index.js";

const CREDITS_API = "https://openrouter.ai/api/v1/credits";

function round2(n) { return Math.round(n * 100) / 100; }

export default {
  id: "openrouter",
  name: "OpenRouter",
  tagline: "预付 Credits（美元）· 已用 / 总额 / 剩余",

  form: [
    { key: "apiKey", label: "API Key", type: "password", required: true, placeholder: "sk-or-v1-..." },
  ],

  meters: [
    { key: "credits", name: "账户 Credits", unit: "credit", thresholdDefault: 90 },
  ],

  chat: {
    format: "openai",
    defaultModel: "anthropic/claude-sonnet-5",
    baseUrl: "https://openrouter.ai/api/v1",
  },

  async fetch(account) {
    const key = String(account.credentials.apiKey || "").trim();
    if (!key) return { ok: false, error: "缺少 API Key" };

    let resp;
    try {
      resp = await getJSON(CREDITS_API, key);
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

    const data = (body && body.data) || body;
    const total = num(data.total_credits);
    const used = num(data.total_usage) || 0;
    if (total == null) return { ok: false, error: "响应缺少 data.total_credits 字段" };
    const remaining = total - used;
    return {
      ok: true,
      meters: [{
        key: "credits", name: "账户 Credits", unit: "credit",
        usedPct: total > 0 ? (used / total) * 100 : 0,
        used: round2(used), total: round2(total), remaining: round2(remaining),
        note: `单位 USD · 剩余 $${remaining.toFixed(2)}`,
      }],
    };
  },
};
