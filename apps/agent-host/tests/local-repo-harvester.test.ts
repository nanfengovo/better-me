import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  checkPublicResumeLinks,
  isPrivateOrReservedIp,
  LocalRepoHarvesterError,
  scanLocalProjectDirectory,
} from "../src/local-repo-harvester/service.js";

test("scanLocalProjectDirectory extracts read-only .NET/Avalonia and TS metadata, scrubs NDA terms & PII, and never reads source files", async () => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "bm-harvester-home-"));
  try {
    const codeDir = path.join(tempHome, "Code");
    const ismDir = path.join(codeDir, "Industrial Storage Manager");
    await fs.mkdir(path.join(ismDir, "src"), { recursive: true });
    await fs.writeFile(
      path.join(ismDir, "src", "ISM.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
        <ItemGroup>
          <PackageReference Include="Avalonia" Version="11.2.0" />
          <PackageReference Include="CommunityToolkit.Mvvm" Version="8.4.0" />
          <PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" Version="8.0.8" />
        </ItemGroup>
      </Project>`,
      "utf8",
    );
    await fs.writeFile(
      path.join(ismDir, "README.md"),
      `# Industrial Storage Manager\n\n面向恩智浦与产线的跨平台清理工具，联系作者 secret@example.com 或 13800138000。\n`,
      "utf8",
    );
    await fs.writeFile(path.join(ismDir, "SecretSource.cs"), `public class SecretKey { const string KEY = "DO_NOT_READ"; }`, "utf8");

    const scanned = await scanLocalProjectDirectory({
      directoryPath: codeDir,
      redactTerms: ["恩智浦"],
      allowedRootOverride: tempHome,
    });

    assert.equal(scanned.projects.length, 1);
    const proj = scanned.projects[0]!;
    assert.equal(proj.name, "Industrial Storage Manager");
    assert.ok(proj.detectedStack.includes("Avalonia UI"));
    assert.ok(proj.detectedStack.includes("CommunityToolkit.Mvvm"));
    assert.ok(proj.detectedStack.includes("EF Core SQLite"));
    assert.ok(proj.readmeSummary?.includes("[客户已脱敏]"));
    assert.ok(!proj.readmeSummary?.includes("恩智浦"));
    assert.ok(!proj.readmeSummary?.includes("secret@example.com"));
    assert.ok(!proj.readmeSummary?.includes("13800138000"));
    assert.ok(!JSON.stringify(scanned).includes("DO_NOT_READ"));
  } finally {
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test("scanLocalProjectDirectory blocks paths outside allowed home root and sensitive dot-directories", async () => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "bm-harvester-guard-"));
  try {
    const sshDir = path.join(tempHome, ".ssh");
    await fs.mkdir(sshDir, { recursive: true });
    await assert.rejects(
      () => scanLocalProjectDirectory({ directoryPath: sshDir, allowedRootOverride: tempHome }),
      (err: unknown) => err instanceof LocalRepoHarvesterError && err.code === "sensitive_directory_blocked",
    );
    await assert.rejects(
      () => scanLocalProjectDirectory({ directoryPath: "/etc", allowedRootOverride: tempHome }),
      (err: unknown) => err instanceof LocalRepoHarvesterError && err.code === "outside_home_directory",
    );
  } finally {
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test("checkPublicResumeLinks blocks SSRF private/loopback targets and flags 404 private repos", async () => {
  assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("192.168.1.10"), true);
  assert.equal(isPrivateOrReservedIp("::1"), true);
  assert.equal(isPrivateOrReservedIp("140.82.121.4"), false);

  const results = await checkPublicResumeLinks(
    [
      "http://localhost:5179/internal",
      "https://intranet.corp/repo",
      "https://github.com/nanfengovo/Industrial-Storage-Manager",
      "https://github.com/nanfengovo/private-repo",
    ],
    {
      resolveDns: async (hostname) =>
        hostname === "intranet.corp" ? [{ address: "10.0.0.8" }] : [{ address: "140.82.121.4" }],
      fetchFn: (async (url: string | URL) => {
        const str = String(url);
        return new Response(null, { status: str.includes("private-repo") ? 404 : 200 });
      }) as typeof fetch,
    },
  );

  assert.equal(results.length, 4);
  assert.equal(results[0]!.ok, false);
  assert.equal(results[1]!.ok, false);
  assert.match(results[1]!.reason ?? "", /保留\/私有网段/);
  assert.equal(results[2]!.ok, true);
  assert.equal(results[3]!.ok, false);
  assert.equal(results[3]!.status, 404);
});
