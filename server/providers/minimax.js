/**
 * minimax.js — MiniMax Coding Plan
 *
 * 接口：GET https://api.minimaxi.com|api.minimax.io/v1/api/openplatform/coding_plan/remains（Bearer）
 * 计费：订阅窗口百分比 —— 新接口直接给「剩余百分比」，反转为已用。
 *       只取 model_name == "general"（跳过 video 等非编程模型）；
 *       周桶仅当 current_weekly_status == 1 时激活（=3 表示该套餐无周限额）。
 *       口径移植自 cc-switch parse_minimax_tiers。
 */
"use strict";

import { num, toResetMs, getJSON } from "./index.js";

const APIS = { cn: "https://api.minimaxi.com", en: "https://api.minimax.io" };

export default {
  id: "minimax",
  name: "MiniMax Coding Plan",
  tagline: "MiniMax 编程订阅 · 5 小时 + 每周窗口百分比",

  form: [
    { key: "apiKey", label: "API Key", type: "password", required: true, placeholder: "MiniMax 开放平台 API Key" },
    {
      key: "endpoint", label: "站点", type: "select", default: "cn",
      options: [
        { value: "cn", label: "api.minimaxi.com（国内）" },
        { value: "en", label: "api.minimax.io（国际）" },
      ],
    },
  ],

  meters: [
    { key: "5h", name: "5 小时窗口", unit: "percent", window: "5h", thresholdDefault: 90 },
    { key: "weekly", name: "每周窗口", unit: "percent", window: "weekly", thresholdDefault: 90 },
  ],

  chat: {
    // MiniMax Coding Plan 走 Anthropic 兼容协议（Claude Code 接入方式）
    format: "anthropic",
    defaultModel: "MiniMax-M2.5",
    baseUrl: (cred) => (cred.endpoint === "en" ? "https://api.minimax.io/anthropic" : "https://api.minimaxi.com/anthropic"),
  },

  async fetch(account) {
    const key = String(account.credentials.apiKey || "").trim();
    if (!key) return { ok: false, error: "缺少 API Key" };
    const base = APIS[account.credentials.endpoint] || APIS.cn;

    let resp;
    try {
      resp = await getJSON(`${base}/v1/api/openplatform/coding_plan/remains`, key, { headers: { "Content-Type": "application/json" } });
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

    // 业务级错误信封
    if (body && body.base_resp && num(body.base_resp.status_code) !== 0) {
      return { ok: false, error: `接口错误（code ${body.base_resp.status_code}）：${body.base_resp.status_msg || "未知错误"}` };
    }

    const remains = (body && body.model_remains) || [];
    const item = remains.find((m) => m && m.model_name === "general");
    if (!item) return { ok: true, meters: [], meta: { warning: "响应中没有 general 编程模型额度（可能未订阅 Coding Plan）" } };

    const meters = [];
    const r5 = num(item.current_interval_remaining_percent);
    if (r5 != null) {
      meters.push({
        key: "5h", name: "5 小时窗口", unit: "percent",
        usedPct: 100 - r5, resetAt: toResetMs(item.end_time),
      });
    }
    if (num(item.current_weekly_status) === 1) {
      const rw = num(item.current_weekly_remaining_percent);
      if (rw != null) {
        meters.push({
          key: "weekly", name: "每周窗口", unit: "percent",
          usedPct: 100 - rw, resetAt: toResetMs(item.weekly_end_time),
        });
      }
    }
    return { ok: true, meters };
  },
};
