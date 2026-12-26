const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Texlab Rust pattern settings through the IDE service", () => {
  let adapter;

  const fields = [
    "diagnostics.allowedPatterns",
    "diagnostics.ignoredPatterns",
    "symbols.allowedPatterns",
    "symbols.ignoredPatterns",
  ];

  beforeEach(async (t) => {
    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
      t.mock.method(
        lumine.shell,
        method,
        (
          (value) => () =>
            value
        )(Promise.resolve()),
      );
    const openWindowResult = Promise.resolve();
    t.mock.method(lumine.application, "openWindow", () => openWindowResult);
    const ide = (await lumine.packages.activatePackage("ide")).mainModule;
    await lumine.packages.activatePackage("ide-texlab");
    adapter = ide.manager.adapters.get("ide-texlab");
    assert.notEqual(adapter, undefined);
    t.mock.method(lumine.notifications, "addWarning", () => {});
  });

  afterEach(async () => {
    for (const field of fields) lumine.config.unset(`ide-texlab.${field}`);
    for (const name of ["ide-texlab", "ide"]) {
      await lumine.packages.deactivatePackage(name);
      if (lumine.packages.getLoadedPackage(name)) await lumine.packages.unloadPackage(name);
    }
  });

  it("forwards Rust inline flags and Python-style named captures unchanged", async () => {
    const patterns = [
      "(?i)warning",
      "(?im:^warning$)",
      "(?P<label>warning)",
      "(?i)warn(?-i)ING",
      "(?U:a.*)",
      "(?x)#(",
      "(?P<name.part>warn)",
      "\\(\\?i\\)",
      "[(?i)]",
      "^ordinary$",
    ];
    for (const field of fields) lumine.config.set(`ide-texlab.${field}`, patterns);
    const { texlab } = await adapter.getSettings();
    for (const group of [texlab.diagnostics, texlab.symbols]) {
      assert.deepEqual(group.allowedPatterns, patterns);
      assert.deepEqual(group.ignoredPatterns, patterns);
    }
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
  });

  it("still rejects malformed groups, unsupported flags, lookaround and backreferences", async () => {
    const patterns = [
      "(?i:unbalanced",
      "(?g)unknown",
      "(?=lookahead)",
      "(capture)\\1",
      "(?i)*",
      "[",
    ];
    lumine.config.set("ide-texlab.diagnostics.allowedPatterns", patterns);
    assert.deepEqual((await adapter.getSettings()).texlab.diagnostics.allowedPatterns, []);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), patterns.length);
  });
});
