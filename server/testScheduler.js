/**
 * testScheduler.js — 定时模型调用测试
 *
 * 每个账号可独立配置（account.test）：
 *   { enabled, time: "HH:mm", days: [0-6]（0=周日）, prompt, model, baseUrl, keyOverride }
 * 到点后端直接调该账号的 chat 接口（不带任何系统提示词），结果存 data/monitor.db 的 tests 表。
 *
 * 调度实现：20 秒一跳的分钟匹配（保证每分钟至少检查 3 次，不会错过整分钟的
 * 到期），以 `日期|时间` 为去重键防止同分钟重复触发，键持久化使快速重启也
 * 不会重复执行。错过的时间点（服务停着）不补跑。
 */
"use strict";

import { runChat, getProvider } from "./providers/index.js";
import { loadTests, saveTests } from "./store.js";

export const DEFAULT_TEST_PROMPT = "你好，请直接回复：OK";
export const DEFAULT_TEST_TIME = "10:00";
export const WORKDAYS = [1, 2, 3, 4, 5];
export const DAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

export function normalizeTest(input) {
  const src = input && typeof input === "object" ? input : {};
  const days = Array.isArray(src.days)
    ? [...new Set(src.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
    : [...WORKDAYS];
  return {
    enabled: !!src.enabled,
    days: days.length ? days : [...WORKDAYS],
    time: /^\d{2}:\d{2}$/.test(String(src.time || "")) ? String(src.time) : DEFAULT_TEST_TIME,
    prompt: String(src.prompt || "").trim().slice(0, 500) || DEFAULT_TEST_PROMPT,
    model: String(src.model || "").trim().slice(0, 80),
    baseUrl: String(src.baseUrl || "").trim().slice(0, 300),
    keyOverride: String(src.keyOverride || "").trim().slice(0, 200),
  };
}

/** 重复周期摘要：工作日 / 每天 / 周一、三、五 */
export function describeDays(days) {
  const d = [...days].sort((a, b) => a - b);
  if (d.join() === "1,2,3,4,5") return "工作日";
  if (d.length === 7) return "每天";
  return d.map((x) => "周" + DAY_LABELS[x]).join("、");
}

function pad(n) { return n < 10 ? "0" + n : "" + n; }

export function nextRunAt(cfg, from = Date.now()) {
  if (!cfg || !cfg.enabled || !Array.isArray(cfg.days) || cfg.days.length === 0) return null;
  const [h, m] = String(cfg.time || DEFAULT_TEST_TIME).split(":").map(Number);
  for (let i = 0; i < 8; i++) {
    const d = new Date(from + i * 86_400_000);
    if (!cfg.days.includes(d.getDay())) continue;
    const cand = new Date(d);
    cand.setHours(h, m, 0, 0);
    if (cand.getTime() > from) return cand.getTime();
  }
  return null;
}

export function createTestScheduler({ getAccounts }) {
  let store = loadTests(); // accountId -> { lastFiredKey, last, history }
  const inflight = new Set();
  let timer = null;

  function recFor(id) {
    if (!store[id]) store[id] = { lastFiredKey: "", last: null, history: [] };
    return store[id];
  }

  async function execute(account, trigger) {
    const provider = getProvider(account.providerId);
    const result = provider
      ? await runChat(provider, account, account.test || {})
      : { ok: false, error: "未知供应商" };
    const rec = {
      at: Date.now(),
      trigger,
      ok: !!result.ok,
      latencyMs: result.latencyMs ?? null,
      model: result.model || "",
      ...(result.ok ? { reply: result.reply || "" } : { error: result.error || "未知错误" }),
    };
    const t = recFor(account.id);
    t.last = rec;
    t.history = [rec, ...(t.history || [])].slice(0, 20);
    saveTests(store);
    const mark = rec.ok ? "ok" : "FAIL";
    console.log(`[test] ${mark} ${account.label} · ${rec.model || "?"} · ${rec.latencyMs ?? "?"}ms${rec.ok ? "：" + (rec.reply || "").slice(0, 60) : "：" + rec.error}`);
    return rec;
  }

  function tick() {
    const now = new Date();
    const hhmm = pad(now.getHours()) + ":" + pad(now.getMinutes());
    const dayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    for (const account of getAccounts()) {
      const cfg = account.test;
      if (!cfg || !cfg.enabled) continue;
      if (!cfg.days.includes(now.getDay())) continue;
      if (cfg.time !== hhmm) continue;
      const provider = getProvider(account.providerId);
      if (!provider || !provider.chat || provider.chat.supported === false) continue;
      const t = recFor(account.id);
      const key = `${dayKey}|${cfg.time}`;
      if (t.lastFiredKey === key) continue; // 本分钟已触发（重启也不会重复）
      if (inflight.has(account.id)) continue;
      t.lastFiredKey = key;
      saveTests(store);
      inflight.add(account.id);
      execute(account, "schedule").catch(() => {}).finally(() => inflight.delete(account.id));
    }
  }

  return {
    start() { if (!timer) timer = setInterval(tick, 20_000); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
    /** 手动立即测试（不经调度、不受开关影响，结果同样入历史） */
    async testNow(account) {
      if (inflight.has(account.id)) throw Object.assign(new Error("该账号已有测试在执行中"), { httpCode: 429 });
      inflight.add(account.id);
      try { return await execute(account, "manual"); }
      finally { inflight.delete(account.id); }
    },
    getResult(id) {
      const t = store[id];
      return t ? { last: t.last || null, history: t.history || [] } : { last: null, history: [] };
    },
    forget(id) { delete store[id]; saveTests(store); },
  };
}
