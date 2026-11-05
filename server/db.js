/**
 * db.js — SQLite 持久化（Node ≥ 22.5 内置 node:sqlite，保持零依赖）
 *
 * 单库文件 data/monitor.db（WAL 模式；单进程同步访问，无并发写问题）。表结构：
 *   settings       系统设置（单行 JSON，含 notify / epd / armed）
 *   accounts       账号（id / provider_id / label / created_at 列 + data 完整 JSON，
 *                  凭据等全部字段原样保留，供应商轮换 token 直接改 data）
 *   usage          每账号最近一次用量快照（meters / meta 为 JSON）
 *   alerts         告警记录（保留最新 50 条，新的在前）
 *   tests          定时模型调用测试结果（last / history 为 JSON，history ≤ 20 条）
 *   history_points 用量时间序列（account_id + t + meters JSON，保留 30 天）
 *   kv             杂项状态（墨水屏 token 缓存、推送去重状态）
 *   meta           内部标记（JSON → SQLite 迁移完成标记）
 *
 * 首次启动检测到旧版 data/*.json 时自动迁移入库，原文件移入 data/json-backup/ 留档。
 */
"use strict";

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = path.join(ROOT, "data");
export const DB_FILE = path.join(DATA_DIR, "monitor.db");

fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(DB_FILE);
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA synchronous = NORMAL");

