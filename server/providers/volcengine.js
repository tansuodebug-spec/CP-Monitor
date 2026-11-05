/**
 * volcengine.js — 火山方舟 Agent Plan / Coding Plan
 *
 * 凭据：火山云 AccessKeyID / SecretAccessKey（OpenAPI 签名，非 Bearer）。
 * 流程（口径移植自 cc-switch query_volcengine）：
 *   1) GetAFPUsage（Agent Plan）→ Result.AFPFiveHour/AFPWeekly/AFPMonthly
 *      { Quota, Used, ResetTime }，有绝对额度 → credit Meter
 *   2) 无 Agent Plan → GetCodingPlanUsage → Result.QuotaUsage[]/Usages/Details，
 *      Level=session/weekly/monthly + Percent（只给百分比）→ percent Meter
 *
 * 签名是火山版 SigV4：canonical headers 固定顺序 host;x-date;x-content-sha256;
 * content-type（不按字母序）、算法串 HMAC-SHA256（无 AWS4 前缀）、scope 以
 * `request` 结尾、签名密钥 kDate=HMAC(SK,date)（SK 不加前缀）。
 */
"use strict";

import crypto from "node:crypto";
import { num, toResetMs } from "./index.js";

const HOST = "open.volcengineapi.com";
const API_VERSION = "2024-01-01";
const SERVICE = "ark";
const CONTENT_TYPE = "application/json; charset=utf-8";
const SIGNED_HEADERS = "host;x-date;x-content-sha256;content-type";

const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest();
const sha256hex = (s) => crypto.createHash("sha256").update(s).digest("hex");

async function callOpenApi(region, ak, sk, action) {
  // canonical query 按 key 字母序：Action < Region < Version，同一份串用于签名与 URL
  const query = `Action=${action}&Region=${region}&Version=${API_VERSION}`;
  const now = new Date();
  const xDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); // YYYYMMDDTHHMMSSZ
  const shortDate = xDate.slice(0, 8);
  const payloadHash = sha256hex("");
  const canonicalHeaders = `host:${HOST}\nx-date:${xDate}\nx-content-sha256:${payloadHash}\ncontent-type:${CONTENT_TYPE}\n`;
  const canonicalRequest = `POST\n/\n${query}\n${canonicalHeaders}\n${SIGNED_HEADERS}\n${payloadHash}`;
  const scope = `${shortDate}/${region}/${SERVICE}/request`;
  const stringToSign = `HMAC-SHA256\n${xDate}\n${scope}\n${sha256hex(canonicalRequest)}`;
  const kDate = hmac(sk, shortDate);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, SERVICE);
  const kSigning = hmac(kService, "request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  const authorization = `HMAC-SHA256 Credential=${ak}/${scope}, SignedHeaders=${SIGNED_HEADERS}, Signature=${signature}`;

  return fetch(`https://${HOST}/?${query}`, {
    method: "POST",
    headers: {
      "X-Date": xDate,
      "X-Content-Sha256": payloadHash,
      "Content-Type": CONTENT_TYPE,
      Authorization: authorization,
    },
    signal: AbortSignal.timeout(15_000),
  });
}

/** 统一解析 OpenAPI 响应：{ status, body } | { error } */
async function call(region, ak, sk, action) {
  let resp;
  try {
    resp = await callOpenApi(region, ak, sk, action);
  } catch (e) {
    return { error: `网络请求失败：${e.message}` };
  }
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    return { error: `HTTP ${resp.status}: ${text.slice(0, 200)}` };
  }
  let body;
  try { body = await resp.json(); } catch { return { error: "响应不是 JSON" }; }
  const err = body && body.ResponseMetadata && body.ResponseMetadata.Error;
  if (err) {
    const msg = `${err.Code || "Error"}${err.Message ? "：" + err.Message : ""}`;
    // 签名/密钥类错误直接失败；业务类（未开通等）由上层按 soft 处理
    return { apiError: msg, body };
  }
  return { body };
}

function round2(n) { return Math.round(n * 100) / 100; }

// Agent Plan：AFPFiveHour/AFPWeekly/AFPMonthly → credit Meter（有绝对额度）
function parseAfpTiers(result) {
  const meters = [];
  const wins = [["AFPFiveHour", "5h", "5 小时窗口"], ["AFPWeekly", "weekly", "每周窗口"], ["AFPMonthly", "monthly", "每月窗口"]];
  for (const [src, key, name] of wins) {
    const win = result && result[src];
    if (!win) continue;
    const quota = num(win.Quota) || 0;
    if (quota <= 0) continue;
    const used = num(win.Used) || 0;
    meters.push({
      key, name, unit: "credit",
      usedPct: (used / quota) * 100,
      used: round2(used), total: round2(quota), remaining: round2(quota - used),
      resetAt: toResetMs(win.ResetTime),
    });
  }
  return meters;
}

