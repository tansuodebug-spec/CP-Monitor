/**
 * glm.js — GLM Coding Plan（智谱 open.bigmodel.cn / Z.ai api.z.ai）
 *
 * 接口：GET {base}/api/monitor/usage/quota/limit（Authorization 直接放 Key，无 Bearer 前缀）
 * 计费：订阅窗口百分比 —— unit=3 → 5 小时窗口，unit=6 → 每周窗口；
 *       缺失 unit 时按 nextResetTime 先后兜底归类（口径移植自 cc-switch parse_zhipu_token_tiers）。
 */
"use strict";

const ENDPOINTS = { cn: "https://open.bigmodel.cn", en: "https://api.z.ai" };

function parseTiers(data) {
  let fiveHour = null;
  let weekly = null;
  const unclassified = [];
  for (const item of (data && data.limits) || []) {
    const type = String(item.type || "").toUpperCase();
    if (type !== "TOKENS_LIMIT" && type !== "CREDIT_LIMIT") continue;
    const entry = {
      pct: Number(item.percentage) || 0,
      resetMs: item.nextResetTime != null && Number(item.nextResetTime) > 0 ? Number(item.nextResetTime) : null,
    };
    if (item.unit === 3 && !fiveHour) fiveHour = entry;
    else if (item.unit === 6 && !weekly) weekly = entry;
    else unclassified.push(entry);
  }
  unclassified.sort((a, b) => ((a.resetMs ?? -Infinity) - (b.resetMs ?? -Infinity)));
  for (const e of unclassified) {
    if (!fiveHour) fiveHour = e;
    else if (!weekly) weekly = e;
  }
  const meters = [];
  if (fiveHour) meters.push({ key: "5h", name: "5 小时窗口", unit: "percent", usedPct: fiveHour.pct, resetAt: fiveHour.resetMs });
  if (weekly) meters.push({ key: "weekly", name: "每周窗口", unit: "percent", usedPct: weekly.pct, resetAt: weekly.resetMs });
  return meters;
}

export default {
  id: "glm",
  name: "GLM Coding Plan",
  tagline: "智谱 / Z.ai 编码订阅 · 5 小时 + 每周窗口百分比",

  form: [
    { key: "apiKey", label: "API Key", type: "password", required: true, placeholder: "粘贴智谱 / Z.ai 的 API Key" },
    {
      key: "endpoint", label: "接口", type: "select", default: "cn",
      options: [
        { value: "cn", label: "open.bigmodel.cn（国内）" },
        { value: "en", label: "api.z.ai（国际）" },
      ],
    },
    { key: "organizationId", label: "组织 ID（团队版选填，个人版留空）", type: "text", placeholder: "团队版 bigmodel-organization 头的值" },
    { key: "projectId", label: "项目 ID（团队版选填，个人版留空）", type: "text", placeholder: "团队版 bigmodel-project 头的值" },
  ],

  meters: [
    { key: "5h", name: "5 小时窗口", unit: "percent", window: "5h", thresholdDefault: 90 },
    { key: "weekly", name: "每周窗口", unit: "percent", window: "weekly", thresholdDefault: 90 },
  ],

  chat: {
    format: "openai",
    defaultModel: "glm-5.3",
    baseUrl: (cred) => (cred.endpoint === "en" ? "https://api.z.ai/api/paas/v4" : "https://open.bigmodel.cn/api/paas/v4"),
  },

  async fetch(account) {
    const key = String(account.credentials.apiKey || "").trim();
    if (!key) return { ok: false, error: "缺少 API Key" };
    const base = ENDPOINTS[account.credentials.endpoint] || ENDPOINTS.cn;

    // 团队版（Team Plan）：同一 quota 路径加 ?type=2，并带 bigmodel-organization /
    // bigmodel-project 请求头（组织 ID + 项目 ID + API Key 缺一不可）；响应与个人版一致
    const orgId = String(account.credentials.organizationId || "").trim();
    const projectId = String(account.credentials.projectId || "").trim();
    const isTeam = !!(orgId && projectId);
    const url = `${base}/api/monitor/usage/quota/limit${isTeam ? "?type=2" : ""}`;
    const headers = { Authorization: key, "Content-Type": "application/json", "Accept-Language": "zh-CN,zh" };
    if (isTeam) {
      headers["bigmodel-organization"] = orgId;
      headers["bigmodel-project"] = projectId;
    }

    let resp;
    try {
      resp = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      return { ok: false, error: `网络请求失败：${e.message}` };
    }
    if (resp.status === 401 || resp.status === 403) {
      return { ok: false, status: resp.status, error: `API Key 无效或已过期（HTTP ${resp.status}）` };
    }
    let body;
    try { body = await resp.json(); } catch { return { ok: false, error: `响应不是 JSON（HTTP ${resp.status}）` }; }
    if (body && body.success === false) {
      return { ok: false, error: `接口返回：${body.msg || "未知错误"}（code ${body.code ?? "?"}）` };
    }
    if (!body || !body.data) return { ok: false, error: "响应缺少 data 字段" };

    return { ok: true, meta: { level: (body.data.level || "") + (isTeam ? " · 团队版" : "") }, meters: parseTiers(body.data) };
  },
};
