/**
 * kimi.js — Kimi For Coding（月之暗面 Coding Plan）
 *
 * 接口：GET https://api.kimi.com/coding/v1/usages（Bearer）
 * 计费：订阅额度池 —— limits[].detail 为 5 小时窗口（limit/remaining/resetTime），
 *       usage 为每周窗口。口径移植自 cc-switch query_kimi。
 */
"use strict";

import { num, toResetMs, getJSON } from "./index.js";

const USAGE_API = "https://api.kimi.com/coding/v1/usages";

function round2(n) { return Math.round(n * 100) / 100; }

export default {
  id: "kimi",
  name: "Kimi For Coding",
  tagline: "月之暗面 Coding Plan · 5 小时 + 每周额度池",

  form: [
    { key: "apiKey", label: "API Key", type: "password", required: true, placeholder: "Kimi Coding Plan 的 API Key" },
  ],

  meters: [
    { key: "5h", name: "5 小时窗口", unit: "credit", window: "5h", thresholdDefault: 90 },
    { key: "weekly", name: "每周窗口", unit: "credit", window: "weekly", thresholdDefault: 90 },
  ],

  chat: {
    // Kimi For Coding 对外是 Anthropic 兼容协议（cc-switch 预设 ANTHROPIC_BASE_URL=https://api.kimi.com/coding/）
    format: "anthropic",
    defaultModel: "kimi-for-coding",
    baseUrl: "https://api.kimi.com/coding",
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

    const meters = [];

    // 5 小时窗口（limits 数组，取首个含 detail 的条目）
    for (const item of body.limits || []) {
      const detail = item && item.detail;
      if (!detail) continue;
      const limit = num(detail.limit) ?? 0;
      const remaining = num(detail.remaining) ?? 0;
      const used = Math.max(0, limit - remaining);
      meters.push({
        key: "5h", name: "5 小时窗口", unit: "credit",
        usedPct: limit > 0 ? (used / limit) * 100 : 0,
        used: round2(used), total: round2(limit), remaining: round2(remaining),
        resetAt: toResetMs(detail.resetTime),
      });
      break;
    }

    // 每周窗口（usage 对象）
    if (body.usage) {
      const limit = num(body.usage.limit) ?? 0;
      const remaining = num(body.usage.remaining) ?? 0;
      const used = Math.max(0, limit - remaining);
      meters.push({
        key: "weekly", name: "每周窗口", unit: "credit",
        usedPct: limit > 0 ? (used / limit) * 100 : 0,
        used: round2(used), total: round2(limit), remaining: round2(remaining),
        resetAt: toResetMs(body.usage.resetTime),
      });
    }

    if (meters.length === 0) return { ok: true, meters, meta: { warning: "响应中未找到额度数据（套餐或 Key 可能不支持）" } };
    return { ok: true, meters };
  },
};
