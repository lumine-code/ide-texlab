const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
const { Disposable } = require("lumine");

describe("Texlab asynchronous Rust regex initialization", () => {
  let adapter, lease, runtime, main;
  const fields = [
    "diagnostics.allowedPatterns",
    "diagnostics.ignoredPatterns",
    "symbols.allowedPatterns",
    "symbols.ignoredPatterns",
  ];

  const deferred = () => {
    let resolve;
    const promise = new Promise((complete) => {
      resolve = complete;
    });
    return { promise, resolve };
  };

  beforeEach(async () => {
    main = (await lumine.packages.activatePackage("ide-texlab")).mainModule;
    runtime = require("../../lib/regex-runtime");
    lease = main.consumeIde({
      registerAdapter(value) {
        adapter = value;
        return new Disposable();
      },
    });
    for (const field of fields) lumine.config.set(`ide-texlab.${field}`, []);
  });

  afterEach(async () => {
    lease.dispose();
    for (const field of fields) lumine.config.unset(`ide-texlab.${field}`);
    lumine.config.unset("ide-texlab.build.executable");
    await lumine.packages.deactivatePackage("ide-texlab");
  });

  it("does not initialize WASM for settings without regex filters", async (t) => {
    const loading = t.mock.method(runtime, "load", () => {});
    assert.deepEqual((await adapter.getSettings()).texlab.diagnostics.allowedPatterns, []);
    assert.equal(loading.mock.callCount(), 0);
  });

  it("shares the native ESM import and its asynchronously initialized WASM", async () => {
    const first = runtime.load();
    assert.equal(runtime.load(), first);
    const namespace = await first;
    assert.equal(typeof namespace.RRegex, "function");
    assert.equal(namespace.__wasm.memory instanceof WebAssembly.Memory, true);
    const expression = new namespace.RRegex("(?i)warning");
    assert.equal(expression.isMatch("WARNING"), true);
    expression.free();
  });

  it("does not validate or warn after the adapter lease is retired during import", async (t) => {
    const pending = deferred();
    const constructor = mock.fn();
    t.mock.method(runtime, "load", () => pending.promise);
    const warning = t.mock.method(lumine.notifications, "addWarning", () => {});
    lumine.config.set("ide-texlab.diagnostics.allowedPatterns", ["["]);
    const request = adapter.getSettings();
    lease.dispose();
    pending.resolve({ RRegex: constructor });
    assert.deepEqual(await request, {});
    assert.equal(constructor.mock.callCount(), 0);
    assert.equal(warning.mock.callCount(), 0);
  });

  it("keeps one settings snapshot while the regex engine is loading", async (t) => {
    const native = await runtime.load();
    const pending = deferred();
    t.mock.method(runtime, "load", () => pending.promise);
    lumine.config.set("ide-texlab.build.executable", "first-build");
    lumine.config.set("ide-texlab.diagnostics.allowedPatterns", ["^first$"]);
    const request = adapter.getSettings();
    lumine.config.set("ide-texlab.build.executable", "later-build");
    lumine.config.set("ide-texlab.diagnostics.allowedPatterns", ["^later$"]);
    pending.resolve(native);
    const settings = (await request).texlab;
    assert.equal(settings.build.executable, "first-build");
    assert.deepEqual(settings.diagnostics.allowedPatterns, ["^first$"]);
  });

  it("reports initialization errors without rejecting valid filters and can retry", async (t) => {
    const actualLoad = runtime.load.bind(runtime);
    let first = true;
    t.mock.method(runtime, "load", () => {
      if (first) {
        first = false;
        return Promise.reject(new Error("Cannot initialize Rust regex"));
      }
      return actualLoad();
    });
    const warning = t.mock.method(lumine.notifications, "addWarning", () => {});
    lumine.config.set("ide-texlab.diagnostics.allowedPatterns", ["(?i)warning"]);
    await assert.rejects(adapter.getSettings(), { message: "Cannot initialize Rust regex" });
    assert.deepEqual((await adapter.getSettings()).texlab.diagnostics.allowedPatterns, [
      "(?i)warning",
    ]);
    assert.equal(warning.mock.callCount(), 0);
  });
});
