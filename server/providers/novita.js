/**
 * novita.js — Novita AI（充值余额制，美元）
 *
 * 接口：GET https://api.novita.ai/v3/user/balance（Bearer）
 * 响应：{ availableBalance, cashBalance, creditLimit, outstandingInvoices }
 *       金额单位 0.0001 USD，需除以 10000。口径移植自 cc-switch query_novita。
 */
"use strict";

import { num, getJSON } from "./index.js";

const BALANCE_API = "https://api.novita.ai/v3/user/balance";

export default {
  id: "novita",
  name: "Novita AI",
  tagline: "按量付费 · 充值余额制（监控剩余金额，USD）",

  form: [
    { key: "apiKey", label: "API Key", type: "password", required: true, placeholder: "Novita AI API Key" },
  ],

  meters: [
    { key: "balance", name: "账户余额", unit: "currency", thresholdDefault: 1 },
  ],

  chat: {
    format: "openai",
    defaultModel: "zai-org/glm-5.1",
    baseUrl: "https://api.novita.ai/v3/openai",
  },

  async fetch(account) {
    const key = String(account.credentials.apiKey || "").trim();
    if (!key) return { ok: false, error: "缺少 API Key" };

    let resp;
    try {
      resp = await getJSON(BALANCE_API, key);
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

    const raw = num(body && body.availableBalance);
    if (raw == null) return { ok: false, error: "响应缺少 availableBalance 字段" };
    const available = raw / 10000; // 单位 0.0001 USD → USD
    const cash = num(body.cashBalance);
    return {
      ok: true,
      meters: [{
        key: "balance", name: "账户余额", unit: "currency",
        remaining: Math.round(available * 100) / 100, currency: "USD", available: available > 0,
        note: cash != null ? `现金余额 $${(cash / 10000).toFixed(2)}` : "",
      }],
    };
  },
};
