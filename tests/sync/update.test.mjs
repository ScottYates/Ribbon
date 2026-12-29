import assert from "node:assert/strict";
import { test } from "node:test";
import { isNewer, latestVersion, parseVersion } from "../../extension/src/core/update.js";

test("version comparison", () => {
  assert.ok(isNewer("1.1.0", "1.0.0"));
  assert.ok(isNewer("1.1.0", "1.0.9"));
  assert.ok(isNewer("1.10.0", "1.9.0"));
  assert.ok(isNewer("2.0.0", "1.9.9"));
  assert.ok(!isNewer("1.0.0", "1.0.0"));
  assert.ok(!isNewer("1.0.0", "1.1.0"));
  assert.ok(!isNewer("1.0.0", "1.0.0"));
  assert.ok(isNewer("1.0.0", "1.0.0-beta"), "a release beats its pre-release");
  assert.ok(!isNewer("1.0.0-beta", "1.0.0"));
  assert.deepEqual(parseVersion("1.2.3"), [1, 2, 3]);
});

test("latest version from a Firefox update manifest", () => {
  const m = { addons: { "x@y": { updates: [{ version: "1.0.0" }, { version: "1.2.0" }, { version: "1.1.0" }] } } };
  assert.equal(latestVersion(m, "x@y"), "1.2.0");
  assert.equal(latestVersion(m, "missing"), null);
  assert.equal(latestVersion({}, "x@y"), null);
});
