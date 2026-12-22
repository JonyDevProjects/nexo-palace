/**
 * Nexo-Palace — Benchmark Harness Genérico (agnóstico al proyecto) v0.6.0
 *
 * Evalúa el desempeño del índice de nexo-palace en cualquier repositorio:
 *   - Detección automática de lenguaje(s), monorepos/workspaces, entry points y estructura
 *   - Selección inteligente de archivos fuente (prioriza cobertura > nombre)
 *   - 5 casos genéricos con ground truth dinámico y queries adaptativas por lenguaje
 *   - Cobertura %, umbrales configurables vía nexo-palace.config.json ("bench")
 *   - Modo quick (CLI directo) y full (extensible con agentes si disponible)
 *   - Salida JSON compatible + reporte Markdown con gráfico ASCII de latencia
 *
 * Uso CLI:
 *   node --experimental-strip-types src/benchmark-harness.ts [--mode quick|full] [--root <dir>] [--out <dir>] [--cases CSV] [--concurrency N] [--fail-under-coverage N]
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { createIsolatedEnv, isHerdrAvailable, runHerdrPrompt } from "./herdr-runner.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
export const BENCH_SCHEMA_VERSION = "0.6.0";

// ============================================================================
// 1. Tipos y Contratos
// ============================================================================

export type Language =
  | "typescript"
  | "javascript"
  | "python"
  | "rust"
  | "go"
  | "java"
  | "kotlin"
  | "csharp"
  | "php"
  | "other";

export type BenchMode = "quick" | "full";

export interface ProjectManifest {
  language: Language;
  detectedLanguages: Language[];
  isMonorepo: boolean;
  workspaceCount?: number;
  entryPoints: string[];
  configFiles: string[];
  testPatterns: string[];
  sourceDirs: string[];
  hasGit: boolean;
  packageName?: string;
}

export interface BenchThresholds {
  minCoveragePct?: number;
  maxLatencyPerCaseMs?: number;
  failUnderCoverage?: boolean;
}

export interface BenchDetectPatterns {
  sourceDirs?: string[];
  entryPoints?: Partial<Record<Language, string[]>>;
  testPatterns?: string[];
}

export interface BenchConfig {
  queries?: Partial<Record<string, string>>;
  thresholds?: BenchThresholds;
  detectPatterns?: BenchDetectPatterns;
}

export interface BenchRunOptions {
  mode: BenchMode;
  concurrency: number;
  timeoutMs: number;
  outDir: string;
  cases?: string[];
  failUnderCoverage?: number;
  kind?: string;
  model?: string;
  effort?: "low" | "medium" | "high";
  keepWorktrees?: boolean;
  dryRun?: boolean;
  strict?: boolean;
}

export interface BenchResult {
  caseId: string;
  caseName: string;
  durationMs: number;
  exitCode: number;
  timedOut: boolean;
  metrics: Record<string, unknown>;
  groundTruthHits: number;
  groundTruthTotal: number;
  error: string | null;
  rawOutput: string;
  timestamp?: string;
}

export interface BenchSummary {
  schemaVersion?: string;
  generatedAt: string;
  project: ProjectManifest;
  mode: string;
  totalDurationMs: number;
  cases: BenchResult[];
  passes: number;
  fails: number;
  skips?: number;
  avgLatencyMs: number;
  coveragePct?: number;
  thresholds?: BenchThresholds;
  fallbackFrom?: BenchMode;
}

export interface FullCaseSpec {
  id: string;
  name: string;
  prompt: string;
  expectedKeywords: string[];
}

export interface InstallBenchReport {
  filesCreated: number;
  changes: Array<{ path: string; action: "created" | "unchanged"; kind: "benchmark" }>;
}

export interface CaseContext {
  manifest?: ProjectManifest;
  benchConfig?: BenchConfig;
  timeoutMs?: number;
  failUnderCoverage?: number;
}

export type CaseFn = (cliCmd: string, cwd: string, opts?: CaseContext) => BenchResult;

interface CaseSpec {
  id: string;
  name: string;
  fn: CaseFn;
}

export interface ConnectedPair {
  from: string;
  to: string;
  strategy: "graph-edge" | "graph-2hop" | "graph-neighbor" | "indexed-code" | "filesystem";
  relation?: string;
}

// ============================================================================
// 2. Constantes y Configuración
// ============================================================================

const SOURCE_DIR_PATTERNS = [
  "src",
  "lib",
  "app",
  "apps",
  "main",
  "pkg",
  "internal",
  "core",
  "server",
  "client",
  "packages",
  "modules",
  "addons",
  "database",
  "scripts",
];

const IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  ".nexo-palace",
  ".next",
  ".nuxt",
  ".turbo",
  ".nx",
  ".vercel",
  ".angular",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  "vendor",
  "bin",
  "obj",
  "test-results",
  "playwright-report",
]);

const CONFIG_FILES: Record<Language, string[]> = {
  typescript: ["tsconfig.json", "tsconfig.base.json", "tsconfig.build.json"],
  javascript: ["package.json", "jsconfig.json"],
  python: ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "Pipfile"],
  rust: ["Cargo.toml", "Cargo.lock"],
  go: ["go.mod", "go.sum"],
  java: ["pom.xml", "build.gradle", "settings.gradle"],
  kotlin: ["build.gradle.kts", "settings.gradle.kts"],
  csharp: ["global.json", "Directory.Build.props"],
  php: ["composer.json", "artisan"],
  other: [],
};

const ENTRY_POINT_PATTERNS: Record<Language, string[]> = {
  typescript: ["index.ts", "main.ts", "app.ts", "server.ts", "cli.ts", "index.tsx", "main.tsx"],
  javascript: ["index.js", "main.js", "app.js", "server.js", "cli.js", "index.mjs", "index.cjs"],
  python: ["__init__.py", "main.py", "app.py", "manage.py", "wsgi.py", "asgi.py", "__manifest__.py"],
  rust: ["main.rs", "lib.rs", "mod.rs", "bin/main.rs", "src/lib.rs"],
  go: ["main.go"],
  java: ["Application.java", "Main.java", "App.java"],
  kotlin: ["Main.kt", "Application.kt", "App.kt"],
  csharp: ["Program.cs", "Startup.cs"],
  php: ["index.php", "artisan", "app.php"],
  other: [],
};

const LANGUAGE_EXTENSIONS: Record<Language, string[]> = {
  typescript: [".ts", ".tsx", ".mts", ".cts"],
  javascript: [".js", ".jsx", ".mjs", ".cjs"],
  python: [".py"],
  rust: [".rs"],
  go: [".go"],
  java: [".java"],
  kotlin: [".kt", ".kts"],
  csharp: [".cs"],
  php: [".php"],
  other: [".ts", ".tsx", ".js", ".jsx", ".py", ".rs", ".go", ".java", ".kt", ".cs", ".php"],
};

const PRIMARY_EXT_BY_LANGUAGE: Record<Language, string[]> = {
  typescript: [".ts", ".tsx"],
  javascript: [".js", ".mjs", ".cjs", ".jsx"],
  python: [".py"],
  rust: [".rs"],
  go: [".go"],
  java: [".java"],
  kotlin: [".kt"],
  csharp: [".cs"],
  php: [".php"],
  other: [".ts", ".js", ".py", ".rs", ".go", ".java", ".kt", ".cs", ".php"],
};

const ALL_SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".kts",
  ".cs",
  ".php",
]);

const EXT_TO_LANGUAGE: Record<string, Language> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".rs": "rust",
  ".go": "go",
  ".java": "java",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".cs": "csharp",
  ".php": "php",
};

export const DEFAULT_QUERIES_BY_LANGUAGE: Record<Language, string> = {
  typescript: "project architecture",
  javascript: "project architecture",
  python: "project structure",
  rust: "library crate",
  go: "package main",
  java: "application entry",
  kotlin: "application entry",
  csharp: "program main",
  php: "application bootstrap",
  other: "project architecture",
};

const DEFAULT_THRESHOLDS: BenchThresholds = {
  minCoveragePct: 70,
  maxLatencyPerCaseMs: 5000,
  failUnderCoverage: false,
};

/** Carga la sección `bench` desde `nexo-palace.config.json` (fallback seguro a `{}`). */
export function loadBenchConfig(projectRoot: string): BenchConfig {
  const cfgPath = join(projectRoot, "nexo-palace.config.json");
  if (!existsSync(cfgPath)) return {};
  try {
    const raw = JSON.parse(readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
    const bench = raw.bench;
    if (!bench || typeof bench !== "object" || Array.isArray(bench)) return {};
    const obj = bench as Record<string, unknown>;
    const result: BenchConfig = {};

    if (obj.queries && typeof obj.queries === "object" && !Array.isArray(obj.queries)) {
      const queries: Partial<Record<string, string>> = {};
      for (const [k, v] of Object.entries(obj.queries as Record<string, unknown>)) {
        if (typeof v === "string" && v.trim()) queries[k] = v.trim();
      }
      result.queries = queries;
    }

    if (obj.thresholds && typeof obj.thresholds === "object" && !Array.isArray(obj.thresholds)) {
      const th = obj.thresholds as Record<string, unknown>;
      result.thresholds = {
        minCoveragePct:
          typeof th.minCoveragePct === "number" ? th.minCoveragePct : DEFAULT_THRESHOLDS.minCoveragePct,
        maxLatencyPerCaseMs:
          typeof th.maxLatencyPerCaseMs === "number"
            ? th.maxLatencyPerCaseMs
            : DEFAULT_THRESHOLDS.maxLatencyPerCaseMs,
        failUnderCoverage:
          typeof th.failUnderCoverage === "boolean"
            ? th.failUnderCoverage
            : DEFAULT_THRESHOLDS.failUnderCoverage,
      };
    }

    if (
      obj.detectPatterns &&
      typeof obj.detectPatterns === "object" &&
      !Array.isArray(obj.detectPatterns)
    ) {
      const dp = obj.detectPatterns as Record<string, unknown>;
      const detectPatterns: BenchDetectPatterns = {};
      if (Array.isArray(dp.sourceDirs)) {
        detectPatterns.sourceDirs = dp.sourceDirs.filter((s): s is string => typeof s === "string");
      }
      if (Array.isArray(dp.testPatterns)) {
        detectPatterns.testPatterns = dp.testPatterns.filter((s): s is string => typeof s === "string");
      }
      if (dp.entryPoints && typeof dp.entryPoints === "object" && !Array.isArray(dp.entryPoints)) {
        detectPatterns.entryPoints = dp.entryPoints as Partial<Record<Language, string[]>>;
      }
      result.detectPatterns = detectPatterns;
    }

    return result;
  } catch {
    return {};
  }
}

// ============================================================================
// 3. Helpers de Filesystem (seguros frente a node_modules/target/.git)
// ============================================================================

function walkFiles(
  rootDir: string,
  relBase: string,
  opts: { maxFiles?: number; maxDepth?: number; exts?: Set<string> } = {},
): string[] {
  const maxFiles = opts.maxFiles ?? 500;
  const maxDepth = opts.maxDepth ?? 6;
  const results: string[] = [];

  function visit(absDir: string, relDir: string, depth: number): void {
    if (results.length >= maxFiles || depth > maxDepth) return;
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    // Orden determinista para resultados reproducibles
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= maxFiles) return;
      if (entry.name.startsWith(".") && entry.name !== ".git") {
        // Omitir directorios ocultos salvo archivos explícitos de interés
        if (entry.isDirectory()) continue;
      }
      const nextRel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const nextAbs = join(absDir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(entry.name)) continue;
        visit(nextAbs, nextRel, depth + 1);
      } else if (entry.isFile()) {
        if (!opts.exts || opts.exts.has(extname(entry.name).toLowerCase())) {
          results.push(nextRel.replace(/\\/g, "/"));
        }
      }
    }
  }

  visit(join(rootDir, relBase), relBase === "." ? "" : relBase.replace(/\\/g, "/"), 0);
  return results;
}