// Coding Plan：QuotaUsage[] Level=session/weekly/monthly，只给已用百分比（字段名防御式匹配）
function parseCodingPlanTiers(result) {
  const labelMap = { session: "5h", "5h": "5h", fivehour: "5h", five_hour: "5h", rolling_5h: "5h", weekly: "weekly", week: "weekly", "7d": "weekly", monthly: "monthly", month: "monthly" };
  const names = { "5h": "5 小时窗口", weekly: "每周窗口", monthly: "每月窗口" };
  const arr = (result && (result.QuotaUsage || result.Usages || result.Details)) || [];
  const meters = [];
  for (const item of arr) {
    const key = labelMap[String(item && item.Level || "").toLowerCase()];
    if (!key) continue;
    const pct = num(item.Percent) ?? num(item.UsedPercent) ?? num(item.UsagePercent);
    if (pct == null) continue;
    meters.push({
      key, name: names[key], unit: "percent",
      usedPct: pct,
      resetAt: toResetMs(item.ResetTime ?? item.ResetTimestamp),
    });
  }
  return meters;
}

export default {
  id: "volcengine",
  name: "火山方舟",
  tagline: "Volcengine Agent Plan / Coding Plan · 5 小时 / 周 / 月窗口",

  form: [
    { key: "accessKeyId", label: "Access Key ID", type: "password", required: true, placeholder: "火山云 AK（如 AKLT...）" },
    { key: "secretAccessKey", label: "Secret Access Key", type: "password", required: true, placeholder: "火山云 SK" },
    {
      key: "region", label: "地域", type: "select", default: "cn-beijing",
      options: [
        { value: "cn-beijing", label: "cn-beijing（华北）" },
        { value: "cn-shanghai", label: "cn-shanghai（华东）" },
        { value: "cn-guangzhou", label: "cn-guangzhou（华南）" },
      ],
    },
  ],

  meters: [
    { key: "5h", name: "5 小时窗口", unit: "credit", thresholdDefault: 90 },
    { key: "weekly", name: "每周窗口", unit: "credit", thresholdDefault: 90 },
    { key: "monthly", name: "每月窗口", unit: "credit", thresholdDefault: 90 },
  ],

  chat: {
    supported: false,
    unsupportedReason: "火山方舟推理接口需要 Ark API Key，而本账号凭据是 OpenAPI AK/SK，暂不支持自动调用测试",
  },

  async fetch(account) {
    const c = account.credentials;
    const ak = String(c.accessKeyId || "").trim();
    const sk = String(c.secretAccessKey || "").trim();
    if (!ak || !sk) return { ok: false, error: "缺少 Access Key ID / Secret Access Key" };
    const region = c.region || "cn-beijing";

    // 1) Agent Plan
    let r = await call(region, ak, sk, "GetAFPUsage");
    if (r.error) return { ok: false, error: `GetAFPUsage ${r.error}` };
    if (!r.apiError) {
      const result = (r.body && r.body.Result) || r.body;
      const meters = parseAfpTiers(result);
      if (meters.length > 0) {
        const plan = result && result.PlanType ? `Agent Plan ${String(result.PlanType).trim()}` : "Agent Plan";
        return { ok: true, meters, meta: { level: plan } };
      }
    }

    // 2) Coding Plan
    r = await call(region, ak, sk, "GetCodingPlanUsage");
    if (r.error) return { ok: false, error: `GetCodingPlanUsage ${r.error}` };
    if (r.apiError) {
      const auth = /signature|credential|securitytoken/i.test(r.apiError);
      if (auth) return { ok: false, error: `签名/密钥错误：${r.apiError}` };
      return { ok: false, error: `接口返回：${r.apiError}（可能未订阅 Agent Plan / Coding Plan）` };
    }
    const result = (r.body && r.body.Result) || r.body;
    const meters = parseCodingPlanTiers(result);
    if (meters.length === 0) {
      return { ok: false, error: "签名通过但未解析到额度（可能未订阅 Agent Plan / Coding Plan）" };
    }
    return { ok: true, meters, meta: { level: "Coding Plan" } };
  },
};
