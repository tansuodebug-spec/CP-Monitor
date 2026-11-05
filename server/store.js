/**
 * store.js — SQLite 持久化（底层为 db.js 的 data/monitor.db）
 *
 * 表：accounts / settings / usage / alerts / tests（结构见 db.js 头注释）。
 * 与旧版 JSON 存储保持相同的导出 API 和「整体读改写」语义，调用方无感知；
 * 单进程单线程访问，无并发写问题，SQLite WAL 下写即持久，无需临时文件替换。
 */
"use strict";

import { db, DATA_DIR } from "./db.js";

export { DATA_DIR };

const ALERT_LOG_MAX = 50;

export const DEFAULT_ALERT_TITLE = "LLM 用量告警 · {账号}";
export const DEFAULT_ALERT_TEMPLATE = [
  "## 🔴 LLM 用量告警",
  "",
  "- 供应商：{供应商}",
  "- 账号：{账号}",
  "- 窗口：{窗口}",
  "- 已用：{已用}（阈值 {阈值}）",
  "- 剩余：{剩余}",
  "- 重置：{重置}",
  "- 时间：{时间}",
].join("\n");

function defaultSettings() {
  return {
    pollIntervalSec: 60,
    paused: false,
    notify: {
      enabled: false,
      token: "",
      mode: "keyword", // keyword | sign | both
      keyword: "",
      secret: "",
      title: DEFAULT_ALERT_TITLE,
      template: DEFAULT_ALERT_TEMPLATE,
    },
    // 告警阈值挂在各账号上（account.thresholds），此处只保留越线去重状态
    armed: {}, // "accountId|meterKey" -> true(已推待回落) / false(已回落)
    // 墨水屏推送（mozhioffice openapi）；template = 自定义 components JSON（{变量} 占位，空=自动布局）
    epd: {
      enabled: false,
      env: "test", // test | prod
      appId: "",
      clientId: "",
      clientSecret: "",
      deviceId: "",
      refreshMinutes: 30,
      template: "",
    },
  };
}

const stmt = {
  getSettings: db.prepare("SELECT data FROM settings WHERE id = 1"),
  setSettings: db.prepare("INSERT INTO settings (id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data"),
  allAccounts: db.prepare("SELECT data FROM accounts ORDER BY rowid"),
  clearAccounts: db.prepare("DELETE FROM accounts"),
  insAccount: db.prepare("INSERT INTO accounts (id, provider_id, label, created_at, data) VALUES (?, ?, ?, ?, ?)"),
  allUsage: db.prepare("SELECT account_id, ok, error, status, meters, meta, fetched_at FROM usage"),
  clearUsage: db.prepare("DELETE FROM usage"),
  insUsage: db.prepare("INSERT INTO usage (account_id, ok, error, status, meters, meta, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)"),
  latestAlerts: db.prepare("SELECT seq, at, account_label, provider_id, provider_name, meter_name, summary, ok, error FROM alerts ORDER BY at DESC, seq DESC LIMIT ?"),
  insAlert: db.prepare("INSERT INTO alerts (at, account_label, provider_id, provider_name, meter_name, summary, ok, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
  trimAlerts: db.prepare("DELETE FROM alerts WHERE seq NOT IN (SELECT seq FROM alerts ORDER BY at DESC, seq DESC LIMIT ?)"),
  clearAlerts: db.prepare("DELETE FROM alerts"),
  allTests: db.prepare("SELECT account_id, last_fired_key, last, history FROM tests"),
  clearTests: db.prepare("DELETE FROM tests"),
  insTest: db.prepare("INSERT INTO tests (account_id, last_fired_key, last, history) VALUES (?, ?, ?, ?)"),
};

function tx(fn) {
  db.exec("BEGIN");
  try {
    fn();
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* 事务未开启 */ }
    throw e;
  }
}