function countGlobDirs(repoRoot: string, pattern: string): number {
  const clean = pattern.trim().replace(/^["']|["']$/g, "").replace(/\/+$/, "");
  if (!clean || clean.startsWith("!")) return 0;
  if (clean.endsWith("/*")) {
    const parentDir = join(repoRoot, clean.slice(0, -2));
    if (!existsSync(parentDir)) return 0;
    try {
      return readdirSync(parentDir, { withFileTypes: true }).filter(
        (e) => e.isDirectory() && !e.name.startsWith(".") && !IGNORE_DIRS.has(e.name),
      ).length;
    } catch {
      return 0;
    }
  }
  return existsSync(join(repoRoot, clean)) ? 1 : 0;
}

function detectMonorepo(repoRoot: string): { isMonorepo: boolean; workspaceCount: number; indicators: string[] } {
  let isMonorepo = false;
  let workspaceCount = 0;
  const indicators: string[] = [];

  // 1. pnpm-workspace.yaml
  const pnpmWs = join(repoRoot, "pnpm-workspace.yaml");
  if (existsSync(pnpmWs)) {
    isMonorepo = true;
    indicators.push("pnpm-workspace.yaml");
    try {
      const content = readFileSync(pnpmWs, "utf8");
      const inPackages = content.split(/\r?\n/);
      let inside = false;
      for (const raw of inPackages) {
        const line = raw.trim();
        if (/^packages\s*:/.test(line)) {
          inside = true;
          continue;
        }
        if (inside && /^[A-Za-z0-9_-]+\s*:/.test(line)) {
          inside = false;
          continue;
        }
        if (inside && line.startsWith("-")) {
          const entry = line.slice(1).trim();
          workspaceCount += countGlobDirs(repoRoot, entry);
        }
      }
    } catch {}
  }

  // 2. lerna.json
  const lernaPath = join(repoRoot, "lerna.json");
  if (existsSync(lernaPath)) {
    isMonorepo = true;
    indicators.push("lerna.json");
    if (workspaceCount === 0) {
      try {
        const lerna = JSON.parse(readFileSync(lernaPath, "utf8")) as { packages?: string[] };
        if (Array.isArray(lerna.packages)) {
          workspaceCount = lerna.packages.reduce((acc, p) => acc + countGlobDirs(repoRoot, p), 0);
        }
      } catch {}
    }
  }

  // 3. nx.json / turbo.json
  for (const toolCfg of ["nx.json", "turbo.json"]) {
    if (existsSync(join(repoRoot, toolCfg))) {
      isMonorepo = true;
      indicators.push(toolCfg);
    }
  }

  // 4. package.json workspaces
  const pkgPath = join(repoRoot, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        workspaces?: string[] | { packages?: string[] };
      };
      const wsList = Array.isArray(pkg.workspaces)
        ? pkg.workspaces
        : Array.isArray(pkg.workspaces?.packages)
          ? pkg.workspaces.packages
          : [];
      if (wsList.length > 0) {
        isMonorepo = true;
        indicators.push("package.json#workspaces");
        if (workspaceCount === 0) {
          workspaceCount = wsList.reduce((acc, p) => acc + countGlobDirs(repoRoot, p), 0);
        }
      }
    } catch {}
  }

  // 5. package-lock.json con múltiples paquetes de workspace
  const lockPath = join(repoRoot, "package-lock.json");
  if (existsSync(lockPath)) {
    try {
      const lock = JSON.parse(readFileSync(lockPath, "utf8")) as {
        packages?: Record<string, { link?: boolean }>;
      };
      if (lock.packages && typeof lock.packages === "object") {
        const wsPackages = Object.entries(lock.packages).filter(
          ([k, v]) =>
            k.length > 0 &&
            !k.startsWith("node_modules/") &&
            !k.includes("/node_modules/") &&
            !v?.link,
        );
        if (wsPackages.length > 1) {
          isMonorepo = true;
          indicators.push("package-lock.json#workspaces");
          if (workspaceCount === 0) workspaceCount = wsPackages.length;
        }
      }
    } catch {}
  }

  // 6. Cargo.toml con [workspace]
  const cargoPath = join(repoRoot, "Cargo.toml");
  if (existsSync(cargoPath)) {
    try {
      const cargo = readFileSync(cargoPath, "utf8");
      if (/^\s*\[workspace\]/m.test(cargo)) {
        isMonorepo = true;
        indicators.push("Cargo.toml#workspace");
        const membersMatch = /members\s*=\s*\[([\s\S]*?)\]/m.exec(cargo);
        if (membersMatch && workspaceCount === 0) {
          const members = membersMatch[1]
            .split(",")
            .map((m) => m.trim().replace(/^["']|["']$/g, ""))
            .filter(Boolean);
          workspaceCount = members.reduce((acc, m) => acc + countGlobDirs(repoRoot, m), 0);
        }
      }
    } catch {}
  }

  // Fallback de conteo para monorepos detectados por nx.json/turbo.json
  if (isMonorepo && workspaceCount === 0) {
    for (const container of ["packages", "apps", "modules", "crates"]) {
      const cPath = join(repoRoot, container);
      if (!existsSync(cPath)) continue;
      try {
        workspaceCount += readdirSync(cPath, { withFileTypes: true }).filter(
          (e) => e.isDirectory() && !e.name.startsWith(".") && !IGNORE_DIRS.has(e.name),
        ).length;
      } catch {}
    }
  }

  return { isMonorepo, workspaceCount, indicators };
}

function detectFileLanguageCounts(repoRoot: string, scanDirs: string[]): Map<Language, number> {
  const counts = new Map<Language, number>();
  const addCount = (lang: Language, n = 1): void => {
    if (lang === "other") return;
    counts.set(lang, (counts.get(lang) ?? 0) + n);
  };

  for (const dir of scanDirs) {
    const files = walkFiles(repoRoot, dir, { maxFiles: 300, maxDepth: 4, exts: ALL_SOURCE_EXTENSIONS });
    for (const fp of files) {
      const lang = EXT_TO_LANGUAGE[extname(fp).toLowerCase()];
      if (lang) addCount(lang);
    }
  }
  return counts;
}

function detectSubprojectManifests(repoRoot: string): { langs: Language[]; configs: string[] } {
  const langs: Language[] = [];
  const configs: string[] = [];
  const containers = ["packages", "apps", "modules", "crates", "services"];
  const addLang = (l: Language, cfg: string): void => {
    if (!langs.includes(l)) langs.push(l);
    if (!configs.includes(cfg)) configs.push(cfg);
  };

  for (const container of containers) {
    const cPath = join(repoRoot, container);
    if (!existsSync(cPath)) continue;
    let subEntries;
    try {
      subEntries = readdirSync(cPath, { withFileTypes: true }).filter(
        (e) => e.isDirectory() && !e.name.startsWith(".") && !IGNORE_DIRS.has(e.name),
      );
    } catch {
      continue;
    }
    for (const sub of subEntries) {
      const relSub = `${container}/${sub.name}`;
      if (existsSync(join(repoRoot, relSub, "Cargo.toml"))) addLang("rust", `${relSub}/Cargo.toml`);
      if (existsSync(join(repoRoot, relSub, "src-tauri", "Cargo.toml"))) {
        addLang("rust", `${relSub}/src-tauri/Cargo.toml`);
      }
      if (existsSync(join(repoRoot, relSub, "pyproject.toml"))) {
        addLang("python", `${relSub}/pyproject.toml`);
      }
      if (existsSync(join(repoRoot, relSub, "go.mod"))) addLang("go", `${relSub}/go.mod`);
      if (existsSync(join(repoRoot, relSub, "pom.xml"))) addLang("java", `${relSub}/pom.xml`);
      if (existsSync(join(repoRoot, relSub, "tsconfig.json"))) {
        addLang("typescript", `${relSub}/tsconfig.json`);
      }
    }
  }

  return { langs, configs };
}

function isTestFileName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return (
    lower.includes(".test.") ||
    lower.includes(".spec.") ||
    lower.includes("_test.") ||
    lower.startsWith("test_")
  );
}

// ============================================================================
// 4. Detección de Proyecto y Selección Inteligente de Archivos
// ============================================================================

export function detectProject(repoRoot: string): ProjectManifest {
  const absRoot = resolve(repoRoot);
  const benchCfg = loadBenchConfig(absRoot);
  const allConfigFiles: string[] = [];
  const detectedLanguages: Language[] = [];
  const entryPoints: string[] = [];
  const testPatterns: string[] = [];
  const sourceDirs: string[] = [];

  // 1. Check git
  const gitRes = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
    cwd: absRoot,
    stdio: ["pipe", "pipe", "pipe"],
    encoding: "utf8",
  });
  const hasGit = gitRes.status === 0;

  // 2. Check monorepo / workspaces
  const monorepo = detectMonorepo(absRoot);
  for (const ind of monorepo.indicators) {
    if (!allConfigFiles.includes(ind)) allConfigFiles.push(ind);
  }

  // 3. Scan source directories (respetando overrides en config)
  const dirPatterns = benchCfg.detectPatterns?.sourceDirs?.length
    ? benchCfg.detectPatterns.sourceDirs
    : SOURCE_DIR_PATTERNS;

  let rootEntries: Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean }> = [];
  try {
    rootEntries = readdirSync(absRoot, { withFileTypes: true });
  } catch {
    rootEntries = [];
  }
  const rootDirs = rootEntries.filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));

  for (const dir of rootDirs) {
    if (IGNORE_DIRS.has(dir.name)) continue;
    if (dirPatterns.includes(dir.name)) {
      sourceDirs.push(dir.name);
    }
  }

  if (sourceDirs.length === 0) {
    for (const dir of rootDirs) {
      if (!dir.name.startsWith(".") && !IGNORE_DIRS.has(dir.name)) {
        sourceDirs.push(dir.name);
      }
    }
  }

  // 4. Detect root config files across all languages
  const addLang = (lang: Language): void => {
    if (lang !== "other" && !detectedLanguages.includes(lang)) {
      detectedLanguages.push(lang);
    }
  };

  for (const lang of [
    "typescript",
    "python",
    "rust",
    "go",
    "java",
    "kotlin",
    "csharp",
    "php",
    "javascript",
  ] as Language[]) {
    for (const f of CONFIG_FILES[lang]) {
      if (existsSync(join(absRoot, f))) {
        if (!allConfigFiles.includes(f)) allConfigFiles.push(f);
        addLang(lang);
      }
    }
  }

  // C# *.csproj / *.sln check at root
  for (const entry of rootEntries) {
    if (entry.isFile() && (entry.name.endsWith(".csproj") || entry.name.endsWith(".sln"))) {
      if (!allConfigFiles.includes(entry.name)) allConfigFiles.push(entry.name);
      addLang("csharp");
    }
  }

  // Check subproject manifests (e.g. Tauri Rust inside a TS monorepo)
  const subManifests = detectSubprojectManifests(absRoot);
  for (const sl of subManifests.langs) addLang(sl);
  for (const sc of subManifests.configs) {
    if (!allConfigFiles.includes(sc)) allConfigFiles.push(sc);
  }

  // 5. Count real source files by language to avoid false positives (e.g. accidental tsconfig.json)
  const scanDirs = sourceDirs.length > 0 ? sourceDirs : ["."];
  const fileCounts = detectFileLanguageCounts(absRoot, scanDirs);
  // Also count top-level files when root has scripts/entry files directly
  if (sourceDirs.length > 0) {
    for (const entry of rootEntries) {
      if (entry.isFile()) {
        const lang = EXT_TO_LANGUAGE[extname(entry.name).toLowerCase()];
        if (lang && lang !== "other") {
          fileCounts.set(lang, (fileCounts.get(lang) ?? 0) + 1);
        }
      }
    }
  }

  for (const [lang, count] of [...fileCounts.entries()].sort((a, b) => b[1] - a[1])) {
    if (count > 0) addLang(lang);
  }

  // Determine primary language cleanly
  let language: Language = "other";
  const hasTsFiles = (fileCounts.get("typescript") ?? 0) > 0;
  const hasJsFiles = (fileCounts.get("javascript") ?? 0) > 0;
  const hasTsConfig = allConfigFiles.some((f) => f === "tsconfig.json" || f === "tsconfig.base.json");

  if (hasTsConfig && !hasTsFiles && hasJsFiles) {
    // Evita falso positivo: proyecto JS con tsconfig.json accidental y sin archivos .ts/.tsx
    language = "javascript";
    const idx = detectedLanguages.indexOf("typescript");
    if (idx !== -1) detectedLanguages.splice(idx, 1);
    if (!detectedLanguages.includes("javascript")) detectedLanguages.unshift("javascript");
  } else if (detectedLanguages.length > 0) {
    // Si hay archivos fuente de un lenguaje con config explícita, priorizar el de mayor presencia real
    const priorityOrder: Language[] = [
      "typescript",
      "python",
      "rust",
      "go",
      "java",
      "kotlin",
      "csharp",
      "php",
      "javascript",
    ];
    const withFiles = detectedLanguages.filter((l) => (fileCounts.get(l) ?? 0) > 0);
    if (withFiles.length > 0) {
      // Ordenar por mayor presencia de archivos, desempatando por priorityOrder
      withFiles.sort((a, b) => {
        const diff = (fileCounts.get(b) ?? 0) - (fileCounts.get(a) ?? 0);
        if (diff !== 0) return diff;
        return priorityOrder.indexOf(a) - priorityOrder.indexOf(b);
      });
      // Si TS tiene tsconfig.json y al menos un archivo .ts real, mantener TS sobre JS
      if (hasTsConfig && hasTsFiles && detectedLanguages.includes("typescript")) {
        language = "typescript";
      } else {
        language = withFiles[0];
      }
    } else {
      language = detectedLanguages[0];
    }
  }

  // 6. Look for entry points at root first (e.g. main.go, manage.py, Program.cs, artisan)
  const customEntries = benchCfg.detectPatterns?.entryPoints?.[language] ?? [];
  const patterns = [...new Set([...customEntries, ...(ENTRY_POINT_PATTERNS[language] ?? [])])];

  for (const entry of rootEntries) {
    if (entry.isFile() && patterns.includes(entry.name) && !isTestFileName(entry.name)) {
      if (!entryPoints.includes(entry.name)) entryPoints.push(entry.name);
    }
  }

  // Then look in source dirs (matching primary language patterns)
  for (const sd of sourceDirs) {
    const files = walkFiles(absRoot, sd, { maxFiles: 400, maxDepth: 5, exts: ALL_SOURCE_EXTENSIONS });
    for (const fullPath of files) {
      const base = basename(fullPath);
      const matchesBase = patterns.includes(base);
      const matchesSuffix = patterns.some((p) => p.includes("/") && fullPath.endsWith(`/${p}`));
      if ((matchesBase || matchesSuffix) && !isTestFileName(base)) {
        if (!entryPoints.includes(fullPath)) entryPoints.push(fullPath);
      }
      if (entryPoints.length >= 10) break;
    }
    if (entryPoints.length >= 10) break;
  }

  // Fallback: si no hay entry points por nombre estándar, tomar primeros archivos del lenguaje
  if (entryPoints.length === 0) {
    const exts = new Set(LANGUAGE_EXTENSIONS[language] ?? LANGUAGE_EXTENSIONS.other);
    for (const sd of sourceDirs) {
      const files = walkFiles(absRoot, sd, { maxFiles: 100, maxDepth: 4, exts });
      for (const fullPath of files) {
        if (!isTestFileName(basename(fullPath)) && !entryPoints.includes(fullPath)) {
          entryPoints.push(fullPath);
          if (entryPoints.length >= 5) break;
        }
      }
      if (entryPoints.length >= 5) break;
    }
  }

  // 7. Detect test patterns
  const testSearchDirs = [...new Set([...sourceDirs, "tests", "test", "spec", "e2e"])];
  for (const td of testSearchDirs) {
    if (!existsSync(join(absRoot, td))) continue;
    const files = walkFiles(absRoot, td, { maxFiles: 300, maxDepth: 4 });
    for (const fp of files) {
      const b = basename(fp);
      if (isTestFileName(b)) {
        const pattern = b.includes(".test.")
          ? "*.test.*"
          : b.includes(".spec.")
            ? "*.spec.*"
            : b.includes("_test.")
              ? "*_test.*"
              : b.startsWith("test_")
                ? "test_*"
                : b;
        if (!testPatterns.includes(pattern)) testPatterns.push(pattern);
        if (testPatterns.length >= 4) break;
      }
    }
    if (testPatterns.length >= 4) break;
  }
  if (testPatterns.length === 0) {
    testPatterns.push(...(benchCfg.detectPatterns?.testPatterns ?? ["*test*", "*spec*"]));
  }

  // 8. Extract package name if package.json, Cargo.toml or pyproject.toml exists
  let packageName: string | undefined;
  const pkgPath = join(absRoot, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: string };
      if (pkg.name) packageName = pkg.name;
    } catch {}
  }
  if (!packageName && existsSync(join(absRoot, "Cargo.toml"))) {
    try {
      const cargo = readFileSync(join(absRoot, "Cargo.toml"), "utf8");
      const m = /^\s*name\s*=\s*"([^"]+)"/m.exec(cargo);
      if (m) packageName = m[1];
    } catch {}
  }
  if (!packageName && existsSync(join(absRoot, "pyproject.toml"))) {
    try {
      const py = readFileSync(join(absRoot, "pyproject.toml"), "utf8");
      const m = /^\s*name\s*=\s*"([^"]+)"/m.exec(py);
      if (m) packageName = m[1];
    } catch {}
  }

  return {
    language,
    detectedLanguages: detectedLanguages.length > 0 ? detectedLanguages : [language],
    isMonorepo: monorepo.isMonorepo,
    workspaceCount: monorepo.isMonorepo ? monorepo.workspaceCount : 0,
    entryPoints: entryPoints.slice(0, 10),
    configFiles: allConfigFiles,
    testPatterns,
    sourceDirs,
    hasGit,
    packageName,
  };
}

