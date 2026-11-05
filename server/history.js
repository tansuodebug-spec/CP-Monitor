/**
 * history.js — 用量探测历史（时间序列，SQLite 表 history_points）
 *
 * 每次轮询成功后，把各 Meter 的「剩余量」记为数据点：
 *   percent → 100 - usedPct（剩余百分比）
 *   credit / currency → remaining（剩余绝对值）
 * 存储：history_points（account_id + t + meters JSON），保留 30 天（写入时裁剪），
 * 单账号点数上限 43200（≈30 天 × 60s 轮询）。SQLite WAL 下写即持久，
 * 无需防抖落盘；flush() 仅为兼容旧调用方保留（把 WAL 合并回主库文件）。
 */
"use strict";

import { db } from "./db.js";

const RETENTION_MS = 30 * 86_400_000;
const MAX_POINTS = 43_200;

const stmt = {
  ins: db.prepare("INSERT INTO history_points (account_id, t, meters) VALUES (?, ?, ?)"),
  trimOld: db.prepare("DELETE FROM history_points WHERE account_id = ? AND t < ?"),
  trimCap: db.prepare(
    `DELETE FROM history_points WHERE account_id = ? AND seq NOT IN
     (SELECT seq FROM history_points WHERE account_id = ? ORDER BY t DESC, seq DESC LIMIT ${MAX_POINTS})`
  ),
  range: db.prepare("SELECT t, meters FROM history_points WHERE account_id = ? AND t >= ? ORDER BY t ASC"),
  forget: db.prepare("DELETE FROM history_points WHERE account_id = ?"),
};

/** 追加一次探测点；meters 为空（失败/无指标）时不记录 */
export function recordPoints(accountId, meters, t = Date.now()) {
  if (!Array.isArray(meters) || meters.length === 0) return;
  const m = {};
  for (const meter of meters) {
    let v = null;
    if (meter.unit === "percent") {
      v = 100 - Math.min(100, Math.max(0, Number(meter.usedPct) || 0));
    } else {
      v = Number(meter.remaining);
    }
    if (Number.isFinite(v)) m[meter.key] = Math.round(v * 100) / 100;
  }
  if (Object.keys(m).length === 0) return;

  try {
    db.exec("BEGIN");
    stmt.ins.run(accountId, t, JSON.stringify(m));
    stmt.trimOld.run(accountId, t - RETENTION_MS);
    stmt.trimCap.run(accountId, accountId);
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* 事务未开启 */ }
    console.warn("[history] 写入失败:", e.message);
  }
}

/**
 * 查询某账号时间范围内的点，超量时按桶平均降采样（曲线用途足够）。
 * 返回 [{ t, m: { meterKey: value } }]，时间升序。
 */
export function getHistory(accountId, rangeMs, maxBuckets = 360) {
  const from = Date.now() - rangeMs;
  const inRange = stmt.range.all(accountId, from).map((r) => ({ t: r.t, m: JSON.parse(r.meters) }));
  if (inRange.length <= maxBuckets) return inRange;

  const bucketMs = rangeMs / maxBuckets;
  const buckets = new Map();
  for (const p of inRange) {
    const b = Math.floor(p.t / bucketMs);
    let acc = buckets.get(b);
    if (!acc) { acc = { t: p.t, m: {} }; buckets.set(b, acc); }
    if (p.t > acc.t) acc.t = p.t;
    for (const k in p.m) (acc.m[k] = acc.m[k] || []).push(p.m[k]);
  }
  const out = [];
  for (const b of [...buckets.keys()].sort((a, b) => a - b)) {
    const acc = buckets.get(b);
    const m = {};
    for (const k in acc.m) m[k] = Math.round((acc.m[k].reduce((s, x) => s + x, 0) / acc.m[k].length) * 100) / 100;
    out.push({ t: acc.t, m });
  }
  return out;
}

export function forget(accountId) {
  stmt.forget.run(accountId);
}

/** SQLite 即时落盘，此函数仅为兼容旧调用方保留：把 WAL 合并回主库，便于直接拷贝 db 文件 */
export function flush() {
  try { db.exec("PRAGMA wal_checkpoint(PASSIVE)"); } catch { /* 忽略 */ }
}
