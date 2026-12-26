const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Disposable } = require("lumine");

describe("Texlab regex character class configuration", () => {
  let adapter, lease;
  beforeEach(async (t) => {
    const main = (await lumine.packages.activatePackage("ide-texlab")).mainModule;
    lease = main.consumeIde({
      registerAdapter(value) {
        adapter = value;
        return new Disposable();
      },
    });
    t.mock.method(lumine.notifications, "addWarning", () => {});
  });
  afterEach(async () => {
    lease.dispose();
    for (const field of [
      "diagnostics.allowedPatterns",
      "diagnostics.ignoredPatterns",
      "symbols.allowedPatterns",
      "symbols.ignoredPatterns",
    ])
      lumine.config.unset(`ide-texlab.${field}`);
    await lumine.packages.deactivatePackage("ide-texlab");
  });
  it("forwards literal class characters without mistaking them for lookaround", async () => {
    const values = ["[(?=)]", "[(!)]", "[\\[?=]", "plain(abc)"];
    for (const field of [
      "diagnostics.allowedPatterns",
      "diagnostics.ignoredPatterns",
      "symbols.allowedPatterns",
      "symbols.ignoredPatterns",
    ])
      lumine.config.set(`ide-texlab.${field}`, values);
    const { texlab } = await adapter.getSettings();
    for (const group of [texlab.diagnostics, texlab.symbols]) {
      assert.deepEqual(group.allowedPatterns, values);
      assert.deepEqual(group.ignoredPatterns, values);
    }
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
  });
  it("keeps rejecting actual lookaround, backreferences and malformed patterns", async () => {
    lumine.config.set("ide-texlab.diagnostics.allowedPatterns", ["(?=x)", "(a)\\1", "["]);
    assert.deepEqual((await adapter.getSettings()).texlab.diagnostics.allowedPatterns, []);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 3);
  });
});
