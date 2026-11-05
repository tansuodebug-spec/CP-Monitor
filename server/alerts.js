/**
 * alerts.js — 告警引擎
 *
 * 职责：按 Meter 的计费单元判断是否越线（阈值挂在各账号上，未设则用
 * 供应商默认值）→ 越线去重（armed，回落到阈值另一侧后重新武装）→
 * 渲染占位符模板 → 服务端推送钉钉 → 写告警日志。
 * 所有厂商共用这一套逻辑，计费差异完全由 meter.unit 表达。
 */
"use strict";

import { sendMarkdown } from "./dingtalk.js";
import { appendAlertLog, DEFAULT_ALERT_TEMPLATE, DEFAULT_ALERT_TITLE } from "./store.js";
import { getProvider } from "./providers/index.js";

/**
 * 取某账号某指标的有效阈值：账号级优先（每个账号计费方式和额度不同，阈值挂在账号上），
 * 未设置时回退到供应商默认值。
 */
export function thresholdFor(account, meterDef) {
  const v = Number((account && account.thresholds || {})[meterDef.key]);
  return Number.isFinite(v) ? v : meterDef.thresholdDefault;
}

/** 越线判定：percent/credit → 已用 ≥ 阈值%；currency → 剩余金额 ≤ 阈值元 */
export function isAlerting(meter, thr) {
  if (meter.unit === "currency") {
    const remaining = Number(meter.remaining);
    return Number.isFinite(remaining) && remaining <= thr;
  }
  const pct = Math.min(100, Math.max(0, Number(meter.usedPct) || 0));
  return pct >= thr;
}

function pad(n) { return n < 10 ? "0" + n : "" + n; }
function fmtNow(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function fmtReset(ms) {
  if (ms == null) return "无重置";
  const d = new Date(ms);
  const diff = ms - Date.now();
  const hh = Math.floor(diff / 3600000);
  const mm = Math.floor((diff % 3600000) / 60000);
  const cd = diff > 0 ? `（${hh > 0 ? hh + "h" : ""}${Math.max(mm, 0)}m 后重置）` : "（已重置）";
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())} ${cd}`;
}
function currencySymbol(code) {
  if (code === "CNY") return "¥";
  if (code === "USD") return "$";
  return code ? code + " " : "";
}
function renderTemplate(tpl, vars) {
  return String(tpl || "").replace(/\{([^}]+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}
function stripUnknown(tpl) {
  return String(tpl || "").replace(/\{[^}]+\}/g, "");
}

/** 按计费单元构造模板变量 */
function meterVars(provider, account, meter, thr) {
  const vars = {
    供应商: provider.name,
    账号: account.label || "未命名账号",
    窗口: meter.name,
    时间: fmtNow(new Date()),
  };
  if (meter.unit === "currency") {
    const sym = currencySymbol(meter.currency);
    vars.已用 = "—";
    vars.剩余 = `${sym}${(Number(meter.remaining) || 0).toFixed(2)}`;
    vars.剩余金额 = vars.剩余;
    vars.币种 = meter.currency || "";
    vars.阈值 = `${sym}${thr}`;
    vars.重置 = "无重置";
    vars.可用状态 = meter.available === false ? "不可用（欠费或被禁用）" : "可用";
    if (meter.note) vars.明细 = meter.note;
  } else {
    const pct = Math.min(100, Math.max(0, Number(meter.usedPct) || 0));
    vars.已用 = `${pct.toFixed(1)}%`;
    vars.剩余 = `${(100 - pct).toFixed(1)}%`;
    vars.阈值 = `${thr}%`;
    vars.重置 = fmtReset(meter.resetAt);
    if (meter.unit === "credit" && Number(meter.total) > 0) {
      vars.额度已用 = String(meter.used);
      vars.额度总额 = String(meter.total);
      vars.额度剩余 = String(meter.remaining);
    }
  }
  return vars;
}

export function summaryText(meter, thr) {
  if (meter.unit === "currency") {
    const sym = currencySymbol(meter.currency);
    return `剩余 ${sym}${(Number(meter.remaining) || 0).toFixed(2)} ≤ 阈值 ${sym}${thr}`;
  }
  const pct = Math.min(100, Math.max(0, Number(meter.usedPct) || 0));
  return `已用 ${pct.toFixed(1)}% ≥ 阈值 ${thr}%`;
}

export function buildAlertContent(settings, provider, account, meter, thr) {
  const vars = meterVars(provider, account, meter, thr);
  const n = settings.notify || {};
  return {
    title: stripUnknown(renderTemplate(n.title || DEFAULT_ALERT_TITLE, vars)),
    body: stripUnknown(renderTemplate(n.template || DEFAULT_ALERT_TEMPLATE, vars)),
  };
}

/**
 * 对一个账号的最近用量快照执行告警判定（会原地修改 settings.armed，调用方负责持久化）。
 * 返回是否有 armed 状态变化。
 */
export async function evaluateAccount(account, usage, settings) {
  if (!settings.notify || !settings.notify.enabled) return false;
  if (!usage || !usage.ok || !Array.isArray(usage.meters)) return false;
  const provider = getProvider(account.providerId);
  if (!provider) return false;

  let changed = false;
  for (const meter of usage.meters) {
    const def = provider.meters.find((m) => m.key === meter.key);
    if (!def) continue;
    const thr = thresholdFor(account, def);
    const armedKey = `${account.id}|${meter.key}`;
    const alerting = isAlerting(meter, thr);

    if (alerting && settings.armed[armedKey] !== true) {
      settings.armed[armedKey] = true;
      changed = true;
      const content = buildAlertContent(settings, provider, account, meter, thr);
      let ok = true;
      let error = "";
      try {
        await sendMarkdown(settings.notify, content.title, content.body);
      } catch (e) {
        ok = false;
        error = e.message;
        console.warn(`[alerts] 推送失败（${account.label} / ${meter.name}）: ${e.message}`);
      }
      appendAlertLog({
        at: Date.now(),
        accountLabel: account.label || "未命名账号",
        providerId: provider.id,
        providerName: provider.name,
        meterName: meter.name,
        summary: summaryText(meter, thr),
        ok,
        error,
      });
    } else if (!alerting && settings.armed[armedKey]) {
      settings.armed[armedKey] = false;
      changed = true;
    }
  }
  return changed;
}
