const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { assetFor, managedServer } = require("../../lib/server");

const registerAdapter = (main) => {
  let adapter;
  const disposable = main.consumeIde({
    registerAdapter(registered) {
      adapter = registered;
      return { dispose() {} };
    },
    getSessions: () => [],
    restart: async () => {},
  });
  return { adapter, disposable };
};

describe("ide-texlab managed release", () => {
  it("names the exact release asset for each platform it supports", () => {
    // Texlab names assets by architecture and system, not by Rust target.
    assert.equal(assetFor({ platform: "win32", arch: "x64" }), "texlab-x86_64-windows.zip");
    assert.equal(assetFor({ platform: "darwin", arch: "arm64" }), "texlab-aarch64-macos.tar.gz");
    assert.equal(assetFor({ platform: "linux", arch: "x64" }), "texlab-x86_64-linux.tar.gz");
    assert.equal(assetFor({ platform: "aix", arch: "ppc64" }), null);
  });
  it("records that the source publishes no checksums", () => {
    // Texlab attaches no .sha256 sidecar to its releases. Stating it keeps the
    // gap visible rather than letting the installer skip a step by accident.
    assert.equal(managedServer.checksum, "none");
  });
});

describe("ide-texlab adapter", () => {
  let adapter;
  let disposable;

  beforeEach(async () => {
    // Applies the configSchema, so the defaults the adapter reads are the ones
    // the manifest declares rather than undefined.
    const { mainModule } = await lumine.packages.activatePackage("ide-texlab");
    ({ adapter, disposable } = registerAdapter(mainModule));
  });
  afterEach(async () => {
    disposable.dispose();
    await lumine.packages.deactivatePackage("ide-texlab");
  });

  it("registers with the language-server service", () => {
    assert.equal(adapter.id, "ide-texlab");
    assert.ok(adapter.grammarScopes.includes("text.tex.latex"));
    assert.ok(adapter.grammarScopes.includes("text.bibtex"));
    assert.deepEqual(adapter.settingsKeyPaths, ["ide-texlab"]);
    const { onMissingServer, ...stdioServer } = adapter.stdioServer;
    assert.deepEqual(stdioServer, {
      configuredPathKey: "ide-texlab.serverPath",
      executableNames: ["texlab"],
      args: [],
    });
    assert.equal(typeof onMissingServer, "function");
  });

  it("answers the texlab section with the options unwrapped", async () => {
    // Texlab pulls `texlab` and parses the answer as its options directly, so
    // wrapping them would leave every setting at its default — which is what
    // reading a Lumine namespace called `texlab` used to do.
    lumine.config.set("ide-texlab.latexFormatter", "tex-fmt");
    lumine.config.set("ide-texlab.build.executable", "tectonic");
    lumine.config.set("ide-texlab.chktex.onEdit", true);

    const options = (await adapter.getSettings()).texlab;
    assert.equal(options.latexFormatter, "tex-fmt");
    assert.equal(options.build.executable, "tectonic");
    assert.equal(options.chktex.onEdit, true);
    assert.equal(options.texlab, undefined);
    // The push carries the same options, under the section name.
    assert.equal((await adapter.getSettings()).texlab.build.executable, "tectonic");
  });

  it("passes the build and formatter defaults through", async () => {
    const options = (await adapter.getSettings()).texlab;
    assert.equal(options.build.executable, "latexmk");
    assert.deepEqual(options.build.args, ["-pdf", "-interaction=nonstopmode", "-synctex=1", "%f"]);
    // latex-tools already compiles on save; both on would compile twice.
    assert.equal(options.build.onSave, false);
    assert.equal(options.build.useFileList, false);
    assert.equal(options.latexFormatter, "latexindent");
    assert.equal(options.bibtexFormatter, "texlab");
    assert.equal(options.formatterLineLength, 80);
    assert.equal(options.completion.matcher, "fuzzy-ignore-case");
    assert.equal(options.hover.symbols, "image");
  });

  it("omits an unset value rather than sending an empty one", async () => {
    const options = (await adapter.getSettings()).texlab;
    assert.equal(options.forwardSearch.executable, undefined);
    assert.equal(options.forwardSearch.args, undefined);
    assert.equal(options.latexindent.local, undefined);
    assert.equal(options.build.filename, undefined);
  });

  it("passes zero-valued limits and delays through to Texlab", async () => {
    // Texlab treats zero as the explicit "no limit" value for inlay hints.
    assert.equal((await adapter.getSettings()).texlab.inlayHints.maxLength, 0);
    lumine.config.set("ide-texlab.formatterLineLength", 0);
    lumine.config.set("ide-texlab.diagnosticsDelay", 0);
    assert.equal((await adapter.getSettings()).texlab.formatterLineLength, 0);
    assert.equal((await adapter.getSettings()).texlab.diagnosticsDelay, 0);
  });

  it("drops a pattern that will not compile", async (t) => {
    // Texlab unwraps the parse of the configuration it pulled, so one bad
    // pattern takes down the thread that read it — silently, leaving every
    // filter apparently ignored.
    t.mock.method(lumine.notifications, "addWarning", () => {});
    lumine.config.set("ide-texlab.symbols.ignoredPatterns", ["^ok$", "(unbalanced"]);

    const options = (await adapter.getSettings()).texlab;
    assert.deepEqual(options.symbols.ignoredPatterns, ["^ok$"]);
    assert.notEqual(lumine.notifications.addWarning.mock.callCount(), 0);
    assert.ok(
      lumine.notifications.addWarning.mock.calls
        .at(-1)
        .arguments[0].includes("ide-texlab.symbols.ignoredPatterns"),
    );
  });

  it("drops look-around and backreferences that Texlab's Rust regex cannot compile", async (t) => {
    t.mock.method(lumine.notifications, "addWarning", () => {});
    lumine.config.set("ide-texlab.diagnostics.allowedPatterns", [
      "^plain$",
      "(?=lookahead)lookahead",
      "(capture)\\1",
    ]);

    assert.deepEqual((await adapter.getSettings()).texlab.diagnostics.allowedPatterns, ["^plain$"]);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 2);
  });

  it("maps current project-detection, symbol and label-prefix settings", async () => {
    const { configSchema } = require("../../package.json");
    assert.notEqual(configSchema.symbols.properties.customEnvironments, undefined);
    assert.equal(configSchema.diagnostics.properties.customEnvironments, undefined);

    lumine.config.set("ide-texlab.build.useFileList", true);
    lumine.config.set("ide-texlab.symbols.customEnvironments", [
      { name: "theorem", displayName: "Theorem", label: true },
    ]);
    lumine.config.set("ide-texlab.experimental.labelDefinitionPrefixes", [["thm", "thm:"]]);
    lumine.config.set("ide-texlab.experimental.labelReferencePrefixes", [["thmref", "thm:"]]);

    const options = (await adapter.getSettings()).texlab;
    assert.equal(options.build.useFileList, true);
    assert.deepEqual(options.symbols.customEnvironments, [
      { name: "theorem", displayName: "Theorem", label: true },
    ]);
    assert.deepEqual(options.experimental.labelDefinitionPrefixes, [["thm", "thm:"]]);
    assert.deepEqual(options.experimental.labelReferencePrefixes, [["thmref", "thm:"]]);
  });

  it("offers a switch only for what Texlab advertises", () => {
    // Read from the server's own capability declaration: Texlab has no
    // signature help, code actions, code lens or semantic tokens, so a switch
    // for one would be a control that does nothing.
    const { configSchema } = require("../../package.json");
    assert.deepEqual(Object.keys(configSchema.features.properties), [
      "diagnostics",
      "autocomplete",
      "hover",
      "definition",
      "references",
      "symbols",
      "format",
      "rename",
      "inlayHints",
    ]);
  });
});
