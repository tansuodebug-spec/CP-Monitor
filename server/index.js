/**
 * index.js — LLM 用量监控后端
 *
 * 职责：静态托管 web/ 仪表盘 + REST API + 定时轮询 + 告警联动。
 * 零依赖（Node ≥ 22.5，使用内置 fetch / AbortSignal.timeout / crypto / node:sqlite）。
 *
 * 启动：npm start  或  node server/index.js [端口]
 *   端口：命令行参数或 PORT 环境变量，默认 5590
 *   监听：0.0.0.0（局域网可访问；凭据明文存 data/monitor.db，请自行注意网络环境）
 */
"use strict";

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  loadSettings, saveSettings,
  loadAccounts, saveAccounts,
  loadUsage, saveUsage,
  loadAlertLog, clearAlertLog,
} from "./store.js";
import { sendMarkdown } from "./dingtalk.js";
import { getProvider, providerSummaries, maskKey } from "./providers/index.js";
import { publicMeta, scrubSecrets } from "./redact.js";
import { buildAlertContent, evaluateAccount, thresholdFor } from "./alerts.js";
import { createScheduler } from "./scheduler.js";
import { pushUsageScreen, listDevices, deriveRefreshMinutes, buildTemplateComponents, renderTemplateComponents, resolveScreenDims } from "./epd.js";
import { createTestScheduler, normalizeTest, nextRunAt } from "./testScheduler.js";
import { recordPoints, getHistory, forget as forgetHistory, flush as flushHistory } from "./history.js";