db.exec(`
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS settings (
  id   INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  id          TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL DEFAULT '',
  label       TEXT NOT NULL DEFAULT '',
  created_at  INTEGER,
  data        TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS usage (
  account_id TEXT PRIMARY KEY,
  ok         INTEGER NOT NULL DEFAULT 0,
  error      TEXT NOT NULL DEFAULT '',
  status     INTEGER,
  meters     TEXT NOT NULL DEFAULT '[]',
  meta       TEXT NOT NULL DEFAULT '{}',
  fetched_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS alerts (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  at            INTEGER NOT NULL,
  account_label TEXT NOT NULL DEFAULT '',
  provider_id   TEXT NOT NULL DEFAULT '',
  provider_name TEXT NOT NULL DEFAULT '',
  meter_name    TEXT NOT NULL DEFAULT '',
  summary       TEXT NOT NULL DEFAULT '',
  ok            INTEGER NOT NULL DEFAULT 0,
  error         TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS tests (
  account_id     TEXT PRIMARY KEY,
  last_fired_key TEXT NOT NULL DEFAULT '',
  last           TEXT,
  history        TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS history_points (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  t          INTEGER NOT NULL,
  meters     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_history_points_account_t ON history_points (account_id, t);
CREATE TABLE IF NOT EXISTS kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

/** kv 读取（key 不存在返回 null） */
export function kvGet(key) {
  const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(key);
  if (!row) return null;
  try { return JSON.parse(row.value); } catch { return null; }
}

/** kv 写入（value 任意可 JSON 序列化值） */
export function kvSet(key, value) {
  db.prepare(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(key, JSON.stringify(value ?? null));
}

// ───────────────────────── 旧版 JSON 一次性迁移 ─────────────────────────
const JSON_SOURCES = [
  "accounts.json", "settings.json", "usage.json", "alerts.json",
  "tests.json", "history.json", "epd-token.json", "epd-push.json",
];

function readJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return undefined; }
}

function migrateFromJSON() {
  if (db.prepare("SELECT value FROM meta WHERE key = 'json_migrated'").get()) return;

  const present = JSON_SOURCES.filter((n) => fs.existsSync(path.join(DATA_DIR, n)));
  if (present.length === 0) {
    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('json_migrated', '1')").run();
    return;
  }

  console.log(`[db] 检测到旧版 JSON 数据（${present.join("、")}），迁移到 SQLite …`);
  const counts = {};
  const stmtSetMeta = db.prepare("INSERT INTO meta (key, value) VALUES ('json_migrated', '1')");
  const stmtInsAccount = db.prepare(
    "INSERT OR REPLACE INTO accounts (id, provider_id, label, created_at, data) VALUES (?, ?, ?, ?, ?)"
  );
  const stmtSetSettings = db.prepare(
    "INSERT INTO settings (id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data"
  );
  const stmtInsUsage = db.prepare(
    "INSERT OR REPLACE INTO usage (account_id, ok, error, status, meters, meta, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  const stmtInsAlert = db.prepare(
    "INSERT INTO alerts (at, account_label, provider_id, provider_name, meter_name, summary, ok, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  );
  const stmtInsTest = db.prepare(
    "INSERT OR REPLACE INTO tests (account_id, last_fired_key, last, history) VALUES (?, ?, ?, ?)"
  );
  const stmtInsPoint = db.prepare(
    "INSERT INTO history_points (account_id, t, meters) VALUES (?, ?, ?)"
  );

  db.exec("BEGIN");
  try {
    const accounts = readJSON(path.join(DATA_DIR, "accounts.json"));
    if (Array.isArray(accounts)) {
      for (const a of accounts) {
        if (!a || typeof a !== "object" || !a.id) continue;
        stmtInsAccount.run(
          String(a.id), String(a.providerId || ""), String(a.label || ""),
          Number.isFinite(a.createdAt) ? a.createdAt : null, JSON.stringify(a)
        );
      }
      counts.accounts = accounts.length;
    }

    const settings = readJSON(path.join(DATA_DIR, "settings.json"));
    if (settings && typeof settings === "object") {
      stmtSetSettings.run(JSON.stringify(settings));
      counts.settings = 1;
    }

    const usage = readJSON(path.join(DATA_DIR, "usage.json"));
    if (usage && typeof usage === "object") {
      for (const [accountId, s] of Object.entries(usage)) {
        if (!s || typeof s !== "object") continue;
        stmtInsUsage.run(
          accountId, s.ok ? 1 : 0, String(s.error || ""),
          Number.isFinite(s.status) ? s.status : null,
          JSON.stringify(Array.isArray(s.meters) ? s.meters : []),
          JSON.stringify(s.meta && typeof s.meta === "object" ? s.meta : {}),
          Number(s.fetchedAt) || 0
        );
      }
      counts.usage = Object.keys(usage).length;
    }

    const alerts = readJSON(path.join(DATA_DIR, "alerts.json"));
    if (Array.isArray(alerts)) {
      // 文件里新的在前；按旧→新插入让最新记录 seq 最大，与运行期排序一致
      for (const e of [...alerts].reverse()) {
        if (!e || typeof e !== "object") continue;
        stmtInsAlert.run(
          Number(e.at) || 0, String(e.accountLabel || ""), String(e.providerId || ""),
          String(e.providerName || ""), String(e.meterName || ""), String(e.summary || ""),
          e.ok ? 1 : 0, String(e.error || "")
        );
      }
      counts.alerts = alerts.length;
    }

    const tests = readJSON(path.join(DATA_DIR, "tests.json"));
    if (tests && typeof tests === "object") {
      for (const [accountId, t] of Object.entries(tests)) {
        if (!t || typeof t !== "object") continue;
        stmtInsTest.run(
          accountId, String(t.lastFiredKey || ""),
          t.last ? JSON.stringify(t.last) : null,
          JSON.stringify(Array.isArray(t.history) ? t.history : [])
        );
      }
      counts.tests = Object.keys(tests).length;
    }

    const history = readJSON(path.join(DATA_DIR, "history.json"));
    if (history && typeof history === "object") {
      let points = 0;
      for (const [accountId, pts] of Object.entries(history)) {
        if (!Array.isArray(pts)) continue;
        for (const p of pts) {
          if (!p || !Number.isFinite(p.t) || !p.m || typeof p.m !== "object") continue;
          stmtInsPoint.run(accountId, p.t, JSON.stringify(p.m));
          points++;
        }
      }
      counts.history = points;
    }

    const token = readJSON(path.join(DATA_DIR, "epd-token.json"));
    if (token && typeof token === "object") kvSet("epd:token", token);
    const push = readJSON(path.join(DATA_DIR, "epd-push.json"));
    if (push && typeof push === "object") kvSet("epd:push", push);

    stmtSetMeta.run();
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }

  // 迁移成功后原文件移入 json-backup/ 留档（此后不再读写 JSON）
  const backupDir = path.join(DATA_DIR, "json-backup");
  fs.mkdirSync(backupDir, { recursive: true });
  for (const n of present) {
    try { fs.renameSync(path.join(DATA_DIR, n), path.join(backupDir, n)); }
    catch (e) { console.warn(`[db] 备份 ${n} 失败: ${e.message}`); }
  }
  console.log(
    "[db] 迁移完成：" + Object.entries(counts).map(([k, v]) => `${k} ${v}`).join("，") +
    "；原 JSON 文件已移入 data/json-backup/"
  );
}

migrateFromJSON();