// ── 设置 ──
export function loadSettings() {
  const row = stmt.getSettings.get();
  const saved = row ? JSON.parse(row.data) : {};
  const d = defaultSettings();
  return {
    ...d,
    ...saved,
    notify: { ...d.notify, ...(saved.notify || {}) },
    epd: { ...d.epd, ...(saved.epd || {}) },
    armed: saved.armed && typeof saved.armed === "object" ? saved.armed : {},
  };
}
export function saveSettings(s) { stmt.setSettings.run(JSON.stringify(s)); }

// ── 账号（data 列存完整账号 JSON，凭据/阈值/测试配置及供应商附加字段原样保留） ──
export function loadAccounts() {
  return stmt.allAccounts.all().map((r) => JSON.parse(r.data));
}
export function saveAccounts(list) {
  tx(() => {
    stmt.clearAccounts.run();
    for (const a of list) {
      stmt.insAccount.run(
        String(a.id), String(a.providerId || ""), String(a.label || ""),
        Number.isFinite(a.createdAt) ? a.createdAt : null, JSON.stringify(a)
      );
    }
  });
}

// ── 用量快照：accountId -> { ok, error, status, meters, meta, fetchedAt } ──
export function loadUsage() {
  const map = {};
  for (const r of stmt.allUsage.all()) {
    map[r.account_id] = {
      ok: !!r.ok,
      error: r.error,
      status: r.status == null ? undefined : r.status,
      meters: JSON.parse(r.meters),
      meta: JSON.parse(r.meta),
      fetchedAt: r.fetched_at,
    };
  }
  return map;
}
export function saveUsage(map) {
  tx(() => {
    stmt.clearUsage.run();
    for (const [accountId, s] of Object.entries(map)) {
      if (!s || typeof s !== "object") continue;
      stmt.insUsage.run(
        accountId, s.ok ? 1 : 0, String(s.error || ""),
        Number.isFinite(s.status) ? s.status : null,
        JSON.stringify(Array.isArray(s.meters) ? s.meters : []),
        JSON.stringify(s.meta && typeof s.meta === "object" ? s.meta : {}),
        Number(s.fetchedAt) || 0
      );
    }
  });
}

// ── 告警记录（新的在前；SQLite 为唯一数据源，无需内存缓存） ──
function rowToAlert(r) {
  return {
    at: r.at,
    accountLabel: r.account_label,
    providerId: r.provider_id,
    providerName: r.provider_name,
    meterName: r.meter_name,
    summary: r.summary,
    ok: !!r.ok,
    error: r.error,
  };
}
export function loadAlertLog() {
  return stmt.latestAlerts.all(ALERT_LOG_MAX).map(rowToAlert);
}
export function appendAlertLog(entry) {
  stmt.insAlert.run(
    Number(entry.at) || Date.now(), String(entry.accountLabel || ""), String(entry.providerId || ""),
    String(entry.providerName || ""), String(entry.meterName || ""), String(entry.summary || ""),
    entry.ok ? 1 : 0, String(entry.error || "")
  );
  stmt.trimAlerts.run(ALERT_LOG_MAX);
  return loadAlertLog();
}
export function clearAlertLog() {
  stmt.clearAlerts.run();
  return [];
}

// ── 模型调用测试结果：accountId -> { lastFiredKey, last, history[≤20] } ──
export function loadTests() {
  const map = {};
  for (const r of stmt.allTests.all()) {
    map[r.account_id] = {
      lastFiredKey: r.last_fired_key,
      last: r.last ? JSON.parse(r.last) : null,
      history: JSON.parse(r.history),
    };
  }
  return map;
}
export function saveTests(map) {
  tx(() => {
    stmt.clearTests.run();
    for (const [accountId, t] of Object.entries(map)) {
      if (!t || typeof t !== "object") continue;
      stmt.insTest.run(
        accountId, String(t.lastFiredKey || ""),
        t.last ? JSON.stringify(t.last) : null,
        JSON.stringify(Array.isArray(t.history) ? t.history : [])
      );
    }
  });
}