/**
 * Recopila los nombres base (sin extensión) de archivos fuente que tienen tests asociados.
 */
function collectTestedStems(cwd: string, sourceDirs: string[]): Set<string> {
  const stems = new Set<string>();
  const searchDirs = [...new Set([...sourceDirs, "tests", "test", "spec", "e2e"])];
  for (const d of searchDirs) {
    if (!existsSync(join(cwd, d))) continue;
    const files = walkFiles(cwd, d, { maxFiles: 400, maxDepth: 4 });
    for (const fp of files) {
      const b = basename(fp);
      if (!isTestFileName(b)) continue;
      let stem = b.replace(/\.(test|spec)\.[^.]+$/i, "");
      stem = stem.replace(/_test\.[^.]+$/i, "");
      stem = stem.replace(/^test_([^.]+)\.[^.]+$/i, "$1");
      if (stem && stem !== b) {
        stems.add(stem.toLowerCase());
      }
    }
  }
  return stems;
}

/**
 * Selecciona el mejor archivo fuente basándose en prioridad configurable:
 *   1. `index.{ext}` (del lenguaje principal)
 *   2. `main.{ext}`
 *   3. `app.{ext}`
 *   4. Primer archivo fuente en `sourceDirs` con test asociado (*.test.*, *.spec.*, *_test.*, test_*)
 *   5. Primer archivo fuente encontrado (priorizando entryPoints detectados)
 *   6. `null` si no encuentra nada
 */
export function selectBestSourceFile(manifest: ProjectManifest, cwd: string): string | null {
  const primaryExts = PRIMARY_EXT_BY_LANGUAGE[manifest.language] ?? PRIMARY_EXT_BY_LANGUAGE.other;
  const sourceDirs = manifest.sourceDirs;

  // Recolectar archivos fuente de sourceDirs una sola vez
  const allSourceFiles: string[] = [];
  const seen = new Set<string>();
  for (const ep of manifest.entryPoints) {
    if (existsSync(join(cwd, ep)) && !seen.has(ep)) {
      seen.add(ep);
      allSourceFiles.push(ep);
    }
  }
  for (const sd of sourceDirs) {
    if (!existsSync(join(cwd, sd))) continue;
    const files = walkFiles(cwd, sd, { maxFiles: 300, maxDepth: 4, exts: ALL_SOURCE_EXTENSIONS });
    for (const fp of files) {
      if (!isTestFileName(basename(fp)) && !seen.has(fp)) {
        seen.add(fp);
        allSourceFiles.push(fp);
      }
    }
  }

  if (allSourceFiles.length === 0) return null;

  // Prioridades 1, 2 y 3: index.{ext}, main.{ext}, app.{ext}
  for (const stem of ["index", "main", "app"]) {
    for (const ext of primaryExts) {
      const targetName = `${stem}${ext}`;
      // Preferir coincidencia en primer nivel de sourceDirs (ej. src/index.ts antes que src/extractors/index.ts)
      for (const sd of sourceDirs) {
        const directCandidate = `${sd}/${targetName}`;
        if (existsSync(join(cwd, directCandidate))) return directCandidate;
      }
      const nested = allSourceFiles.find((fp) => basename(fp) === targetName);
      if (nested) return nested;
    }
  }

  // Prioridad 4: primer archivo fuente con tests asociados
  const testedStems = collectTestedStems(cwd, sourceDirs);
  if (testedStems.size > 0) {
    // Primero priorizar entry points con test
    for (const ep of manifest.entryPoints) {
      const stem = basename(ep, extname(ep)).toLowerCase();
      if (testedStems.has(stem) && existsSync(join(cwd, ep))) {
        return ep;
      }
    }
    for (const fp of allSourceFiles) {
      const stem = basename(fp, extname(fp)).toLowerCase();
      if (testedStems.has(stem)) {
        return fp;
      }
    }
  }

  // Prioridad 5: primer archivo fuente encontrado
  return allSourceFiles[0] ?? null;
}