// 用量历史查询的合法区间
const HISTORY_RANGES = { "24h": 86_400_000, "3d": 3 * 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_DIR = path.join(ROOT, "web");
const PORT = Number(process.argv[2] || process.env.PORT || 5590);
const HOST = process.env.HOST || "0.0.0.0";

// ───────────────────────── 内存态（启动时加载，变更即落盘） ─────────────────────────
const settings = loadSettings();
let accounts = loadAccounts();
let usage = loadUsage(); // accountId -> 最近一次快照（前端刷新可恢复进度条的根基）

function persistAccounts() { saveAccounts(accounts); }

function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

/** 账号级阈值归一化：按供应商指标补全缺省值（阈值挂在账号上，各账号计费不同） */
function normalizeThresholds(provider, input) {
  const out = {};
  for (const def of provider.meters) {
    const v = Number(input && input[def.key]);
    out[def.key] = Number.isFinite(v) ? v : def.thresholdDefault;
  }
  return out;
}

function publicAccount(account) {
  const provider = getProvider(account.providerId);
  const cred = account.credentials || {};
  const thresholds = {};
  if (provider) {
    for (const def of provider.meters) thresholds[def.key] = thresholdFor(account, def);
  }
  const test = normalizeTest(account.test);
  // keyOverride 是明文密钥，只回传「是否已设置」；前端表单同样不回显
  const testView = { ...test };
  delete testView.keyOverride;
  return {
    id: account.id,
    providerId: account.providerId,
    label: account.label,
    createdAt: account.createdAt,
    maskedKey: maskKey(cred.apiKey || cred.accessToken),
    providerName: provider ? provider.name : account.providerId,
    thresholds,
    test: testView,
    hasKeyOverride: !!test.keyOverride,
    testNextAt: nextRunAt(test),
    testResult: testScheduler.getResult(account.id),
    usage: usage[account.id] || null,
  };
}

const SERVER_STARTED_AT = Date.now();

/**
 * 对外设置视图：密钥类字段只回传「是否已配置」，不把明文发给浏览器或任何 HTTP 客户端。
 * 前端据此把输入框留空并提示「已配置，留空保持不变」，写入口见 patchSettings。
 */
function publicSettings() {
  const n = settings.notify || {};
  const e = settings.epd || {};
  const { token, secret, ...notifyView } = n;
  const { clientSecret, ...epdView } = e;
  return {
    ...settings,
    notify: { ...notifyView, hasToken: !!token, hasSecret: !!secret },
    epd: { ...epdView, hasClientSecret: !!clientSecret },
  };
}

/** 密钥类字段：请求里留空 / 未提供 = 保持原值（前端不回显，保存时必然回传空串） */
const SECRET_KEYS = { notify: ["token", "secret"], epd: ["clientSecret"] };

function patchSettings(cur, patch, secretKeys) {
  const next = { ...cur };
  for (const [k, v] of Object.entries(patch)) {
    if (secretKeys.includes(k) && !String(v ?? "").trim()) continue; // 留空 = 不修改
    next[k] = v;
  }
  return next;
}

function stateBody() {
  return {
    now: Date.now(),
    process: { pid: process.pid, startedAt: SERVER_STARTED_AT, nodeVersion: process.version },
    providers: providerSummaries(),
    settings: publicSettings(),
    scheduler: scheduler.status(),
    accounts: accounts.map(publicAccount),
    alerts: loadAlertLog().slice(0, 30),
  };
}

// ───────────────────────── 拉取 + 记录 + 告警 ─────────────────────────
async function fetchAndRecord(account) {
  const provider = getProvider(account.providerId);
  let result;
  if (!provider) {
    result = { ok: false, error: `未知供应商：${account.providerId}` };
  } else {
    try {
      result = await provider.fetch(account, { persistAccounts });
    } catch (e) {
      result = { ok: false, error: `适配器异常：${e.message}` };
    }
  }
  const snapshot = {
    ok: !!result.ok,
    // 上游错误体原样回传（HTTP 4xx/5xx 的 body 会被拼进 error），出门前擦一遍密钥
    error: scrubSecrets(result.error || "", account),
    status: result.status,
    meters: Array.isArray(result.meters) ? result.meters : [],
    meta: publicMeta(result.meta),
    fetchedAt: Date.now(),
  };
  usage[account.id] = snapshot;
  saveUsage(usage);
  if (snapshot.ok && snapshot.meters.length > 0) recordPoints(account.id, snapshot.meters);
  if (snapshot.ok) console.log(`[poll] ${account.label}（${provider ? provider.name : account.providerId}）ok · ${snapshot.meters.map(m => `${m.name} ${m.unit === "currency" ? m.remaining : (Number(m.usedPct) || 0).toFixed(1) + "%"}`).join("，") || "无指标"}`);
  else console.warn(`[poll] ${account.label} 失败: ${snapshot.error}`);
  if (await evaluateAccount(account, snapshot, settings)) saveSettings(settings);
  return snapshot;
}

async function runAll() {
  if (accounts.length === 0) return;
  await Promise.all(accounts.map(fetchAndRecord));
  // 轮询完成后同步墨水屏（失败只记日志，不影响用量采集）；内容无变化自动跳过
  if (settings.epd && settings.epd.enabled) {
    try {
      const r = await pushUsageScreen(accounts, usage, settings, { force: false });
      console.log(r.skipped
        ? "[epd] 内容无变化，跳过推送"
        : `[epd] 已推送 ${r.rows} 行到 ${settings.epd.deviceId}（${r.dims.w}×${r.dims.h}）`);
      if (r.templateError) console.warn(`[epd] 自定义模板不可用（${r.templateError}），已按自动布局推送`);
    } catch (e) {
      console.warn(`[epd] 推送失败: ${e.message}`);
    }
  }
}

/** 阈值/开关变更后，对已存快照立即重判（无需等下一轮询） */
async function reevaluateAll() {
  let changed = false;
  for (const acc of accounts) {
    if (await evaluateAccount(acc, usage[acc.id], settings)) changed = true;
  }
  if (changed) saveSettings(settings);
}

const scheduler = createScheduler({
  intervalSec: () => settings.pollIntervalSec,
  paused: () => settings.paused,
  runAll,
});

// 定时模型调用测试（账号级开关/时间/周期/提示词，结果存 data/monitor.db 的 tests 表）
const testScheduler = createTestScheduler({ getAccounts: () => accounts });

// ───────────────────────── HTTP 基础设施 ─────────────────────────
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function sendJSON(res, code, obj) {
  const buf = Buffer.from(JSON.stringify(obj), "utf8");
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Content-Length": buf.length });
  res.end(buf);
}

function readBody(req, limit = 1 << 20) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("请求体过大")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch (e) { reject(new Error("JSON 解析失败：" + e.message)); }
    });
    req.on("error", reject);
  });
}

