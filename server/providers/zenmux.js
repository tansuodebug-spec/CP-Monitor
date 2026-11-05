/**
 * zenmux.js — ZenMux 聚合网关
 *
 * 接口：GET {usageUrl}（Bearer，完整用量端点 URL 由用户提供——ZenMux 是自部署/
 *       第三方网关，各实例地址不同）。响应：
 *       { success, data: { quota_5_hour|quota_7_day: { usage_percentage(0-1 小数),
 *         resets_at, used_value_usd, max_value_usd }, plan: { tier }, account_status } }
 *       口径移植自 cc-switch query_zenmux。
 */
"use strict";

import { num, toResetMs, getJSON } from "./index.js";

export default {
  id: "zenmux",
  name: "ZenMux",
  tagline: "ZenMux 聚合网关 · 5 小时 + 7 天窗口（附美元金额）",

  form: [
    { key: "apiKey", label: "API Key", type: "password", required: true, placeholder: "ZenMux 网关的 API Key" },
    { key: "usageUrl", label: "用量接口完整 URL", type: "text", required: true, placeholder: "例如 https://your-zenmux.example/api/v1/usage" },
  ],

  meters: [
    { key: "5h", name: "5 小时窗口", unit: "percent", thresholdDefault: 90 },
    { key: "weekly", name: "7 天窗口", unit: "percent", thresholdDefault: 90 },
  ],

  chat: {
    format: "openai",
    defaultModel: "", // 网关聚合各家模型，模型名由用户按网关支持情况填写
    baseUrl: "https://zenmux.ai/api/v1",
  },

  async fetch(account) {
    const key = String(account.credentials.apiKey || "").trim();
    const url = String(account.credentials.usageUrl || "").trim();
    if (!key) return { ok: false, error: "缺少 API Key" };
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: "缺少有效的用量接口 URL（http(s):// 开头）" };

    let resp;
    try {
      resp = await getJSON(url, key);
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

    if (body && body.success !== true) {
      return { ok: false, error: `接口错误：${body.message || "未知错误"}` };
    }
    const data = (body && body.data) || {};
    const meters = [];
    const windows = [["quota_5_hour", "5h", "5 小时窗口"], ["quota_7_day", "weekly", "7 天窗口"]];
    for (const [src, key2, name] of windows) {
      const win = data[src];
      if (!win) continue;
      const pct = num(win.usage_percentage);
      if (pct == null) continue;
      const usedUsd = num(win.used_value_usd);
      const maxUsd = num(win.max_value_usd);
      meters.push({
        key: key2, name, unit: "percent",
        usedPct: Math.round(pct * 100 * 100) / 100, // 接口给 0-1 小数
        resetAt: toResetMs(win.resets_at),
        note: usedUsd != null && maxUsd != null ? `额度 $${usedUsd} / $${maxUsd}` : "",
      });
    }
    if (meters.length === 0) return { ok: true, meters, meta: { warning: "响应中没有窗口额度数据（可能未订阅）" } };

    const planTier = data.plan && data.plan.tier;
    const accountStatus = data.account_status;
    return {
      ok: true, meters,
      meta: {
        level: planTier ? `${planTier}${accountStatus ? " · " + accountStatus : ""}` : "",
      },
    };
  },
};
