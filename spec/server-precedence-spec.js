const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resolveAdapterServer, serverContext } = require("./helpers/server-resolver");

describe("ide-texlab server sources", () => {
  let adapter;
  let registration;
  let reportMissingServer;

  beforeEach(async () => {
    const { mainModule } = await lumine.packages.activatePackage("ide-texlab");
    reportMissingServer = jasmine.createSpy("reportMissingServer");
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
    const getManagedServer = jasmine
      .createSpy("managed installation")
      .and.throwError("Damaged installation");
    const context = serverContext({ getManagedServer });
    expect(await resolveAdapterServer(adapter, context)).toEqual({
      command: process.execPath,
      args: [],
      cwd: context.rootPath,
      transport: "stdio",
    });
    expect(getManagedServer).not.toHaveBeenCalled();
    expect(reportMissingServer).not.toHaveBeenCalled();
  });

  it("reports a damaged managed installation before falling back to discovery", async () => {
    const getManagedServer = jasmine
      .createSpy("managed installation")
      .and.throwError("Damaged installation");
    await expectAsync(
      resolveAdapterServer(adapter, serverContext({ getManagedServer })),
    ).toBeRejectedWithError("Damaged installation");
    expect(getManagedServer).toHaveBeenCalledTimes(1);
    expect(reportMissingServer).not.toHaveBeenCalled();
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
      expect(
        await resolveAdapterServer(adapter, serverContext({ rootPath, env, managedServer })),
      ).toEqual({
        command: process.execPath,
        args: [],
        cwd: rootPath,
        transport: "stdio",
        version: managedServer.version,
      });
      expect(await resolveAdapterServer(adapter, serverContext({ rootPath, env }))).toEqual({
        command: executable,
        args: [],
        cwd: rootPath,
        transport: "stdio",
      });
      expect(reportMissingServer).not.toHaveBeenCalled();
    } finally {
      if (fs.existsSync(executable)) fs.unlinkSync(executable);
      if (fs.existsSync(directory)) fs.rmdirSync(directory);
      fs.rmdirSync(rootPath);
    }
  });

  it("uses the IDE's missing-server report when no source has Texlab", async () => {
    const context = serverContext({ env: { PATH: "" } });
    expect(await resolveAdapterServer(adapter, context)).toBeNull();
    expect(reportMissingServer).toHaveBeenCalledTimes(1);
    const [adapterId, { description }] = reportMissingServer.calls.mostRecent().args;
    expect(adapterId).toBe("ide-texlab");
    expect(description).toContain("[texlab](https://github.com/latex-lsp/texlab)");
    expect(description).toContain("ide-texlab settings");
  });
});
