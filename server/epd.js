/**
 * epd.js — 墨水屏开放平台推送（mozhioffice openapi/device/v1）
 *
 * 职责：把全部账号的用量摘要渲染成 TEXT 组件布局，推送到指定墨水屏设备。
 * 鉴权：client_credentials 换 access_token（2h，缓存到 SQLite kv 表 epd:token，
 *       过期直接重取，不走一次性 refreshToken）+ 业务请求 HMAC-SHA256 签名。
 * 签名（文档 §3.3）：X-Sign = hex(HMAC-SHA256(secret, ts\nnonce\nMETHOD\nPATH\nsha256(bodyBytes)))
 *   - bodyHash 对实际发送字节求哈希（先序列化、后签名、原样发送）
 *   - PATH 不含 query string 与域名
 *
 * 屏幕布局：自适应设备尺寸（4.2寸 400×300 / 7.5寸 800×480 / 10.2寸 960×640），
 * 标题 + 每账号每指标一行（名称居左、剩余居右）+ 页脚更新时间；
 * 当前越线告警的值用红色（0xF800）显示。
 */
"use strict";

import crypto from "node:crypto";

import { getProvider } from "./providers/index.js";
import { isAlerting, thresholdFor } from "./alerts.js";
import { kvGet, kvSet } from "./db.js";

const BASES = {
  test: "https://test.mozhioffice.com",
  prod: "https://www.mozhioffice.com",
};
const SCREENS = { "4.2": { w: 400, h: 300 }, "7.5": { w: 800, h: 480 }, "10.2": { w: 960, h: 640 } };

export function epdBase(env) {
  return BASES[env === "prod" ? "prod" : "test"];
}

// ── token（client_credentials，缓存 2h 减半）──
let tokenMemo = null; // 进程内缓存，避免频繁读库

function loadTokenCache() {
  return kvGet("epd:token"); // 未缓存返回 null
}
function saveTokenCache(t) {
  try { kvSet("epd:token", t); } catch { /* 缓存写失败不影响推送 */ }
}

