/**
 * scheduler.js — 定时轮询调度器
 *
 * 自重排的 setTimeout（而非 setInterval）：改周期后从当下重新起算，
 * 且一次慢轮询不会导致任务堆积。手动 runNow() 结束后同样会排下一次。
 * 最小周期 15 秒，避免把上游接口打挂。
 */
"use strict";

export const MIN_INTERVAL_SEC = 15;
export const MAX_INTERVAL_SEC = 3600;

export function clampInterval(sec) {
  const v = Number(sec);
  return Math.min(MAX_INTERVAL_SEC, Math.max(MIN_INTERVAL_SEC, Number.isFinite(v) ? v : 60));
}

export function createScheduler(deps) {
  // deps: { intervalSec(): number, paused(): boolean, runAll(): Promise }
  let timer = null;
  let nextRunAt = null;
  let lastRunAt = null;
  let running = false;
  let lastError = null;

  async function tick() {
    if (running) return; // 防重入（手动刷新与定时轮询撞车时跳过本次）
    running = true;
    try {
      await deps.runAll();
      lastRunAt = Date.now();
      lastError = null;
    } catch (e) {
      lastError = e.message;
    } finally {
      running = false;
    }
    scheduleNext();
  }

  function scheduleNext() {
    if (timer) { clearTimeout(timer); timer = null; }
    nextRunAt = null;
    if (deps.paused()) return;
    const sec = clampInterval(deps.intervalSec());
    nextRunAt = Date.now() + sec * 1000;
    timer = setTimeout(() => { timer = null; tick(); }, sec * 1000);
  }

  return {
    reschedule: scheduleNext,
    runNow: tick,
    status() {
      return {
        running,
        lastRunAt,
        nextRunAt,
        lastError,
        paused: !!deps.paused(),
        intervalSec: clampInterval(deps.intervalSec()),
      };
    },
  };
}
