/**
 * deepseek.js — DeepSeek 开放平台（按量付费 · 充值余额制）
 *
 * 接口：GET https://api.deepseek.com/user/balance（Authorization: Bearer sk-xxx）
 * 返回：{ is_available, balance_infos: [{ currency, total_balance, granted_balance, topped_up_balance }] }
 *
 * 计费：预付余额 —— 没有"总额/百分比"概念，只关心剩余金额（currency Meter），
 *       告警语义为「剩余金额低于 N 元」而非「已用超过 N%」。
 */
"use strict";

const BALANCE_API = "https://api.deepseek.com/user/balance";

export default {
  id: "deepseek",
  name: "DeepSeek",
  tagline: "按量付费 · 充值余额制（监控剩余金额）",

  form: [
    { key: "apiKey", label: "API Key", type: "password", required: true, placeholder: "sk-..." },
  ],

  meters: [
    // thresholdDefault 语义：剩余金额低于 10 元告警（unit=currency 决定）
    { key: "balance", name: "账户余额", unit: "currency", thresholdDefault: 10 },
  ],

  chat: {
    format: "openai",
    defaultModel: "deepseek-chat",
    baseUrl: "https://api.deepseek.com/v1",
  },

  async fetch(account) {
    const key = String(account.credentials.apiKey || "").trim();
    if (!key) return { ok: false, error: "缺少 API Key" };

    let resp;
    try {
      resp = await fetch(BALANCE_API, {
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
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

    const infos = (body && body.balance_infos) || [];
    const main = infos[0];
    if (!main || main.total_balance == null) {
      return { ok: false, error: "响应缺少 balance_infos 余额数据" };
    }
    return {
      ok: true,
      meta: { available: body.is_available !== false },
      meters: [{
        key: "balance", name: "账户余额", unit: "currency",
        remaining: Number(main.total_balance) || 0,
        currency: main.currency || "CNY",
        available: body.is_available !== false,
        note: `赠送 ${main.granted_balance ?? "—"} · 充值 ${main.topped_up_balance ?? "—"}`,
      }],
    };
  },
};
