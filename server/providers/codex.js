/**
 * codex.js — ChatGPT Codex（Plus/Pro 订阅）用量
 *
 * 凭据：Codex CLI 登录后 ~/.codex/auth.json 里的 OAuth tokens
 *   （access_token / refresh_token / account_id），不是浏览器 cookie。
 * 端点：GET https://chatgpt.com/backend-api/wham/usage
 *   头：Authorization Bearer + ChatGPT-Account-Id + User-Agent codex-cli
 *   响应：rate_limit.primary_window / secondary_window
 *     = { used_percent, limit_window_seconds(18000=5h, 604800=周), reset_at(秒) }
 * 刷新：POST https://auth.openai.com/oauth/token
 *   grant_type=refresh_token & refresh_token=… & client_id=app_EMoamEEZ73f0CkXaXp7hrann
 *   （refreshToken 会轮换，成功后立即写回账号库）
 * 口径移植自 cc-switch services/subscription.rs query_codex_usage。
 */
"use strict";

const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const OAUTH_TOKEN_URL = "https://auth.openai.com/oauth/token";
const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";

function round(n) { return Math.round(n * 100) / 100; }

/** 解析粘贴的 auth.json（整个文件或仅 tokens 对象）→ { label, credentials } | null */
export function parseImport(text) {
  try {
    const j = JSON.parse(String(text || "").trim());
    const t = j.tokens || j;
    if (!t || typeof t !== "object") return null;
    if (!t.access_token && !t.refresh_token) return null;
    return {
      label: "",
      credentials: {
        accessToken: String(t.access_token || ""),
        refreshToken: String(t.refresh_token || ""),
        accountId: String(t.account_id || ""),
      },
    };
  } catch {
    return null;
  }
}

async function callUsage(accessToken, accountId) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    "User-Agent": "codex-cli",
    Accept: "application/json",
  };
  if (accountId) headers["ChatGPT-Account-Id"] = accountId;
  return fetch(USAGE_URL, { headers, signal: AbortSignal.timeout(15_000) });
}

/** 用 refreshToken 换新 token；成功返回 true 并已写回 account.credentials */
async function refreshTokens(account) {
  const c = account.credentials;
  if (!c.refreshToken) return false;
  const resp = await fetch(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: c.refreshToken,
      client_id: CODEX_CLIENT_ID,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await resp.json().catch(() => null);
  if (!data || !data.access_token) return false;
  c.accessToken = String(data.access_token);
  if (data.refresh_token) c.refreshToken = String(data.refresh_token);
  return true;
}

export default {
  id: "codex",
  name: "ChatGPT Codex",
  tagline: "ChatGPT Plus/Pro 订阅 · 5小时/周窗口用量（Codex CLI OAuth）",

  form: [
    {
      key: "authJson", label: "Codex CLI 的 auth.json 内容（~/.codex/auth.json，整段粘贴）",
      type: "textarea", rows: 8, required: true,
      placeholder: '{\n  "tokens": {\n    "id_token": "...",\n    "access_token": "...",\n    "refresh_token": "...",\n    "account_id": "..."\n  },\n  "last_refresh": "..."\n}',
    },
  ],

  meters: [
    { key: "5h", name: "5 小时窗口", unit: "percent", window: "5h", thresholdDefault: 90 },
    { key: "weekly", name: "每周窗口", unit: "percent", window: "weekly", thresholdDefault: 90 },
  ],

  parseImport,

  async fetch(account, ctx) {
    const c = account.credentials;
    if (!c.accessToken && !c.refreshToken) return { ok: false, error: "缺少 accessToken / refreshToken" };

    let resp = await callUsage(c.accessToken, c.accountId);
    if (resp.status === 401 || resp.status === 403) {
      const refreshed = await refreshTokens(account);
      if (!refreshed) {
        return { ok: false, status: resp.status, error: "token 失效且自动刷新未成功（refreshToken 可能已轮换失效），请重新在 Codex CLI 登录后更新 auth.json" };
      }
      if (ctx && ctx.persistAccounts) ctx.persistAccounts(); // refreshToken 轮换 → 立即落盘
      resp = await callUsage(c.accessToken, c.accountId);
    }
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      return { ok: false, status: resp.status, error: `HTTP ${resp.status}: ${text.slice(0, 200)}` };
    }
    const body = await resp.json().catch(() => null);
    const rl = body && body.rate_limit;
    if (!rl) return { ok: false, error: "响应缺少 rate_limit 字段" };

    const meters = [];
    for (const [win, def] of [[rl.primary_window, { key: "5h", name: "5 小时窗口" }], [rl.secondary_window, { key: "weekly", name: "每周窗口" }]]) {
      if (!win || win.used_percent == null) continue;
      meters.push({
        key: def.key, name: def.name, unit: "percent",
        usedPct: Math.round(Number(win.used_percent) * 100) / 100,
        resetAt: win.reset_at ? Number(win.reset_at) * 1000 : null,
      });
    }
    if (meters.length === 0) return { ok: true, meters: [], meta: { warning: "响应无窗口用量数据" } };
    return { ok: true, meters };
  },
};
