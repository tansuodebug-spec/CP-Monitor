/**
 * siliconflow.js — 硅基流动 SiliconFlow（充值余额制）
 *
 * 接口：GET https://api.siliconflow.cn|com/v1/user/info（Bearer）
 * 响应：{ code, status, data: { balance, chargeBalance, totalBalance, status } }
 *       国内站 CNY，国际站 USD。
 */
"use strict";

import { num, getJSON } from "./index.js";

const APIS = {
  cn: { base: "https://api.siliconflow.cn", currency: "CNY", label: "api.siliconflow.cn（国内）" },
  en: { base: "https://api.siliconflow.com", currency: "USD", label: "api.siliconflow.com（国际）" },
};

export default {
  id: "siliconflow",
  name: "SiliconFlow",
  tagline: "硅基流动 · 充值余额制（监控剩余金额）",

  form: [
    { key: "apiKey", label: "API Key", type: "password", required: true, placeholder: "SiliconFlow API Key" },
    {
      key: "endpoint", label: "站点", type: "select", default: "cn",
      options: [
        { value: "cn", label: "api.siliconflow.cn（国内 · CNY）" },
        { value: "en", label: "api.siliconflow.com（国际 · USD）" },
      ],
    },
  ],

  meters: [
    { key: "balance", name: "账户余额", unit: "currency", thresholdDefault: 10 },
  ],

  chat: {
    format: "openai",
    defaultModel: "Pro/MiniMaxAI/MiniMax-M2.5",
    baseUrl: (cred) => (cred.endpoint === "en" ? "https://api.siliconflow.com/v1" : "https://api.siliconflow.cn/v1"),
  },

  async fetch(account) {
    const key = String(account.credentials.apiKey || "").trim();
    if (!key) return { ok: false, error: "缺少 API Key" };
    const site = APIS[account.credentials.endpoint] || APIS.cn;

    let resp;
    try {
      resp = await getJSON(`${site.base}/v1/user/info`, key);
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

    const data = (body && body.data) || {};
    const total = num(data.totalBalance);
    if (total == null) return { ok: false, error: "响应缺少 data.totalBalance 字段" };
    const charge = num(data.chargeBalance);
    const gift = num(data.balance);
    return {
      ok: true,
      meters: [{
        key: "balance", name: "账户余额", unit: "currency",
        remaining: total, currency: site.currency, available: total > 0,
        note: charge != null && gift != null ? `充值 ${charge.toFixed(2)} · 赠送 ${gift.toFixed(2)}` : "",
      }],
    };
  },
};