function serveStatic(res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  const file = path.normalize(path.join(WEB_DIR, rel));
  if (!file.startsWith(WEB_DIR + path.sep) && file !== WEB_DIR) {
    res.writeHead(403).end();
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("404 Not Found");
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(buf);
  });
}

// ───────────────────────── API 路由 ─────────────────────────
const routes = [
  ["GET", /^\/api\/providers$/, async () => ({ ok: true, providers: providerSummaries() })],

  ["GET", /^\/api\/state$/, async () => stateBody()],

  ["POST", /^\/api\/accounts$/, async (m, req) => {
    const body = await readBody(req);
    const provider = getProvider(body.providerId);
    if (!provider) throw newHttpError(400, `未知订阅类型：${body.providerId}`);
    const fields = body.fields || {};
    let label = String(body.label || "").trim();
    let credentials;

    if (provider.parseImport) {
      // Kiro / Codex 这类复杂凭据：粘贴导出 JSON，由供应商解析
      // 导入字段 = 表单里第一个 textarea（各家的 parseImport 自己容错）
      const importKey = (provider.form.find((f) => f.type === "textarea") || {}).key || "json";
      const parsed = provider.parseImport(fields[importKey] || "");
      if (!parsed) throw newHttpError(400, `无法解析${provider.name}的凭据 JSON：请粘贴完整的导出文件内容（必须是合法 JSON）`);
      credentials = parsed.credentials;
      if (!label) label = parsed.label;
    } else {
      credentials = {};
      for (const f of provider.form) {
        const v = String(fields[f.key] ?? "").trim();
        if (f.required && !v) throw newHttpError(400, `请填写${f.label}`);
        credentials[f.key] = v || f.default || "";
      }
    }
    if (!label) label = `${provider.name} 账号`;

    const account = {
      id: uid(), providerId: provider.id, label, createdAt: Date.now(),
      credentials,
      thresholds: normalizeThresholds(provider, body.thresholds),
      test: normalizeTest(body.test),
    };
    accounts.push(account);
    persistAccounts();
    await fetchAndRecord(account); // 建立即查，前端马上能看到数据
    return { ok: true, account: publicAccount(account) };
  }],

  ["PUT", /^\/api\/accounts\/([\w-]+)$/, async (m, req) => {
    const account = accounts.find(a => a.id === m[1]);
    if (!account) throw newHttpError(404, "账号不存在");
    const provider = getProvider(account.providerId);
    const body = await readBody(req);
    const fields = body.fields || {};

    if (body.label != null) {
      const label = String(body.label).trim();
      if (label) account.label = label;
    }
    if (body.thresholds && typeof body.thresholds === "object") {
      account.thresholds = normalizeThresholds(provider, body.thresholds);
    }
    if (body.test && typeof body.test === "object") {
      const prev = account.test ? normalizeTest(account.test) : null;
      const next = normalizeTest(body.test);
      // 编辑对话框不回显覆盖密钥：留空 = 保持原值
      if (!next.keyOverride && prev && prev.keyOverride) next.keyOverride = prev.keyOverride;
      account.test = next;
    }

    if (provider.parseImport) {
      const importKey = (provider.form.find((f) => f.type === "textarea") || {}).key || "json";
      const text = String(fields[importKey] || "").trim();
      if (text) {
        const parsed = provider.parseImport(text);
        if (!parsed) throw newHttpError(400, `无法解析${provider.name}的凭据 JSON，请粘贴完整的导出文件内容`);
        account.credentials = parsed.credentials;
      } // 留空 = 保持原凭据
    } else {
      for (const f of provider.form) {
        const v = String(fields[f.key] ?? "").trim();
        if (v) account.credentials[f.key] = v; // 密钥类留空 = 不修改
        else if (f.type === "select") account.credentials[f.key] = account.credentials[f.key] || f.default || "";
      }
    }
    persistAccounts();
    await fetchAndRecord(account);
    return { ok: true, account: publicAccount(account) };
  }],

  ["DELETE", /^\/api\/accounts\/([\w-]+)$/, async (m) => {
    const account = accounts.find(a => a.id === m[1]);
    if (!account) throw newHttpError(404, "账号不存在");
    accounts = accounts.filter(a => a.id !== m[1]);
    delete usage[m[1]];
    testScheduler.forget(m[1]);
    forgetHistory(m[1]);
    for (const k of Object.keys(settings.armed)) {
      if (k.startsWith(m[1] + "|")) delete settings.armed[k];
    }
    persistAccounts();
    saveUsage(usage);
    saveSettings(settings);
    return { ok: true };
  }],

  ["POST", /^\/api\/accounts\/([\w-]+)\/refresh$/, async (m) => {
    const account = accounts.find(a => a.id === m[1]);
    if (!account) throw newHttpError(404, "账号不存在");
    const snapshot = await fetchAndRecord(account);
    return { ok: true, usage: snapshot };
  }],

  ["POST", /^\/api\/accounts\/([\w-]+)\/test-now$/, async (m) => {
    const account = accounts.find(a => a.id === m[1]);
    if (!account) throw newHttpError(404, "账号不存在");
    account.test = normalizeTest(account.test);
    const rec = await testScheduler.testNow(account);
    return { ok: true, result: rec };
  }],

  ["GET", /^\/api\/accounts\/([\w-]+)\/history$/, async (m, req, u) => {
    const account = accounts.find(a => a.id === m[1]);
    if (!account) throw newHttpError(404, "账号不存在");
    const rangeMs = HISTORY_RANGES[u.searchParams.get("range")] || HISTORY_RANGES["7d"];
    return { ok: true, points: getHistory(account.id, rangeMs) };
  }],

  ["POST", /^\/api\/refresh-all$/, async () => {
    await runAll();
    return { ok: true };
  }],

  ["PUT", /^\/api\/settings$/, async (m, req) => {
    const body = await readBody(req);
    if (body.pollIntervalSec != null) settings.pollIntervalSec = Math.min(3600, Math.max(15, Number(body.pollIntervalSec) || 60));
    if (body.paused != null) settings.paused = !!body.paused;
    if (body.notify && typeof body.notify === "object") {
      settings.notify = patchSettings(settings.notify, body.notify, SECRET_KEYS.notify);
      // 开关/机器人配置变更后，对已存快照立即重判（无需等下一轮询）
      await reevaluateAll();
    }
    if (body.epd && typeof body.epd === "object") {
      settings.epd = patchSettings(settings.epd, body.epd, SECRET_KEYS.epd);
    }
    saveSettings(settings);
    scheduler.reschedule();
    return { ok: true, settings: publicSettings() };
  }],

  ["POST", /^\/api\/epd\/devices$/, async (m, req) => {
    const body = await readBody(req);
    if (body.epd && typeof body.epd === "object") {
      settings.epd = patchSettings(settings.epd, body.epd, SECRET_KEYS.epd);
      saveSettings(settings);
    }
    const epd = settings.epd;
    if (!epd.clientId || !epd.clientSecret) throw newHttpError(400, "请先填写 Client ID / Client Secret");
    try {
      const devices = await listDevices(epd);
      return {
        ok: true,
        devices: devices.map((d) => ({
          deviceId: d.deviceId,
          deviceName: d.deviceName || "",
          type: d.type || "",
          connectStatus: d.connectStatus || "",
        })),
      };
    } catch (e) {
      throw newHttpError(502, `获取设备列表失败：${e.message}`);
    }
  }],

  ["POST", /^\/api\/epd\/layout$/, async (m) => {
    const epd = settings.epd;
    const dims = await resolveScreenDims(epd).catch(() => ({ w: 400, h: 300 }));
    const refresh = deriveRefreshMinutes(settings);
    const tplComps = buildTemplateComponents(accounts, usage, dims, refresh, Date.now(), { vars: true });
    return {
      ok: true,
      components: renderTemplateComponents(JSON.stringify({ components: tplComps }), accounts, usage),
      template: JSON.stringify({ components: tplComps }, null, 2),
      dims,
    };
  }],

  ["POST", /^\/api\/epd\/push$/, async (m, req) => {
    const body = await readBody(req);
    if (body.epd && typeof body.epd === "object") {
      settings.epd = patchSettings(settings.epd, body.epd, SECRET_KEYS.epd);
      saveSettings(settings);
    }
    try {
      const r = await pushUsageScreen(accounts, usage, settings);
      const refresh = deriveRefreshMinutes(settings);
      const src = r.templated ? "自定义模板" : "自动布局";
      let message = `已推送（${src}）到 ${settings.epd.deviceId}（屏幕 ${r.dims.w}×${r.dims.h}），推送频率与读取间隔一致（约 ${refresh} 分钟）`;
      // 模板有问题时 pushUsageScreen 已自动回退自动布局，这里把原因带上
      if (r.templateError) message = `⚠ 自定义模板不可用（${r.templateError}），本次已按自动布局推送。请修正模板或清空模板框。`;
      return { ok: true, message, warning: r.templateError || "" };
    } catch (e) {
      throw newHttpError(502, `墨水屏推送失败：${e.message}`);
    }
  }],

  ["POST", /^\/api\/notify\/test$/, async (m, req) => {
    const body = await readBody(req);
    if (body.notify && typeof body.notify === "object") {
      settings.notify = patchSettings(settings.notify, body.notify, SECRET_KEYS.notify);
      saveSettings(settings);
    }
    // 用 GLM 5 小时窗口造一条示例越线数据，直观看到模板真实排版
    const provider = getProvider("glm");
    const def = provider.meters[0];
    const thr = def.thresholdDefault;
    const sample = { key: def.key, name: def.name, unit: "percent", usedPct: Math.min(99.9, thr + 2.5), resetAt: Date.now() + 3 * 3600_000 };
    const content = buildAlertContent(settings, provider, { label: (accounts[0] && accounts[0].label) || "示例账号" }, sample, thr);
    try {
      await sendMarkdown(settings.notify, "【测试】" + content.title, content.body);
      return { ok: true, message: "已送达（errcode 0），请到钉钉群确认" };
    } catch (e) {
      throw newHttpError(502, "发送失败：" + e.message);
    }
  }],

  ["DELETE", /^\/api\/alerts$/, async () => {
    return { ok: true, alerts: clearAlertLog() };
  }],
];