// ============================================================================
// 5. Helpers de Consulta al Grafo SQLite (solo lectura, opcional)
// ============================================================================

function resolveDbPath(cwd: string): string | null {
  let dbRel = ".nexo-palace/memory.sqlite3";
  const cfgPath = join(cwd, "nexo-palace.config.json");
  if (existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as { dbPath?: string };
      if (typeof cfg.dbPath === "string" && cfg.dbPath.trim()) {
        dbRel = cfg.dbPath.trim();
      }
    } catch {}
  }
  const abs = dbRel.startsWith("/") ? dbRel : join(cwd, dbRel);
  return existsSync(abs) ? abs : null;
}

function withReadonlyDb<T>(cwd: string, fn: (db: Database.Database) => T): T | null {
  const dbFile = resolveDbPath(cwd);
  if (!dbFile) return null;
  let db: Database.Database | null = null;
  try {
    db = new Database(dbFile, { readonly: true });
    return fn(db);
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

function getIndexedCodeCoverage(
  cwd: string,
  sourceDirs: string[],
): { coveragePct: number; indexedDirs: number; totalDirs: number; indexedCodeFiles: string[] } | null {
  return withReadonlyDb(cwd, (db) => {
    const rows = db.prepare("SELECT path FROM nodes WHERE type = 'code' AND path IS NOT NULL").all() as Array<{
      path: string;
    }>;
    const paths = rows.map((r) => r.path.replace(/\\/g, "/"));
    const totalDirs = sourceDirs.length;
    if (totalDirs === 0) {
      return { coveragePct: paths.length > 0 ? 100 : 0, indexedDirs: 0, totalDirs: 0, indexedCodeFiles: paths };
    }
    let indexedDirs = 0;
    for (const dir of sourceDirs) {
      const prefix = `${dir.replace(/\\/g, "/").replace(/\/+$/, "")}/`;
      if (paths.some((p) => p === dir || p.startsWith(prefix))) {
        indexedDirs++;
      }
    }
    const coveragePct = Math.round((indexedDirs / totalDirs) * 100);
    return { coveragePct, indexedDirs, totalDirs, indexedCodeFiles: paths };
  });
}

function pickBestIndexedCodeFile(cwd: string, preferred: string | null): { file: string | null; strategy: string } {
  const indexed = withReadonlyDb(cwd, (db) => {
    const rows = db
      .prepare(
        `SELECT n.path, COUNT(e.source_id) as degree
         FROM nodes n
         LEFT JOIN edges e ON e.source_id = n.id OR e.target_id = n.id
         WHERE n.type = 'code' AND n.path IS NOT NULL
         GROUP BY n.id
         ORDER BY degree DESC, n.path ASC
         LIMIT 50`,
      )
      .all() as Array<{ path: string; degree: number }>;
    return rows;
  });

  if (preferred && (!indexed || indexed.length === 0 || indexed.some((r) => r.path === preferred))) {
    return { file: preferred, strategy: "selectBestSourceFile" };
  }

  if (indexed && indexed.length > 0) {
    // Si el archivo elegido no está en el índice, preferir un nodo code indexado con más conexiones
    const best = indexed[0];
    if (existsSync(join(cwd, best.path))) {
      return { file: best.path, strategy: "indexed-highest-degree" };
    }
  }

  return { file: preferred, strategy: "selectBestSourceFile" };
}

/**
 * Encuentra los mejores pares conectados en el grafo real de trazabilidad.
 */
export function getConnectedCodePairs(cwd: string, manifest?: ProjectManifest): ConnectedPair[] {
  const fromDb = withReadonlyDb(cwd, (db) => {
    const pairs: ConnectedPair[] = [];

    // 1. Pares code <-> code con arista directa (preferir depends_on / imports)
    const direct = db
      .prepare(
        `SELECT n1.path as fromPath, n2.path as toPath, e.relation as relation
         FROM edges e
         JOIN nodes n1 ON e.source_id = n1.id
         JOIN nodes n2 ON e.target_id = n2.id
         WHERE n1.type = 'code' AND n2.type = 'code'
           AND n1.path IS NOT NULL AND n2.path IS NOT NULL
           AND n1.id != n2.id
         ORDER BY CASE WHEN e.relation IN ('depends_on', 'imports') THEN 0 ELSE 1 END, n1.path ASC
         LIMIT 5`,
      )
      .all() as Array<{ fromPath: string; toPath: string; relation: string }>;
    for (const r of direct) {
      pairs.push({ from: r.fromPath, to: r.toPath, strategy: "graph-edge", relation: r.relation });
    }
    if (pairs.length > 0) return pairs;

    // 2. Pares code <-(doc/req/test)-> code (2 saltos en el grafo)
    const twoHop = db
      .prepare(
        `SELECT DISTINCT n1.path as fromPath, n2.path as toPath, mid.type as viaType
         FROM edges e1
         JOIN nodes mid ON e1.source_id = mid.id OR e1.target_id = mid.id
         JOIN nodes n1 ON (e1.source_id = n1.id OR e1.target_id = n1.id) AND n1.id != mid.id
         JOIN edges e2 ON (e2.source_id = mid.id OR e2.target_id = mid.id)
         JOIN nodes n2 ON (e2.source_id = n2.id OR e2.target_id = n2.id) AND n2.id != mid.id
         WHERE n1.type = 'code' AND n2.type = 'code'
           AND n1.path IS NOT NULL AND n2.path IS NOT NULL
           AND n1.id < n2.id
           AND mid.type IN ('requirement', 'doc', 'test')
         LIMIT 5`,
      )
      .all() as Array<{ fromPath: string; toPath: string; viaType: string }>;
    for (const r of twoHop) {
      pairs.push({ from: r.fromPath, to: r.toPath, strategy: "graph-2hop", relation: `via-${r.viaType}` });
    }
    if (pairs.length > 0) return pairs;

    // 3. Code conectado a requirement/doc/test (1 salto real en el grafo)
    const neighbor = db
      .prepare(
        `SELECT n1.path as fromPath, COALESCE(n2.path, n2.id) as toRef, e.relation as relation
         FROM edges e
         JOIN nodes n1 ON e.source_id = n1.id
         JOIN nodes n2 ON e.target_id = n2.id
         WHERE n1.type = 'code' AND n1.path IS NOT NULL
           AND n2.type IN ('requirement', 'doc', 'test')
         LIMIT 5`,
      )
      .all() as Array<{ fromPath: string; toRef: string; relation: string }>;
    for (const r of neighbor) {
      pairs.push({ from: r.fromPath, to: r.toRef, strategy: "graph-neighbor", relation: r.relation });
    }
    if (pairs.length > 0) return pairs;

    // 4. Dos nodos code cualesquiera indexados
    const codes = db
      .prepare("SELECT path FROM nodes WHERE type = 'code' AND path IS NOT NULL ORDER BY path ASC LIMIT 2")
      .all() as Array<{ path: string }>;
    if (codes.length >= 2) {
      pairs.push({ from: codes[0].path, to: codes[1].path, strategy: "indexed-code" });
    }
    return pairs;
  });

  if (fromDb && fromDb.length > 0) return fromDb;

  // 5. Fallback filesystem
  const entries = manifest?.entryPoints ?? [];
  if (entries.length >= 2) {
    return [{ from: entries[0], to: entries[1], strategy: "filesystem" }];
  }
  const fileA = entries[0] ?? (manifest ? selectBestSourceFile(manifest, cwd) : null);
  if (fileA && manifest) {
    for (const sd of manifest.sourceDirs) {
      const files = walkFiles(cwd, sd, { maxFiles: 20, maxDepth: 3, exts: ALL_SOURCE_EXTENSIONS });
      const other = files.find((f) => f !== fileA && !isTestFileName(basename(f)));
      if (other) return [{ from: fileA, to: other, strategy: "filesystem" }];
    }
  }
  return [];
}

// ============================================================================
// 6. Helper: Ejecutar CLI nexo-palace
// ============================================================================

interface CliResult {
  status: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function runCli(cmd: string, args: string[], cwd: string, timeoutMs = 60_000): CliResult {
  const result = spawnSync(cmd, args, {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    env: process.env,
    maxBuffer: 5 * 1024 * 1024,
    timeout: timeoutMs,
  });
  const timedOut = result.status === null || result.signal === "SIGTERM";
  return {
    status: result.status ?? 1,
    stdout: Buffer.isBuffer(result.stdout) ? result.stdout.toString("utf8") : "",
    stderr: Buffer.isBuffer(result.stderr) ? result.stderr.toString("utf8") : "",
    timedOut,
  };
}

/**
 * Resuelve el comando CLI de nexo-palace (S1):
 *   1. Binario local del repo objetivo (`bin/nexo-palace.js` — self-hosting)
 *   2. Dependencia local (`node_modules/.bin/nxpl`)
 *   3. `nxpl` global en PATH
 *   4. Binario del paquete nexo-palace que aloja este harness
 *   5. `npx --yes @ijonydev/nexo-palace`
 */
function resolvePalaceCmd(projectRoot: string): string {
  const targetBin = join(projectRoot, "bin", "nexo-palace.js");
  if (existsSync(targetBin)) return `node ${targetBin}`;

  const localNxpl = join(projectRoot, "node_modules", ".bin", "nxpl");
  if (existsSync(localNxpl)) return localNxpl;

  const checkNxpl = spawnSync("which", ["nxpl"], { encoding: "utf8" });
  if (checkNxpl.status === 0 && checkNxpl.stdout.trim()) return "nxpl";

  const selfBin = join(HERE, "..", "bin", "nexo-palace.js");
  if (existsSync(selfBin)) return `node ${selfBin}`;

  const checkNpx = spawnSync("npx", ["--yes", "@ijonydev/nexo-palace", "--version"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (checkNpx.status === 0) return "npx --yes @ijonydev/nexo-palace";

  throw new Error("No se encontró comando nxpl, nexo-palace o npx disponible");
}

function executeBenchCase(cliCmd: string, args: string[], cwd: string, timeoutMs = 60_000): CliResult {
  const spaceIdx = cliCmd.indexOf(" ");
  if (spaceIdx === -1) return runCli(cliCmd, args, cwd, timeoutMs);

  const parts = cliCmd.trim().split(/\s+/).filter(Boolean);
  const fullArgs = [...parts.slice(1), ...args];
  return runCli(parts[0], fullArgs, cwd, timeoutMs);
}

// ============================================================================
// 7. Casos de Prueba Genéricos
// ============================================================================

function tryParseJson(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function getQueryForScope(
  manifest: ProjectManifest | undefined,
  scope: string,
  benchConfig?: BenchConfig,
): string {
  const override = benchConfig?.queries?.[scope];
  if (override && override.trim()) return override.trim();
  const lang = manifest?.language ?? "other";
  return DEFAULT_QUERIES_BY_LANGUAGE[lang] ?? DEFAULT_QUERIES_BY_LANGUAGE.other;
}

// B1: Map Coverage — verifica que la indexación cubre los source dirs detectados
const caseMapCoverage: CaseFn = (cliCmd, cwd, opts) => {
  const t0 = Date.now();
  const manifest = opts?.manifest;
  const benchCfg = opts?.benchConfig;
  const timeout = Math.min(opts?.timeoutMs ?? 60_000, 30_000);
  const r = executeBenchCase(cliCmd, ["stats"], cwd, timeout);
  const ms = Date.now() - t0;
  const parsed = tryParseJson(r.stdout);
  const nodeCount = typeof parsed?.nodes === "number" ? parsed.nodes : 0;
  const edgeCount = typeof parsed?.edges === "number" ? parsed.edges : 0;

  const coverage = manifest ? getIndexedCodeCoverage(cwd, manifest.sourceDirs) : null;
  const coveragePct = coverage?.coveragePct ?? 0;
  const minCov = opts?.failUnderCoverage ?? benchCfg?.thresholds?.minCoveragePct ?? DEFAULT_THRESHOLDS.minCoveragePct ?? 70;
  const enforceThreshold = opts?.failUnderCoverage !== undefined || benchCfg?.thresholds?.failUnderCoverage === true;

  const byType: Record<string, number> = {};
  if (Array.isArray(parsed?.byType)) {
    for (const item of parsed.byType as Array<{ type?: string; count?: number }>) {
      if (item.type && typeof item.count === "number") byType[item.type] = item.count;
    }
  }

  let gtTotal = 2;
  let gtHits = 0;
  if (parsed && typeof parsed.nodes === "number" && parsed.nodes > 0) gtHits++;
  if (parsed && typeof parsed.edges === "number") gtHits++;
  if (enforceThreshold) {
    gtTotal = 3;
    if (coveragePct >= minCov) gtHits++;
  }

  return {
    caseId: "b1-map-coverage",
    caseName: "Cobertura de Indexación",
    durationMs: ms,
    exitCode: r.status,
    timedOut: r.timedOut,
    metrics: {
      nodes: nodeCount,
      edges: edgeCount,
      chunks: parsed?.chunks,
      coveragePct,
      indexedDirs: coverage?.indexedDirs ?? 0,
      totalSourceDirs: coverage?.totalDirs ?? (manifest?.sourceDirs.length ?? 0),
      minCoveragePct: minCov,
      meetsThreshold: coveragePct >= minCov,
      breakdown: byType,
    },
    groundTruthHits: gtHits,
    groundTruthTotal: gtTotal,
    error: r.timedOut ? "timeout" : r.status !== 0 ? `exit ${r.status}` : null,
    rawOutput: r.stdout,
    timestamp: new Date().toISOString(),
  };
};

// B2: Query Scopes — consulta adaptativa por lenguaje + overrides en config
const caseQueryScopes: CaseFn = (cliCmd, cwd, opts) => {
  const t0 = Date.now();
  const manifest = opts?.manifest;
  const benchCfg = opts?.benchConfig;
  const timeout = Math.min(opts?.timeoutMs ?? 60_000, 30_000);
  const scopes = ["doc", "code", "requirement", "decision"];
  const gtTotal = scopes.length;
  let gtHits = 0;
  const perScopeResults: Record<string, number> = {};
  const queriesUsed: Record<string, string> = {};
  const keywordMatches: Record<string, boolean> = {};

  for (const scope of scopes) {
    const queryTerm = getQueryForScope(manifest, scope, benchCfg);
    queriesUsed[scope] = queryTerm;
    const r = executeBenchCase(
      cliCmd,
      ["query", queryTerm, "--scope", scope, "--limit", "3"],
      cwd,
      timeout,
    );
    if (r.status === 0 && r.stdout.trim().length > 0) gtHits++;
    const isEmpty = r.stdout.includes("Sin resultados") || r.stdout.trim().length === 0;
    const headerMatches = isEmpty ? 0 : (r.stdout.match(/^=== /gm)?.length ?? 1);
    perScopeResults[scope] = headerMatches;

    if (isEmpty) {
      keywordMatches[scope] = false;
    } else {
      const lowerOut = r.stdout.toLowerCase();
      const keywords = queryTerm
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 3);
      keywordMatches[scope] = keywords.length === 0 || keywords.some((kw) => lowerOut.includes(kw));
    }
  }

  const ms = Date.now() - t0;
  return {
    caseId: "b2-query-scopes",
    caseName: "Consulta por Scope",
    durationMs: ms,
    exitCode: 0,
    timedOut: false,
    metrics: {
      perScopeResults,
      queriesUsed,
      keywordMatches,
      language: manifest?.language ?? "other",
      gtHits,
      gtTotal,
    },
    groundTruthHits: gtHits,
    groundTruthTotal: gtTotal,
    error: null,
    rawOutput: JSON.stringify({ perScopeResults, queriesUsed, keywordMatches }),
    timestamp: new Date().toISOString(),
  };
};

// B3: Trace Entry Point — selección inteligente de archivo fuente
const caseTraceEntry: CaseFn = (cliCmd, cwd, opts) => {
  const t0 = Date.now();
  const manifest = opts?.manifest;
  const preferred = manifest ? selectBestSourceFile(manifest, cwd) : null;
  const { file: targetFile, strategy } = pickBestIndexedCodeFile(cwd, preferred);

  if (!targetFile || !existsSync(join(cwd, targetFile))) {
    return {
      caseId: "b3-trace-entry",
      caseName: "Traza Punto de Entrada",
      durationMs: Date.now() - t0,
      exitCode: 0,
      timedOut: false,
      metrics: {
        skipped: true,
        skipReasonType: "noEntry",
        reason: "No se encontró archivo de entrada",
      },
      groundTruthHits: 0,
      groundTruthTotal: 0,
      error: null,
      rawOutput: "SKIPPED: no entry point found",
      timestamp: new Date().toISOString(),
    };
  }

  const timeout = Math.min(opts?.timeoutMs ?? 60_000, 45_000);
  const r = executeBenchCase(cliCmd, ["trace", targetFile, "--depth", "1"], cwd, timeout);
  const ms = Date.now() - t0;
  const parsed = tryParseJson(r.stdout);

  const tests = Array.isArray(parsed?.tests) ? parsed.tests : [];
  const docs = Array.isArray(parsed?.documents) ? parsed.documents : [];
  const deps = Array.isArray(parsed?.dependencies) ? parsed.dependencies : [];
  const dependents = Array.isArray(parsed?.dependents) ? parsed.dependents : [];
  const reqs = Array.isArray(parsed?.requirements) ? parsed.requirements : [];
  const symbols = Array.isArray(parsed?.symbols) ? parsed.symbols : [];
  const decisions = Array.isArray(parsed?.decisions) ? parsed.decisions : [];

  const resolvedObj =
    parsed?.resolved && typeof parsed.resolved === "object"
      ? (parsed.resolved as Record<string, unknown>)
      : null;

  // GT acotado estrictamente a 3 verificaciones
  const gtTotal = 3;
  let gtHits = 0;
  if (resolvedObj) gtHits++;
  if (symbols.length > 0 || (typeof resolvedObj?.title === "string" && resolvedObj.title.length > 0)) {
    gtHits++;
  }
  if (tests.length > 0 || docs.length > 0 || deps.length > 0 || dependents.length > 0 || reqs.length > 0 || decisions.length > 0) {
    gtHits++;
  }

  return {
    caseId: "b3-trace-entry",
    caseName: "Traza Punto de Entrada",
    durationMs: ms,
    exitCode: r.status,
    timedOut: r.timedOut,
    metrics: {
      targetFile,
      selectedCandidate: preferred,
      selectionStrategy: strategy,
      symbols: symbols.length,
      testsFound: tests.length > 0 ? tests.length : null,
      docsFound: docs.length,
      importsCount: deps.length,
      importedFromCount: dependents.length,
      requirementsCount: reqs.length,
      decisionsCount: decisions.length,
    },
    groundTruthHits: gtHits,
    groundTruthTotal: gtTotal,
    error: r.timedOut ? "timeout" : r.status !== 0 ? `exit ${r.status}` : null,
    rawOutput: r.stdout,
    timestamp: new Date().toISOString(),
  };
};

// B4: Path Between Files — selecciona pares conectados desde el grafo real
const casePathBetweenFiles: CaseFn = (cliCmd, cwd, opts) => {
  const t0 = Date.now();
  const manifest = opts?.manifest;
  const pairs = getConnectedCodePairs(cwd, manifest);

  if (pairs.length === 0) {
    return {
      caseId: "b4-path-files",
      caseName: "Camino Entre Archivos",
      durationMs: Date.now() - t0,
      exitCode: 0,
      timedOut: false,
      metrics: {
        skipped: true,
        skipReasonType: "noPair",
        reason: "No se encontraron 2 archivos conectables",
      },
      groundTruthHits: 0,
      groundTruthTotal: 0,
      error: null,
      rawOutput: "SKIPPED: need 2+ files",
      timestamp: new Date().toISOString(),
    };
  }

  const timeout = Math.min(opts?.timeoutMs ?? 60_000, 45_000);
  let bestResult: { pair: ConnectedPair; r: CliResult; parsed: Record<string, unknown> | null } | null = null;

  for (const pair of pairs.slice(0, 3)) {
    const r = executeBenchCase(cliCmd, ["path", pair.from, pair.to], cwd, timeout);
    const parsed = tryParseJson(r.stdout);
    bestResult = { pair, r, parsed };
    if (parsed?.found === true) break;
  }

  const chosen = bestResult!;
  const ms = Date.now() - t0;
  const parsed = chosen.parsed;

  const gtTotal = 3;
  let gtHits = 0;
  if (parsed?.resolvedFrom) gtHits++;
  if (parsed?.resolvedTo) gtHits++;
  if (parsed?.found === true) gtHits++;

  return {
    caseId: "b4-path-files",
    caseName: "Camino Entre Archivos",
    durationMs: ms,
    exitCode: chosen.r.status,
    timedOut: chosen.r.timedOut,
    metrics: {
      from: chosen.pair.from,
      to: chosen.pair.to,
      selectionStrategy: chosen.pair.strategy,
      edgeRelation: chosen.pair.relation,
      hops: parsed?.hops,
      explanation: parsed?.explanation,
    },
    groundTruthHits: gtHits,
    groundTruthTotal: gtTotal,
    error: chosen.r.timedOut ? "timeout" : chosen.r.status !== 0 ? `exit ${chosen.r.status}` : null,
    rawOutput: chosen.r.stdout,
    timestamp: new Date().toISOString(),
  };
};

// B5: Impact Analysis — smart file selection y claves reales de trace.ts
const caseImpactAnalysis: CaseFn = (cliCmd, cwd, opts) => {
  const t0 = Date.now();
  const manifest = opts?.manifest;
  const preferred = manifest ? selectBestSourceFile(manifest, cwd) : null;
  const { file: targetFile, strategy } = pickBestIndexedCodeFile(cwd, preferred);

  if (!targetFile || !existsSync(join(cwd, targetFile))) {
    const skipReasonType = manifest && manifest.entryPoints.length === 0 ? "noEntry" : "noIndex";
    return {
      caseId: "b5-impact-src-file",
      caseName: "Análisis de Impacto",
      durationMs: Date.now() - t0,
      exitCode: 0,
      timedOut: false,
      metrics: {
        skipped: true,
        skipReasonType,
        reason: "No se encontró archivo fuente candidato",
      },
      groundTruthHits: 0,
      groundTruthTotal: 0,
      error: null,
      rawOutput: "SKIPPED: no source file",
      timestamp: new Date().toISOString(),
    };
  }

  const timeout = Math.min(opts?.timeoutMs ?? 60_000, 45_000);
  const r = executeBenchCase(cliCmd, ["trace", targetFile, "--depth", "1"], cwd, timeout);
  const ms = Date.now() - t0;
  const parsed = tryParseJson(r.stdout);

  const dependencies = Array.isArray(parsed?.dependencies) ? parsed.dependencies : [];
  const dependents = Array.isArray(parsed?.dependents) ? parsed.dependents : [];
  const tests = Array.isArray(parsed?.tests) ? parsed.tests : [];
  const requirements = Array.isArray(parsed?.requirements) ? parsed.requirements : [];
  const documents = Array.isArray(parsed?.documents) ? parsed.documents : [];
  const decisions = Array.isArray(parsed?.decisions) ? parsed.decisions : [];

  const resolvedObj =
    parsed?.resolved && typeof parsed.resolved === "object"
      ? (parsed.resolved as Record<string, unknown>)
      : null;

  const gtTotal = 3;
  let gtHits = 0;
  if (resolvedObj) gtHits++;
  if (dependencies.length > 0 || dependents.length > 0) gtHits++;
  if (tests.length > 0 || requirements.length > 0 || documents.length > 0 || decisions.length > 0) gtHits++;

  return {
    caseId: "b5-impact-src-file",
    caseName: "Análisis de Impacto",
    durationMs: ms,
    exitCode: r.status,
    timedOut: r.timedOut,
    metrics: {
      targetFile,
      selectedCandidate: preferred,
      selectionStrategy: strategy,
      dependenciesCount: dependencies.length,
      dependentsCount: dependents.length,
      importsCount: dependencies.length,
      testsCount: tests.length,
      requirementsCount: requirements.length,
      docsCount: documents.length,
      decisionsCount: decisions.length,
    },
    groundTruthHits: gtHits,
    groundTruthTotal: gtTotal,
    error: r.timedOut ? "timeout" : r.status !== 0 ? `exit ${r.status}` : null,
    rawOutput: r.stdout,
    timestamp: new Date().toISOString(),
  };
};

// Default cases
const DEFAULT_CASES: Record<string, CaseSpec> = {
  "b1-map-coverage": { id: "b1-map-coverage", name: "Cobertura de Indexación", fn: caseMapCoverage },
  "b2-query-scopes": { id: "b2-query-scopes", name: "Consulta por Scope", fn: caseQueryScopes },
  "b3-trace-entry": { id: "b3-trace-entry", name: "Traza Punto de Entrada", fn: caseTraceEntry },
  "b4-path-files": { id: "b4-path-files", name: "Camino Entre Archivos", fn: casePathBetweenFiles },
  "b5-impact-src-file": { id: "b5-impact-src-file", name: "Análisis de Impacto", fn: caseImpactAnalysis },
};

export const ALL_CASE_IDS = Object.keys(DEFAULT_CASES);

// ============================================================================
// 8. Motor Principal de Ejecución
// ============================================================================

export async function runQuickBench(
  options: Partial<BenchRunOptions> & { root: string },
): Promise<BenchSummary> {
  const absRoot = resolve(options.root);
  const { cases, concurrency = 3, timeoutMs = 60_000, outDir, failUnderCoverage } = options;
  const effectiveOutDir = outDir ?? join(absRoot, ".nexo-palace", "benchmarks");
  const cliCmd = resolvePalaceCmd(absRoot);

  const manifest = detectProject(absRoot);
  const benchConfig = loadBenchConfig(absRoot);

  const selectedIds = cases ? cases.filter((c) => ALL_CASE_IDS.includes(c)) : ALL_CASE_IDS;
  const specs = selectedIds.map((id) => DEFAULT_CASES[id]).filter(Boolean);

  mkdirSync(join(effectiveOutDir, "results"), { recursive: true });
  mkdirSync(join(effectiveOutDir, "logs"), { recursive: true });

  const results: BenchResult[] = [];
  let cursor = 0;
  const limit = Math.min(concurrency, Math.max(1, specs.length));

  async function worker(): Promise<void> {
    while (cursor < specs.length) {
      const idx = cursor++;
      const spec = specs[idx];
      const t0 = Date.now();
      const ctx: CaseContext = { manifest, benchConfig, timeoutMs, failUnderCoverage };

      const result = await new Promise<BenchResult>((resolvePromise) => {
        try {
          resolvePromise(spec.fn(cliCmd, absRoot, ctx));
        } catch (err) {
          resolvePromise({
            caseId: spec.id,
            caseName: spec.name,
            durationMs: Date.now() - t0,
            exitCode: 1,
            timedOut: false,
            metrics: { error: (err as Error).message },
            groundTruthHits: 0,
            groundTruthTotal: 1,
            error: (err as Error).message,
            rawOutput: "",
            timestamp: new Date().toISOString(),
          });
        }
      });

      const logPath = join(effectiveOutDir, "logs", `${spec.id}.log`);
      writeFileSync(
        logPath,
        `[${result.durationMs}ms] ${result.timedOut ? "TO" : `exit=${result.exitCode}`}\n${result.rawOutput}`,
        "utf8",
      );
      const resultPath = join(effectiveOutDir, "results", `${spec.id}.json`);
      writeFileSync(resultPath, JSON.stringify(result, null, 2) + "\n", "utf8");

      results[idx] = result;
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));

  const totalDuration = results.reduce((sum, r) => sum + r.durationMs, 0);
  const skips = results.filter((r) => r.metrics.skipped === true && !r.error).length;
  const passes = results.filter(
    (r) => r.metrics.skipped !== true && r.groundTruthHits === r.groundTruthTotal && !r.error,
  ).length;
  const fails = results.filter(
    (r) => r.metrics.skipped !== true && (r.groundTruthHits < r.groundTruthTotal || Boolean(r.error)),
  ).length;
  const avgLatency = results.length > 0 ? Math.round(totalDuration / results.length) : 0;

  const b1 = results.find((r) => r.caseId === "b1-map-coverage");
  const coveragePct = typeof b1?.metrics.coveragePct === "number" ? b1.metrics.coveragePct : undefined;

  const summary: BenchSummary = {
    schemaVersion: BENCH_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    project: manifest,
    mode: options.mode ?? "quick",
    totalDurationMs: totalDuration,
    cases: results,
    passes,
    fails,
    skips,
    avgLatencyMs: avgLatency,
    ...(coveragePct !== undefined ? { coveragePct } : {}),
    ...(benchConfig.thresholds ? { thresholds: benchConfig.thresholds } : {}),
  };

  writeFileSync(join(effectiveOutDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
  writeFileSync(
    join(effectiveOutDir, "report.md"),
    generateReportMarkdown(manifest, summary, effectiveOutDir),
    "utf8",
  );
  writeFileSync(
    join(effectiveOutDir, "manifest.json"),
    JSON.stringify(
      {
        version: BENCH_SCHEMA_VERSION,
        createdAt: new Date().toISOString(),
        mode: options.mode ?? "quick",
        cases: selectedIds,
        cliCommand: cliCmd,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  return summary;
}

/**
 * Construye los 3 casos agnósticos para agentes Herdr en modo `full`
 * usando la detección dinámica del proyecto y su grafo real.
 */
export function buildFullBenchCases(
  manifest: ProjectManifest,
  cwd: string,
  benchConfig?: BenchConfig,
): FullCaseSpec[] {
  const queryTerm = getQueryForScope(manifest, "doc", benchConfig);
  const queryKeywords = queryTerm
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  const targetFile = selectBestSourceFile(manifest, cwd);
  const pair = getConnectedCodePairs(cwd, manifest)[0];

  const cases: FullCaseSpec[] = [
    {
      id: "f1-architecture-query",
      name: "Consulta de Arquitectura (Agente MCP)",
      prompt: `Usa memory_query con query="${queryTerm}" y scope="doc" (limit=3). Resume en 2-3 líneas la arquitectura principal del proyecto citando rutas reales.`,
      expectedKeywords: queryKeywords,
    },
  ];

  if (targetFile) {
    cases.push({
      id: "f2-trace-entry",
      name: "Traza Punto de Entrada (Agente MCP)",
      prompt: `Usa memory_trace sobre "${targetFile}" con depth=1. Indica sus dependencias, tests o documentos vinculados en 2-3 líneas.`,
      expectedKeywords: [basename(targetFile).toLowerCase()],
    });
  }

  if (pair) {
    cases.push({
      id: "f3-path-explain",
      name: "Explicación de Camino (Agente MCP)",
      prompt: `Usa memory_path entre "${pair.from}" y "${pair.to}". Explica brevemente cómo se relacionan y cuántos saltos hay.`,
      expectedKeywords: [basename(pair.from).toLowerCase(), basename(pair.to).toLowerCase()],
    });
  }

  return cases;
}

/**
 * Modo `full` del benchmark: ejecuta el baseline determinista (`quick`) y luego
 * los casos dinámicos con agentes reales vía Herdr en entornos aislados.
 *
 * - Si `dryRun: true`: devuelve el plan sin lanzar agentes ni mutar git.
 * - Si Herdr no está disponible y `strict !== true`: degrada con aviso a `runQuickBench`.
 */
export async function runFullBench(
  options: Partial<BenchRunOptions> & { root: string },
): Promise<BenchSummary> {
  const absRoot = resolve(options.root);
  const effectiveOutDir = options.outDir ?? join(absRoot, ".nexo-palace", "benchmarks");
  const manifest = detectProject(absRoot);
  const benchConfig = loadBenchConfig(absRoot);
  const fullCases = buildFullBenchCases(manifest, absRoot, benchConfig);

  if (options.dryRun) {
    mkdirSync(effectiveOutDir, { recursive: true });
    const dryResults: BenchResult[] = fullCases.map((fc) => ({
      caseId: fc.id,
      caseName: fc.name,
      durationMs: 0,
      exitCode: 0,
      timedOut: false,
      metrics: { skipped: true, dryRun: true, prompt: fc.prompt, expectedKeywords: fc.expectedKeywords },
      groundTruthHits: 0,
      groundTruthTotal: 0,
      error: null,
      rawOutput: `DRY-RUN: ${fc.prompt}`,
      timestamp: new Date().toISOString(),
    }));
    const summary: BenchSummary = {
      schemaVersion: BENCH_SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      project: manifest,
      mode: "full-dry-run",
      totalDurationMs: 0,
      cases: dryResults,
      passes: 0,
      fails: 0,
      skips: dryResults.length,
      avgLatencyMs: 0,
      ...(benchConfig.thresholds ? { thresholds: benchConfig.thresholds } : {}),
    };
    writeFileSync(join(effectiveOutDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
    writeFileSync(join(effectiveOutDir, "report.md"), generateReportMarkdown(manifest, summary, effectiveOutDir), "utf8");
    return summary;
  }

  if (!isHerdrAvailable()) {
    if (options.strict) {
      throw new Error("Herdr no está disponible (herdr status falló) y se especificó --strict.");
    }
    console.warn("⚠ Herdr no disponible — degradando automáticamente a modo quick.");
    const fallback = await runQuickBench({ ...options, mode: "quick" });
    fallback.fallbackFrom = "full";
    writeFileSync(join(effectiveOutDir, "summary.json"), JSON.stringify(fallback, null, 2) + "\n", "utf8");
    return fallback;
  }

  // 1. Baseline determinista
  const quickSummary = await runQuickBench({ ...options, mode: "quick" });

  // 2. Casos de agente con Herdr en entornos aislados
  const kind = options.kind ?? "agy";
  const model = options.model;
  const effort = options.effort ?? "medium";
  const concurrency = Math.max(1, options.concurrency ?? 2);
  const timeoutMs = Math.max(30_000, options.timeoutMs ?? 120_000);
  const keepWorktrees = options.keepWorktrees === true;

  const agentResults: BenchResult[] = [];
  let cursor = 0;
  const limit = Math.min(concurrency, Math.max(1, fullCases.length));

  async function agentWorker(): Promise<void> {
    while (cursor < fullCases.length) {
      const idx = cursor++;
      const fc = fullCases[idx];
      const env = createIsolatedEnv(absRoot, fc.id, keepWorktrees);
      try {
        const res = await runHerdrPrompt({
          cwd: env.dir,
          kind,
          model,
          effort,
          prompt: fc.prompt,
          timeoutMs,
          label: fc.id,
        });
        const lowerOut = res.output.toLowerCase();
        const gtTotal = Math.max(1, fc.expectedKeywords.length);
        const gtHits = fc.expectedKeywords.filter((kw) => lowerOut.includes(kw)).length;

        const benchRes: BenchResult = {
          caseId: fc.id,
          caseName: fc.name,
          durationMs: res.durationMs,
          exitCode: res.exitCode,
          timedOut: res.timedOut,
          metrics: {
            agentKind: kind,
            model: model ?? null,
            effort,
            envMode: env.mode,
            paneId: res.paneId,
            agentName: res.agentName,
            worktreeDir: keepWorktrees ? env.dir : null,
            agentMetrics: res.metrics,
          },
          groundTruthHits: gtHits,
          groundTruthTotal: gtTotal,
          error: res.error,
          rawOutput: res.output,
          timestamp: new Date().toISOString(),
        };
        writeFileSync(join(effectiveOutDir, "results", `${fc.id}.json`), JSON.stringify(benchRes, null, 2) + "\n", "utf8");
        writeFileSync(join(effectiveOutDir, "logs", `${fc.id}.log`), res.output, "utf8");
        agentResults[idx] = benchRes;
      } finally {
        env.cleanup();
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => agentWorker()));

  const allCases = [...quickSummary.cases, ...agentResults];
  const totalDuration = allCases.reduce((sum, r) => sum + r.durationMs, 0);
  const skips = allCases.filter((r) => r.metrics.skipped === true && !r.error).length;
  const passes = allCases.filter(
    (r) => r.metrics.skipped !== true && r.groundTruthHits === r.groundTruthTotal && !r.error,
  ).length;
  const fails = allCases.filter(
    (r) => r.metrics.skipped !== true && (r.groundTruthHits < r.groundTruthTotal || Boolean(r.error)),
  ).length;
  const avgLatency = allCases.length > 0 ? Math.round(totalDuration / allCases.length) : 0;

  const summary: BenchSummary = {
    ...quickSummary,
    mode: "full",
    totalDurationMs: totalDuration,
    cases: allCases,
    passes,
    fails,
    skips,
    avgLatencyMs: avgLatency,
  };

  writeFileSync(join(effectiveOutDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
  writeFileSync(
    join(effectiveOutDir, "report.md"),
    generateReportMarkdown(manifest, summary, effectiveOutDir),
    "utf8",
  );
  return summary;
}

// ============================================================================
// 9. Generador de Reporte Markdown
// ============================================================================

function asciiBar(value: number, max: number, width = 20): string {
  if (max <= 0 || value <= 0) return "·".repeat(width);
  const filled = Math.max(1, Math.round((value / max) * width));
  return "█".repeat(Math.min(width, filled)) + "░".repeat(Math.max(0, width - filled));
}

function generateReportMarkdown(
  manifest: ProjectManifest,
  summary: BenchSummary,
  outDir: string,
): string {
  const monoLabel = manifest.isMonorepo
    ? ` · **Monorepo:** sí (${manifest.workspaceCount ?? 0} workspaces)`
    : "";
  const langsLabel =
    manifest.detectedLanguages.length > 1
      ? ` (${manifest.detectedLanguages.join(", ")})`
      : "";
  const covLabel =
    summary.coveragePct !== undefined ? ` · **Cobertura sourceDirs:** ${summary.coveragePct}%` : "";

  const lines: string[] = [
    "# Reporte Benchmark Nexo-Palace",
    "",
    `**Proyecto:** ${manifest.packageName || basename(outDir)} · **Lenguaje:** ${manifest.language}${langsLabel}${monoLabel} · **Entradas:** ${manifest.entryPoints.slice(0, 5).join(", ") || "auto-detect"}`,
    `**Fecha:** ${summary.generatedAt} · **Modo:** ${summary.mode} · **Versión schema:** ${summary.schemaVersion ?? BENCH_SCHEMA_VERSION} · **Duración total:** ${summary.totalDurationMs}ms${covLabel}`,
    "",
    "---",
    "",
    `## Resumen: ${summary.passes}/${summary.cases.length} PASSED${summary.skips ? ` · ${summary.skips} SKIPPED` : ""} · AVG ${summary.avgLatencyMs}ms`,
    "",
    "| Caso | Duración | Estado | GT Hits |",
    "| :--- | :---: | :---: | :---: |",
  ];

  for (const c of summary.cases) {
    const skipped = c.metrics.skipped === true;
    const status = c.error
      ? `❌ ${c.error}`
      : c.timedOut
        ? "⏱ TIMEOUT"
        : skipped
          ? "⚠ SKIP"
          : c.groundTruthHits === c.groundTruthTotal
            ? "✅ OK"
            : `⚠ ${c.groundTruthHits}/${c.groundTruthTotal}`;
    lines.push(`| ${c.caseName} | ${c.durationMs}ms | ${status} | ${c.groundTruthHits}/${c.groundTruthTotal} |`);
  }

  // Gráfico ASCII de latencias
  const maxMs = Math.max(...summary.cases.map((c) => c.durationMs), 1);
  lines.push("", "### Latencia por Caso", "", "```text");
  for (const c of summary.cases) {
    lines.push(`${c.caseId.padEnd(20)} ${asciiBar(c.durationMs, maxMs)} ${c.durationMs}ms`);
  }
  lines.push("```");

  // Detalles por caso
  lines.push("", "---", "", "## Detalles por Caso", "");
  for (const c of summary.cases) {
    lines.push(`### ${c.caseId}: ${c.caseName}`);
    lines.push(`- **Duración:** ${c.durationMs}ms`);
    lines.push(`- **Status:** ${c.error ? `❌ ${c.error}` : c.metrics.skipped === true ? "⚠ SKIP" : "✅ OK"}`);
    lines.push(`- **Ground Truth:** ${c.groundTruthHits}/${c.groundTruthTotal}`);
    lines.push("");
    lines.push("<details>");
    lines.push(`<summary>Métricas (${JSON.stringify(c.metrics).length} chars)</summary>`);
    lines.push("");
    lines.push("```json");
    lines.push(JSON.stringify(c.metrics, null, 2));
    lines.push("```");
    lines.push("</details>");
    lines.push("");
  }

  return lines.join("\n");
}

// ============================================================================
// 10. Instalación de Benchmark Assets
// ============================================================================

export function buildBenchmarkSkillMarkdown(): string {
  return [
    "---",
    "name: nexo-palace-benchmark",
    "description: >-",
    "  Run reproducible A/B benchmarks comparing two versions of @ijonydev/nexo-palace (quick deterministic CLI mode or full Herdr agent mode) without modifying project source code.",
    "  Use ONLY when the user explicitly asks to benchmark, evaluate coverage/latency, or compare nexo-palace versions.",
    "---",
    "",
    "# Benchmark A/B de Nexo-Palace (`nexo-palace-benchmark`)",
    "",
    "Skill bajo demanda para medir mejoras entre una versión anterior de `@ijonydev/nexo-palace` (Brazo A) y la versión objetivo (Brazo B, p. ej. `0.6.0`), **sin modificar el código fuente ni hacer commits**.",
    "",
    "## 1. Preparación (segura y no destructiva)",
    "1. Detecta la versión instalada (`nxpl --version` o `npx --no-install nxpl --version`) y guarda `stats` actuales en `.nexo-palace/ab-compare/stats-before.json`.",
    "2. Si existe `.nexo-palace/memory.sqlite3`, haz respaldo temporal en `/tmp/nxpl-backup-memory.sqlite3` para poder restaurarlo si el usuario lo pide.",
    "",
    "## 2. Modo `quick` (rápido y determinista)",
    "- **Brazo A (versión antigua, p. ej. `0.5.0`):**",
    "  - Guarda `npx --yes @ijonydev/nexo-palace@<armA> stats` en `.nexo-palace/ab-compare/arm-a/stats.json`.",
    "  - Si esa versión ya soporta `bench`, ejecuta:",
    "    `npx --yes @ijonydev/nexo-palace@<armA> bench --mode quick --root . --out .nexo-palace/ab-compare/arm-a`",
    "  - Si no tiene `bench` (<0.6.0), mide manualmente con el CLI de esa versión (`stats`, `query \"architecture\" --scope doc --limit 3`, `trace <entry-point> --depth 1`, `path <fileA> <fileB>`) y guarda tiempos + resultados en `.nexo-palace/ab-compare/arm-a/manual-summary.json`.",
    "- **Brazo B (versión nueva, p. ej. `0.6.0`):**",
    "  - Para medir también mejoras de indexación (p. ej. `.rs`, `.go`, `addons/`), reindexa con `npx --yes @ijonydev/nexo-palace@<armB> map` midiendo el tiempo total. *(Si solo quieres medir el harness sobre el mismo índice, omite el `map`.)*",
    "  - Guarda `stats` en `.nexo-palace/ab-compare/arm-b/stats.json`.",
    "  - Ejecuta:",
    "    `npx --yes @ijonydev/nexo-palace@<armB> bench --mode quick --root . --out .nexo-palace/ab-compare/arm-b`",
    "",
    "## 3. Modo `full` con Herdr (opcional — agentes reales)",
    "Úsalo solo si `herdr status` responde correctamente:",
    "1. Previsualiza los casos dinámicos (`f1-architecture-query`, `f2-trace-entry`, `f3-path-explain`):",
    "   `npx --yes @ijonydev/nexo-palace@<armB> bench --mode full --dry-run --root . --out .nexo-palace/ab-compare/arm-b-full-dry`",
    "2. Ejecuta en entornos aislados (`git worktree` / `clone` temporal):",
    "   `npx --yes @ijonydev/nexo-palace@<armB> bench --mode full --kind <agy|claude|codex> --effort medium --concurrency 2 --root . --out .nexo-palace/ab-compare/arm-b-full`",
    "3. Si Herdr no está disponible, el harness degrada automáticamente a modo `quick` (o falla con `--strict`).",
    "",
    "## 4. Reporte `COMPARISON.md`",
    "Genera `.nexo-palace/ab-compare/COMPARISON.md` con:",
    "- Lenguaje(s) detectados, `isMonorepo`, `workspaceCount`, `sourceDirs` y `entryPoints`.",
    "- `nodes`, `edges`, `chunks`, `vectors` y desglose `byType` (`code`, `symbol`, `test`, `doc`, `requirement`).",
    "- `COV %` (cobertura de `sourceDirs`).",
    "- `PASSED / SKIPPED / FAILED` y `GT Hits` de `b1` a `b5` (y `f1` a `f3` si se ejecutó modo `full`, indicando fuente `measured | estimated | unavailable` para tokens y `toolCalls`).",
    "- Latencia total y media (`AVG ms`).",
    "- Mejoras observadas y cualquier regresión.",
    "",
    "## 5. Cierre",
    "Confirma con `git status` que no se modificaron archivos versionados del proyecto (`.nexo-palace/` está ignorado por Git).",
    "",
  ].join("\n");
}

export function installBenchmarks(projectRoot: string): InstallBenchReport {
  const benchDir = join(projectRoot, ".agents", "plugins", "nexo-palace", "benchmarks");
  const skillDir = join(projectRoot, ".agents", "plugins", "nexo-palace", "skills", "nexo-palace-benchmark");
  mkdirSync(benchDir, { recursive: true });
  mkdirSync(skillDir, { recursive: true });

  const changes: Array<{ path: string; action: "created" | "unchanged"; kind: "benchmark" }> = [];

  const defaultsPath = join(benchDir, "bench-defaults.json");
  const existingDefaults = existsSync(defaultsPath)
    ? (JSON.parse(readFileSync(defaultsPath, "utf8")) as Record<string, unknown>)
    : null;
  if (!existingDefaults) {
    writeFileSync(
      defaultsPath,
      JSON.stringify(
        {
          version: BENCH_SCHEMA_VERSION,
          description: "Casos de benchmark genéricos para nexo-palace",
          defaultCases: ALL_CASE_IDS,
          mode: "quick",
          concurrency: 3,
          timeoutMs: 60_000,
          queriesByLanguage: DEFAULT_QUERIES_BY_LANGUAGE,
          thresholds: DEFAULT_THRESHOLDS,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    changes.push({
      path: ".agents/plugins/nexo-palace/benchmarks/bench-defaults.json",
      action: "created",
      kind: "benchmark",
    });
  } else {
    changes.push({
      path: ".agents/plugins/nexo-palace/benchmarks/bench-defaults.json",
      action: "unchanged",
      kind: "benchmark",
    });
  }

  const readmePath = join(benchDir, "README.md");
  const existingReadme = existsSync(readmePath);
  const readmeContent = [
    "# Benchmark Nexo-Palace",
    "",
    "Benchmark genérico agnóstico al proyecto.",
    "",
    "## Ejecutar",
    "",
    "  `nxpl bench [--mode quick|full] [--root <dir>] [--out <dir>]`",
    "",
    "## Casos",
    "",
    "```",
    ...ALL_CASE_IDS.map((id) => `- \`${id}\`: ${DEFAULT_CASES[id].name}`),
    "```",
    "",
    "## Resultados",
    "Los resultados se guardan en `.nexo-palace/benchmarks/` (ignorados por Git).",
    "",
  ].join("\n");

  if (!existingReadme) {
    writeFileSync(readmePath, readmeContent, "utf8");
    changes.push({
      path: ".agents/plugins/nexo-palace/benchmarks/README.md",
      action: "created",
      kind: "benchmark",
    });
  } else {
    changes.push({
      path: ".agents/plugins/nexo-palace/benchmarks/README.md",
      action: "unchanged",
      kind: "benchmark",
    });
  }

  const skillPath = join(skillDir, "SKILL.md");
  const skillRel = ".agents/plugins/nexo-palace/skills/nexo-palace-benchmark/SKILL.md";
  if (!existsSync(skillPath)) {
    writeFileSync(skillPath, buildBenchmarkSkillMarkdown(), "utf8");
    changes.push({ path: skillRel, action: "created", kind: "benchmark" });
  } else {
    changes.push({ path: skillRel, action: "unchanged", kind: "benchmark" });
  }

  return { filesCreated: changes.filter((c) => c.action === "created").length, changes };
}

// ============================================================================
// 11. CLI Entry Point para Subcomando `bench`
// ============================================================================

export async function runBenchCLI(): Promise<number> {
  const argv = process.argv.slice(2);
  const getFlag = (name: string): string | undefined => {
    const prefix = `--${name}=`;
    const eqFound = argv.find((a) => a.startsWith(prefix));
    if (eqFound) return eqFound.slice(prefix.length);
    const idx = argv.indexOf(`--${name}`);
    if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith("--")) {
      return argv[idx + 1];
    }
    return undefined;
  };

  const mode = (getFlag("mode") ?? "quick") as BenchMode;
  const root = getFlag("root") ?? process.cwd();
  const outDir = getFlag("out");
  const casesArg = getFlag("cases");
  const cases = casesArg ? casesArg.split(",").map((c) => c.trim()) : undefined;
  const concurrency = Math.max(1, parseInt(getFlag("concurrency") ?? "3", 10));
  const timeoutMs = Math.max(10_000, parseInt(getFlag("timeout") ?? "60000", 10));
  const failUnderRaw = getFlag("fail-under-coverage");
  const failUnderCoverage = failUnderRaw !== undefined ? Number(failUnderRaw) : undefined;
  const kind = getFlag("kind");
  const model = getFlag("model");
  const effort = getFlag("effort") as "low" | "medium" | "high" | undefined;
  const keepWorktrees = argv.includes("--keep-worktrees");
  const dryRun = argv.includes("--dry-run");
  const strict = argv.includes("--strict");

  console.log(`\n📊 Nexo-Palace Benchmark v${BENCH_SCHEMA_VERSION} (modo: ${mode})`);

  const manifest = detectProject(resolve(root));
  const monoNote = manifest.isMonorepo ? ` · monorepo (${manifest.workspaceCount ?? 0} ws)` : "";
  const langNote =
    manifest.detectedLanguages.length > 1
      ? `${manifest.language} [${manifest.detectedLanguages.join(", ")}]`
      : manifest.language;

  console.log(
    `   Proyecto: ${manifest.packageName || basename(resolve(root))} · ${langNote}${monoNote} · ${manifest.entryPoints.length} entry points`,
  );
  console.log(`   Source dirs: ${manifest.sourceDirs.join(", ") || "ninguno estándar"}`);
  console.log(`   Entry points: ${manifest.entryPoints.slice(0, 5).join(", ") || "(detectar manualmente)"}`);

  const selectedIds = cases ? cases.filter((c) => ALL_CASE_IDS.includes(c)) : ALL_CASE_IDS;
  console.log(`   Casos planificados: ${selectedIds.length} (${selectedIds.join(", ")})`);

  try {
    const runOpts = {
      root,
      mode,
      cases: selectedIds,
      concurrency,
      timeoutMs,
      outDir,
      failUnderCoverage,
      kind,
      model,
      effort,
      keepWorktrees,
      dryRun,
      strict,
    };
    const summary = mode === "full" ? await runFullBench(runOpts) : await runQuickBench(runOpts);

    console.log("");
    for (const c of summary.cases) {
      const skipped = c.metrics.skipped === true;
      const status = c.timedOut
        ? "⏱ TO"
        : c.error
          ? `❌ E${c.exitCode}`
          : skipped
            ? "⚠ SKIP"
            : c.groundTruthHits === c.groundTruthTotal
              ? "✅ OK"
              : `⚠ ${c.groundTruthHits}/${c.groundTruthTotal}`;
      console.log(
        `   ▶ ${c.caseId.padEnd(20)} ${String(c.durationMs).padStart(5)}ms  ${status}  GT:${c.groundTruthHits}/${c.groundTruthTotal}`,
      );
    }

    const skipSuffix = summary.skips ? ` · ${summary.skips} SKIPPED` : "";
    const covSuffix = summary.coveragePct !== undefined ? ` · COV ${summary.coveragePct}%` : "";
    console.log("");
    console.log(`═══════════════════════════════════════════`);
    console.log(
      ` Resultado: ${summary.passes}/${summary.cases.length} PASSED${skipSuffix} · ${summary.totalDurationMs}ms total · AVG ${summary.avgLatencyMs}ms${covSuffix}`,
    );
    const reportPath = outDir || join(root, ".nexo-palace", "benchmarks");
    console.log(` Reporte: ${join(reportPath, "report.md")}`);
    console.log(`═══════════════════════════════════════════`);

    return summary.fails > 0 ? 1 : 0;
  } catch (err) {
    console.error(`\n❌ Error: ${(err as Error).message}`);
    return 1;
  }
}

// ============================================================================
// 12. Auto-run si ejecutado directamente
// ============================================================================

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runBenchCLI()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    });
}
