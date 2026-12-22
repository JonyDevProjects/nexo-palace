/**
 * Nexo-Palace — Tests unitarios del Benchmark Harness genérico v0.6.0
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ALL_CASE_IDS,
  BENCH_SCHEMA_VERSION,
  buildFullBenchCases,
  DEFAULT_QUERIES_BY_LANGUAGE,
  detectProject,
  getConnectedCodePairs,
  getQueryForScope,
  installBenchmarks,
  loadBenchConfig,
  runFullBench,
  runQuickBench,
  selectBestSourceFile,
} from "../../src/benchmark-harness.ts";
import { estimateTokens, parseMeasuredTokens } from "../../src/herdr-runner.ts";

const TEST_ROOT = join(tmpdir(), `nexo-bench-test-${Date.now()}`);
const tsRepo = join(TEST_ROOT, "ts-repo");
const jsWithTsconfigRepo = join(TEST_ROOT, "js-false-ts");
const pyOdooRepo = join(TEST_ROOT, "py-odoo");
const rustMonoRepo = join(TEST_ROOT, "rust-mono");
const goRepo = join(TEST_ROOT, "go-repo");
const javaRepo = join(TEST_ROOT, "java-repo");
const kotlinRepo = join(TEST_ROOT, "kotlin-repo");
const csharpRepo = join(TEST_ROOT, "csharp-repo");
const phpRepo = join(TEST_ROOT, "php-repo");
const pnpmMonoRepo = join(TEST_ROOT, "pnpm-mono");
const smartSelRepo = join(TEST_ROOT, "smart-sel");

function write(filePath: string, content: string): void {
  const dir = filePath.slice(0, filePath.lastIndexOf("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

beforeAll(() => {
  // 1. TypeScript project
  write(join(tsRepo, "package.json"), JSON.stringify({ name: "test-project", version: "1.0.0" }, null, 2));
  write(join(tsRepo, "tsconfig.json"), "{}");
  write(join(tsRepo, "src/cli.ts"), 'export function main() { console.log("hello"); }\n');
  write(join(tsRepo, "src/server.ts"), 'import { main } from "./cli"; export function startServer() { main(); }\n');
  write(join(tsRepo, "src/index.ts"), 'export { main } from "./cli";\n');
  write(join(tsRepo, "tests/cli.test.ts"), 'import { main } from "../src/cli";\nconsole.log(main);\n');

  // 2. JS project with accidental tsconfig.json (no .ts files)
  write(join(jsWithTsconfigRepo, "package.json"), JSON.stringify({ name: "js-only" }));
  write(join(jsWithTsconfigRepo, "tsconfig.json"), "{}");
  write(join(jsWithTsconfigRepo, "src/index.js"), "export const ok = true;\n");
  write(join(jsWithTsconfigRepo, "src/helper.js"), "export function help() {}\n");

  // 3. Python Odoo-like project without pyproject.toml
  write(join(pyOdooRepo, "addons/my_addon/__init__.py"), "from . import models\n");
  write(join(pyOdooRepo, "addons/my_addon/__manifest__.py"), "{'name': 'MyAddon'}\n");
  write(join(pyOdooRepo, "tests/test_addon.py"), "def test_ok(): assert True\n");

  // 4. Rust workspace monorepo
  write(join(rustMonoRepo, "Cargo.toml"), '[workspace]\nmembers = ["crates/*"]\n');
  write(join(rustMonoRepo, "crates/core/Cargo.toml"), '[package]\nname = "core"\n');
  write(join(rustMonoRepo, "crates/core/src/lib.rs"), "pub fn run() {}\n");
  write(join(rustMonoRepo, "crates/cli/Cargo.toml"), '[package]\nname = "cli"\n');
  write(join(rustMonoRepo, "crates/cli/src/main.rs"), "fn main() {}\n");

  // 5. Go project
  write(join(goRepo, "go.mod"), "module example.com/app\n");
  write(join(goRepo, "main.go"), "package main\nfunc main() {}\n");
  write(join(goRepo, "pkg/service/svc.go"), "package service\n");
  write(join(goRepo, "pkg/service/svc_test.go"), "package service\n");

  // 6. Java project
  write(join(javaRepo, "pom.xml"), "<project></project>\n");
  write(join(javaRepo, "src/main/java/Application.java"), "class Application {}\n");

  // 7. Kotlin project
  write(join(kotlinRepo, "build.gradle.kts"), "plugins {}\n");
  write(join(kotlinRepo, "src/Main.kt"), "fun main() {}\n");

  // 8. C# project
  write(join(csharpRepo, "App.csproj"), "<Project></Project>\n");
  write(join(csharpRepo, "src/Program.cs"), "class Program {}\n");

  // 9. PHP project
  write(join(phpRepo, "composer.json"), JSON.stringify({ name: "vendor/app" }));
  write(join(phpRepo, "src/index.php"), "<?php echo 'ok';\n");

  // 10. pnpm + Tauri hybrid monorepo
  write(join(pnpmMonoRepo, "pnpm-workspace.yaml"), 'packages:\n  - "packages/*"\n');
  write(join(pnpmMonoRepo, "package.json"), JSON.stringify({ name: "hybrid-mono" }));
  write(join(pnpmMonoRepo, "tsconfig.json"), "{}");
  write(join(pnpmMonoRepo, "packages/ui/src/index.ts"), "export const ui = 1;\n");
  write(join(pnpmMonoRepo, "packages/player/src-tauri/Cargo.toml"), '[package]\nname = "player"\n');
  write(join(pnpmMonoRepo, "packages/player/src-tauri/src/main.rs"), "fn main() {}\n");

  // 11. Smart selection repo (no index/main/app, only alpha.ts and beta.ts where beta has a test)
  write(join(smartSelRepo, "package.json"), JSON.stringify({ name: "smart-sel" }));
  write(join(smartSelRepo, "tsconfig.json"), "{}");
  write(join(smartSelRepo, "src/alpha.ts"), "export const a = 1;\n");
  write(join(smartSelRepo, "src/beta.ts"), "export const b = 2;\n");
  write(join(smartSelRepo, "tests/beta.test.ts"), "import { b } from '../src/beta';\n");
});

afterAll(() => {
  rmSync(TEST_ROOT, { recursive: true, force: true });
});

describe("detectProject", () => {
  it("detecta typescript con package.json y tsconfig.json", () => {
    const manifest = detectProject(tsRepo);
    expect(manifest.language).toBe("typescript");
    expect(manifest.detectedLanguages).toContain("typescript");
    expect(manifest.isMonorepo).toBe(false);
    expect(manifest.packageName).toBe("test-project");
    expect(manifest.sourceDirs).toContain("src");
    expect(manifest.hasGit).toBe(false);
  });

  it("evita falso positivo de typescript cuando tsconfig.json existe pero solo hay archivos .js", () => {
    const manifest = detectProject(jsWithTsconfigRepo);
    expect(manifest.language).toBe("javascript");
    expect(manifest.detectedLanguages).not.toContain("typescript");
  });

  it("detecta proyecto Python sin pyproject.toml usando archivos fuente", () => {
    const manifest = detectProject(pyOdooRepo);
    expect(manifest.language).toBe("python");
    expect(manifest.entryPoints.some((e) => e.endsWith("__init__.py"))).toBe(true);
    expect(manifest.testPatterns).toContain("test_*");
  });

  it("detecta monorepo Rust workspace y cuenta miembros", () => {
    const manifest = detectProject(rustMonoRepo);
    expect(manifest.language).toBe("rust");
    expect(manifest.isMonorepo).toBe(true);
    expect(manifest.workspaceCount).toBe(2);
  });

  it("detecta monorepo híbrido pnpm + Tauri (multilenguaje)", () => {
    const manifest = detectProject(pnpmMonoRepo);
    expect(manifest.isMonorepo).toBe(true);
    expect(manifest.workspaceCount).toBe(2);
    expect(manifest.detectedLanguages).toContain("typescript");
    expect(manifest.detectedLanguages).toContain("rust");
  });

  it("detecta entry points para Go, Java, Kotlin, C# y PHP", () => {
    const goManifest = detectProject(goRepo);
    expect(goManifest.language).toBe("go");
    expect(goManifest.entryPoints).toContain("main.go");
    expect(detectProject(javaRepo).entryPoints.some((e) => e.endsWith("Application.java"))).toBe(true);
    expect(detectProject(kotlinRepo).entryPoints.some((e) => e.endsWith("Main.kt"))).toBe(true);
    expect(detectProject(csharpRepo).entryPoints.some((e) => e.endsWith("Program.cs"))).toBe(true);
    expect(detectProject(phpRepo).entryPoints.some((e) => e.endsWith("index.php"))).toBe(true);
  });

  it("encuentra entry points y patrones de tests de typescript", () => {
    const manifest = detectProject(tsRepo);
    expect(manifest.entryPoints).toContain("src/cli.ts");
    expect(manifest.entryPoints).toContain("src/server.ts");
    expect(manifest.entryPoints).toContain("src/index.ts");
    expect(manifest.testPatterns.some((p) => p.includes("test"))).toBe(true);
  });
});

describe("selectBestSourceFile", () => {
  it("prioriza index.{ext} en sourceDirs", () => {
    const manifest = detectProject(tsRepo);
    expect(selectBestSourceFile(manifest, tsRepo)).toBe("src/index.ts");
  });

  it("prioriza archivo con tests asociados cuando no hay index/main/app", () => {
    const manifest = detectProject(smartSelRepo);
    expect(selectBestSourceFile(manifest, smartSelRepo)).toBe("src/beta.ts");
  });

  it("retorna null en un repositorio vacío", () => {
    const emptyDir = join(TEST_ROOT, "empty-dir");
    mkdirSync(emptyDir, { recursive: true });
    const manifest = detectProject(emptyDir);
    expect(selectBestSourceFile(manifest, emptyDir)).toBeNull();
  });
});

describe("config y queries adaptativas", () => {
  it("loadBenchConfig lee overrides y thresholds de nexo-palace.config.json", () => {
    const cfgRepo = join(TEST_ROOT, "cfg-repo");
    write(
      join(cfgRepo, "nexo-palace.config.json"),
      JSON.stringify({
        bench: {
          queries: { doc: "custom docs", code: "custom code" },
          thresholds: { minCoveragePct: 85, maxLatencyPerCaseMs: 3000, failUnderCoverage: true },
        },
      }),
    );
    const cfg = loadBenchConfig(cfgRepo);
    expect(cfg.queries?.doc).toBe("custom docs");
    expect(cfg.thresholds?.minCoveragePct).toBe(85);
    expect(cfg.thresholds?.failUnderCoverage).toBe(true);
  });

  it("getQueryForScope usa mapa por lenguaje y respeta overrides", () => {
    const pyManifest = detectProject(pyOdooRepo);
    expect(getQueryForScope(pyManifest, "doc")).toBe(DEFAULT_QUERIES_BY_LANGUAGE.python);
    expect(getQueryForScope(pyManifest, "doc", { queries: { doc: "odoo addon" } })).toBe("odoo addon");
    const rustManifest = detectProject(rustMonoRepo);
    expect(getQueryForScope(rustManifest, "code")).toBe(DEFAULT_QUERIES_BY_LANGUAGE.rust);
  });

  it("getConnectedCodePairs usa fallback filesystem cuando no hay BD", () => {
    const manifest = detectProject(tsRepo);
    const pairs = getConnectedCodePairs(tsRepo, manifest);
    expect(pairs.length).toBeGreaterThan(0);
    expect(pairs[0].strategy).toBe("filesystem");
  });
});

describe("runQuickBench", () => {
  it("ejecuta los 5 casos en nexo-palace sin skips y con schema v0.6.0", async () => {
    const nxplRoot = process.cwd();
    const dbFile = join(nxplRoot, ".nexo-palace", "memory.sqlite3");
    if (!existsSync(dbFile)) {
      execFileSync(
        process.execPath,
        [join(nxplRoot, "bin", "nexo-palace.js"), "map", "--provider", "offline"],
        { cwd: nxplRoot, stdio: "ignore" },
      );
    }
    const outDir = join(TEST_ROOT, "bench-full-nxpl");

    const summary = await runQuickBench({
      root: nxplRoot,
      mode: "quick",
      outDir,
    });

    expect(summary.schemaVersion).toBe(BENCH_SCHEMA_VERSION);
    expect(summary.cases.length).toBe(ALL_CASE_IDS.length);
    expect(summary.passes).toBe(ALL_CASE_IDS.length);
    expect(summary.fails).toBe(0);
    expect(summary.skips).toBe(0);
    expect(summary.coveragePct).toBe(100);
    expect(summary.project.language).toBe("typescript");

    const b5 = summary.cases.find((c) => c.caseId === "b5-impact-src-file");
    expect(b5?.metrics.skipped).toBeUndefined();
    expect(b5?.groundTruthHits).toBe(3);

    expect(existsSync(join(outDir, "summary.json"))).toBe(true);
    expect(existsSync(join(outDir, "report.md"))).toBe(true);
    expect(existsSync(join(outDir, "manifest.json"))).toBe(true);
    expect(existsSync(join(outDir, "results/b1-map-coverage.json"))).toBe(true);
  }, 15_000);
});

describe("installBenchmarks", () => {
  it("crea archivos de benchmark v0.6.0 e idempotencia en segunda ejecución", () => {
    const benchTestDir = join(TEST_ROOT, "bench-install");
    mkdirSync(benchTestDir, { recursive: true });

    const report1 = installBenchmarks(benchTestDir);
    expect(report1.filesCreated).toBe(3);

    const defaultsPath = join(benchTestDir, ".agents/plugins/nexo-palace/benchmarks/bench-defaults.json");
    const readmePath = join(benchTestDir, ".agents/plugins/nexo-palace/benchmarks/README.md");
    const skillPath = join(
      benchTestDir,
      ".agents/plugins/nexo-palace/skills/nexo-palace-benchmark/SKILL.md",
    );
    expect(existsSync(defaultsPath)).toBe(true);
    expect(existsSync(readmePath)).toBe(true);
    expect(existsSync(skillPath)).toBe(true);

    const skillContent = readFileSync(skillPath, "utf8");
    expect(skillContent).toContain("name: nexo-palace-benchmark");
    expect(skillContent).toContain("COMPARISON.md");
    expect(skillContent).toContain("--mode full");

    const defaultsContent = JSON.parse(readFileSync(defaultsPath, "utf8"));
    expect(defaultsContent.defaultCases).toEqual(ALL_CASE_IDS);
    expect(defaultsContent.version).toBe("0.6.0");
    expect(defaultsContent.queriesByLanguage.python).toBe("project structure");

    const report2 = installBenchmarks(benchTestDir);
    expect(report2.filesCreated).toBe(0);
    expect(report2.changes.every((c) => c.action === "unchanged")).toBe(true);
  });
});

describe("modo full con Herdr", () => {
  it("buildFullBenchCases genera prompts dinámicos según el proyecto", () => {
    const manifest = detectProject(tsRepo);
    const cases = buildFullBenchCases(manifest, tsRepo);
    expect(cases.map((c) => c.id)).toEqual([
      "f1-architecture-query",
      "f2-trace-entry",
      "f3-path-explain",
    ]);
    expect(cases[0].prompt).toContain("project architecture");
    expect(cases[1].prompt).toContain("src/index.ts");
  });

  it("runFullBench con dryRun genera plan sin lanzar Herdr", async () => {
    const outDir = join(TEST_ROOT, "bench-full-dry");
    const summary = await runFullBench({
      root: process.cwd(),
      dryRun: true,
      outDir,
    });
    expect(summary.mode).toBe("full-dry-run");
    expect(summary.skips).toBe(summary.cases.length);
    expect(summary.fails).toBe(0);
    expect(existsSync(join(outDir, "summary.json"))).toBe(true);
    expect(existsSync(join(outDir, "report.md"))).toBe(true);
  });

  it("parseMeasuredTokens y estimateTokens extraen métricas del output", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("12345678")).toBe(2);
    const parsed = parseMeasuredTokens(
      "Called 3 MCP tool\nThought for 2s, 140 tokens\nprompt_tokens: 200",
    );
    expect(parsed.toolCalls).toEqual({ value: 3, source: "measured" });
    expect(parsed.promptTokens).toEqual({ value: 200, source: "measured" });
    expect(parsed.completionTokens).toEqual({ value: 140, source: "measured" });
  });
});
