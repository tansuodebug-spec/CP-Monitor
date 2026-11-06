/**
 * app.js — LLM 用量监控前端
 *
 * 全部数据来自后端 /api/state（后端定时轮询并持久化快照），
 * 前端只做展示 + 5 秒轻量同步，因此刷新/关闭浏览器进度条都不丢。
 * 指标渲染按计费单元（percent / credit / currency）自动选择形态。
 */
(function () {
  "use strict";

  /* ───────── 基础工具 ───────── */
  const $ = (id) => document.getElementById(id);
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }
  function pad(n) { return n < 10 ? "0" + n : "" + n; }
  function fmtClock(ts) { const d = new Date(ts); return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()); }
  function fmtDateTime(ts) { const d = new Date(ts); return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  function fmtShortDateTime(ts) { const d = new Date(ts); return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  function fmtReset(ms) {
    if (ms == null) return "无重置";
    const d = new Date(ms);
    const diff = ms - Date.now();
    const hh = Math.floor(diff / 3600000);
    const mm = Math.floor((diff % 3600000) / 60000);
    const cd = diff > 0 ? `（${hh > 0 ? hh + "h" : ""}${Math.max(mm, 0)}m 后重置）` : "（已重置）";
    return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())} ${cd}`;
  }
  function maskKey(k) {
    k = String(k || "");
    if (!k) return "";
    return k.length <= 10 ? "••••" : k.slice(0, 4) + "····" + k.slice(-4);
  }
  function currencySymbol(code) {
    if (code === "CNY") return "¥";
    if (code === "USD") return "$";
    return code ? code + " " : "";
  }

  const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function animateNumber(el, from, to, dur, dec) {
    if (!el) return;
    if (reduceMotion || from === to) { el.textContent = to.toFixed(dec); return; }
    let start = null;
    function tick(now) {
      if (start === null) start = now;
      const p = Math.min(1, (now - start) / dur);
      el.textContent = (from + (to - from) * easeOutCubic(p)).toFixed(dec);
      if (p < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  async function api(path, method, body) {
    const opts = { method: method || "GET" };
    if (body !== undefined) {
      opts.headers = { "Content-Type": "application/json" };
      opts.body = JSON.stringify(body);
    }
    const r = await fetch(path, opts);
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.ok === false) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
  }

  /* ───────── 状态 ───────── */
  let state = null; // /api/state
  let panelReady = false;
  let saveTimer = null;
  const prevPct = {};  // `${id}|${meterKey}` → 上次显示值（动画起点，跨轮询保持）
  const cards = {};    // accountId -> 卡片元素

  function providerById(id) { return (state.providers || []).find((p) => p.id === id) || null; }
  function meterDef(prov, key) { return prov && prov.meters.find((m) => m.key === key); }
  /** 账号级阈值：每个账号计费方式和额度不同，未设置时用供应商默认值 */
  function thresholdFor(account, def) {
    if (!def) return 90;
    const v = Number((account && account.thresholds || {})[def.key]);
    return Number.isFinite(v) ? v : def.thresholdDefault;
  }
  function clampPct(p) { return Math.min(100, Math.max(0, Number(p) || 0)); }
  function meterAlerting(meter, thr) {
    if (meter.unit === "currency") {
      const r = Number(meter.remaining);
      return Number.isFinite(r) && r <= thr;
    }
    return clampPct(meter.usedPct) >= thr;
  }
  function barTone(pct, thr) { if (pct >= thr) return ""; if (pct >= 70) return "warn"; return ""; }

  /* ───────── 状态加载与渲染入口 ───────── */
  async function loadState() {
    state = await api("/api/state");
    renderAll();
  }

  function renderAll() {
    renderSched();
    renderBanner();
    renderCards();
    renderAlertLog();
    renderFooter();
    syncToolbar();
    syncCfgDot();
    if (!panelReady) initPanel();
  }

  /* ───────── 工具栏：轮询状态 / 暂停按钮 / 间隔 ───────── */
  function syncToolbar() {
    const s = state.scheduler || {};
    const sel = $("interval");
    if (document.activeElement !== sel && String(s.intervalSec) !== sel.value) sel.value = String(s.intervalSec);
    $("btn-pause").textContent = s.paused ? "恢复轮询" : "暂停轮询";
  }

  function renderSched() {
    const s = state.scheduler || {};
    let txt;
    if (s.paused) txt = "轮询已暂停";
    else if (s.running) txt = "正在轮询…";
    else if (s.nextRunAt) {
      const left = Math.max(0, Math.round((s.nextRunAt - Date.now()) / 1000));
      txt = `下次轮询 ${left}s`;
    } else txt = "";
    $("sched").textContent = txt;
  }

  /* ───────── 卡片 ───────── */
  function renderCards() {
    const box = $("accounts");
    const accs = state.accounts || [];
    const ids = accs.map((a) => a.id).join(",");

    if (ids !== renderCards._ids) {
      renderCards._ids = ids;
      box.innerHTML = "";
      Object.keys(cards).forEach((k) => delete cards[k]);
      if (accs.length === 0) {
        box.innerHTML = '<div class="empty-all">还没有监控账号。<br><button id="btn-first">＋ 添加第一个账号</button></div>';
        const b = $("btn-first");
        if (b) b.addEventListener("click", () => openDialog(null));
        return;
      }
      accs.forEach((a, i) => box.appendChild(buildCard(a, i)));
    }
    accs.forEach(updateCard);
  }

  function buildCard(a, idx) {
    const prov = providerById(a.providerId);
    const chatSupported = !!(prov && prov.chat && prov.chat.supported);
    const card = document.createElement("div");
    card.className = "acct";
    card.setAttribute("data-id", a.id);
    card.style.animationDelay = (idx * 0.07).toFixed(2) + "s";
    card.innerHTML =
      '<div class="acct-head">' +
        '<div class="acct-title"><span class="idx-badge" title="账号序号（墨水屏模板变量 {序号.变量} 使用）">#' + (idx + 1) + '</span><span class="dot"></span><span class="acct-label"></span><span class="ep-tag"></span></div>' +
        '<div class="acct-actions">' +
          '<button class="icon-btn" data-act="refresh" title="立即刷新">↻</button>' +
          (chatSupported ? '<button class="icon-btn" data-act="testnow" title="立即测试模型">▶</button>' : '') +
          '<button class="icon-btn" data-act="history" title="用量历史仪表盘">📊</button>' +
          '<button class="icon-btn" data-act="edit" title="编辑">✎</button>' +
          '<button class="icon-btn danger" data-act="del" title="删除">✕</button>' +
        '</div>' +
      '</div>' +
      '<div class="acct-body">' +
        '<div class="acct-meta"><span class="m-status">未查询</span><span class="m-upd"></span><span class="acct-key"></span></div>' +
        '<div class="wins"></div>' +
        '<div class="test-line" style="display:none"></div>' +
      '</div>';
    cards[a.id] = card;
    return card;
  }

  function updateCard(a) {
    const card = cards[a.id];
    if (!card) return;
    const prov = providerById(a.providerId);
    const usage = a.usage;

    card.querySelector(".acct-label").textContent = a.label || "未命名账号";
    const tag = card.querySelector(".ep-tag");
    tag.textContent = a.providerName;
    tag.className = "ep-tag p-" + a.providerId;

    const st = card.querySelector(".m-status");
    const upd = card.querySelector(".m-upd");
    const dot = card.querySelector(".dot");
    const keyEl = card.querySelector(".acct-key");

    if (!usage) {
      st.textContent = "未查询";
      upd.textContent = "";
      dot.className = "dot";
      keyEl.textContent = a.maskedKey || "";
    } else {
      keyEl.textContent = a.maskedKey || "";
      upd.textContent = usage.fetchedAt ? "· " + fmtClock(usage.fetchedAt) : "";

      if (!usage.ok) {
        st.textContent = "查询失败";
        dot.className = "dot err";
        renderWinsError(card, usage.error || "查询失败");
      } else {
        st.textContent = (usage.meta && usage.meta.level ? usage.meta.level + " · " : "") + "正常";
        dot.className = "dot ok";
        renderWins(card, a, prov, usage);
      }
    }
    renderTestLine(card, a);
  }

  /** 卡片上的模型测试状态行：计划 + 最近一次结果 */
  function renderTestLine(card, a) {
    const line = card.querySelector(".test-line");
    if (!line) return;
    const t = a.test;
    const last = a.testResult && a.testResult.last;
    const enabled = !!(t && t.enabled);
    if (!enabled && !last) { line.style.display = "none"; return; }
    line.style.display = "";
    let html = "";
    if (enabled) {
      const next = a.testNextAt ? ` · 下次 ${fmtClock(a.testNextAt).slice(0, 5)}` : "";
      html += `<span class="tl-plan">⏱ ${esc(describeDays(t.days))} ${esc(t.time)} 测试${next}</span>`;
    }
    if (last) {
      const time = fmtShortDateTime(last.at);
      if (last.ok) {
        html += `<span class="tl-chip tl-ok">✓ ${time} · ${((last.latencyMs || 0) / 1000).toFixed(1)}s · ${esc((last.reply || "").slice(0, 24))}</span>`;
      } else {
        html += `<span class="tl-chip tl-fail" title="${esc(last.error || "")}">✕ ${time} · ${esc((last.error || "失败").slice(0, 40))}</span>`;
      }
    }
    line.innerHTML = html;
  }

  function renderWinsError(card, message) {
    const wins = card.querySelector(".wins");
    Array.prototype.forEach.call(wins.querySelectorAll(".win, .empty-wins"), (n) => n.remove());
    let eb = wins.querySelector(".acct-err");
    if (!eb) { eb = document.createElement("div"); eb.className = "acct-err"; wins.appendChild(eb); }
    eb.textContent = message;
  }

  /** 渲染一个账号的全部指标（diff 更新，保留节点触发过渡动画） */
  function renderWins(card, a, prov, usage) {
    const wins = card.querySelector(".wins");
    const ebo = wins.querySelector(".acct-err");
    if (ebo) ebo.remove();

    const meters = Array.isArray(usage.meters) ? usage.meters : [];
    Array.prototype.forEach.call(wins.querySelectorAll(".win"), (node) => {
      const key = node.getAttribute("data-key");
      if (!meters.some((m) => m.key === key)) node.remove();
    });

    for (const m of meters) {
      const def = meterDef(prov, m.key);
      const thr = thresholdFor(a, def);
      if (m.unit === "currency") renderMoneyMeter(wins, a, m, thr);
      else renderPctMeter(wins, a, m, def, thr);
    }

    // 无指标但有 warning（如 Kiro token 疑似过期）
    let emptyEl = wins.querySelector(".empty-wins");
    if (meters.length === 0) {
      if (!emptyEl) {
        emptyEl = document.createElement("div");
        emptyEl.className = "empty-wins";
        wins.appendChild(emptyEl);
      }
      emptyEl.textContent = (usage.meta && usage.meta.warning) || "暂无用量指标";
    } else if (emptyEl) emptyEl.remove();
  }

  /** percent / credit：大百分比 + 进度条（credit 附绝对额度行） */
  function renderPctMeter(wins, a, m, def, thr) {
    const name = m.name || (def && def.name) || m.key;
    let node = wins.querySelector(`.win[data-key="${m.key}"]`);
    if (!node) {
      node = document.createElement("div");
      node.className = "win";
      node.setAttribute("data-key", m.key);
      node.innerHTML =
        `<div class="win-head"><span class="win-name">${esc(name)}</span><span class="win-reset"></span></div>` +
        `<div class="win-pct-line"><span class="win-pct"><span class="num">0.0</span><small>% 已用</small></span><span class="win-label">剩余 —</span></div>` +
        `<div class="bar"><div class="bar-fill" style="width:0%"></div></div><div class="win-credits"></div>`;
      wins.appendChild(node);
    }
    const pct = clampPct(m.usedPct);
    const pk = `${a.id}|${m.key}`;
    const from = prevPct[pk] != null ? prevPct[pk] : 0;
    prevPct[pk] = pct;

    animateNumber(node.querySelector(".num"), from, pct, 900, 1);
    const bar = node.querySelector(".bar-fill");
    bar.style.width = from + "%";
    requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = pct + "%"; }));
    const tone = barTone(pct, thr);
    bar.className = "bar-fill" + (tone ? " " + tone : "");

    node.querySelector(".win-reset").textContent = fmtReset(m.resetAt);
    node.querySelector(".win-label").textContent = `剩余 ${(100 - pct).toFixed(1)}% · 阈值 ${thr}%`;
    const cr = node.querySelector(".win-credits");
    cr.textContent = m.unit === "credit" && Number(m.total) > 0
      ? `额度 ${m.used} / ${m.total} · 剩余 ${m.remaining}`
      : "";

    applyAlertState(node, meterAlerting(m, thr));
  }

  /** currency（DeepSeek 余额）：无进度条，突出剩余金额与可用状态 */
  function renderMoneyMeter(wins, a, m, thr) {
    const name = m.name || "账户余额";
    let node = wins.querySelector(`.win[data-key="${m.key}"]`);
    if (!node) {
      node = document.createElement("div");
      node.className = "win money";
      node.setAttribute("data-key", m.key);
      node.innerHTML =
        `<div class="win-head"><span class="win-name">${esc(name)}</span><span class="win-reset"></span></div>` +
        `<div class="win-pct-line"><span class="win-pct"><span class="num">0.00</span><small> 剩余</small></span><span class="win-label"></span></div>` +
        `<div class="win-credits"></div><div class="unavailable"></div>`;
      wins.appendChild(node);
    }
    const remaining = Number(m.remaining) || 0;
    const sym = currencySymbol(m.currency);
    animateNumber(node.querySelector(".num"), remaining, remaining, 600, 2); // 首帧直接落位，后续靠 reload 数字平滑
    node.querySelector(".win-label").textContent = `低于 ${sym}${thr} 告警`;
    node.querySelector(".win-reset").textContent = m.note || "—";
    node.querySelector(".win-credits").textContent = `当前余额 ${sym}${remaining.toFixed(2)}`;
    const un = node.querySelector(".unavailable");
    un.textContent = m.available === false ? "⚠ 账户不可用（欠费或被禁用）" : "";
    applyAlertState(node, meterAlerting(m, thr));
  }

  function applyAlertState(node, alerting) {
    const pctEl = node.querySelector(".win-pct");
    if (alerting && !node.classList.contains("alert")) {
      node.classList.add("alert");
      pctEl.classList.remove("pop");
      void pctEl.offsetWidth;
      pctEl.classList.add("pop");
    } else if (!alerting && node.classList.contains("alert")) {
      node.classList.remove("alert");
    }
  }

  function renderBanner() {
    let cnt = 0;
    for (const a of state.accounts || []) {
      const prov = providerById(a.providerId);
      const usage = a.usage;
      if (!prov || !usage || !usage.ok || !Array.isArray(usage.meters)) continue;
      for (const m of usage.meters) {
        if (meterAlerting(m, thresholdFor(a, meterDef(prov, m.key)))) cnt++;
      }
    }
    const banner = $("banner");
    if (cnt > 0) {
      banner.textContent = `⚠ 有 ${cnt} 个指标已越过告警阈值（详情见各账号卡片）`;
      banner.classList.add("show");
    } else banner.classList.remove("show");
  }

  /* ───────── 告警记录 ───────── */
  function renderAlertLog() {
    const list = state.alerts || [];
    $("alert-list").innerHTML = list.length === 0
      ? '<div class="log-empty">暂无告警记录。启用推送并配置钉钉机器人后，越线告警会记录在这里。</div>'
      : list.map((e) =>
          `<div class="log-row${e.ok ? "" : " fail"}">` +
            `<span class="log-time">${fmtDateTime(e.at)}</span>` +
            `<span class="log-main">${esc(e.accountLabel)} · ${esc(e.meterName)} · ${esc(e.summary || "")}</span>` +
            `<span class="log-status">${e.ok ? "✓ 已推送" : "✕ 推送失败 " + esc(e.error || "")}</span>` +
          `</div>`).join("");
  }

  function renderFooter() {
    const names = (state.providers || []).map((p) => p.name).join(" / ");
    $("footer-providers").textContent = names;
    const p = state.process;
    if (p) $("proc-info").textContent = `服务进程 PID ${p.pid} · 已运行 ${fmtDuration(Date.now() - p.startedAt)} · Node ${p.nodeVersion}`;
  }

  function fmtDuration(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return s + " 秒";
    const m = Math.floor(s / 60);
    if (m < 60) return m + " 分 " + (s % 60) + " 秒";
    const h = Math.floor(m / 60);
    if (h < 24) return h + " 小时 " + (m % 60) + " 分";
    return Math.floor(h / 24) + " 天 " + (h % 24) + " 小时";
  }

  /* ───────── 设置面板 ───────── */
  function syncCfgDot() {
    const n = state.settings.notify || {};
    $("cfg-dot").classList.toggle("on", !!(n.enabled && n.hasToken));
  }

  function initPanel() {
    const s = state.settings;
    const n = s.notify;
    $("interval").value = String(s.pollIntervalSec);
    $("cfg-enabled").checked = !!n.enabled;
    // 密钥不回显（/api/state 只给 hasToken/hasSecret）：留空 = 不修改，后端同样忽略空值
    $("cfg-token").value = "";
    if (n.hasToken) $("cfg-token").placeholder = "已配置（留空保持不变）";
    $("cfg-mode").value = n.mode || "keyword";
    $("cfg-keyword").value = n.keyword || "";
    $("cfg-secret").value = "";
    if (n.hasSecret) $("cfg-secret").placeholder = "已配置（留空保持不变）";
    $("cfg-title").value = n.title || "";
    $("cfg-template").value = n.template || "";
    const epd = s.epd || {};
    $("epd-enabled").checked = !!epd.enabled;
    $("epd-env").value = epd.env || "test";
    $("epd-appid").value = epd.appId || "";
    $("epd-clientid").value = epd.clientId || "";
    $("epd-secret").value = "";
    if (epd.hasClientSecret) $("epd-secret").placeholder = "已配置（留空保持不变）";
    $("epd-template").value = epd.template || "";
    updateEpdEffective();
    updateEpdVarChips();
    updateEpdTemplateStatus();
    // 设备下拉：当前已配置的设备先作为唯一选项占位，拉取列表后被替换
    const devSel = $("epd-device-select");
    devSel.innerHTML = epd.deviceId
      ? `<option value="${esc(epd.deviceId)}">${esc(epd.deviceId)}（当前）</option>`
      : '<option value="">— 未获取 —</option>';
    updateEpdRefreshNote();
    syncModeVisibility();
    panelReady = true;

    const panel = $("cfg");
    panel.addEventListener("input", () => { syncModeVisibilitySoon(); scheduleSave(); });
    panel.addEventListener("change", () => { syncModeVisibilitySoon(); scheduleSave(); });
    $("cfg-save").addEventListener("click", () => saveNow("已保存"));
    $("cfg-test").addEventListener("click", sendTest);
    $("epd-test").addEventListener("click", sendEpdTest);
    $("epd-devices").addEventListener("click", fetchEpdDevices);
    $("epd-var-idx").addEventListener("change", updateEpdVarChips);
    $("epd-template").addEventListener("input", updateEpdTemplateStatus);
    $("btn-clear-log").addEventListener("click", async () => {
      if (!confirm("确定清空全部告警记录？")) return;
      await api("/api/alerts", "DELETE");
      await loadState();
    });
  }

  let modeTimer = null;
  function syncModeVisibilitySoon() {
    clearTimeout(modeTimer);
    modeTimer = setTimeout(syncModeVisibility, 0);
  }
  function syncModeVisibility() {
    const m = $("cfg-mode").value;
    $("f-keyword").style.display = (m === "keyword" || m === "both") ? "" : "none";
    $("f-secret").style.display = (m === "sign" || m === "both") ? "" : "none";
  }

  /** 阈值按账号设置（添加/编辑对话框内），全局面板不再有阈值区 */

  function gatherSettings() {
    return {
      pollIntervalSec: Number($("interval").value) || 60,
      paused: state.settings.paused,
      notify: {
        enabled: $("cfg-enabled").checked,
        token: $("cfg-token").value.trim(),
        mode: $("cfg-mode").value,
        keyword: $("cfg-keyword").value,
        secret: $("cfg-secret").value,
        title: $("cfg-title").value,
        template: $("cfg-template").value,
      },
      epd: {
        enabled: $("epd-enabled").checked,
        env: $("epd-env").value,
        deviceId: $("epd-device-select").value,
        appId: $("epd-appid").value.trim(),
        clientId: $("epd-clientid").value.trim(),
        clientSecret: $("epd-secret").value.trim(),
        template: $("epd-template").value,
      },
    };
  }

  /* ── 墨水屏：设备列表拉取 + 频率复用提示 + 变量插入 + 模板校验 ── */
  const EPD_VARS = ["套餐名", "账号名", "供应商", "5小时余量", "周余量", "月余量", "5小时额度", "周额度", "月额度", "5小时重置日期", "周重置时间", "账号余额", "额度剩余", "额度总额", "5小时条", "周条", "月条", "更新时间"];

  function updateEpdRefreshNote() {
    const sec = Number(state.settings.pollIntervalSec) || 300;
    const min = Math.min(120, Math.max(1, Math.round(sec / 60)));
    const note = $("epd-refresh-note");
    if (note) note.value = `每 ${min} 分钟推送一次（与读取间隔 ${sec} 秒同步）`;
  }

  /** 模板框实时校验：空 = 自动布局；非法 JSON 即时提示 */
  function updateEpdTemplateStatus() {
    const el = $("epd-template-status");
    const t = $("epd-template").value.trim();
    if (!t) { el.textContent = "当前为自动布局（内置样式图版式）"; el.style.color = "var(--text-dim)"; return; }
    try {
      const j = JSON.parse(t);
      if (!j || !Array.isArray(j.components)) throw new Error("缺少 components 数组");
      el.textContent = `✓ JSON 合法（${j.components.length} 个组件，可含 {变量} 占位）`;
      el.style.color = "var(--ok)";
    } catch (e) {
      el.textContent = "✗ 不是合法 JSON：" + e.message + "（推送时会自动改用自动布局）";
      el.style.color = "var(--danger)";
    }
  }

  function insertAtCursor(ta, text) {
    const s = ta.selectionStart ?? ta.value.length;
    const e = ta.selectionEnd ?? s;
    ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
    ta.selectionStart = ta.selectionEnd = s + text.length;
    ta.focus();
    ta.dispatchEvent(new Event("input", { bubbles: true })); // 触发自动保存与校验
  }

  /** 当前生效的推送内容来源（模板/自动布局） */
  function updateEpdEffective() {
    const el = $("epd-effective");
    if (!el) return;
    const t = (state.settings.epd && state.settings.epd.template || "").trim();
    el.textContent = t ? `当前生效：自定义模板（${t.length} 字符）` : "当前生效：自动布局";
  }

  /** 变量 chips：点击插入 {变量} 到模板光标处；账号序号下拉决定 {N.变量} 前缀 */
  function updateEpdVarChips() {
    const idxSel = $("epd-var-idx");
    if (!idxSel) return;
    const n = (state.accounts || []).length;
    const cur = idxSel.value;
    idxSel.innerHTML = '<option value="">自动</option>' +
      Array.from({ length: n }, (_, i) => `<option value="${i + 1}">#{${i + 1}}</option>`).join("");
    if (cur && Number(cur) <= n) idxSel.value = cur;

    const box = $("epd-var-chips");
    box.innerHTML = "";
    const prefix = idxSel.value ? idxSel.value + "." : "";
    for (const v of EPD_VARS) {
      const chip = document.createElement("span");
      chip.className = "epd-var";
      const hasIndex = v !== "更新时间";
      const token = `{${hasIndex ? prefix : ""}${v}}`;
      chip.textContent = token;
      chip.title = "点击插入到模板光标处";
      chip.addEventListener("click", () => insertAtCursor($("epd-template"), token));
      box.appendChild(chip);
    }
    if (n > 0 && idxSel.value === "") {
      // 有多账号时提示可用序号
      const tip = document.createElement("span");
      tip.className = "epd-vars-label";
      tip.textContent = `（共 ${n} 个账号，可选序号）`;
      box.prepend(tip);
    }
  }

  function insertAtCursor(ta, text) {
    const s = ta.selectionStart ?? ta.value.length;
    const e = ta.selectionEnd ?? s;
    ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
    ta.selectionStart = ta.selectionEnd = s + text.length;
    ta.focus();
    ta.dispatchEvent(new Event("input", { bubbles: true })); // 触发自动保存
  }

  async function fetchEpdDevices() {
    const btn = $("epd-devices");
    const hint = $("epd-device-hint");
    btn.textContent = "获取中…";
    hint.textContent = "";
    try {
      const r = await api("/api/epd/devices", "POST", { epd: gatherSettings().epd });
      const sel = $("epd-device-select");
      const cur = sel.value;
      sel.innerHTML = r.devices.length
        ? r.devices.map((d) => {
            const label = `${d.deviceId}${d.type ? " · " + d.type : ""}${d.connectStatus ? " · " + (d.connectStatus === "online" ? "在线" : "离线") : ""}`;
            return `<option value="${esc(d.deviceId)}"${d.deviceId === cur ? " selected" : ""}>${esc(label)}</option>`;
          }).join("")
        : '<option value="">— 租户下没有设备 —</option>';
      hint.textContent = `共 ${r.devices.length} 台设备`;
    } catch (e) {
      hint.textContent = "获取失败：" + e.message;
    }
    btn.textContent = "获取设备列表";
  }

  function scheduleSave() {
    if (!panelReady) return;
    $("save-hint").textContent = "输入中…";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveNow(), 800);
  }

  async function saveNow(doneText) {
    clearTimeout(saveTimer);
    try {
      const r = await api("/api/settings", "PUT", gatherSettings());
      state.settings = r.settings;
      syncCfgDot();
      updateEpdEffective();
      renderBanner();
      renderCards();
      $("save-hint").textContent = (doneText || "已自动保存") + " · " + fmtClock(Date.now());
    } catch (e) {
      $("save-hint").textContent = "保存失败：" + e.message;
    }
  }

  async function sendTest() {
    const res = $("test-result");
    await saveNow();
    if (!$("cfg-token").value.trim()) {
      res.className = "err";
      res.textContent = "请先填 Webhook access_token";
      return;
    }
    res.className = "";
    res.textContent = "正在发送…";
    try {
      const r = await api("/api/notify/test", "POST");
      res.className = "ok";
      res.textContent = r.message || "已送达";
    } catch (e) {
      res.className = "err";
      res.textContent = "发送失败：" + e.message;
    }
  }

  async function sendEpdTest() {
    const res = $("epd-result");
    res.className = "";
    try {
      // 两阶段：先把当前表单完整落盘，再用已保存配置推送（推送内容一定与编辑框一致）
      res.textContent = "正在保存…";
      await api("/api/settings", "PUT", gatherSettings());
      updateEpdEffective();
      res.textContent = "已保存，正在推送…";
      const r = await api("/api/epd/push", "POST");
      res.className = "ok";
      res.textContent = "已保存并推送 ✓ " + r.message;
    } catch (e) {
      res.className = "err";
      res.textContent = "失败：" + e.message;
    }
  }

  /* ───────── 添加 / 编辑账号对话框 ───────── */
  let dlgAccount = null; // null = 新增；对象 = 编辑该账号
  const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // 一二三四五六日
  const DAY_LABELS = { 0: "日", 1: "一", 2: "二", 3: "三", 4: "四", 5: "五", 6: "六" };

  function describeDays(days) {
    const d = [...days].sort((a, b) => a - b);
    if (d.join() === "1,2,3,4,5") return "工作日";
    if (d.length === 7) return "每天";
    return d.map((x) => "周" + DAY_LABELS[x]).join("、");
  }

  function openDialog(account) {
    dlgAccount = account || null;
    $("dlg-err").textContent = "";
    $("dlg-label").value = account ? account.label || "" : "";
    const idx = account ? (state.accounts || []).indexOf(account) + 1 : 0;
    $("dlg-title").textContent = account ? `编辑账号 #${idx}` : "添加账号";
    $("dlg-provider-row").style.display = account ? "none" : "";

    const sel = $("dlg-provider");
    sel.innerHTML = (state.providers || []).map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
    if (account) sel.value = account.providerId;
    updateDlgTagline();
    buildDlgFields();
    $("dlg").showModal();
    if (!account) $("dlg-label").focus();
  }

  function updateDlgTagline() {
    const p = providerById($("dlg-provider").value);
    $("dlg-tagline").textContent = p ? p.tagline : "";
  }

  /** 按所选供应商的 form 定义动态渲染输入项（新增厂商前端零改动） */
  function buildDlgFields() {
    const prov = providerById($("dlg-provider").value);
    const box = $("dlg-fields");
    box.innerHTML = "";
    if (!prov) return;

    for (const f of prov.form) {
      if (dlgAccount && f.type === "select") continue; // 编辑时不渲染下拉项，后端沿用原值，避免误重置
      const row = document.createElement("div");
      row.className = "er";
      const cur = dlgAccount && dlgAccount.maskedKey ? dlgAccount.maskedKey : "";
      if (f.type === "select") {
        row.innerHTML = `<label>${esc(f.label)}</label>` +
          `<select data-field="${esc(f.key)}">` +
          (f.options || []).map((o) => `<option value="${esc(o.value)}"${o.value === (f.default || (f.options[0] || {}).value) ? " selected" : ""}>${esc(o.label)}</option>`).join("") +
          `</select>`;
      } else if (f.type === "textarea") {
        row.innerHTML = `<label>${esc(f.label)}</label>` +
          `<textarea data-field="${esc(f.key)}" rows="${f.rows || 6}" placeholder="${dlgAccount ? "（留空保持现有凭据不变）" : esc(f.placeholder || "")}"></textarea>`;
      } else if (f.type === "text") {
        row.innerHTML = `<label>${esc(f.label)}</label>` +
          `<input data-field="${esc(f.key)}" type="text" autocomplete="off" placeholder="${dlgAccount ? "（留空保持不变）" : esc(f.placeholder || "")}">`;
      } else {
        row.innerHTML = `<label>${esc(f.label)}</label>` +
          `<div class="keyrow"><input data-field="${esc(f.key)}" type="password" autocomplete="off" placeholder="${dlgAccount ? `（留空则不修改，仍为 ${esc(cur)}）` : esc(f.placeholder || "")}">` +
          `<button type="button" class="icon-btn" data-reveal title="显示 / 隐藏">👁</button></div>`;
      }
      box.appendChild(row);
    }

    // 账号级告警阈值：每个账号的计费方式和额度不同，按指标单独设置
    if (prov.meters.length) {
      const row = document.createElement("div");
      row.className = "er";
      row.innerHTML = '<label>告警阈值（仅对该账号生效）</label>';
      const grid = document.createElement("div");
      grid.className = "dlg-th-grid";
      for (const def of prov.meters) {
        const isMoney = def.unit === "currency";
        const cur = dlgAccount ? thresholdFor(dlgAccount, def) : def.thresholdDefault;
        const item = document.createElement("div");
        item.className = "th-item";
        item.innerHTML =
          `<label>${esc(def.name)}${isMoney ? " · 剩余低于" : " · 已用达到"}</label>` +
          `<input type="number" data-th="${esc(def.key)}" value="${cur}" min="${isMoney ? 0 : 1}" max="${isMoney ? 1000000 : 100}" step="${isMoney ? "0.01" : "1"}">` +
          `<span style="font-size:11px;color:var(--text-dim)">${isMoney ? "元（剩余金额 ≤ 该值时告警）" : "%（已用 ≥ 该值时告警）"}</span>`;
        grid.appendChild(item);
      }
      row.appendChild(grid);
      box.appendChild(row);
    }

    buildDlgTest(prov);
  }

  /* ── 对话框：定时模型调用测试区 ── */
  function buildDlgTest(prov) {
    const section = $("dlg-test-section");
    const t = (dlgAccount && dlgAccount.test) || {};
    const supported = prov && prov.chat && prov.chat.supported;
    section.querySelector(".dlg-test-body").style.display = supported ? "" : "none";
    section.querySelector(".strong-check").style.display = supported ? "" : "none";
    let note = section.querySelector(".dlg-unsupported");
    if (!supported) {
      if (!note) {
        note = document.createElement("div");
        note.className = "dlg-unsupported";
        section.appendChild(note);
      }
      note.textContent = "该订阅类型暂不支持自动调用：" + ((prov.chat && prov.chat.unsupportedReason) || "未实现该协议");
      return;
    }
    if (note) note.remove();

    $("dlg-test-enabled").checked = !!(t.enabled);
    $("dlg-test-time").value = t.time || "10:00";
    $("dlg-test-url").value = t.baseUrl || "";
    $("dlg-test-model").value = t.model || "";
    $("dlg-test-model").placeholder = prov.chat.defaultModel
      ? `留空用默认模型 ${prov.chat.defaultModel}`
      : "该网关未提供默认模型，必填";
    $("dlg-test-key").value = ""; // 密钥覆盖不回显；留空保持原值（后端同样留空=不变）
    if (dlgAccount && dlgAccount.hasKeyOverride) $("dlg-test-key").placeholder = "（已设置覆盖密钥，留空保持不变）";
    $("dlg-test-prompt").value = t.prompt || "";

    const group = $("dlg-test-days");
    group.innerHTML = "";
    const days = Array.isArray(t.days) && t.days.length ? t.days : [1, 2, 3, 4, 5];
    for (const d of DAY_ORDER) {
      const lab = document.createElement("label");
      lab.className = "day-box";
      lab.innerHTML = `<input type="checkbox" value="${d}"${days.includes(d) ? " checked" : ""}><span>${DAY_LABELS[d]}</span>`;
      group.appendChild(lab);
    }
    updateDlgTestSummary();
  }

  function dlgTestDays() {
    return [...document.querySelectorAll('#dlg-test-days input:checked')].map((i) => Number(i.value));
  }
  function updateDlgTestSummary() {
    $("dlg-test-time").disabled = !$("dlg-test-enabled").checked;
    const summary = $("dlg-test-days") && $("dlg-test-days").parentElement;
    if (!summary) return;
    let s = summary.querySelector(".dlg-days-summary");
    if (!s) {
      s = document.createElement("span");
      s.className = "dlg-days-summary";
      summary.appendChild(s);
    }
    s.textContent = $("dlg-test-enabled").checked ? describeDays(dlgTestDays()) + " " + $("dlg-test-time").value : "未启用";
  }

  $("dlg").addEventListener("click", (e) => {
    if (e.target === $("dlg")) $("dlg").close(); // 点遮罩关闭
    const rv = e.target.closest("[data-reveal]");
    if (rv) {
      const inp = rv.parentElement.querySelector("input");
      inp.type = inp.type === "password" ? "text" : "password";
    }
  });

  $("dlg-provider").addEventListener("change", () => { updateDlgTagline(); buildDlgFields(); });

  // 测试配置区：启用开关 / 周几快捷键 / 摘要联动
  $("dlg-test-enabled").addEventListener("change", updateDlgTestSummary);
  $("dlg-test-time").addEventListener("input", updateDlgTestSummary);
  $("dlg-test-days").addEventListener("change", updateDlgTestSummary);
  document.querySelectorAll("[data-days-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = btn.getAttribute("data-days-preset");
      const want = preset === "all" ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5];
      document.querySelectorAll('#dlg-test-days input').forEach((i) => { i.checked = want.includes(Number(i.value)); });
      updateDlgTestSummary();
    });
  });

  $("dlg-cancel").addEventListener("click", () => $("dlg").close());

  $("dlg-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const prov = providerById($("dlg-provider").value);
    if (!prov) return;
    const fields = {};
    document.querySelectorAll('#dlg-fields [data-field]').forEach((el) => { fields[el.getAttribute("data-field")] = el.value; });
    const thresholds = {};
    document.querySelectorAll('#dlg-fields input[data-th]').forEach((inp) => {
      const v = Number(inp.value);
      if (Number.isFinite(v)) thresholds[inp.getAttribute("data-th")] = v;
    });
    const test = {
      enabled: $("dlg-test-enabled").checked,
      time: $("dlg-test-time").value || "10:00",
      days: dlgTestDays(),
      baseUrl: $("dlg-test-url").value.trim(),
      model: $("dlg-test-model").value.trim(),
      keyOverride: $("dlg-test-key").value.trim(),
      prompt: $("dlg-test-prompt").value,
    };
    const body = { label: $("dlg-label").value.trim(), fields, thresholds, test };

    const form = $("dlg-form");
    form.classList.add("dlg-busy");
    $("dlg-err").textContent = "正在查询用量…";
    try {
      if (dlgAccount) await api(`/api/accounts/${dlgAccount.id}`, "PUT", body);
      else await api("/api/accounts", "POST", { providerId: prov.id, ...body });
      $("dlg").close();
      await loadState();
    } catch (err) {
      $("dlg-err").textContent = err.message;
    } finally {
      form.classList.remove("dlg-busy");
    }
  });

  /* ───────── 账号卡片事件（委托） ───────── */
  $("accounts").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const card = btn.closest("[data-id]");
    if (!card) return;
    const id = card.getAttribute("data-id");
    const act = btn.getAttribute("data-act");
    const account = (state.accounts || []).find((a) => a.id === id);
    if (!account) return;

    if (act === "refresh") {
      btn.textContent = "…";
      try { await api(`/api/accounts/${id}/refresh`, "POST"); await loadState(); }
      catch (err) { alert("刷新失败：" + err.message); }
      btn.textContent = "↻";
    } else if (act === "testnow") {
      btn.textContent = "…";
      try { await api(`/api/accounts/${id}/test-now`, "POST"); await loadState(); }
      catch (err) { alert("测试失败：" + err.message); }
      btn.textContent = "▶";
    } else if (act === "history") {
      openHistory(account);
    } else if (act === "edit") {
      openDialog(account);
    } else if (act === "del") {
      if (!confirm(`确定删除账号「${account.label || "未命名"}」？其凭据将一并移除。`)) return;
      await api(`/api/accounts/${id}`, "DELETE");
      await loadState();
    }
  });

  /* ───────── 工具栏事件 ───────── */
  $("btn-add").addEventListener("click", () => openDialog(null));
  $("btn-cfg").addEventListener("click", () => { if (!$("cfg").open) $("cfg").showModal(); });

  // 设置浮窗：标签页切换 / 关闭
  document.querySelectorAll(".cfg-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".cfg-tab").forEach((t) => t.classList.toggle("active", t === tab));
      const target = tab.getAttribute("data-tab");
      document.querySelectorAll(".cfg-body").forEach((b) => { b.hidden = b.id !== "cfg-tab-" + target; });
    });
  });
  $("cfg-close").addEventListener("click", () => $("cfg").close());
  $("cfg").addEventListener("click", (e) => { if (e.target === $("cfg")) $("cfg").close(); });

  // 墨水屏：反显当前自动布局为变量形式模板
  $("epd-reflect").addEventListener("click", async () => {
    const res = $("epd-result");
    res.className = "";
    res.textContent = "反显中…";
    try {
      const r = await api("/api/epd/layout", "POST");
      $("epd-template").value = r.template;
      updateEpdTemplateStatus();
      res.className = "ok";
      res.textContent = "已反显当前布局（数值已替换为变量，保存后生效）";
      scheduleSave();
    } catch (e) {
      res.className = "err";
      res.textContent = "反显失败：" + e.message;
    }
  });
  $("btn-refresh-all").addEventListener("click", async (e) => {
    const b = e.target;
    b.textContent = "刷新中…";
    try { await api("/api/refresh-all", "POST"); await loadState(); }
    catch (err) { alert("刷新失败：" + err.message); }
    b.textContent = "全部刷新";
  });
  $("btn-pause").addEventListener("click", async () => {
    const paused = !(state.scheduler && state.scheduler.paused);
    const body = gatherSettings();
    body.paused = paused;
    const r = await api("/api/settings", "PUT", body);
    state.settings = r.settings;
    await loadState();
  });
  $("interval").addEventListener("change", () => { clearTimeout(saveTimer); updateEpdRefreshNote(); saveNow("间隔已保存"); });

  /* ───────── 用量历史仪表盘 ───────── */
  const HIST_RANGES = { "24h": 86_400_000, "3d": 3 * 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };
  const HIST_COLORS = ["#4f7cff", "#3ecf8e", "#f0b429", "#b8a4ff", "#ff8f9e"];
  let histAccount = null;
  let histRange = "7d";
  let histChart = null;

  async function openHistory(account, range) {
    if (range) histRange = range;
    histAccount = account;
    $("hist-title").textContent = `${account.label || "未命名"} · 用量历史`;
    document.querySelectorAll("#hist-tabs button").forEach((b) => b.classList.toggle("active", b.getAttribute("data-range") === histRange));
    $("hist-chart").innerHTML = '<div class="hist-empty">加载中…</div>';
    $("hist-tip").style.display = "none";
    $("hist-legend").innerHTML = "";
    $("hist-note").textContent = "";
    if (!$("hist").open) $("hist").showModal();
    try {
      const d = await api(`/api/accounts/${account.id}/history?range=${histRange}`);
      if (histAccount && histAccount.id === account.id) renderHist(d.points || []);
    } catch (e) {
      $("hist-chart").innerHTML = `<div class="hist-empty">加载失败：${esc(e.message)}</div>`;
    }
  }

  /**
   * 视图规则：
   *   小时视图（≤3 天）——窗口类指标全部展示（5 小时 + 每周…）
   *   天视图（7/30 天）——窗口类只展示最长周期（每周/每月），避免 5 小时锯齿淹没细节
   *   余额 / 额度池（currency / credit）——任何区间直接展示剩余曲线
   */
  function selectHistSeries(prov, hourView) {
    const defs = (prov && prov.meters) || [];
    const nonPct = defs.filter((d) => d.unit !== "percent");
    const pct = defs.filter((d) => d.unit === "percent");
    if (!pct.length) return nonPct;
    if (hourView) return nonPct.concat(pct);
    const order = { "5h": 1, "weekly": 2, "monthly": 3 };
    const longest = pct.slice().sort((a, b) => (order[b.window] || 0) - (order[a.window] || 0))[0];
    return nonPct.concat([longest]);
  }

  function renderHist(points) {
    const prov = providerById(histAccount.providerId);
    const rangeMs = HIST_RANGES[histRange];
    const hourView = rangeMs <= HIST_RANGES["3d"];
    const shownDefs = selectHistSeries(prov, hourView);
    const hasPct = ((prov && prov.meters) || []).some((d) => d.unit === "percent");
    $("hist-note").textContent = hasPct
      ? (hourView ? "小时视图 · 展示全部窗口的剩余曲线" : "天视图 · 窗口类只展示最长周期（周/月）剩余曲线")
      : "余额 / 额度剩余曲线";

    const series = [];
    shownDefs.forEach((def, i) => {
      const pts = [];
      for (const p of points) {
        const v = p.m[def.key];
        if (v != null) pts.push({ t: p.t, v });
      }
      if (pts.length >= 2) series.push({ name: def.name, unit: def.unit, color: HIST_COLORS[i % HIST_COLORS.length], pts });
    });

    $("hist-legend").innerHTML = series
      .map((s) => `<span class="lg"><i style="background:${s.color}"></i>${esc(s.name)}${s.unit === "percent" ? "（剩余%）" : "（剩余）"}</span>`)
      .join("");

    if (series.length === 0) {
      $("hist-chart").innerHTML = '<div class="hist-empty">暂无历史数据。后端每次轮询记录一个点（当前约 5 分钟一个），攒一会儿再来看。</div>';
      histChart = null;
      return;
    }
    drawHistChart(series, rangeMs);
  }

  function drawHistChart(series, rangeMs) {
    const wrap = $("hist-chart-wrap");
    const W = Math.max(560, wrap.clientWidth || 720);
    const H = 300;
    const padL = 54, padR = 14, padT = 12, padB = 28;
    const t0 = Date.now() - rangeMs;
    const t1 = Date.now();
    const X = (t) => padL + ((t - t0) / (t1 - t0)) * (W - padL - padR);

    const yPercent = series.some((s) => s.unit === "percent");
    let yMin = 0, yMax = 100;
    if (!yPercent) {
      const all = series.flatMap((s) => s.pts.map((p) => p.v));
      yMin = Math.min(...all);
      yMax = Math.max(...all);
      if (yMax - yMin < 1e-9) yMax = yMin + 1;
      const pad = (yMax - yMin) * 0.12;
      yMin = Math.max(0, yMin - pad);
      yMax = yMax + pad;
    }
    const Y = (v) => padT + (1 - (v - yMin) / (yMax - yMin)) * (H - padT - padB);
    const fmtV = (v) => (yPercent ? Math.round(v) + "%" : (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)));

    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;
    for (let i = 0; i <= 4; i++) {
      const v = yMin + ((yMax - yMin) * i) / 4;
      const y = Y(v).toFixed(1);
      svg += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#242838"/>`;
      svg += `<text x="${padL - 8}" y="${Number(y) + 4}" text-anchor="end" font-size="11" fill="#8b90a3">${fmtV(v)}</text>`;
    }
    for (let i = 0; i <= 5; i++) {
      const t = t0 + ((t1 - t0) * i) / 5;
      const d = new Date(t);
      const label = rangeMs <= HIST_RANGES["3d"]
        ? `${pad(d.getHours())}:${pad(d.getMinutes())}`
        : `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}时`;
      svg += `<text x="${X(t).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#8b90a3">${label}</text>`;
    }
    for (const s of series) {
      const dAttr = s.pts.map((p, i) => `${i ? "L" : "M"}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join("");
      svg += `<path d="${dAttr}" fill="none" stroke="${s.color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>`;
      const last = s.pts[s.pts.length - 1];
      svg += `<circle cx="${X(last.t).toFixed(1)}" cy="${Y(last.v).toFixed(1)}" r="3" fill="${s.color}"/>`;
    }
    svg += `<line id="hist-guide" x1="0" y1="${padT}" x2="0" y2="${H - padB}" stroke="#8b90a3" stroke-dasharray="3,3" visibility="hidden"/>`;
    svg += "</svg>";
    $("hist-chart").innerHTML = svg;
    histChart = { series, X, Y, t0, t1, W, padL, padR };
  }

  function fmtHistVal(v, unit) {
    if (unit === "percent") return (Math.round(v * 10) / 10) + "%";
    return String(Math.round(v * 100) / 100);
  }

  $("hist-chart-wrap").addEventListener("mousemove", (e) => {
    if (!histChart) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const { series, t0, t1, padL, padR, W } = histChart;
    if (px < padL || px > W - padR) { $("hist-tip").style.display = "none"; return; }
    const t = t0 + ((px - padL) / (W - padL - padR)) * (t1 - t0);
    const rows = [];
    for (const s of series) {
      let best = null, bd = Infinity;
      for (const p of s.pts) { const d = Math.abs(p.t - t); if (d < bd) { bd = d; best = p; } }
      if (best) rows.push({ s, p: best });
    }
    if (!rows.length) { $("hist-tip").style.display = "none"; return; }
    const guide = document.getElementById("hist-guide");
    if (guide) {
      const gx = histChart.X(rows[0].p.t).toFixed(1);
      guide.setAttribute("x1", gx);
      guide.setAttribute("x2", gx);
      guide.setAttribute("visibility", "visible");
    }
    const d = new Date(rows[0].p.t);
    const tip = $("hist-tip");
    tip.innerHTML = `<div class="tt-time">${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}</div>` +
      rows.map(({ s, p }) => `<div class="tt-row"><span class="tt-dot" style="background:${s.color}"></span>${esc(s.name)}：<b>${fmtHistVal(p.v, s.unit)}</b></div>`).join("");
    tip.style.display = "flex";
    tip.style.left = Math.min(Math.max(px + 14, 0), W - tip.offsetWidth - 4) + "px";
    tip.style.top = "8px";
  });
  $("hist-chart-wrap").addEventListener("mouseleave", () => {
    $("hist-tip").style.display = "none";
    const guide = document.getElementById("hist-guide");
    if (guide) guide.setAttribute("visibility", "hidden");
  });

  $("hist-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-range]");
    if (b && histAccount) openHistory(histAccount, b.getAttribute("data-range"));
  });
  $("hist-close").addEventListener("click", () => $("hist").close());
  $("hist").addEventListener("click", (e) => { if (e.target === $("hist")) $("hist").close(); });

  /* ───────── 启动 ───────── */
  (async function init() {
    try {
      await loadState();
    } catch (e) {
      $("banner").textContent = "⚠ 无法连接后端：" + e.message + "（请确认 node server/index.js 已启动）";
      $("banner").classList.add("show");
      return;
    }
    setInterval(async () => {
      try { await loadState(); } catch { /* 后端瞬时不可达时保留上一次画面 */ }
    }, 5000);
    setInterval(renderSched, 1000);
  })();
})();
