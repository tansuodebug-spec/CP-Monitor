/**
 * redact.js — 出口擦除
 *
 * 适配器把上游响应原样拼进 meta / error，而 /api/state 会把整个用量快照下发，
 * 上游一旦在错误体里回显请求头或 key（有的网关真会），明文就跟着出门。
 * 这里在写入快照之前收口：
 *   publicMeta()   —— meta 只允许已知的非敏感键，其余丢弃，不再是「适配器爱放什么放什么」的直通通道；
 *   scrubSecrets() —— 文本里的本账号已知凭据与常见密钥形状替换成 ***。
 *
 * 只处理展示/落盘的文本，不改变适配器行为，也不碰 meters 里的数值。
 */
"use strict";

/** meta 允许对外的键：各适配器产出的非敏感文案 / 标记，前端只用 level 与 warning */
const META_ALLOWED = new Set(["level", "warning", "available"]);
const META_TEXT_MAX = 200;

export function publicMeta(meta) {
  const out = {};
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return out;
  for (const key of META_ALLOWED) {
    if (!(key in meta)) continue;
    const v = meta[key];
    if (typeof v === "string") out[key] = v.slice(0, META_TEXT_MAX);
    else if (typeof v === "number" || typeof v === "boolean") out[key] = v;
    // 对象 / 数组 / 函数一律丢弃：供应商回显的结构化字段最容易藏在这里
  }
  return out;
}

// 凭据字段名（apiKey / accessToken / clientSecret / secretAccessKey …）。只擦这些，
// 避免误伤 endpoint / usageUrl / region / accountId 这类诊断要用的非机密值。
const SECRET_FIELD = /(api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|secret[-_]?access[-_]?key)/i;

// 密钥形状兜底：不依赖它是否属于本账号（可能是上游回显的旧值或别人的值）
const SHAPES = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer ***"],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, "***"],
  [/("?(?:access_token|accessToken|api_?key|apiKey|client_secret|clientSecret|secret|token)"?\s*[:=]\s*"?)[^"',\s}]{8,}/gi, "$1***"],
];

function knownSecrets(account) {
  const out = [];
  const cred = (account && account.credentials) || {};
  for (const [k, v] of Object.entries(cred)) {
    // 太短的值不参与精确替换：否则会把 "cn"、"pro" 这类正常文本擦成 ***
    if (SECRET_FIELD.test(k) && typeof v === "string" && v.trim().length >= 6) out.push(v.trim());
  }
  const override = account && account.test && account.test.keyOverride;
  if (typeof override === "string" && override.trim().length >= 6) out.push(override.trim());
  return out;
}

export function scrubSecrets(text, account) {
  let s = String(text || "");
  if (!s) return s;
  for (const secret of knownSecrets(account)) s = s.split(secret).join("***");
  for (const [re, rep] of SHAPES) s = s.replace(re, rep);
  return s;
}
