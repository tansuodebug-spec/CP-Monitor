/**
 * dingtalk.js — 钉钉群自定义机器人推送（服务端）
 *
 * 相比浏览器直推（no-cors 读不到回执），服务端发送可以拿到真实
 * errcode/errmsg，配置错误（token 无效、加签不对、被限流）能立刻暴露。
 * 安全模式：自定义关键词 / 加签 / 两者兼用，与机器人后台设置对应。
 */
"use strict";

import crypto from "node:crypto";

export function extractToken(raw) {
  raw = String(raw || "").trim();
  const m = raw.match(/access_token=([\w-]+)/i);
  return m ? m[1] : raw;
}

// 加签：sign = base64(HMAC-SHA256(key=secret, data=`${timestamp}\n${secret}`))
function signedWebhookUrl(token, secret) {
  let url = `https://oapi.dingtalk.com/robot/send?access_token=${encodeURIComponent(token)}`;
  const sec = String(secret || "").trim();
  if (!sec) return url;
  const ts = Date.now();
  const sign = crypto.createHmac("sha256", sec).update(`${ts}\n${sec}`).digest("base64");
  return `${url}&timestamp=${ts}&sign=${encodeURIComponent(sign)}`;
}

/**
 * 发送 Markdown 消息。cfg: { token, mode, keyword, secret }
 * 返回钉钉回执对象；errcode !== 0 或 HTTP 异常时抛错。
 */
export async function sendMarkdown(cfg, title, bodyMd) {
  const token = extractToken(cfg && cfg.token);
  if (!token) throw new Error("未配置 Webhook access_token");

  const keyword = String((cfg && cfg.keyword) || "").trim();
  const needKeyword = cfg.mode === "keyword" || cfg.mode === "both";
  const needSign = cfg.mode === "sign" || cfg.mode === "both";
  let finalTitle = title;
  let finalBody = bodyMd;
  if (needKeyword && keyword) {
    if (!finalTitle.includes(keyword)) finalTitle = `${keyword} · ${finalTitle}`;
    if (!finalBody.includes(keyword)) finalBody = `###### ${keyword}\n\n${finalBody}`;
  }

  const url = signedWebhookUrl(token, needSign ? cfg.secret : "");
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ msgtype: "markdown", markdown: { title: finalTitle, text: finalBody } }),
    signal: AbortSignal.timeout(10_000),
  });

  let data = null;
  try { data = await resp.json(); } catch { /* 偶发非 JSON 响应，按 HTTP 状态处理 */ }
  if (!resp.ok) throw new Error(`HTTP ${resp.status}${data && data.errmsg ? "：" + data.errmsg : ""}`);
  if (data && typeof data.errcode === "number" && data.errcode !== 0) {
    throw new Error(`钉钉 errcode ${data.errcode}：${data.errmsg || "未知错误"}`);
  }
  return data || {};
}
