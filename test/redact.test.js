/**
 * redact.test.js — 出口擦除单测（node:test，零依赖）
 *
 * 覆盖两件事：meta 白名单只放已知非敏感键；文本里的凭据被擦掉但不误伤正常诊断信息。
 * 运行：npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { publicMeta, scrubSecrets } from "../server/redact.js";

test("publicMeta：只保留白名单键，丢弃未知字段与结构化值", () => {
  const meta = {
    level: "pro",
    warning: "额度数据缺失",
    available: true,
    headers: { Authorization: "Bearer x" },
    extra: "provider echo",
    nested: { a: 1 },
  };
  assert.deepEqual(publicMeta(meta), { level: "pro", warning: "额度数据缺失", available: true });
  assert.deepEqual(publicMeta(null), {});
  assert.deepEqual(publicMeta("string"), {});
  assert.deepEqual(publicMeta([{ level: "x" }]), {});
  // 白名单键但值是非文案类型：对象丢弃，数字保留
  assert.deepEqual(publicMeta({ level: 42, warning: { deep: true } }), { level: 42 });
});

test("publicMeta：超长文案截断", () => {
  assert.equal(publicMeta({ warning: "x".repeat(500) }).warning.length, 200);
});

test("scrubSecrets：擦掉本账号已知凭据（含 test.keyOverride）", () => {
  const account = {
    credentials: { apiKey: "sk-KNOWNKEY123456" },
    test: { keyOverride: "sk-OVERRIDE999999" },
  };
  const out = scrubSecrets("invalid key sk-KNOWNKEY123456 / override sk-OVERRIDE999999", account);
  assert.ok(!out.includes("KNOWNKEY"));
  assert.ok(!out.includes("OVERRIDE"));
  assert.ok(out.includes("***"));
});

test("scrubSecrets：兜底擦掉 Bearer 与常见密钥形状", () => {
  const out = scrubSecrets('HTTP 401: {"error":"Bearer aaaabbbbccccdddd","api_key":"zzzzzzzzzzzzzzzz"}', {});
  assert.ok(!out.includes("aaaabbbbccccdddd"));
  assert.ok(!out.includes("zzzzzzzzzzzzzzzz"));
  assert.ok(out.includes("***"));
});

test("scrubSecrets：非密钥文本原样保留（endpoint / region 不参与擦除）", () => {
  const account = {
    credentials: { apiKey: "sk-SECRETSECRET1", endpoint: "https://api.example.com", region: "cn-beijing" },
  };
  const text = "HTTP 502: upstream https://api.example.com (cn-beijing) timeout";
  assert.equal(scrubSecrets(text, account), text);
});
