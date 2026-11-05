/**
 * stepfun.js — 阶跃星辰 StepFun（按量付费 · 充值余额制）
 *
 * 接口：GET https://api.stepfun.com/v1/accounts（Bearer）
 * 响应：{ balance, total_cash_balance, total_voucher_balance }（CNY）
 */
"use strict";

import { num, getJSON } from "./index.js";

const ACCOUNTS_API = "https://api.stepfun.com/v1/accounts";

export default {
  id: "stepfun",
  name: "StepFun",
  tagline: "阶跃星辰 · 按量付费（监控剩余金额）",

  form: [
    { key: "apiKey", label: "API Key", type: "password", required: true, placeholder: "StepFun 开放平台 API Key" },
  ],

  meters: [
    { key: "balance", name: "账户余额", unit: "currency", thresholdDefault: 10 },
  ],

  chat: {
    format: "openai",
    defaultModel: "step-3.5-flash-2603",
    baseUrl: "https://api.stepfun.com/v1",
  },

  async fetch(account) {
    const key = String(account.credentials.apiKey || "").trim();
    if (!key) return { ok: false, error: "缺少 API Key" };

    let resp;
    try {
      resp = await getJSON(ACCOUNTS_API, key);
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

    const balance = num(body && body.balance);
    if (balance == null) return { ok: false, error: "响应缺少 balance 字段" };
    const cash = num(body.total_cash_balance);
    const voucher = num(body.total_voucher_balance);
    return {
      ok: true,
      meters: [{
        key: "balance", name: "账户余额", unit: "currency",
        remaining: balance, currency: "CNY", available: balance > 0,
        note: cash != null && voucher != null ? `现金 ${cash.toFixed(2)} · 代金券 ${voucher.toFixed(2)}` : "",
      }],
    };
  },
};
