/**
 * kiro.js — Kiro（AWS CodeWhisperer / Q）额度
 *
 * 计费：累计 Credit 池（月度重置），非 5 小时窗口。直接请求 AWS
 * getUsageLimits（需构造 Kiro IDE 的 User-Agent），token 过期用
 * refreshToken 自动换新并写回账号库。逻辑移植自 kiro-quota-server.js。
 *
 * 账号添加方式：粘贴 Kiro-account-manager 导出的账号 JSON（单个对象或整个导出文件）。
 */
"use strict";

import os from "node:os";

const KIRO_VERSION = "0.12.155";
const AWS_SDK_VERSION = "1.0.34";
const OS_PLATFORM = process.platform === "win32" ? "win32" : process.platform === "darwin" ? "macos" : "linux";
const OS_RELEASE = (() => { try { return os.release(); } catch { return "10.0.0"; } })();
const NODE_VERSION = process.versions.node || "22.22.0";

function kiroUserAgent(machineId) {
  const suffix = machineId ? `KiroIDE-${KIRO_VERSION}-${machineId}` : `KiroIDE-${KIRO_VERSION}`;
  return `aws-sdk-js/${AWS_SDK_VERSION} ua/2.1 os/${OS_PLATFORM}#${OS_RELEASE} lang/js md/nodejs#${NODE_VERSION} api/codewhispererstreaming#${AWS_SDK_VERSION} m/E ${suffix}`;
}
function kiroAmzUserAgent(machineId) {
  const suffix = machineId ? `KiroIDE ${KIRO_VERSION} ${machineId}` : `KiroIDE-${KIRO_VERSION}`;
  return `aws-sdk-js/${AWS_SDK_VERSION} ${suffix}`;
}

function restBase(region) {
  return region === "eu-central-1" ? "https://q.eu-central-1.amazonaws.com" : "https://q.us-east-1.amazonaws.com";
}
function fallbackRestBase(region) {
  return region === "eu-central-1" ? "https://q.us-east-1.amazonaws.com" : "https://q.eu-central-1.amazonaws.com";
}

function round2(n) { return Math.round(n * 100) / 100; }

// 口径与 registrar.ts 一致：CREDIT/Credits 项 + ACTIVE 试用额度叠加
function parseUsage(data) {
  const items = (data && (data.usageBreakdownList || data.usageLimitsList || data.usageLimits)) || [];
  let totalLimit = 0;
  let totalUsed = 0;
  let nextResetDate;
  for (const item of items) {
    const rt = item.resourceType || "";
    const dn = item.displayName || "";
    if (rt === "CREDIT" || dn === "Credits") {
      totalLimit = item.usageLimitWithPrecision ?? item.usageLimit ?? 0;
      totalUsed = item.currentUsageWithPrecision ?? item.currentUsage ?? 0;
      const ft = item.freeTrialInfo;
      if (ft && ft.freeTrialStatus === "ACTIVE") {
        totalLimit += ft.usageLimitWithPrecision ?? 0;
        totalUsed += ft.currentUsageWithPrecision ?? 0;
      }
      nextResetDate = item.nextDateReset || item.nextResetDate;
      break;
    }
  }
  const pct = totalLimit > 0 ? (totalUsed / totalLimit) * 100 : 0;
  return { used: round2(totalUsed), limit: round2(totalLimit), remaining: round2(totalLimit - totalUsed), pct: round2(pct), nextResetDate };
}

function fetchUsage(account, base) {
  const params = new URLSearchParams({ origin: "AI_EDITOR", resourceType: "AGENTIC_REQUEST", isEmailRequired: "true" });
  if (account.profileArn) params.set("profileArn", account.profileArn);
  return fetch(`${base}/getUsageLimits?${params.toString()}`, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${account.accessToken}`,
      "User-Agent": kiroUserAgent(account.machineId),
      "x-amz-user-agent": kiroAmzUserAgent(account.machineId),
    },
    signal: AbortSignal.timeout(15_000),
  });
}

function isExpiring(cred) {
  if (!cred.refreshToken || !cred.clientId || !cred.clientSecret) return false;
  const exp = Number(cred.expiresAt) || 0;
  return exp > 0 && exp - Date.now() < 5 * 60 * 1000;
}

// AWS coral 协议会以 HTTP 200 携带 Output 字段内的业务错误（如 UnknownOperationException），
// 必须解开 Output 才能拿到真实失败原因
function outputErrorMessage(data) {
  try {
    const o = typeof data.Output === "string" ? JSON.parse(data.Output) : data.Output;
    if (o && (o.__type || o.message)) {
      const type = String(o.__type || "").split("#").pop();
      return `${type}${o.message ? "：" + o.message : ""}`.trim();
    }
  } catch { /* Output 非法则按普通响应处理 */ }
  return null;
}

/**
 * accessToken 自动刷新（OIDC refresh_token → token）。
 * 注意：端点是 oidc.<region>.amazonaws.com/token —— codewhisperer 上的 /CreateToken
 * 已返回 UnknownOperationException（HTTP 200 包错误，旧实现因此静默失败）。
 * refreshToken 会轮换，成功后由调用方 persistAccounts 落盘。
 */
async function refreshAccessToken(account) {
  const cred = account.credentials;
  if (!cred.refreshToken || !cred.clientId || !cred.clientSecret) {
    return { ok: false, reason: "导出 JSON 缺少 refreshToken / clientId / clientSecret，无法自动刷新" };
  }
  const region = cred.region || "us-east-1";
  const endpoints = [
    `https://oidc.${region}.amazonaws.com/token`,
    "https://oidc.us-east-1.amazonaws.com/token",
  ];
  let lastErr = "未知错误";
  for (const url of endpoints) {
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          grantType: "refresh_token",
          clientId: cred.clientId,
          clientSecret: cred.clientSecret,
          refreshToken: cred.refreshToken,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const data = await resp.json().catch(() => null);
      const coralErr = data ? outputErrorMessage(data) : null;
      if (coralErr) { lastErr = coralErr; continue; }
      if (!resp.ok || !data) { lastErr = `HTTP ${resp.status}`; continue; }
      if (data.accessToken) {
        cred.accessToken = data.accessToken;
        if (data.refreshToken) cred.refreshToken = data.refreshToken;
        if (data.expiresIn) cred.expiresAt = Date.now() + data.expiresIn * 1000;
        return { ok: true };
      }
      lastErr = "响应缺少 accessToken";
    } catch (e) { lastErr = e.message; }
  }
  console.warn(`[kiro] 刷新账号 ${account.label} 的 token 失败: ${lastErr}`);
  return { ok: false, reason: lastErr };
}

