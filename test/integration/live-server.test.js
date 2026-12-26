const { describe, before, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { findOnPath } = require("../../spec/helpers/server-resolver");
const { LiveLspClient, fileUri } = require("../../spec/helpers/live-lsp-client");

describe("ide-texlab official server", () => {
  let serverPath;
  let adapter, client, disposable, rootPath, main;

  before(
    async () => {
      serverPath = process.env.TEXLAB_PATH || (await findOnPath("texlab"));
    },
    { timeout: 20000 },
  );

  beforeEach(
    async (t) => {
      if (!serverPath) return;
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

      rootPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ide-texlab-live-")));
      main = (await lumine.packages.activatePackage("ide-texlab")).mainModule;
      lumine.config.set("ide-texlab.serverPath", serverPath);
      lumine.config.set("ide-texlab.diagnosticsDelay", 0);
      lumine.config.set("ide-texlab.latexFormatter", "none");
      disposable = main.consumeIde({
        registerAdapter(registered) {
          adapter = registered;
          return { dispose() {} };
        },
        reportMissingServer() {},
      });
      client = new LiveLspClient(adapter, rootPath);
    },
    { timeout: 20000 },
  );

  afterEach(
    async () => {
      if (!serverPath) return;
      await client.stop();
      disposable.dispose();
      for (const key of [
        "serverPath",
        "diagnosticsDelay",
        "latexFormatter",
        "diagnostics.allowedPatterns",
        "symbols.ignoredPatterns",
      ])
        lumine.config.unset(`ide-texlab.${key}`);
      await lumine.packages.deactivatePackage("ide-texlab");
      const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(rootPath));
      if (
        !relative ||
        relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
      )
        throw new Error("Texlab fixture cleanup must remain inside its owned temporary directory.");
      fs.rmSync(rootPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
    { timeout: 20000 },
  );

  it(
    "serves diagnostics, completion, formatting and document structure",
    { timeout: 20000 },
    async (t) => {
      if (!serverPath) return t.skip("texlab is unavailable");
      const { capabilities, serverInfo } = await client.start();
      assert.equal(serverInfo.name, "TexLab");
      if (process.env.TEXLAB_VERSION) assert.equal(serverInfo.version, process.env.TEXLAB_VERSION);
      else assert.match(serverInfo.version, /^\d+\.\d+\.\d+$/);
      assert.equal(capabilities.completionProvider.resolveProvider, true);
      assert.equal(capabilities.documentFormattingProvider, true);
      assert.equal(capabilities.inlayHintProvider, true);

      const texUri = fileUri(path.join(rootPath, "main.tex"));
      client.open(
        texUri,
        "latex",
        "\\documentclass{article}\n\\begin{document}\n\\section{Intro}\n\\label{dup}\n\\label{dup}\n\\ref{missing}\n\\sec\n\\end{document}\n",
      );
      const diagnostics = await client.waitFor(
        () =>
          client
            .messages("textDocument/publishDiagnostics")
            .find(({ params }) =>
              params.diagnostics.some(({ message }) => message === "Duplicate label"),
            )?.params.diagnostics,
        "duplicate-label diagnostics",
      );
      assert.equal(
        diagnostics.some(({ message }) => message === "Undefined reference"),
        true,
      );

      const completion = await client.request("textDocument/completion", {
        textDocument: { uri: texUri },
        position: { line: 6, character: 4 },
      });
      assert.ok(completion.items.map(({ label }) => label).includes("sec"));
      const symbols = await client.request("textDocument/documentSymbol", {
        textDocument: { uri: texUri },
      });
      assert.ok(symbols.map(({ name }) => name).includes("Intro"));

      const bibUri = fileUri(path.join(rootPath, "references.bib"));
      client.open(bibUri, "bibtex", "@article{key,title={Title},author={Name}}\n");
      const edits = await client.request("textDocument/formatting", {
        textDocument: { uri: bibUri },
        options: { tabSize: 2, insertSpaces: true },
      });
      assert.ok(edits[0].newText.includes("title = {Title}"));
    },
  );

  it(
    "uses Rust flags, verbose comments and dotted capture names in server filters",
    { timeout: 20000 },
    async (t) => {
      if (!serverPath) return t.skip("texlab is unavailable");
      lumine.config.set("ide-texlab.diagnostics.allowedPatterns", [
        "(?x)^Duplicate\\x20#(\nlabel$",
      ]);
      lumine.config.set("ide-texlab.symbols.ignoredPatterns", ["(?i)(?P<name.part>^intro$)"]);
      await client.start();
      const uri = fileUri(path.join(rootPath, "filters.tex"));
      client.open(
        uri,
        "latex",
        "\\documentclass{article}\n\\begin{document}\n\\section{Intro}\n\\label{dup}\n\\label{dup}\n\\ref{missing}\n\\section{Keep}\n\\end{document}\n",
      );
      const diagnostics = await client.waitFor(
        () =>
          client
            .messages("textDocument/publishDiagnostics")
            .find(({ params }) =>
              params.diagnostics.some(({ message }) => message === "Duplicate label"),
            )?.params.diagnostics,
        "Rust-filtered duplicate-label diagnostics",
      );
      assert.equal(
        diagnostics.every(({ message }) => message === "Duplicate label"),
        true,
      );
      const symbols = await client.request("textDocument/documentSymbol", {
        textDocument: { uri },
      });
      assert.deepEqual(
        symbols.map(({ name }) => name),
        ["Keep"],
      );
    },
  );
});
