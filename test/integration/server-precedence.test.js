const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resolveAdapterServer, serverContext } = require("../../spec/helpers/server-resolver");

describe("ide-texlab server sources", () => {
  let adapter;
  let registration;
  let reportMissingServer;

  beforeEach(async () => {
    const { mainModule } = await lumine.packages.activatePackage("ide-texlab");
    reportMissingServer = mock.fn();
    registration = mainModule.consumeIde({
      reportMissingServer,
      registerAdapter(value) {
        adapter = value;
        return { dispose() {} };
      },
    });
  });

  afterEach(async () => {
    registration?.dispose();
    lumine.config.unset("ide-texlab.serverPath");
    await lumine.packages.deactivatePackage("ide-texlab");
  });

  it("uses an explicit server without reading a damaged managed installation", async () => {
    lumine.config.set("ide-texlab.serverPath", process.execPath);
    const getManagedServer = mock.fn(() => {
      throw new Error("Damaged installation");
    });
    const context = serverContext({ getManagedServer });
    assert.deepEqual(await resolveAdapterServer(adapter, context), {
      command: process.execPath,
      args: [],
      cwd: context.rootPath,
      transport: "stdio",
    });
    assert.equal(getManagedServer.mock.callCount(), 0);
    assert.equal(reportMissingServer.mock.callCount(), 0);
  });

  it("reports a damaged managed installation before falling back to discovery", async () => {
    const getManagedServer = mock.fn(() => {
      throw new Error("Damaged installation");
    });
    await assert.rejects(resolveAdapterServer(adapter, serverContext({ getManagedServer })), {
      message: "Damaged installation",
    });
    assert.equal(getManagedServer.mock.callCount(), 1);
    assert.equal(reportMissingServer.mock.callCount(), 0);
  });

  it("prefers the managed binary, then discovers Texlab on the project environment's PATH", async () => {
    const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), "ide-texlab-path-"));
    const directory = path.join(rootPath, "bin");
    const executable = path.join(directory, process.platform === "win32" ? "texlab.exe" : "texlab");
    const env = { PATH: "bin" };
    try {
      fs.mkdirSync(directory);
      fs.writeFileSync(executable, "", { mode: 0o700 });
      const managedServer = { binaryPath: process.execPath, version: "5.26.0" };
      assert.deepEqual(
        await resolveAdapterServer(adapter, serverContext({ rootPath, env, managedServer })),
        {
          command: process.execPath,
          args: [],
          cwd: rootPath,
          transport: "stdio",
          version: managedServer.version,
        },
      );
      assert.deepEqual(await resolveAdapterServer(adapter, serverContext({ rootPath, env })), {
        command: executable,
        args: [],
        cwd: rootPath,
        transport: "stdio",
      });
      assert.equal(reportMissingServer.mock.callCount(), 0);
    } finally {
      if (fs.existsSync(executable)) fs.unlinkSync(executable);
      if (fs.existsSync(directory)) fs.rmdirSync(directory);
      fs.rmdirSync(rootPath);
    }
  });

  it("uses the IDE's missing-server report when no source has Texlab", async () => {
    const context = serverContext({ env: { PATH: "" } });
    assert.equal(await resolveAdapterServer(adapter, context), null);
    assert.equal(reportMissingServer.mock.callCount(), 1);
    const [adapterId, { description }] = reportMissingServer.mock.calls.at(-1).arguments;
    assert.equal(adapterId, "ide-texlab");
    assert.ok(description.includes("[texlab](https://github.com/latex-lsp/texlab)"));
    assert.ok(description.includes("ide-texlab settings"));
  });
});