function newHttpError(code, message) {
  const e = new Error(message);
  e.httpCode = code;
  return e;
}

async function handleAPI(req, res, pathname, u) {
  for (const [method, re, handler] of routes) {
    if (req.method !== method) continue;
    const m = pathname.match(re);
    if (!m) continue;
    try {
      const out = await handler(m, req, u);
      sendJSON(res, 200, out);
    } catch (e) {
      sendJSON(res, e.httpCode || 500, { ok: false, error: e.message });
    }
    return true;
  }
  return false;
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://localhost");
  if (u.pathname.startsWith("/api/")) {
    handleAPI(req, res, u.pathname, u).then((matched) => {
      if (!matched) sendJSON(res, 404, { ok: false, error: "接口不存在：" + u.pathname });
    }).catch((e) => {
      try { sendJSON(res, 500, { ok: false, error: e.message }); } catch { /* 已响应 */ }
    });
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405).end();
    return;
  }
  serveStatic(res, u.pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`[llm-monitor] 已启动: http://127.0.0.1:${PORT}  （监听 ${HOST}，局域网可用本机 IP 访问）`);
  console.log(`[llm-monitor] 账号 ${accounts.length} 个 · 轮询间隔 ${settings.pollIntervalSec}s${settings.paused ? " · 已暂停" : ""} · 数据库 data/monitor.db`);
  // 启动立即轮询一次，随后按周期自排（暂停状态下不轮询，沿用上次快照）
  if (!settings.paused && accounts.length > 0) scheduler.runNow();
  testScheduler.start(); // 分钟级模型调用测试调度（与用量轮询相互独立）
});

process.on("SIGINT", () => {
  flushHistory();
  console.log("\n[llm-monitor] 已停止");
  process.exit(0);
});
