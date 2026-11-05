/**
 * providers.test.js — 适配器单测（node:test + 原生 Response，零依赖）
 *
 * 只测「把厂商响应映射成 Meter」与注册表契约，不发真实网络请求：
 * 每个用例替换 globalThis.fetch，断言请求形态与解析结果。
 *
 * 运行：npm test
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import glm from "../server/providers/glm.js";
import deepseek from "../server/providers/deepseek.js";
import { getProvider, providerSummaries } from "../server/providers/index.js";

const realFetch = globalThis.fetch;
const UNITS = new Set(["percent", "credit", "currency"]);

afterEach(() => { globalThis.fetch = realFetch; });

/** 替换 fetch，返回调用记录；handler 可返回 { status, body } 或直接返回 body 对象 */
function mockFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const res = typeof handler === "function" ? handler(String(url), opts) : handler;
    const { status = 200, body = res } = res && res.body !== undefined ? res : { body: res };
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return calls;
}

test("glm：unit 3 / 6 分别映射为 5h 与 weekly 百分比指标", async () => {
  const now = Date.now();
  const calls = mockFetch({
    success: true,
    data: {
      level: "pro",
      limits: [
        { type: "TOKENS_LIMIT", unit: 3, percentage: 42.5, nextResetTime: now + 3600_000 },
        { type: "TOKENS_LIMIT", unit: 6, percentage: 80, nextResetTime: now + 86_400_000 },
      ],
    },
  });

  const res = await glm.fetch({ credentials: { apiKey: "test-key" } });

  assert.equal(res.ok, true);
  assert.deepEqual(res.meters.map((m) => m.key), ["5h", "weekly"]);
  assert.equal(res.meters[0].usedPct, 42.5);
  assert.equal(res.meters[1].usedPct, 80);
  assert.ok(res.meters.every((m) => m.unit === "percent" && m.unit));
  assert.equal(calls[0].url, "https://open.bigmodel.cn/api/monitor/usage/quota/limit");
  assert.equal(calls[0].opts.headers.Authorization, "test-key");
  assert.equal(res.meta.level, "pro");
});

test("glm：团队版带 ?type=2 与组织/项目请求头", async () => {
  const calls = mockFetch({ success: true, data: { limits: [] } });

  const res = await glm.fetch({
    credentials: { apiKey: "team-key", organizationId: "org-1", projectId: "proj-2" },
  });

  assert.equal(res.ok, true);
  assert.match(calls[0].url, /\?type=2$/);
  assert.equal(calls[0].opts.headers["bigmodel-organization"], "org-1");
  assert.equal(calls[0].opts.headers["bigmodel-project"], "proj-2");
  assert.match(res.meta.level, /团队版/);
});

test("glm：401 时返回可读错误而不是抛异常", async () => {
  mockFetch({ status: 401, body: { success: false, msg: "unauthorized" } });

  const res = await glm.fetch({ credentials: { apiKey: "bad-key" } });

  assert.equal(res.ok, false);
  assert.equal(res.status, 401);
  assert.match(res.error, /API Key 无效或已过期/);
});

test("glm：缺少 API Key 时不发请求", async () => {
  const calls = mockFetch({});

  const res = await glm.fetch({ credentials: {} });

  assert.equal(res.ok, false);
  assert.match(res.error, /缺少 API Key/);
  assert.equal(calls.length, 0);
});

test("deepseek：充值余额映射为 currency 指标", async () => {
  const calls = mockFetch({
    is_available: true,
    balance_infos: [
      { currency: "CNY", total_balance: "88.42", granted_balance: "0.00", topped_up_balance: "100.00" },
    ],
  });

  const res = await deepseek.fetch({ credentials: { apiKey: "sk-test" } });

  assert.equal(res.ok, true);
  assert.equal(res.meters.length, 1);
  const m = res.meters[0];
  assert.equal(m.unit, "currency");
  assert.equal(m.remaining, 88.42);
  assert.equal(m.currency, "CNY");
  assert.equal(m.available, true);
  assert.match(m.note, /赠送/);
  assert.equal(calls[0].url, "https://api.deepseek.com/user/balance");
  assert.equal(calls[0].opts.headers.Authorization, "Bearer sk-test");
});

test("deepseek：余额字段缺失时返回错误", async () => {
  mockFetch({ is_available: true, balance_infos: [] });

  const res = await deepseek.fetch({ credentials: { apiKey: "sk-test" } });

  assert.equal(res.ok, false);
  assert.match(res.error, /balance_infos/);
});

test("注册表：id 唯一、元数据结构完整、unit 取值合法", () => {
  const list = providerSummaries();

  assert.ok(list.length >= 13, "至少注册 13 家厂商");
  const ids = list.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, "provider id 不能重复");

  for (const p of list) {
    assert.ok(p.id && p.name && p.tagline, `${p.id} 缺少 id/name/tagline`);
    assert.ok(Array.isArray(p.form) && p.form.length > 0, `${p.id} form 为空`);
    assert.ok(Array.isArray(p.meters) && p.meters.length > 0, `${p.id} meters 为空`);
    for (const m of p.meters) {
      assert.ok(UNITS.has(m.unit), `${p.id}/${m.key} 的 unit 非法：${m.unit}`);
      assert.ok(m.key && m.name, `${p.id} 指标缺少 key/name`);
    }
  }

  assert.equal(getProvider("glm").id, "glm");
  assert.equal(getProvider("not-exist"), null);
});