export default {
  id: "kiro",
  name: "Kiro",
  tagline: "AWS CodeWhisperer 额度 · 累计 Credit 池（月度重置）",

  form: [
    {
      key: "json", label: "账号导出 JSON（Kiro-account-manager 导出）", type: "textarea", rows: 7, required: true,
      placeholder: '粘贴单个账号对象或整个导出文件，例如：\n{ "nickname": "...", "credentials": { "accessToken": "...", "refreshToken": "...", ... } }',
    },
  ],

  meters: [
    { key: "credit", name: "本月额度", unit: "credit", thresholdDefault: 90 },
  ],

  chat: {
    supported: false,
    unsupportedReason: "Kiro 走 CodeWhisperer 私有事件流协议，暂不支持自动调用测试",
  },

  /** 解析粘贴的导出 JSON → { label, credentials }；失败返回 null */
  parseImport(text) {
    try {
      let raw = JSON.parse(String(text || "").trim());
      if (raw && Array.isArray(raw.accounts)) raw = raw.accounts[0];
      if (!raw || typeof raw !== "object") return null;
      const c = raw.credentials || {};
      const token = c.accessToken || raw.accessToken;
      if (!token) return null;
      return {
        label: raw.nickname || raw.email || "",
        credentials: {
          accessToken: String(token),
          refreshToken: c.refreshToken || "",
          clientId: c.clientId || "",
          clientSecret: c.clientSecret || "",
          region: c.region || raw.region || "us-east-1",
          profileArn: raw.profileArn || c.profileArn || "",
          machineId: raw.machineId || "",
          expiresAt: Number(c.expiresAt) || 0,
        },
      };
    } catch { return null; }
  },

  async fetch(account, ctx) {
    const cred = account.credentials;
    const a = {
      label: account.label,
      accessToken: cred.accessToken,
      machineId: cred.machineId || "",
      profileArn: cred.profileArn || "",
      region: cred.region || "us-east-1",
      credentials: cred, // 供 refreshAccessToken 原地更新后写回
    };
    try {
      if (isExpiring(cred)) {
        const pre = await refreshAccessToken(a);
        if (pre.ok && ctx && ctx.persistAccounts) ctx.persistAccounts(); // 轮换出的新 token 落盘
      }
      let resp = await fetchUsage(a, restBase(a.region));
      if (resp.status === 403) resp = await fetchUsage(a, fallbackRestBase(a.region));
      let refreshFail = "";
      if (resp.status === 401) {
        const r = await refreshAccessToken(a);
        if (r.ok) {
          if (ctx && ctx.persistAccounts) ctx.persistAccounts();
          a.accessToken = cred.accessToken;
          resp = await fetchUsage(a, restBase(a.region));
          if (resp.status === 403) resp = await fetchUsage(a, fallbackRestBase(a.region));
        } else refreshFail = r.reason;
      }
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        if (resp.status === 401 || resp.status === 403) {
          const parts = [`token 失效（HTTP ${resp.status}）`];
          parts.push(refreshFail ? `自动刷新失败：${refreshFail}` : "accessToken 已过期");
          if (resp.status === 403 && !a.profileArn) parts.push("企业账号通常需要 profileArn");
          parts.push("请用 Kiro-account-manager 重新导出账号 JSON，点卡片 ✎ 粘贴更新");
          return { ok: false, status: resp.status, error: parts.join("；") };
        }
        return { ok: false, status: resp.status, error: `HTTP ${resp.status}: ${text.slice(0, 200)}` };
      }
      const data = await resp.json();
      const u = parseUsage(data);
      if (!(u.limit > 0)) {
        return { ok: true, meters: [], meta: { warning: "无额度数据（token 可能已过期，请重新导出）" } };
      }
      return {
        ok: true,
        meters: [{
          key: "credit", name: "本月额度", unit: "credit",
          usedPct: u.pct, used: u.used, total: u.limit, remaining: u.remaining,
          resetAt: u.nextResetDate ? Number(u.nextResetDate) * 1000 : null,
        }],
      };
    } catch (e) {
      return { ok: false, error: `请求失败：${e.message}` };
    }
  },
};
