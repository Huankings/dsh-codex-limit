import { test } from "node:test";
import assert from "node:assert/strict";
import {
  serviceOrigin,
  serviceCA,
  request,
  endpoint,
  scopeId,
} from "../src/network.js";
import { visibleInfo } from "../src/managed.js";
test("packaged network endpoint accepts only explicit HTTPS origins or the default loopback listener", () => {
  assert.equal(serviceOrigin(null), "http://127.0.0.1:47821");
  assert.equal(
    serviceOrigin("https://dcl.example.com"),
    "https://dcl.example.com",
  );
  const site = "https://quota.example.com:8443";
  assert.equal(serviceOrigin(site), site);
  assert.equal(serviceCA(site, undefined), undefined);
  for (const invalid of [
    "",
    null,
    "bogus",
    "-----BEGIN PRIVATE KEY-----",
    "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----",
  ]) {
    assert.throws(() => serviceCA(site, invalid));
  }
  assert.throws(() => serviceCA(null, "bogus"));
  for (const url of [
    "http://dcl.example.com",
    "https://u:p@dcl.example.com",
    "https://dcl.example.com/api",
    "https://dcl.example.com/?x=1",
    "https://dcl.example.com#key",
  ])
    assert.throws(() => serviceOrigin(url));
  assert.equal(scopeId, "");
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:/);
  assert.throws(() => request("https://other.example.com", {}, () => {}));
});
test("old cached managed data never overrides offline privacy or missing policy defaults", () => {
  const policy = {
    prices: { x: [1, 2, 3] },
    five: { on: true, limit: 10 },
    week: { on: true, limit: 60 },
  };
  const info = {
    plan: { policy },
    effective: { policy },
    management: {
      policy,
      totals: { money: 100 },
      calls: 10,
      windows: [
        {
          key: "five",
          mode: "tokens",
          percent: 76.543,
          limit: 1e9,
          used: 400,
          held: 50,
          remaining: 700,
          real: 400,
        },
      ],
    },
  };
  for (const connected of [true, false]) {
    const shown = visibleInfo(info, connected);
    const w = shown.management.windows[0];
    assert.equal(w.percent, 76);
    assert.equal(w.canReset, true);
    for (const key of ["limit", "used", "held", "real", "remaining"])
      assert(!Object.hasOwn(w, key));
    for (const source of [shown.plan, shown.effective, shown.management]) {
      assert(!Object.hasOwn(source.policy, "prices"));
      assert(!Object.hasOwn(source.policy.five, "limit"));
    }
    assert(!Object.hasOwn(shown.management, "totals"));
  }
  policy.detailed = true;
  assert.equal(visibleInfo(info, true).management.totals.money, 100);
  assert.equal(visibleInfo(info, false).management.totals, undefined);
});