async function fetchToken(epd) {
  const body = Buffer.from(JSON.stringify({
    grantType: "client_credentials",
    clientId: epd.clientId,
    clientSecret: epd.clientSecret,
  }));
  const resp = await fetch(`${epdBase(epd.env)}/openapi/device/v1/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const data = await resp.json().catch(() => null);
  if (!data || String(data.code) !== "0") {
    throw new Error(`获取 token 失败：${data ? `code ${data.code} ${data.msg}` : "HTTP " + resp.status}`);
  }
  const memo = {
    env: epd.env, clientId: epd.clientId,
    accessToken: data.data.accessToken,
    expiresAt: Date.now() + (Number(data.data.expiresIn) - 180) * 1000,
  };
  tokenMemo = memo;
  saveTokenCache(memo);
  return memo.accessToken;
}

async function getToken(epd) {
  if (tokenMemo && tokenMemo.env === epd.env && tokenMemo.clientId === epd.clientId && tokenMemo.expiresAt > Date.now()) {
    return tokenMemo.accessToken;
  }
  const cached = loadTokenCache();
  if (cached && cached.env === epd.env && cached.clientId === epd.clientId && cached.expiresAt > Date.now()) {
    tokenMemo = cached;
    return cached.accessToken;
  }
  return fetchToken(epd);
}

/** 带签名 + token 的业务请求；90001（token 失效）自动重取重试一次 */
async function signedRequest(epd, method, requestPath, bodyObj) {
  const body = bodyObj === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(bodyObj));
  const doFetch = async (accessToken) => {
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = crypto.randomUUID().replace(/-/g, "");
    const bodyHash = crypto.createHash("sha256").update(body).digest("hex");
    const sign = crypto.createHmac("sha256", epd.clientSecret)
      .update(`${ts}\n${nonce}\n${method}\n${requestPath}\n${bodyHash}`)
      .digest("hex");
    return fetch(epdBase(epd.env) + requestPath, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
        "X-Timestamp": ts,
        "X-Nonce": nonce,
        "X-Sign": sign,
      },
      body: method === "GET" ? undefined : body,
      signal: AbortSignal.timeout(20_000),
    });
  };

  let resp = await doFetch(await getToken(epd));
  let data = await resp.json().catch(() => null);
  if (data && String(data.code) === "90001") {
    resp = await doFetch(await fetchToken(epd)); // token 过期/失效 → 重取后重试一次
    data = await resp.json().catch(() => null);
  }
  if (!data) throw new Error(`HTTP ${resp.status}，响应不是 JSON`);
  if (String(data.code) !== "0") {
    throw new Error(`code ${data.code}：${data.msg || "未知错误"}`);
  }
  return data.data;
}

export async function listDevices(epd) {
  const data = await signedRequest(epd, "GET", "/openapi/device/v1/devices");
  return Array.isArray(data) ? data : (data && data.list) || [];
}

export async function pushScreen(epd, deviceId, refreshMinutes, components) {
  const payload = {
    refreshMinutes: Math.min(120, Math.max(1, Number(refreshMinutes) || 30)),
    components,
  };
  // 推送动作与 body 落到后台日志，便于排查屏幕内容与平台校验问题
  console.log(`[epd] → POST /openapi/device/v1/screen/${deviceId}/data body=${JSON.stringify(payload)}`);
  const data = await signedRequest(epd, "POST", `/openapi/device/v1/screen/${deviceId}/data`, payload);
  console.log(`[epd] ← ${JSON.stringify(data)}`);
  return data;
}

// ── 屏幕布局 ──

function pad(n) { return n < 10 ? "0" + n : "" + n; }

/** 设备型号 → 屏幕尺寸；未知型号回退 4.2 寸 */
export async function resolveScreenDims(epd) {
  try {
    const devices = await listDevices(epd);
    const dev = devices.find((d) => d.deviceId === epd.deviceId);
    const m = dev && String(dev.type || "").match(/([\d.]+)\s*寸/);
    if (m && SCREENS[m[1]]) return SCREENS[m[1]];
  } catch { /* 查不到就用默认尺寸，不阻塞推送 */ }
  return SCREENS["4.2"];
}

// ── 屏幕布局（默认设计）──
//
// 每个账号一个区块：信息行（套餐名居左 / 5小时·周余量居右）+ 一行两个方框进度条
// （5小时、周）。进度条 = RECT 描边做底框（内宽 100px）+ RECT 实心做填充，
// 填充宽 = 已用% × 1px（1:1），越线时填充和数值显示红色。
//
// 4.2 寸（400×300）示意（最多 4 个账号，超出在时间右侧标 +N）：
//   LLM 用量监控                        10/14 15:00
//   Max账号                  5h剩99% 周剩33%
//   5h [████████░░░░]  周 [██████░░░░░░]
//   ...

const BAR_W = 104;        // 进度条底框总宽（含 2px 描边）
const BAR_INNER = 100;    // 填充可用宽（填充宽 = 已用% 1:1）
const BAR_LABEL_W = 26;   // 进度条前的文字标签宽（"5h"/"周"/"月"）
const BAR_GAP = 14;       // 相邻两条进度条的横向间距
const BLOCK_STEP = 64;    // 每账号区块纵向步进

function usedPctInt(m) {
  // 进度条填充宽（px）：内宽 100px 与已用% 1:1；夹到 1..100 避免 0 宽被平台拒绝
  return Math.min(100, Math.max(1, Math.round(Math.min(100, Math.max(0, Number(m && m.usedPct) || 0)))));
}

export function buildTemplateComponents(accounts, usage, dims, refreshMinutes, now = Date.now(), opts = {}) {
  const W = dims.w;
  const H = dims.h;
  const vars = !!opts.vars; // 反显模式：动态值（进度条宽/余量/时间）用 {变量} 占位，颜色固定黑
  const comps = [];
  const d = new Date(now);
  const dateStr = `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

  // 布局（对照手绘样式）：标题左上；每账号一个区块——{账号名} 大字居左，
  // 右侧两行「5小时 [进度条] {余量}」「周 [进度条] {余量}」；页脚「更新时间：…」
  const big = H >= 480;
  const TOP = big ? 28 : 20;
  const BLOCK_TOP = big ? 104 : 80;
  const BLOCK_STEP = big ? 72 : 52;
  const BLOCK_H = big ? 48 : 40; // 两行：行高 20×2
  const F_TITLE = big ? 40 : 32;
  const F_NAME = big ? 32 : 24;
  const F_TEXT = big ? 24 : 16;
  const F_LABEL = big ? 24 : 16;
  const LABEL_X = big ? 300 : 150;
  const BAR_X = big ? 470 : 226;
  const VAL_X = BAR_X + 104 + 8;
  const VAL_W = W - 16 - VAL_X;
  const BAR_W = 104;  // 底框宽（描边 2，内宽 100）
  const BAR_H = 14;
  const cap = Math.max(1, Math.floor((H - 40 - BLOCK_TOP - BLOCK_H) / BLOCK_STEP) + 1);
  const overflow = accounts.length - cap;
  const barVarKey = { "5h": "5小时条", weekly: "周条", monthly: "月条" };

  comps.push({ type: "TEXT", x: 16, y: TOP, width: Math.floor(W / 2), height: F_TITLE + 8, bgHeight: F_TITLE + 8, fontSize: F_TITLE, color: "0x0000", align: "left", data: "LLM 用量监控" });
  comps.push({
    type: "TEXT", x: Math.floor(W / 2), y: TOP + 8, width: Math.floor(W / 2) - 16, height: 24, bgHeight: 24,
    fontSize: 16, color: overflow > 0 ? "0xF800" : "0x0000", align: "right",
    data: vars ? (overflow > 0 ? "{更新时间} +" + overflow : "{更新时间}") : (overflow > 0 ? `${dateStr} +${overflow}账号` : dateStr),
  });

  accounts.slice(0, cap).forEach((a, i) => {
    const P = `${i + 1}.`;
    const y = BLOCK_TOP + i * BLOCK_STEP;
    const prov = getProvider(a.providerId);
    const u = usage[a.id];
    const meters = (u && u.ok && Array.isArray(u.meters)) ? u.meters : [];
    const find = (key) => meters.find((m) => m.key === key) || null;
    const m5 = find("5h"), mw = find("weekly"), mm = find("monthly"), mb = find("balance");
    const remPct = (m) => m ? `${Math.round(100 - Math.min(100, Math.max(0, Number(m.usedPct) || 0)))}%` : "";
    const credit = meters.find((m) => m.unit === "credit" && m.key === "credit") || meters.find((m) => m.unit === "credit" && Number(m.total) > 0) || null;
    const isAlert = (m) => {
      if (!m) return false;
      const def = prov && prov.meters.find((dd) => dd.key === m.key);
      return def ? isAlerting(m, thresholdFor(a, def)) : false;
    };
    const nameFs = (a.label || "").length > 6 ? 16 : F_NAME;

    // 账号名：大字居左，垂直居中于两行进度条
    comps.push({ type: "TEXT", x: 16, y: y + 8, width: LABEL_X - 16 - 12, height: BLOCK_H - 12, bgHeight: BLOCK_H - 12, fontSize: nameFs, color: "0x0000", align: "left", data: vars ? `{${P}账号名}` : (a.label || "未命名") });

    if (m5 || mw) {
      // 行 1：5小时 + 进度条 + 余量
      comps.push({ type: "TEXT", x: LABEL_X, y, width: BAR_X - LABEL_X - 20, height: 20, bgHeight: 20, fontSize: F_LABEL, color: "0x0000", align: "right", data: vars ? `{${P}5小时额度}` : "5小时" });
      comps.push({ type: "RECT", x: BAR_X, y: y + 3, width: BAR_W, height: BAR_H, strokeWidth: 2 });
      const w5 = usedPctInt(m5);
      if (vars || w5 > 0) comps.push({ type: "RECT", x: BAR_X + 2, y: y + 5, width: vars ? `{${P}5小时条}` : Math.min(BAR_INNER, w5), height: 10, color: vars ? "0x0000" : (isAlert(m5) ? "0xF800" : "0x0000") });
      comps.push({ type: "TEXT", x: VAL_X, y: y + 2, width: VAL_W, height: 16, bgHeight: 16, fontSize: 12, color: vars ? "0x0000" : (isAlert(m5) ? "0xF800" : "0x0000"), align: "right", data: vars ? `{${P}5小时余量}` : remPct(m5) });
      // 行 2：周
      comps.push({ type: "TEXT", x: LABEL_X, y: y + 24, width: BAR_X - LABEL_X - 20, height: 20, bgHeight: 20, fontSize: F_LABEL, color: "0x0000", align: "right", data: vars ? `{${P}周额度}` : "周" });
      comps.push({ type: "RECT", x: BAR_X, y: y + 27, width: BAR_W, height: BAR_H, strokeWidth: 2 });
      const ww = usedPctInt(mw);
      if (vars || ww > 0) comps.push({ type: "RECT", x: BAR_X + 2, y: y + 29, width: vars ? `{${P}周条}` : Math.min(BAR_INNER, ww), height: 10, color: vars ? "0x0000" : (isAlert(mw) ? "0xF800" : "0x0000") });
      comps.push({ type: "TEXT", x: VAL_X, y: y + 26, width: VAL_W, height: 16, bgHeight: 16, fontSize: 12, color: vars ? "0x0000" : (isAlert(mw) ? "0xF800" : "0x0000"), align: "right", data: vars ? `{${P}周余量}` : remPct(mw) });
    } else {
      // 余额 / 额度池类：单行，右对齐金额
      let right;
      let rightAlert = false;
      if (mb) { right = `￥{${P}账号余额}`; rightAlert = isAlert(mb); }
      else if (credit) { right = `剩{${P}额度剩余}/{${P}额度总额}`; rightAlert = isAlert(credit); }
      else if (mm) { right = `剩{${P}月余量}`; rightAlert = isAlert(mm); }
      else { right = (u && u.error) ? "查询失败" : ""; rightAlert = !!(u && u.error); }
      comps.push({ type: "TEXT", x: VAL_X - 130, y: y + 4, width: W - 16 - VAL_X + 130, height: 28, bgHeight: 28, fontSize: F_TEXT, color: vars ? "0x0000" : (rightAlert ? "0xF800" : "0x0000"), align: "right", data: right });
    }
  });

  comps.push({ type: "TEXT", x: 16, y: H - 30, width: W - 32, height: 24, bgHeight: 24, fontSize: F_TEXT, color: "0x0000", align: "left", data: `更新时间：${vars ? "{更新时间}" : dateStr}` });
  return comps;
}

function loadPushState() {
  return kvGet("epd:push") || {};
}
function savePushState(st) {
  try { kvSet("epd:push", st); } catch { /* 状态写失败仅影响跳过判断 */ }
}

/** 汇总入口：构建当前全部账号的布局并推送。返回 { dims, rows, skipped? }
 *  force=false（定时自动推送）时，渲染结果与上次完全一致则跳过推送。 */
export async function pushUsageScreen(accounts, usage, settings, { force = false } = {}) {
  const epd = settings.epd || {};
  if (!epd.enabled) throw new Error("墨水屏推送未启用");
  if (!epd.clientId || !epd.clientSecret) throw new Error("缺少 Client ID / Client Secret");
  if (!epd.deviceId) throw new Error("缺少设备 ID（可先获取设备列表选择）");

  const dims = await resolveScreenDims(epd);
  // 推送频率与轮询间隔复用：设备刷新周期 = 读取间隔向上取整到分钟（1–120）
  const refreshMinutes = deriveRefreshMinutes(settings);
  const useCustom = !!(epd.template && String(epd.template).trim());
  const autoStr = JSON.stringify({ components: buildTemplateComponents(accounts, usage, dims, refreshMinutes) });
  const baseStr = useCustom
    ? String(epd.template)
    : autoStr;

  // 自定义模板优先；非法 JSON / 缺 components / 渲染失败 → 回退自动布局（屏幕不断更），错误随返回值上报
  let templateError = "";
  let components;
  if (useCustom) {
    try {
      components = renderTemplateComponents(String(epd.template), accounts, usage);
    } catch (e) {
      templateError = e.message;
    }
  }
  if (!components) {
    components = renderTemplateComponents(autoStr, accounts, usage);
  }

  // 变化检测：同一内容用固定时间渲染（更新时间归零），避免时间戳造成「每次都变了」；
  // 模板有问题时按自动布局内容比对（首次回退推送之后，后续内容相同会自动跳过）
  const stableSrc = templateError ? autoStr : baseStr;
  const stable = renderTemplateComponents(stableSrc, accounts, usage, 0);
  const hash = crypto.createHash("sha256").update(JSON.stringify(stable)).digest("hex");
  const state = loadPushState();
  if (!force && state.hash === hash && !templateError) {
    console.log("[epd] 内容无变化，跳过推送");
    return { dims, rows: components.length, skipped: true, templateError };
  }
  await pushScreen(epd, epd.deviceId, refreshMinutes, components);
  savePushState({ hash, at: Date.now() });
  if (templateError) console.warn(`[epd] 自定义模板不可用（${templateError}），已按自动布局推送`);
  return { dims, rows: components.length, templated: useCustom && !templateError, templateError };
}

/** 推送频率与读取间隔复用：秒 → 分钟（1–120） */
export function deriveRefreshMinutes(settings) {
  const sec = Number(settings && settings.pollIntervalSec) || 300;
  return Math.min(120, Math.max(1, Math.round(sec / 60)));
}

/* ── 内容模板：用户 JSON 里的 {变量} 替换 ──
 *
 * 变量（不带序号 = 第一个有此数据的账号；带序号 = 指定账号，如 {2.周余量}）：
 *   {套餐名} {供应商} {5小时余量} {周余量} {5小时重置日期} {周重置时间} {账号余额}
 */
const RESET_FMT_TZ_OFFSET = 8 * 3600_000; // 展示用东八区

function fmtResetDateTime(ms) {
  if (ms == null) return "无重置";
  const d = new Date(ms + RESET_FMT_TZ_OFFSET);
  return `${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function buildVarMap(accounts, usage, now = Date.now()) {
  const map = {};       // "套餐名" / "1.套餐名"
  const perAccount = [];
  accounts.forEach((a, idx) => {
    const prov = getProvider(a.providerId);
    const u = usage[a.id];
    const meters = (u && u.ok && Array.isArray(u.meters)) ? u.meters : [];
    const find = (key) => meters.find((m) => m.key === key) || null;
    const m5 = find("5h"), mw = find("weekly"), mm = find("monthly");
    const remPct = (m) => m ? `${Math.round(100 - Math.min(100, Math.max(0, Number(m.usedPct) || 0)))}%` : "";
    // 额度池（credit）取值：优先 key=credit，否则第一个带总额的 credit 指标（如 Kimi 的 5h/weekly 额度池）
    const credit = meters.find((m) => m.unit === "credit" && m.key === "credit")
      || meters.find((m) => m.unit === "credit" && Number(m.total) > 0)
      || null;
    const vals = {
      "套餐名": a.label || "",
      "账号名": a.label || "", // {账号名} = {套餐名} 别名
      "供应商": prov ? prov.name : a.providerId,
      "5小时余量": remPct(find("5h")),
      "周余量": remPct(find("weekly")),
      "月余量": remPct(find("monthly")),
      "5小时额度": remPct(find("5h")),
      "周额度": remPct(find("weekly")),
      "月额度": remPct(find("monthly")),
      "5小时重置日期": fmtResetDateTime((find("5h") || {}).resetAt),
      "周重置时间": fmtResetDateTime((find("weekly") || {}).resetAt),
      "账号余额": (() => { const mb = find("balance"); return mb ? String(Math.round((Number(mb.remaining) || 0) * 100) / 100) : ""; })(),
      "额度剩余": credit ? String(credit.remaining ?? "") : "",
      "额度总额": credit ? String(credit.total ?? "") : "",
      // 进度条填充像素宽（内宽 100px，已用% 1:1），供模板里 RECT 的 width 使用（数字类型）
      "5小时条": m5 ? usedPctInt(m5) : "",
      "周条": mw ? usedPctInt(mw) : "",
      "月条": mm ? usedPctInt(mm) : "",
    };
    perAccount.push(vals);
    for (const [k, v] of Object.entries(vals)) map[`${idx + 1}.${k}`] = v;
  });
  // 不带序号 = 第一个有此数据的账号
  for (const key of ["套餐名", "账号名", "供应商", "5小时余量", "周余量", "月余量", "5小时额度", "周额度", "月额度", "5小时重置日期", "周重置时间", "账号余额", "额度剩余", "额度总额", "5小时条", "周条", "月条"]) {
    map[key] = (perAccount.find((v) => v[key] !== "") || {})[key] || "";
  }
  const d = new Date(now);
  map["更新时间"] = `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return map;
}


/** 渲染用户提供的 components JSON 模板：递归替换所有字符串值中的 {变量} */
export function renderTemplateComponents(templateStr, accounts, usage, now = Date.now()) {
  let parsed;
  try {
    parsed = JSON.parse(String(templateStr));
  } catch (e) {
    throw new Error(`内容模板不是合法 JSON：${e.message}`);
  }
  if (!parsed || !Array.isArray(parsed.components)) {
    throw new Error("内容模板缺少 components 数组");
  }
  const map = buildVarMap(accounts, usage, now);
  // 整串恰为一个占位符 → 返回原始值（保留数字类型，供 width 等几何字段使用）；
  // 嵌在文本里 → 字符串替换，变量无数据替换为空串
  const sub = (s) => {
    const whole = /^\{([^{}]+)\}$/.exec(s);
    if (whole) {
      const k = whole[1].trim();
      return k in map ? map[k] : "";
    }
    return s.replace(/\{([^{}]+)\}/g, (raw, key) => {
      const v = map[key.trim()];
      return v === undefined ? "" : v;
    });
  };
  const walk = (node) => {
    if (typeof node === "string") return sub(node);
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") {
      const out = {};
      for (const [k, v] of Object.entries(node)) out[k] = walk(v);
      return out;
    }
    return node;
  };
  const rendered = walk(parsed);
  const components = (Array.isArray(rendered.components) ? rendered.components : []).filter((c) => {
    if (!c || typeof c !== "object") return false;
    if (c.type === "TEXT" && String(c.data ?? "").trim() === "") return false; // 变量无数据 → 空文本剔除
    for (const k of ["x", "y", "width", "height"]) {
      const v = c[k];
      if (v === undefined) continue;
      if (String(v).trim() === "" || !Number.isFinite(Number(v))) return false; // 变量无数据（空串）或非数字 → 剔除
    }
    // 颜色变量无数据 → 空串会被平台 90010 拒绝，回退默认黑色
    if (typeof c.color === "string" && c.color.trim() === "") c.color = "0x0000";
    return true;
  });
  return components;
}
